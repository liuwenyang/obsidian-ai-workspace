const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const { PassThrough } = require("node:stream");
const vm = require("node:vm");
const { serializeConversationSyncDocument } = require("../conversation-sync-utils");

// Exercise the installed main.js and its registered sidebar. Only the Obsidian
// UI/storage and child process are simulated; no vault notes or CLI accounts are used.
const commands = [];
const notices = [];
function spawn(command, args, options) {
  const child = new EventEmitter();
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.prompt = "";
  child.stdin.on("data", (chunk) => { child.prompt += chunk.toString(); });
  child.args = args;
  child.command = command;
  child.options = options;
  commands.push(child);
  return child;
}

class PluginHost {
  registerView(_type, factory) { this.createView = factory; }
  addRibbonIcon() {}
  addCommand() {}
  registerEvent() {}
  addSettingTab() {}
  async saveData() {}
}

const obsidian = {
  ItemView: class {}, Plugin: PluginHost, PluginSettingTab: class {}, Modal: class {},
  FuzzySuggestModal: class {}, MarkdownView: class {}, TFile: class {}, TFolder: class {},
  Notice: class { constructor(text) { notices.push(text); } },
  addIcon() {}, setIcon() {},
};
function hostRequire(name) {
  if (name === "obsidian") return obsidian;
  if (name === "child_process" || name === "node:child_process") return { spawn };
  return require(name);
}
const entry = require.resolve("../main");
const pluginModule = { exports: {} };
const loadPlugin = vm.compileFunction(fs.readFileSync(entry, "utf8"), ["require", "module", "window"], { filename: entry });
loadPlugin(hostRequire, pluginModule, { setTimeout, clearTimeout });
const WorkspacePlugin = pluginModule.exports;

async function createPlugin() {
  const plugin = new WorkspacePlugin();
  // An existing executable satisfies discovery; spawn above captures every invocation.
  plugin.loadData = async () => ({
    activeProvider: "gemini", geminiPath: process.execPath,
    syncConversations: false, includeCurrentNote: false,
  });
  plugin.app = {
    vault: { on() {}, getFiles: () => [], read: async (file) => file.content },
    workspace: { on() {}, getActiveViewOfType: () => null, getLeavesOfType: () => [] },
  };
  await plugin.onload();
  return plugin;
}

function createSidebar(plugin) {
  const view = plugin.createView({});
  assert.equal(view.activeProviderId, "gemini");
  view.contentEl = { ownerDocument: { defaultView: {} } };
  view.inputEl = { value: "" };
  view.quoteStripEl = {};
  view.statusEl = { setText() {} };
  for (const method of [
    "renderDraftQuotes", "renderDraftAttachments", "setRunning", "appendMessage",
    "updateConversationChrome", "renderHistory",
  ]) view[method] = () => {};
  return view;
}

async function send(view, request) {
  const before = commands.length;
  view.inputEl.value = request;
  await view.send();
  assert.equal(commands.length, before + 1, "Send must launch exactly one CLI: " + notices.join(", "));
  const child = commands.at(-1);
  assert.equal(child.command, process.execPath);
  assert.equal(child.options.shell, false);
  assert.ok(child.prompt.includes(request));
  assert.ok(!child.args.includes(child.prompt), "the prompt travels via stdin");
  return child;
}

function event(child, payload) {
  // Process output can split a JSON object at any character.
  const line = JSON.stringify(payload) + "\n";
  child.stdout.write(line.slice(0, 5));
  child.stdout.write(line.slice(5));
}

function delta(child, content) {
  event(child, { type: "message", role: "assistant", content, delta: true });
}

async function closeChat(view, child, code = 0) {
  child.emit("close", code, null);
  await new Promise((resolve) => setImmediate(resolve));
  await view.plugin.persistQueue;
  assert.equal(view.isRunning(), false);
}

async function testChatAndBranch(plugin) {
  await plugin.updateActiveConversationModel("gemini", "flash", true);
  const view = createSidebar(plugin);
  const parentSession = "00112233-4455-4677-8899-aabbccddeeff";
  const original = await send(view, "第一回合");
  assert.ok(original.args.includes("stream-json"));
  assert.equal(original.args[original.args.indexOf("--model") + 1], "flash");
  event(original, { type: "init", session_id: parentSession, model: "gemini-flash" });
  event(original, { type: "message", role: "user", content: "第一回合" });
  for (const part of ["原样", " ", "重", "重", "\n", "  text"]) delta(original, part);
  const reply = view.messages.filter((message) => message.role === "assistant");
  assert.equal(reply.length, 1, "streaming chunks must update the same sidebar message");
  assert.equal(reply[0].content, "原样 重重\n  text");
  event(original, { type: "result", status: "success", stats: { total_tokens: 17 } });
  await closeChat(view, original);
  assert.equal(plugin.getActiveConversation("gemini").providerThreadId, parentSession);
  assert.equal(plugin.getHistory("gemini").filter((message) => message.role === "assistant").length, 1);
  assert.equal(plugin.getHistory("gemini").at(-1).content, reply[0].content);
  assert.equal(plugin.getHistory("gemini").at(-1).status, "completed");

  const next = await send(view, "第二回合");
  assert.ok(next.args.includes(parentSession), "a follow-up resumes its own native session");
  assert.ok(!next.prompt.includes("第一回合"));
  delta(next, "已输出的部分");
  event(next, { type: "result", status: "error", error: { type: "APIError", message: "fixture quota error" } });
  await closeChat(view, next, 1);
  const partial = view.messages.find((message) => message.content === "已输出的部分");
  assert.equal(partial?.status, "failed", "a failed stream preserves the partial response and marks it failed");
  assert.ok(view.messages.some((message) => message.role === "system" && message.content.includes("fixture quota error")));

  const parentId = plugin.getActiveConversation("gemini").id;
  await plugin.createConversationBranch("gemini", reply[0].id, "through");
  const branchView = createSidebar(plugin);
  const branch = await send(branchView, "另一个方向");
  assert.ok(!branch.args.includes(parentSession) && !branch.args.includes("--resume"));
  assert.ok(branch.prompt.includes("第一回合"));
  assert.ok(branch.prompt.includes("原样 重重"));
  assert.ok(!branch.prompt.includes("第二回合"));
  event(branch, { type: "init", session_id: "fe112233-4455-4677-8899-aabbccddeeff", model: "gemini-flash" });
  delta(branch, "这是分支的答复");
  event(branch, { type: "result", status: "success" });
  await closeChat(branchView, branch);
  const parent = plugin.getConversations("gemini").find((item) => item.id === parentId);
  assert.equal(parent.providerThreadId, parentSession);
  assert.ok(!parent.messages.some((message) => message.content === "另一个方向"));
}

async function testSynchronizedConversation(plugin) {
  const content = serializeConversationSyncDocument({
    id: "gemini-remote", providerId: "gemini", title: "同步测试", createdAt: 1, updatedAt: 2,
    messages: [{ id: "remote-first", role: "user", content: "只在远端出现的提问" }],
  });
  plugin.app.vault.getFiles = () => [{ path: "AI Workspace/Conversations/gemini/gemini-remote.md", content }];
  plugin.settings.syncConversations = true;
  const report = await plugin.loadSynchronizedConversations({ preferSynchronized: true });
  assert.deepEqual(report.errors, []);
  assert.equal(plugin.getActiveConversation("gemini").id, "gemini-remote");
  // The synthetic remote file supplies history; subsequent persistence here is local.
  plugin.settings.syncConversations = false;
  const view = createSidebar(plugin);
  const child = await send(view, "从另一台设备接着聊");
  assert.ok(!child.args.includes("--resume"));
  assert.ok(child.prompt.includes("只在远端出现的提问"));
  assert.equal(child.prompt.split("从另一台设备接着聊").length, 2, "new question appears once");
  delta(child, "恢复成功");
  event(child, { type: "result", status: "success" });
  await closeChat(view, child);
}

async function testSetupErrors(plugin) {
  const view = createSidebar(plugin);
  for (const [code, guidance] of [[41, "完成登录"], [55, "工作区信任"]]) {
    const child = await send(view, "测试本机配置");
    child.stderr.write("CLI setup failed");
    await closeChat(view, child, code);
    const last = view.messages.at(-1);
    assert.equal(last.role, "system");
    assert.ok(last.content.includes(guidance));
  }
}

async function testFusion(plugin) {
  plugin.settings.allowEdits = true;
  const markers = { begin: "<<<FUSED_NOTE_DEMO_BEGIN>>>", end: "<<<FUSED_NOTE_DEMO_END>>>" };
  const pending = plugin.runFusionProvider("gemini", "", "合成测试笔记", markers);
  const child = commands.at(-1);
  const fragments = [markers.begin.slice(0, 4), markers.begin.slice(4), "\n", "  ", "*", "*", "重点", "**\n", markers.end];
  for (const fragment of fragments) delta(child, fragment);
  event(child, { type: "result", status: "success" });
  child.emit("close", 0, null);
  assert.equal(await pending, fragments.join(""), "Markdown and split markers must survive without added characters");
  assert.equal(child.prompt, "合成测试笔记");
  assert.ok(!child.args.includes("--resume"), "fusion must be independent of chat sessions");
  assert.equal(child.args[child.args.indexOf("--approval-mode") + 1], "plan", "fusion must be read-only");
  const policyIndex = child.args.findIndex((arg) => arg === "--policy" || arg === "--admin-policy");
  assert.ok(policyIndex !== -1, "headless plan mode needs a separate tool restriction");
  const policy = fs.readFileSync(child.args[policyIndex + 1], "utf8");
  assert.match(policy, /decision\s*=\s*"deny"/);
  for (const tool of ["write_file", "replace", "run_shell_command", "exit_plan_mode"]) assert.ok(policy.includes(`"${tool}"`));
  assert.ok(!policy.includes('"allow"'), "fusion must not grant tools denied by the CLI settings");
}

(async () => {
  for (const exercise of [testChatAndBranch, testSynchronizedConversation, testSetupErrors, testFusion]) {
    const plugin = await createPlugin();
    try {
      await exercise(plugin);
    } finally {
      await plugin.onunload();
    }
  }
  console.log("Gemini sidebar integration tests passed");
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

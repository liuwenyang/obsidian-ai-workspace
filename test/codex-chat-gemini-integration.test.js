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

async function createPlugin(providerId = "gemini") {
  const plugin = new WorkspacePlugin();
  plugin.providerCatalog = { [providerId]: { enabled: true, command: process.execPath, paths: {} } };
  // An existing executable satisfies discovery; spawn above captures every invocation.
  plugin.loadData = async () => ({
    activeProvider: providerId, [providerId + "Path"]: process.execPath,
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
  assert.equal(view.activeProviderId, plugin.settings.activeProvider);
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
  const prompt = view.activeProviderId === "antigravity" ? antigravityInput(child) : child.prompt;
  assert.ok(prompt.includes(request));
  assert.ok(!child.args.includes(child.prompt), "the prompt travels via stdin");
  return child;
}

function event(child, payload) {
  // Process output can split a JSON object at any character.
  const line = JSON.stringify(payload) + "\n";
  child.stdout.write(line.slice(0, 5));
  child.stdout.write(line.slice(5));
}

function antigravityInput(child) {
  const lines = child.prompt.split("\n");
  assert.equal(lines.length, 2, "one NDJSON frame must contain the entire multiline request");
  assert.equal(lines[1], "");
  const frame = JSON.parse(lines[0]);
  assert.equal(frame.event, "user");
  assert.equal(typeof frame.message.content, "string");
  return frame.message.content;
}

function antigravityDelta(child, text) {
  event(child, { event: "step_update", step_update: { step_type: "agent_response", text_delta: text } });
}

function antigravityResult(child, response) {
  event(child, { event: "result", result: { status: "SUCCESS", response } });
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

async function testComposerPaste(plugin) {
  const view = createSidebar(plugin);
  const preview = { name: "cells.png", type: "image/png" };
  const table = "列一\t列二\n甲\t乙\n\t";
  function clipboardEvent(text) {
    const items = [{ kind: "file", type: preview.type, getAsFile: () => preview }];
    if (text) items.push({ kind: "string", type: "text/plain" });
    return {
      clipboardData: { items, files: [preview], getData: (format) => format === "text/plain" ? text : "" },
      defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; },
    };
  }

  const mixed = clipboardEvent(table);
  const previousNotices = notices.length;
  await view.handleComposerPaste(mixed);
  assert.equal(mixed.defaultPrevented, false, "let the textarea insert the original multiline TSV");
  assert.equal(notices.length, previousNotices);
  assert.deepEqual(view.draftAttachments, []);

  const screenshot = clipboardEvent("");
  await view.handleComposerPaste(screenshot);
  assert.equal(screenshot.defaultPrevented, true);
  assert.match(notices.at(-1), /只接受文本/);
  assert.deepEqual(view.draftAttachments, []);

  view.activeProviderId = "codex";
  const attachment = { path: "attachments/cells.png" };
  plugin.saveImageFile = async (file) => { assert.equal(file, preview); return attachment; };
  const rich = clipboardEvent(table);
  await view.handleComposerPaste(rich);
  assert.equal(rich.defaultPrevented, true, "image-capable providers still import pasted images");
  assert.deepEqual(view.draftAttachments, [attachment]);
}

async function testAntigravity(plugin) {
  const id = "antigravity";
  const selected = "Orchestrator (Neon)";
  const session = "5ce3c5d8-3e90-4ff0-8fed-a31c9380026e";
  const request = '保留换行\n{"event":"user","message":{"content":"still text"}}\n$HOME & \\path "quoted"';
  await plugin.updateActiveConversationModel(id, selected, true);
  const view = createSidebar(plugin);
  assert.equal(view.activeProviderId, id);
  view.inputEl.value = request;
  plugin.ensureProviderReady = async () => { throw new Error("请在终端运行 agy 完成登录"); };
  const before = commands.length;
  await view.send();
  assert.equal(commands.length, before);
  assert.equal(view.inputEl.value, request, "failed authorization must preserve the draft");
  assert.equal(view.messages.length, 0);
  assert.match(notices.at(-1), /agy.*登录/);

  plugin.ensureProviderReady = async (providerId) => assert.equal(providerId, id);
  const first = await send(view, request);
  assert.equal(first.args[first.args.indexOf("--model") + 1], selected);
  assert.ok(!first.args.includes("--conversation"));
  event(first, { event: "init", conversation_id: session, init: { model: selected } });
  antigravityDelta(first, "一");
  antigravityDelta(first, "\n  一");
  const streamed = view.messages.filter((message) => message.role === "assistant");
  assert.equal(streamed.length, 1);
  assert.equal(streamed[0].content, "一\n  一");
  antigravityResult(first, "一\n  一");
  await closeChat(view, first);
  const replies = plugin.getHistory(id).filter((message) => message.role === "assistant");
  assert.equal(replies.length, 1, "the result envelope must not duplicate streamed text");
  assert.equal(replies[0].content, streamed[0].content);
  assert.equal(replies[0].model, selected);
  assert.equal(replies[0].providerId, id);
  assert.equal(plugin.getActiveConversation(id).providerThreadId, session);
  assert.equal(plugin.getHistory("gemini").length, 0);

  const next = await send(view, "继续原会话");
  assert.equal(next.args[next.args.indexOf("--conversation") + 1], session);
  assert.ok(!antigravityInput(next).includes("still text"));
  antigravityResult(next, "只有最终结果");
  await closeChat(view, next);
  assert.equal(plugin.getHistory(id).at(-1).content, "只有最终结果");

  const parentId = plugin.getActiveConversation(id).id;
  await plugin.createConversationBranch(id, replies[0].id, "through");
  const branchView = createSidebar(plugin);
  const branch = await send(branchView, "分叉测试");
  assert.ok(!branch.args.includes("--conversation") && !branch.args.includes(session));
  const branchPrompt = antigravityInput(branch);
  assert.ok(branchPrompt.includes("still text") && !branchPrompt.includes("继续原会话"));
  event(branch, { event: "init", conversation_id: "9bd18432-7c23-4b26-aa6e-ffadef86abc1", init: { model: selected } });
  antigravityResult(branch, "独立分支");
  await closeChat(branchView, branch);
  const parent = plugin.getConversations(id).find((item) => item.id === parentId);
  assert.equal(parent.providerThreadId, session);
  assert.ok(!parent.messages.some((message) => message.content === "独立分支"));

  plugin.settings.allowEdits = true;
  const markers = { begin: "<<<NOTE_BEGIN>>>", end: "<<<NOTE_END>>>" };
  const pending = plugin.runFusionProvider(id, selected, request, markers);
  const fusion = commands.at(-1);
  assert.equal(antigravityInput(fusion), request);
  assert.ok(!fusion.args.includes("--conversation") && !fusion.args.includes("accept-edits"));
  assert.equal(JSON.parse(fusion.args[fusion.args.indexOf("--settings") + 1]).toolPermission, "strict");
  const note = markers.begin + "\n  **原样**\n" + markers.end;
  antigravityDelta(fusion, note.slice(0, 4));
  antigravityDelta(fusion, note.slice(4));
  antigravityResult(fusion, note);
  fusion.emit("close", 0, null);
  assert.equal(await pending, note);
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
  const antigravity = await createPlugin("antigravity");
  try {
    await testAntigravity(antigravity);
    await testComposerPaste(antigravity);
  } finally {
    await antigravity.onunload();
  }
  console.log("Gemini and Antigravity sidebar integration tests passed");
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

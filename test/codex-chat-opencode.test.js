const assert = require("node:assert/strict");
const Module = require("node:module");

const originalLoad = Module._load;
let WorkspacePlugin;
try {
  Module._load = function (request, ...args) {
    if (request === "obsidian") {
      return { ItemView: class {}, FuzzySuggestModal: class {}, Modal: class {}, Plugin: class {}, PluginSettingTab: class {} };
    }
    return originalLoad.call(this, request, ...args);
  };
  WorkspacePlugin = require("../main");
} finally {
  Module._load = originalLoad;
}

const plugin = new WorkspacePlugin();
plugin.settings = { allowEdits: false, models: { opencode: "fixture/chat" }, sessions: { opencode: "ses_parent" } };
const provider = plugin.getProvider("opencode");
const file = "C:\\Test files\\diagram.png";
const args = provider.buildArgs([file], { sessionId: null });
assert.ok(!args.includes("--session"));
assert.deepEqual(args.slice(-4), ["--model", "fixture/chat", "--file", file]);
const readOnlyAgent = args[args.indexOf("--agent") + 1];
const originalConfig = { agent: { writer: { mode: "primary" } }, provider: { fixture: {} }, share: "auto" };
const base = { OPENCODE_CONFIG_CONTENT: JSON.stringify(originalConfig), OPENCODE_AUTO_SHARE: "1" };
const readOnly = JSON.parse(provider.buildEnv(base, false).OPENCODE_CONFIG_CONTENT);
assert.deepEqual(readOnly.agent[readOnlyAgent], { mode: "primary", permission: { "*": "deny" } });
assert.deepEqual(readOnly.agent.writer, originalConfig.agent.writer);
assert.deepEqual(readOnly.provider, originalConfig.provider);
assert.equal(base.OPENCODE_CONFIG_CONTENT, JSON.stringify(originalConfig));
assert.throws(() => provider.buildEnv({ OPENCODE_CONFIG_CONTENT: "invalid" }, false), /JSON/);

plugin.settings.allowEdits = true;
assert.deepEqual(provider.buildArgs([], {}), ["run", "--format", "json", "--model", "fixture/chat", "--session", "ses_parent"]);
for (const allowEdits of [true, false]) {
  const env = provider.buildEnv(base, allowEdits);
  assert.equal(env.OPENCODE_AUTO_SHARE, "0");
  assert.equal(env.OPENCODE_DISABLE_SHARE, "1");
  assert.equal(JSON.parse(env.OPENCODE_CONFIG_CONTENT).share, "disabled");
}
assert.deepEqual(JSON.parse(provider.buildEnv(base, true).OPENCODE_CONFIG_CONTENT).agent, originalConfig.agent);
assert.deepEqual(provider.parseEvent({ type: "step_start", sessionID: "ses_x", part: {} }), [{ kind: "session", id: "ses_x" }]);
assert.deepEqual(provider.parseEvent({ type: "text", part: { text: "一行\n  缩进" } }), [{ kind: "assistant", text: "一行\n  缩进" }]);
assert.deepEqual(provider.parseEvent({ type: "error", error: { name: "APIError", data: { message: "test error" } } }),
  [{ kind: "error", text: "test error" }]);
assert.deepEqual(provider.parseEvent({ type: "step_finish", part: { cost: 0.01, tokens: { input: 12, output: 4, cache: { read: 2 } } } }),
  [{ kind: "usage", value: { inputTokens: 12, outputTokens: 4, cachedInputTokens: 2, costUsd: 0.01 } }]);
console.log("OpenCode provider tests passed");

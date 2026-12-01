const assert = require("node:assert/strict");
const Module = require("node:module");

const originalLoad = Module._load;
let WorkspacePlugin;
try {
  Module._load = function (name, ...args) {
    if (name === "obsidian") {
      return { ItemView: class {}, FuzzySuggestModal: class {}, Modal: class {}, Plugin: class {}, PluginSettingTab: class {} };
    }
    return originalLoad.call(this, name, ...args);
  };
  WorkspacePlugin = require("../main");
} finally {
  Module._load = originalLoad;
}

const plugin = new WorkspacePlugin();
plugin.settings = {
  antigravityPath: process.execPath,
  allowEdits: false,
  models: { antigravity: "fixture-model" },
  sessions: { antigravity: "parent-session" },
  efforts: { antigravity: "high" },
};
const provider = plugin.getProvider("antigravity");
const getArg = (args, key) => args[args.indexOf(key) + 1];
const args = provider.buildArgs([], {});
assert.equal(getArg(args, "--input-format"), "stream-json");
assert.equal(getArg(args, "--output-format"), "stream-json");
assert.equal(getArg(args, "--conversation"), "parent-session");
assert.equal(getArg(args, "--effort"), "high");
assert.equal(getArg(args, "--model"), "fixture-model");
assert.deepEqual(JSON.parse(getArg(args, "--settings")), { agentMode: "", toolPermission: "strict" });
assert.ok(args.includes("--disable-slash-commands"));
assert.ok(!args.includes("--dangerously-skip-permissions"));
assert.equal(provider.supportsImageAttachments, false);

const prompt = "引号 \" 与换行\n\n  页面内容";
const frame = provider.buildInput(prompt);
assert.equal(frame.split("\n").length, 2, "one newline-delimited prompt per turn");
assert.deepEqual(JSON.parse(frame), { event: "user", message: { content: prompt } });
assert.ok(!args.includes(prompt));

plugin.settings.allowEdits = true;
const writable = provider.buildArgs([], { model: "", sessionId: null });
assert.equal(getArg(writable, "--mode"), "accept-edits");
assert.ok(!writable.includes("--conversation") && !writable.includes("--model"));
const fusion = provider.buildFusionArgs("fusion-model");
assert.equal(JSON.parse(getArg(fusion, "--settings")).toolPermission, "strict");
assert.equal(getArg(fusion, "--model"), "fusion-model");
assert.ok(!fusion.includes("--conversation") && !fusion.includes("--continue"));

// Recorded shapes from https://antigravity.google/docs/cli/headless/.
const parse = provider.parseEvent;
assert.deepEqual(parse({ event: "init", conversation_id: "c", init: { model: "selected-slug" } }), [
  { kind: "model", value: "selected-slug" }, { kind: "session", id: "c" },
]);
for (const kind of ["user_input", "checkpoint", "thinking"]) {
  assert.deepEqual(parse({ event: "step_update", step_update: { step_type: kind, text_delta: "not a reply" } }), []);
}
const fragments = ["*强调", "*", "\n", "  文字"];
for (const fragment of fragments) {
  assert.deepEqual(parse({ event: "step_update", step_update: { step_type: "agent_response", text_delta: fragment } }),
    [{ kind: "assistantDelta", text: fragment }]);
}
assert.deepEqual(parse({ event: "step_update", step_update: { step_type: "tool", tool_name: "read_file" } }),
  [{ kind: "status", text: "Antigravity · read_file" }]);
assert.deepEqual(parse({ event: "result", result: {
  status: "SUCCESS", response: fragments.join(""), usage: { input_tokens: 5, output_tokens: 2, cache_read_tokens: 1 },
} }), [
  { kind: "usage", value: { inputTokens: 5, cachedInputTokens: 1, outputTokens: 2 } },
  { kind: "assistant", text: fragments.join(""), fallback: true },
]);
assert.deepEqual(parse({ event: "result", result: { status: "ERROR", error: "fixture error" } }),
  [{ kind: "error", text: "fixture error" }]);
assert.equal(parse({ event: "result", result: { status: "WAITING" } })[0].kind, "error");
console.log("Antigravity provider tests passed");

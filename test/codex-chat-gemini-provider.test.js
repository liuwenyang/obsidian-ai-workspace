const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const os = require("node:os");
const path = require("node:path");

const load = Module._load;
Module._load = function loadPlugin(request, ...args) {
  if (request === "obsidian") {
    return { ItemView: class {}, FuzzySuggestModal: class {}, Modal: class {}, Plugin: class {}, PluginSettingTab: class {} };
  }
  return load.call(this, request, ...args);
};
let WorkspacePlugin;
try {
  WorkspacePlugin = require("../main");
} finally {
  Module._load = load;
}

async function main() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "gemini-provider-test-"));
  const previousHome = process.env.GEMINI_CLI_HOME;
  process.env.GEMINI_CLI_HOME = directory;
  const plugin = new WorkspacePlugin();
  plugin.vaultPath = directory;
  plugin.providerCatalogPath = path.join(directory, "cli-providers.json");
  plugin.reloadProviderCatalog();
  plugin.providerCatalog.gemini.enabled = true;
  plugin.providerCatalog.gemini.command = path.join(directory, "missing");
  plugin.providerCatalog.gemini.paths = {};
  plugin.settings = {
    geminiPath: path.join(directory, "missing.exe"), allowEdits: false,
    models: { gemini: "custom-model" }, sessions: { gemini: "active-session" },
  };
  let readPolicy;
  try {
    assert.equal(plugin.getProvider("gemini").available, false);
    plugin.settings.geminiPath = process.execPath;
    const provider = plugin.getProvider("gemini");
    assert.equal(provider.command(), process.execPath);
    assert.equal(provider.available, true);
    assert.deepEqual(provider.models.map(({ value }) => value), ["", "pro", "flash", "flash-lite", "custom-model"]);
    const saved = provider.buildArgs([]);
    assert.equal(saved[saved.indexOf("--resume") + 1], "active-session");
    assert.equal(saved[saved.indexOf("--model") + 1], "custom-model");

    const fresh = provider.buildArgs([], { model: "", sessionId: null });
    assert.equal(fresh[fresh.indexOf("--output-format") + 1], "stream-json");
    assert.equal(fresh[fresh.indexOf("--approval-mode") + 1], "plan");
    assert.ok(!fresh.includes("--model") && !fresh.includes("--resume"));
    readPolicy = fresh[fresh.indexOf("--policy") + 1];
    const policy = fs.readFileSync(readPolicy, "utf8");
    assert.match(policy, /decision = "deny"/);
    assert.ok(policy.includes('"write_file"') && !policy.includes('"allow"'));
    plugin.settings.allowEdits = true;
    const edit = provider.buildArgs([]);
    assert.equal(edit[edit.indexOf("--approval-mode") + 1], "auto_edit");
    const editPolicy = fs.readFileSync(edit[edit.indexOf("--policy") + 1], "utf8");
    assert.match(editPolicy, /exit_plan_mode"\]\s+decision = "deny"/);

    const parse = provider.parseEvent;
    assert.deepEqual(parse({ type: "init", session_id: "s1", model: "pro" }), [
      { kind: "model", value: "pro" }, { kind: "session", id: "s1" },
    ]);
    assert.deepEqual(parse({ type: "message", role: "user", content: "echo of full prompt" }), []);
    assert.deepEqual(parse({ type: "tool_result", output: "tool output" }), []);
    for (const text of ["  repeated", "  repeated", "\n"]) {
      assert.deepEqual(parse({ type: "message", role: "assistant", content: text, delta: true }), [
        { kind: "assistantDelta", text },
      ]);
    }
    assert.equal(parse({ type: "tool_use", tool_name: "read_file" })[0].kind, "status");
    assert.equal(parse({ type: "error", severity: "warning", message: "retrying" })[0].kind, "status");
    assert.deepEqual(parse({ type: "result", status: "error", error: { message: "quota" } }), [
      { kind: "error", text: "quota" },
    ]);
    assert.deepEqual(parse({ type: "result", status: "success", stats: { input_tokens: 9, cached: 3, output_tokens: 5 } }), [
      { kind: "usage", value: { inputTokens: 9, cachedInputTokens: 3, outputTokens: 5 } },
    ]);
    // A system cleanup can remove transient policies while Obsidian stays open.
    fs.unlinkSync(readPolicy);
    fs.unlinkSync(edit[edit.indexOf("--policy") + 1]);
    fs.rmdirSync(path.dirname(readPolicy));
    const userSettingsDir = path.join(directory, ".gemini");
    fs.mkdirSync(userSettingsDir);
    const settingsFile = path.join(userSettingsDir, "settings.json");
    try {
      fs.writeFileSync(settingsFile, '{// local policy\n "policyPaths": ["https://example.invalid/unused"]}');
      const custom = provider.buildArgs([]);
      assert.ok(custom.includes("--admin-policy") && !custom.includes("--policy"), "preserve CLI-loaded policyPaths");
      assert.ok(fs.existsSync(custom[custom.indexOf("--admin-policy") + 1]));
      fs.writeFileSync(settingsFile, '{"policyPaths":["custom.toml"],"adminPolicyPaths":["managed.toml"]}');
      assert.throws(() => provider.buildArgs([]), /无法叠加/);
    } finally {
      fs.unlinkSync(settingsFile);
      fs.rmdirSync(userSettingsDir);
    }
  } finally {
    await plugin.onunload();
    if (previousHome === undefined) delete process.env.GEMINI_CLI_HOME;
    else process.env.GEMINI_CLI_HOME = previousHome;
    fs.unlinkSync(plugin.providerCatalogPath);
    fs.rmdirSync(directory);
  }
  assert.ok(!fs.existsSync(readPolicy));
}

main().catch((error) => { console.error(error); process.exitCode = 1; });

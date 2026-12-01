const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const Module = require("node:module");
const os = require("node:os");
const path = require("node:path");
const { PassThrough } = require("node:stream");

const calls = [];
function fakeSpawn(command, args, options) {
  const child = new EventEmitter();
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.kill = () => child.emit("close", 1);
  let input = "";
  child.stdin.on("data", (chunk) => { input += chunk; });
  calls.push({ command, args, options, stderr: child.stderr, input: () => input, end(stdout, code = 0) {
    child.stdout.write(stdout);
    child.emit("close", code);
  } });
  return child;
}

const original = Module._load;
let WorkspacePlugin;
try {
  Module._load = function (request, ...rest) {
    if (request === "obsidian") return new Proxy({}, { get: () => class {} });
    if (request === "child_process") return { spawn: fakeSpawn };
    return original.call(this, request, ...rest);
  };
  WorkspacePlugin = require("../main");
} finally {
  Module._load = original;
}

async function main() {
  const plugin = new WorkspacePlugin();
  plugin.vaultPath = fs.mkdtempSync(path.join(os.tmpdir(), "cli-directory-"));
  const alternate = path.join(plugin.vaultPath, "another-cli.exe");
  fs.writeFileSync(alternate, "fixture", { mode: 0o700 });
  plugin.settings = { models: { gemini: "saved-model" }, codexPath: process.execPath, geminiPath: process.execPath,
    opencodePath: process.execPath, claudePath: process.execPath, reclaudePath: process.execPath, antigravityPath: process.execPath };
  try {
    plugin.providerCatalogPath = path.join(plugin.vaultPath, "cli-providers.json");
    assert.equal(plugin.reloadProviderCatalog(), true);
    plugin.providerCatalog.gemini.enabled = true;
    assert.equal(plugin.getProvider("gemini").modelSource, "configured");
    const first = plugin.refreshProviderModels("gemini");
    assert.equal(plugin.refreshProviderModels("gemini"), first, "repaints share the in-flight request");
    assert.equal(plugin.getProvider("gemini").modelLoading, true);
    assert.deepEqual(calls[0].args, ["models", "list", "--output-format", "json"]);
    assert.equal(calls[0].input(), "");
    assert.equal(calls[0].options.cwd, plugin.vaultPath);
    calls[0].end(JSON.stringify([{ id: "auto", displayName: "Auto" }, { id: "g-1", displayName: "Gemini" }, { id: "g-1" }]));
    assert.equal(await first, true);
    const gemini = plugin.getProvider("gemini");
    assert.deepEqual(gemini.models.map((m) => m.value), ["", "auto", "g-1", "saved-model"]);
    assert.match(gemini.models.at(-1).label, /已保存/);
    assert.equal(gemini.modelSource, "cli");
    assert.equal(await plugin.refreshProviderModels("gemini"), false);
    assert.equal(calls.length, 1);

    const retry = plugin.refreshProviderModels("gemini", true);
    calls.at(-1).end("login unavailable", 1);
    await retry;
    assert.equal(plugin.getProvider("gemini").modelSource, "cli", "retain last good list on a transient failure");
    assert.match(plugin.getProvider("gemini").modelSourceLabel, /上次成功/);

    const slow = plugin.refreshProviderModels("gemini", true);
    const outdated = calls.at(-1);
    plugin.settings.geminiPath = alternate;
    const current = plugin.refreshProviderModels("gemini");
    assert.equal(plugin.getProvider("gemini").modelSource, "configured", "never show the previous executable's result");
    calls.at(-1).end(JSON.stringify([{ id: "current" }]));
    await current;
    outdated.end(JSON.stringify([{ id: "old" }]));
    assert.equal(await slow, false);
    assert.ok(!plugin.getProvider("gemini").models.some((m) => m.value === "old"));

    for (const id of ["claude", "reclaude"]) {
      const loaded = plugin.refreshProviderModels(id);
      const cli = calls.at(-1);
      const frame = JSON.parse(cli.input());
      assert.equal(frame.type, "control_request");
      assert.deepEqual(frame.request, { subtype: "initialize" });
      assert.ok(cli.args.includes("--no-session-persistence"));
      cli.end("Wrapper banner\n" + JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: frame.request_id,
        response: { models: [{ value: "default" }, { value: id + "-local", displayName: "Agent model" }] } } }));
      await loaded;
      assert.deepEqual(plugin.getProvider(id).models.map((m) => m.value), ["", id + "-local"]);
    }
    const opened = plugin.refreshProviderModels("opencode");
    const opencode = calls.at(-1);
    assert.deepEqual(opencode.args, ["models"]);
    assert.equal(opencode.options.env.OPENCODE_DISABLE_MODELS_FETCH, "true");
    opencode.end("Startup message\nprovider/my-model\nprovider/another-model\n");
    await opened;
    assert.deepEqual(plugin.getProvider("opencode").models.map((m) => m.value), ["", "provider/my-model", "provider/another-model"]);
    plugin.cancelModelQueries();
    const unavailable = plugin.refreshProviderModels("opencode");
    calls.at(-1).end("No models found", 1);
    await unavailable;
    assert.match(plugin.getProvider("opencode").modelSourceLabel, /opencode models 未成功.*备用/);
    const agyReady = plugin.ensureProviderReady("antigravity");
    const listed = calls.at(-1);
    assert.deepEqual(listed.args, ["models"]);
    assert.equal(listed.input(), "");
    listed.stderr.write("Error: Please sign in to ");
    listed.stderr.write("view available models. Launch the CLI without arguments to sign in.");
    listed.end("", 1);
    await assert.rejects(agyReady, /终端运行 agy/);
    assert.equal(plugin.getProvider("antigravity").modelAuthRequired, true);
    assert.deepEqual(plugin.getProvider("antigravity").models.map((m) => m.value), [""]);

    const retryAgy = plugin.ensureProviderReady("antigravity");
    calls.at(-1).end("", 1);
    await assert.rejects(retryAgy, /终端运行 agy/, "a temporary error cannot establish a new login");
    const signedIn = plugin.ensureProviderReady("antigravity");
    calls.at(-1).end("Fetching available models...\nmodel-alpha           Model Alpha (High)\nOrchestrator (Neon)  Test Label\n");
    await signedIn;
    const agy = plugin.getProvider("antigravity");
    assert.equal(agy.modelAuthRequired, false);
    assert.equal(agy.modelSource, "cli");
    assert.deepEqual(agy.models.slice(1).map(({ value, label }) => [value, label]), [
      ["model-alpha", "Model Alpha (High)"], ["Orchestrator (Neon)", "Test Label"],
    ]);
    const expired = plugin.refreshProviderModels("antigravity", true);
    calls.at(-1).end("Please sign in to view available models.", 1);
    await expired;
    assert.equal(plugin.getProvider("antigravity").modelAuthRequired, true);
    console.log("CLI model directory tests passed");
  } finally {
    plugin.cancelModelQueries();
    fs.unlinkSync(alternate);
    fs.rmSync(plugin.providerCatalogPath, { force: true });
    fs.rmdirSync(plugin.vaultPath);
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });

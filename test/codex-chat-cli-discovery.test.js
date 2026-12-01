const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { prepareSpawnInvocation } = require("../codex-app-server-client");

const notices = [];
const obsidian = {
  ItemView: class {}, FuzzySuggestModal: class {}, Modal: class {}, Plugin: class {}, PluginSettingTab: class {},
  Notice: class { constructor(text) { notices.push(text); } },
};
const entry = require.resolve("../main");
const pluginModule = { exports: {} };
vm.compileFunction(fs.readFileSync(entry, "utf8"), ["require", "module"], { filename: entry })(
  (name) => name === "obsidian" ? obsidian : require(name), pluginModule,
);

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "sidebar-cli-discovery-"));
const plugin = new pluginModule.exports();
plugin.vaultPath = directory;
plugin.providerCatalogPath = path.join(directory, "cli-providers.json");
plugin.settings = { models: {}, sessions: {}, efforts: {} };
const lookup = (id) => plugin.getProvider(id);
const previousPath = process.env.PATH;
const suffix = process.platform === "win32" ? ".exe" : "";
const command = path.join(directory, "claude-test" + suffix);
const fallback = path.join(directory, "claude-alternate" + suffix);
const notAFile = path.join(directory, "folder" + suffix);
function writeCatalog(value) {
  fs.writeFileSync(plugin.providerCatalogPath, JSON.stringify(value));
  assert.equal(plugin.reloadProviderCatalog(), true);
}

try {
  assert.equal(plugin.reloadProviderCatalog(), true);
  const defaults = JSON.parse(fs.readFileSync(plugin.providerCatalogPath, "utf8"));
  assert.deepEqual(Object.keys(defaults.providers).sort(), ["antigravity", "claude", "codex", "gemini", "opencode", "reclaude"]);
  for (const [id, config] of Object.entries(defaults.providers)) {
    assert.equal(config.enabled, id !== "gemini");
    assert.ok(config.command && config.paths.win32.length && config.paths.linux.length && config.paths.darwin.length);
  }
  assert.equal(defaults.providers.antigravity.command, "agy");
  assert.ok(defaults.providers.antigravity.paths.win32.includes("%LOCALAPPDATA%/agy/bin/agy"));
  plugin.settings.geminiPath = process.execPath;
  const geminiInMenu = () => plugin.getAvailableProviders().some((provider) => provider.id === "gemini");
  assert.equal(geminiInMenu(), false, "a detected executable does not override the disabled default");
  const optedIn = { ...defaults.providers, gemini: { ...defaults.providers.gemini, enabled: true } };
  writeCatalog({ ...defaults, providers: optedIn });
  assert.equal(geminiInMenu(), true, "explicitly enabling Gemini makes it available");
  const legacy = { providers: { ...optedIn, claude: { enabled: false, command: "my-claude" } } };
  delete legacy.providers.antigravity;
  writeCatalog(legacy);
  const upgraded = JSON.parse(fs.readFileSync(plugin.providerCatalogPath, "utf8"));
  assert.deepEqual(upgraded, { providers: { ...legacy.providers, antigravity: defaults.providers.antigravity }, catalogVersion: 2 });
  assert.equal(plugin.reloadProviderCatalog(), true);
  assert.equal(geminiInMenu(), true, "an existing opt-in survives migration and reload");
  delete upgraded.providers.antigravity;
  writeCatalog(upgraded);
  assert.equal(lookup("antigravity").available, false, "removing agy after migration stays effective");
  const catalog = { providers: {
    claude: { command: "claude-test", paths: { [process.platform]: [fallback] } },
    codex: { command: "absent-test", paths: { [process.platform]: [notAFile] } },
    gemini: { enabled: false },
  } };
  process.env.PATH = directory;
  fs.mkdirSync(notAFile);
  fs.writeFileSync(command, "", { mode: 0o700 });
  fs.writeFileSync(fallback, "", { mode: 0o700 });
  writeCatalog(catalog);
  assert.deepEqual(JSON.parse(fs.readFileSync(plugin.providerCatalogPath, "utf8")).providers, catalog.providers,
    "a hand-picked legacy subset keeps its membership");
  assert.deepEqual(plugin.getAvailableProviders().map((provider) => provider.id), ["claude"]);
  assert.equal(lookup("claude").command(), command);
  plugin.settings.claudePath = fallback;
  assert.equal(lookup("claude").command(), fallback);
  plugin.settings.claudePath = path.join(directory, "uninstalled");
  assert.equal(lookup("claude").command(), command);
  plugin.settings.geminiPath = command;
  assert.equal(lookup("gemini").available, false);
  fs.unlinkSync(command);
  plugin.reloadProviderCatalog();
  assert.equal(lookup("claude").command(), fallback);
  fs.writeFileSync(plugin.providerCatalogPath, "{");
  assert.equal(plugin.reloadProviderCatalog(), false);
  assert.equal(lookup("claude").command(), fallback);
  assert.equal(fs.readFileSync(plugin.providerCatalogPath, "utf8"), "{");
  assert.equal(notices.length, 1);
  if (process.platform !== "win32") {
    fs.chmodSync(fallback, 0o600);
    writeCatalog(catalog);
    assert.equal(lookup("claude").available, false);
  }
} finally {
  process.env.PATH = previousPath;
  for (const file of [plugin.providerCatalogPath, command, fallback]) fs.rmSync(file, { force: true });
  if (fs.existsSync(notAFile)) fs.rmdirSync(notAFile);
  fs.rmdirSync(directory);
}

const npm = "C:\\tools\\npm";
const shim = path.win32.join(npm, "opencode.cmd");
const script = path.win32.join(npm, "node_modules", "opencode-ai", "bin", "opencode");
const normal = path.win32.join(npm, "node_modules", "opencode-windows-x64", "bin", "opencode.exe");
const baseline = path.win32.join(npm, "node_modules", "opencode-ai", "node_modules", "opencode-windows-x64-baseline", "bin", "opencode.exe");
const installed = new Set([shim, script, normal, baseline]);
const options = {
  platform: "win32", arch: "x64", pathApi: path.win32, env: {},
  existsSync: (file) => installed.has(file),
  readFileSync: () => '"%_prog%" "%dp0%\\node_modules\\opencode-ai\\bin\\opencode" %*',
};
assert.deepEqual(prepareSpawnInvocation(shim, ["models"], options), { command: baseline, args: ["models"] });
installed.delete(baseline);
assert.equal(prepareSpawnInvocation(shim, [], options).command, normal);
installed.delete(normal);
assert.throws(() => prepareSpawnInvocation(shim, [], options), /Windows/);
const claudeShim = path.win32.join(npm, "claude.cmd");
const claudeExe = path.win32.join(npm, "node_modules", "@anthropic-ai", "claude-code", "bin", "claude.exe");
installed.add(claudeShim);
installed.add(claudeExe);
assert.deepEqual(prepareSpawnInvocation(claudeShim, ["--version"], {
  ...options,
  readFileSync: () => '@ECHO off\r\n"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe"   %*\r\n',
}), { command: claudeExe, args: ["--version"] });
console.log("CLI catalog and executable discovery tests passed");

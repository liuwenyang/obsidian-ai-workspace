const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

class PluginHost {
  registerView(_type, create) { this.createView = create; }
  addRibbonIcon() {}
  addCommand() {}
  registerEvent() {}
  addSettingTab() {}
  async saveData() {}
}
const obsidian = {
  Plugin: PluginHost, ItemView: class {}, MarkdownView: class {}, Modal: class {},
  FuzzySuggestModal: class {}, PluginSettingTab: class {}, TFile: class {}, TFolder: class {},
  Notice: class {}, addIcon() {}, setIcon() {},
};
const entry = require.resolve("../main");
const pluginModule = { exports: {} };
vm.compileFunction(fs.readFileSync(entry, "utf8"), ["require", "module"], { filename: entry })(
  (name) => name === "obsidian" ? obsidian : require(name), pluginModule,
);

class Menu {
  constructor() { this.options = []; this.value = ""; }
  empty() { this.options = []; this.value = ""; }
  createEl(tag, props) {
    assert.equal(tag, "option");
    const option = { ...props };
    this.options.push(option);
    return option;
  }
  setAttr() {}
  toggleClass() {}
}

async function openSidebar(available) {
  const plugin = new pluginModule.exports();
  const providers = ["codex", "gemini", "opencode"].map((id) => ({
    id, label: id, shortLabel: id, available: available.includes(id), models: [{ value: "", label: "自动" }],
  }));
  plugin.getProviders = () => providers;
  plugin.loadData = async () => ({ activeProvider: "gemini", syncConversations: false });
  plugin.app = {
    vault: { on() {}, getFiles: () => [] },
    workspace: { on() {}, getActiveViewOfType: () => null, getLeavesOfType: () => [] },
  };
  await plugin.onload();
  const view = plugin.createView({});
  view.providerSelect = new Menu();
  view.modelSelect = new Menu();
  view.contentEl = { ownerDocument: { defaultView: {} }, toggleClass() {} };
  view.inputEl = { value: "", focus() {} };
  view.statusEl = { setText() {} };
  view.sendButton = {};
  view.stopButton = {};
  view.renderHistory = () => {};
  view.populateProviderSelect();
  view.renderModelSelect(false);
  view.setRunning(false);
  return { view, plugin };
}

async function emptyInventory() {
  const { view } = await openSidebar([]);
  assert.deepEqual(view.providerSelect.options.map((option) => option.value), [""]);
  assert.equal(view.providerSelect.options[0].disabled, true);
  assert.equal(view.providerSelect.disabled, true);
  assert.equal(view.modelSelect.disabled, true);
  assert.equal(view.sendButton.disabled, true);
  view.inputEl.value = "留在编辑框";
  await view.sendDraft();
  assert.equal(view.inputEl.value, "留在编辑框");
}

async function overlappingModelQueries() {
  const { view, plugin } = await openSidebar(["gemini", "opencode"]);
  const complete = new Map();
  plugin.refreshProviderModels = (id) => new Promise((resolve) => {
    complete.set(id, () => {
      plugin.getProvider(id).models = [{ value: id + "-model", label: id + " model" }];
      resolve(true);
    });
  });
  const previous = view.loadModelChoices("gemini");
  await view.switchProvider("opencode");
  complete.get("opencode")();
  await new Promise((done) => setImmediate(done));
  const openCodeOptions = view.modelSelect.options;
  assert.deepEqual(openCodeOptions.map((item) => item.value), ["opencode-model"]);
  complete.get("gemini")();
  await previous;
  assert.equal(view.activeProviderId, "opencode");
  assert.strictEqual(view.modelSelect.options, openCodeOptions, "the previous CLI must not rebuild the open menu");
}

async function rescanWithDraft() {
  for (const draft of ["text", "attachment", "quote"]) {
    const { view, plugin } = await openSidebar(["gemini", "opencode"]);
    plugin.refreshProviderModels = async () => false;
    if (draft === "text") view.inputEl.value = "草稿";
    if (draft === "attachment") view.draftAttachments.push({ id: "attachment" });
    if (draft === "quote") view.draftQuotes.push({ id: "quote" });
    plugin.getProvider("gemini").available = false;
    await view.refreshCliChoices(true);
    assert.equal(view.activeProviderId, "gemini");
    assert.equal(view.sendButton.disabled, true);
    assert.deepEqual(view.providerSelect.options.map((item) => item.value), ["", "opencode"]);
    assert.equal(view.providerSelect.value, "");
    assert.equal(view.inputEl.value, draft === "text" ? "草稿" : "");
    assert.deepEqual(view.draftAttachments, draft === "attachment" ? [{ id: "attachment" }] : []);
    assert.deepEqual(view.draftQuotes, draft === "quote" ? [{ id: "quote" }] : []);
    view.inputEl.value = "";
    view.draftAttachments = [];
    view.draftQuotes = [];
    await view.refreshCliChoices(true);
    assert.equal(view.activeProviderId, "opencode");
    assert.equal(view.sendButton.disabled, false);
  }
}

(async () => {
  await emptyInventory();
  await overlappingModelQueries();
  await rescanWithDraft();
  console.log("CLI sidebar menu and draft regression tests passed");
})().catch((error) => { console.error(error); process.exitCode = 1; });

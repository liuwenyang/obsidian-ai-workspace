const assert = require("assert");
const Module = require("module");
const {
  serializeConversationSyncDocument,
  parseConversationSyncDocument,
} = require("../conversation-sync-utils");

class FakePlugin {
  registerView() {}
  addRibbonIcon() {}
  addCommand() {}
  registerEvent() {}
  addSettingTab() {}
  async saveData(value) {
    this.savedData = value;
  }
}

const fakeObsidian = {
  ItemView: class {},
  MarkdownRenderer: { render: async () => {} },
  MarkdownView: class {},
  Modal: class {},
  FuzzySuggestModal: class {},
  TFile: class {},
  TFolder: class {},
  Notice: class {},
  Plugin: FakePlugin,
  PluginSettingTab: class {},
  Setting: class {},
  addIcon: () => {},
  setIcon: () => {},
};

const originalLoad = Module._load;
Module._load = function patchedLoad(request, parent, isMain) {
  if (request === "obsidian") return fakeObsidian;
  if (request === "./conversation-sync-utils") {
    throw new Error("Published main.js must keep conversation sync logic self-contained");
  }
  return originalLoad.call(this, request, parent, isMain);
};

let AgentWorkspacePlugin;
try {
  AgentWorkspacePlugin = require("../main");
} finally {
  Module._load = originalLoad;
}

function message(id, role, content) {
  return {
    id,
    providerTurnId: `turn-${id}`,
    providerItemId: `item-${id}`,
    revisionOf: null,
    kind: "message",
    title: "",
    role,
    content,
    notePath: "",
    providerId: "codex",
    model: "",
    status: "completed",
    meta: {},
    attachments: [],
  };
}

function createSettings(conversation) {
  return {
    activeProvider: "codex",
    codexBackend: "app-server",
    codexPath: "C:\\local\\codex.cmd",
    reclaudePath: "",
    claudePath: "",
    models: { codex: "", reclaude: "sonnet", claude: "sonnet" },
    maxContextChars: 60000,
    includeCurrentNote: true,
    allowEdits: false,
    sessions: { codex: conversation.providerThreadId, reclaude: null, claude: null },
    histories: { codex: conversation.messages, reclaude: [], claude: [] },
    conversations: { codex: [conversation], reclaude: [], claude: [] },
    activeConversationIds: { codex: conversation.id, reclaude: null, claude: null },
    syncConversations: true,
    conversationSyncFolder: "AI Workspace/Conversations",
  };
}

const localConversation = {
  id: "sync-integration",
  providerId: "codex",
  title: "跨设备测试",
  sessionId: "local-thread",
  providerThreadId: "local-thread",
  parentConversationId: null,
  rootConversationId: null,
  forkedFromMessageId: null,
  forkedFromTurnId: null,
  forkMode: "before",
  branchKind: "native",
  branchDepth: 0,
  model: "",
  createdAt: 100,
  updatedAt: 200,
  messages: [message("message-1", "user", "第一问")],
};

const files = new Map();
let writes = 0;
const plugin = new AgentWorkspacePlugin();
plugin.loadData = async () => createSettings(localConversation);
plugin.app = {
  vault: {
    on: () => {},
    getFiles: () => [...files.values()].filter((file) => typeof file.extension === "string"),
    getAbstractFileByPath: (filePath) => files.get(filePath) || null,
    createFolder: async (folderPath) => {
      files.set(folderPath, { path: folderPath });
    },
    create: async (filePath, content) => {
      const file = { path: filePath, extension: "md", content };
      files.set(filePath, file);
      writes += 1;
      return file;
    },
    read: async (file) => file.content,
    modify: async (file, content) => {
      file.content = content;
      writes += 1;
    },
  },
  workspace: {
    on: () => {},
    getActiveViewOfType: () => null,
    getLeavesOfType: () => [],
  },
};

(async () => {
  await plugin.onload();
  assert.strictEqual(plugin.settings.activeProvider, "codex");
  assert.strictEqual(plugin.settings.geminiPath, "");
  assert.strictEqual(plugin.getActiveConversation("gemini").providerId, "gemini");
  assert.deepStrictEqual(plugin.getHistory("gemini"), []);
  const syncPath = "AI Workspace/Conversations/codex/sync-integration.md";
  const synchronizedFile = files.get(syncPath);
  assert(synchronizedFile, "existing data.json conversation should be exported on first persist");
  assert.strictEqual(writes, 1);
  assert(!synchronizedFile.content.includes("C:\\local\\codex.cmd"));
  assert(!synchronizedFile.content.includes("local-thread"));
  const codexDocument = parseConversationSyncDocument(synchronizedFile.content);
  assert.strictEqual(codexDocument.schemaVersion, 1, "existing clients must still read Codex archives");
  const exported = codexDocument.conversation;
  assert.strictEqual(exported.messages.length, 1);
  assert.strictEqual(exported.messages[0].providerTurnId, undefined);

  await plugin.persist();
  assert.strictEqual(writes, 1, "unchanged sync content must not be rewritten");

  const gemini = plugin.getActiveConversation("gemini");
  await plugin.saveConversation("gemini", [
    { ...message("gemini-first", "user", "Gemini sync test"), providerId: "gemini" },
  ]);
  await plugin.updateSession("gemini", "gemini-local-session");
  const geminiFile = files.get(`AI Workspace/Conversations/gemini/${gemini.id}.md`);
  assert.ok(geminiFile);
  assert(!geminiFile.content.includes("gemini-local-session"));
  const geminiDocument = parseConversationSyncDocument(geminiFile.content);
  assert.strictEqual(geminiDocument.schemaVersion, 2, "v1 clients would misclassify Gemini as Codex");
  assert.strictEqual(geminiFile.content, serializeConversationSyncDocument(geminiDocument.conversation));
  assert.strictEqual(geminiDocument.conversation.messages[0].providerId, "gemini");

  const secondDevice = new AgentWorkspacePlugin();
  secondDevice.app = plugin.app;
  secondDevice.loadData = async () => ({ activeProvider: "gemini" });
  await secondDevice.onload();
  assert.strictEqual(secondDevice.settings.activeProvider, "gemini");
  const restoredGemini = secondDevice.getActiveConversation("gemini");
  assert.strictEqual(restoredGemini.id, gemini.id);
  assert.strictEqual(restoredGemini.sessionId, null);
  assert.strictEqual(restoredGemini.branchKind, "compatible");
  assert.deepStrictEqual(restoredGemini.messages.map((item) => item.id), ["gemini-first"]);
  assert.deepStrictEqual(secondDevice.getConversations("codex").map((item) => item.id), [localConversation.id]);

  const remoteConversation = {
    ...exported,
    updatedAt: 300,
    messages: [
      exported.messages[0],
      {
        ...message("message-2", "assistant", "远端回答"),
        providerTurnId: null,
        providerItemId: null,
      },
    ],
  };
  synchronizedFile.content = serializeConversationSyncDocument(remoteConversation);
  plugin.syncFileCache.set(syncPath, synchronizedFile.content);
  await plugin.syncConversationsNow();

  const merged = plugin.getActiveConversation("codex");
  assert.deepStrictEqual(merged.messages.map((item) => item.id), ["message-1", "message-2"]);
  assert.strictEqual(merged.providerThreadId, null, "a remote transcript extension must not reuse a stale local thread");
  assert.strictEqual(merged.sessionId, null);
  assert.strictEqual(merged.branchKind, "compatible");

  const currentMessage = message("message-3", "user", "当前问题");
  merged.messages.push(currentMessage);
  const requests = [];
  plugin.ensureCodexAppServer = async () => ({
    request: async (method, params) => {
      requests.push({ method, params });
      return {};
    },
  });
  plugin.startCodexThread = async () => ({ thread: { id: "new-local-thread" }, model: "gpt-synced" });
  plugin.updateConversationFromCodexThread = async (_conversationId, thread, branchKind) => {
    merged.providerThreadId = thread.id;
    merged.sessionId = thread.id;
    merged.branchKind = branchKind;
    return merged;
  };
  const thread = await plugin.ensureCodexConversationThread(merged, currentMessage.id, "requested-model");
  assert.deepStrictEqual(thread, { threadId: "new-local-thread", model: "gpt-synced" });
  const injection = requests.find((request) => request.method === "thread/inject_items");
  assert(injection, "synced history should be injected into a new local Codex thread");
  assert.deepStrictEqual(
    injection.params.items.map((item) => item.content[0].text),
    ["第一问", "远端回答"],
    "the current user message must not be injected twice",
  );

  console.log("codex-chat conversation sync integration tests passed");
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

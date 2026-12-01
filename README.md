# AI Workspace for Codex and Claude

AI Workspace connects the Obsidian sidebar to locally installed Codex, Claude Code, ReClaude, Gemini CLI, OpenCode, and Antigravity CLI.

This is an independent community project. It is not affiliated with or endorsed by Obsidian, OpenAI, Anthropic, or Google.

## Features

- Codex `app-server` streaming with a safe `codex exec` fallback
- Claude Code and ReClaude CLI adapters
- Gemini CLI streaming, local session resume, and independent branches rebuilt from visible conversation history
- Per-turn model switching without creating a new local conversation
- Image selection, paste, drag-and-drop, and Vault-relative attachments
- Editable prompts implemented as traceable conversation branches
- Native or compatible conversation forking and thread recovery
- Reasoning, plan, command, tool, file-change, approval, and diff timeline cards
- Cross-device conversation sync through Vault Markdown records
- Read-only and workspace-write permission modes
- Knowledge fusion: merge new conversation content into a note, turn exported chat logs into knowledge notes, or fuse several branches into one note, with a diff preview before anything is written

## Requirements

- Obsidian 1.7.2 or later on Windows, macOS, or Linux
- At least one locally installed and authenticated provider CLI:
  - [Codex CLI](https://github.com/openai/codex)
  - [Claude Code](https://docs.anthropic.com/en/docs/claude-code)
  - ReClaude
  - [Gemini CLI](https://github.com/google-gemini/gemini-cli) (tested with 0.71.1)
  - [OpenCode](https://opencode.ai) (tested with 1.1.65)
  - [Antigravity CLI](https://antigravity.google/docs/cli/reference/) (`agy`)

The plugin is desktop-only because it starts local subprocesses through Node.js APIs.

### CLI and model discovery

The first launch creates `cli-providers.json` in the installed plugin directory. Gemini CLI is disabled by default. The other five adapters, including Antigravity CLI, are enabled by default. The sidebar checks enabled commands against the local PATH and platform-specific installation paths. A working override in plugin settings takes precedence. If an override no longer exists, discovery continues with the other candidates.

Edit a provider's `enabled`, `command`, `paths`, or fallback `models` in that file. Open the plugin settings and choose **重新检测** after editing or installing a CLI. The settings show the detected executable for each provider. Removing a provider from the catalog also hides it from the tool selector. Each entry uses its named adapter's calling convention and output format.

| Selected CLI | Model list |
| --- | --- |
| Codex | The local Codex model cache |
| Claude Code / ReClaude | The configured executable's SDK initialization response |
| Gemini CLI | `gemini models list --output-format json` |
| OpenCode | `opencode models` with model catalog downloads disabled |
| Antigravity CLI | `agy models` for the signed-in Antigravity CLI account |

The plugin starts model discovery when a provider is selected or the sidebar opens. It sends no chat prompt or note content for that query. The CLI may load its own installed plugins and contact services according to its configuration. Hover over the model selector to see its source. If a CLI cannot list models, the sidebar uses a previous result or the configured fallback. **CLI 默认** delegates model selection to the executable. A previously selected model missing from the current list is marked **已保存**.

### Using Gemini

Google moved individual free and Google AI Pro/Ultra CLI access to Antigravity on June 18, 2026. For a personal Google account, follow the Antigravity steps below. Gemini CLI remains available for supported organizational Code Assist accounts and paid API credentials. [Google announcement](https://developers.googleblog.com/an-important-update-transitioning-gemini-cli-to-antigravity-cli/)

1. Install the CLI with `npm install -g @google/gemini-cli`. Open a terminal in your vault folder and run `gemini` to sign in and review the CLI's workspace trust prompt.
2. Set `providers.gemini.enabled` to `true` in `cli-providers.json`. In AI Workspace settings, choose **重新检测**, then select **Gemini CLI** in the sidebar. If the command is outside Obsidian's search path, set **Gemini CLI 可执行文件** to its full path in the plugin settings.
3. Choose a model or keep the CLI default. Use the paperclip to choose whether to include the current note, then send your message.

Gemini applies the sidebar's permission rules alongside its own tool policies. CLI 0.71.1 replaces the configured paths when a policy flag is supplied. If a managed installation already uses both user and admin policy paths, the sidebar reports the conflict before starting a request.

### Using Antigravity

1. Run `agy` in a terminal and complete its Google sign-in. Run `agy models` to check the model list for that account.
2. Select **Antigravity CLI** in the sidebar. Choose **CLI 默认** to use the CLI's current default, or select a model returned by `agy models`.
3. Send text, a selection, or note context. Read-only chat and knowledge fusion use strict tool approval. Writable chat requests the CLI's `accept-edits` mode. The headless chat input accepts text. If a restored draft contains an image, the sidebar keeps the draft and prompts you to remove the image before sending.

## Installation

### Obsidian Community

After the plugin is accepted, install it from **Settings → Community plugins → Browse**, search for **AI Workspace for Codex and Claude**, and select **Install**.

### GitHub release

1. Download `main.js`, `manifest.json`, and `styles.css` from the matching [GitHub release](https://github.com/liuwenyang/obsidian-ai-workspace/releases).
2. Create `<Vault>/.obsidian/plugins/codex-chat/`.
3. Copy the three files into that folder.
4. Restart Obsidian and enable **AI Workspace for Codex and Claude** under Community plugins.

## Privacy and capabilities

### Data sent to providers

When you start a turn, the selected provider CLI may send your prompt, selected note context, supported attachments, compatible conversation history, and tool results to its configured remote service. Codex normally connects to OpenAI services, Claude Code to Anthropic or a user-configured compatible service, ReClaude to its configured service, Gemini CLI and Antigravity CLI to Google, and OpenCode to the provider selected in its configuration.

The plugin does not operate a proxy server and does not store provider API keys. Provider subprocesses use authentication already configured on the device.

### Local processes and filesystem access

The plugin starts the configured provider executable, which can be outside the Vault, and uses the Vault as its working directory. Provider subprocesses inherit the Obsidian process environment so that local authentication, proxy, certificate, and executable-path settings continue to work. The CLIs may read their own configuration and session files outside the Vault.

Read-only mode requests a read-only provider sandbox. Workspace-write mode allows the provider to modify files in the Vault workspace. Commands and file changes that require approval are shown in the conversation timeline. Provider CLIs are powerful local programs; review approvals and use read-only mode when write access is unnecessary.

For OpenCode, read-only conversations receive the prompt and explicitly attached files with agent tools disabled. Writable conversations use the local OpenCode permissions. Automatic public session sharing is disabled for sidebar requests in both modes.

### Local storage and sync

- Device-local settings, executable paths, conversation cache, and provider runtime identifiers are stored in the plugin's `data.json` through Obsidian's plugin data API.
- Optional cross-device conversation records are stored as Markdown under `AI Workspace/Conversations/` in the Vault.
- Gemini, OpenCode, and Antigravity records use sync format 2. Devices with an older plugin skip records for providers they do not recognize. Existing Codex and Claude records continue to use format 1.
- Pasted or selected images are stored using Obsidian's configured attachment location inside the Vault. Conversation records retain Vault-relative attachment metadata rather than Base64 image data.
- Provider CLIs may keep their own sessions and logs outside the Vault according to their configuration.

`data.json`, Vault conversations, attachments, credentials, and device-local paths are excluded from this source repository.

### Telemetry and updates

AI Workspace contains no client-side telemetry, advertising, or self-update mechanism. Network activity is limited to explicit provider work initiated by the user and any provider or MCP services the user configures. Plugin updates are delivered only through Obsidian and matching GitHub releases.

## Per-turn model switching

Model and permission controls sit above the composer. The composer reserves space for Obsidian's status bar as its size changes.

The model selector applies to the next turn instead of the entire conversation. The selected provider and model are captured when a message is sent and stored on the messages created by that turn. Providers that cannot safely switch models in an existing thread start a compatible local thread with the visible conversation history injected.

## Quote multiple excerpts

Select text within a conversation message and use “加入引用” at the upper-right of the selection's last visible line (or Ctrl/Cmd + Shift + Q). The button stays within the message viewport, shifting left near the right edge or below the selection when there is no space above. Repeat on other passages or messages to collect multiple excerpts; no modifier key is required while selecting. Added passages retain a subtle highlight where the browser supports CSS highlights.

The composer displays a compact quote list with source labels, expandable previews, individual removal, and “清空”. Your question remains separate in the input. Sending combines the ordered excerpts and your question as Markdown, so the provider, saved history, and conversation sync receive the same text. Quotes alone can also be sent. Re-adding the same passage from the same message does not duplicate it; identical text from different messages is kept.

Quotes are temporary draft state: switching provider/conversation, editing or forking a message, and closing the view clear the list. Validation failures before sending retain it. Highlights are optional presentation only; stored text snapshots stay intact if streaming or history refresh replaces the source DOM. Selection is confined to one message at a time to avoid collecting message controls or metadata.

## Knowledge fusion

Knowledge fusion turns conversations into note content without retyping:

- The merge icon in the sidebar header (or the command **知识融合：把当前对话融合到笔记**) fuses the new messages of the current conversation into the inferred target note in one click; Shift+click opens the options (target note, new note, mode, extra instructions). The default target is the note the conversation was about, falling back to the active note.
- **融合改写** integrates the new knowledge into the matching sections of the note; **追加小节** appends a dated section instead. Notes longer than 40k characters automatically use append mode.
- Only messages that were not fused into that note before are sent; earlier turns are included as read-only context. A message shortened to fit the input limit stays eligible for a later fusion instead of being marked complete. Changed source notes are also eligible again. The **范围** control switches to the whole conversation or a custom range (pick start and end messages, or tick messages individually; Shift+click selects a run).
- **多选** in the history modal fuses several conversations (or all branches of one root) into a single note.
- Sources are a generic layer: the options panel lists every source and lets you add more (**添加会话…**, **添加笔记…**, **添加文件夹…**) or remove them, so daily exported chat logs from several days, several conversations and ordinary notes can be fused together into one note. The command **知识融合：从多个会话、笔记或文件夹融合…** starts with an empty list; right-clicking a folder offers the same for everything inside it.
- The file menu (and the commands **知识融合：把当前笔记里的 AI 对话整理成知识笔记** / **知识融合：把侧栏当前对话融合到当前笔记**) either turns an exported chat log (`### 🧑 我` / `### 🤖 Codex` sections, frontmatter `type: ai-conversation`) into a structured knowledge note, or uses the clicked note as the target for the sidebar conversation. New knowledge notes get a small frontmatter block and a backlink in that day's `复盘.md` when the source was a daily export.
- Every fusion runs as a separate read-only provider call (10 minute timeout, cancellable), returns a full preview with a line diff, and is only written after you confirm. Frontmatter is never sent to the provider and is preserved verbatim, line endings are kept, and a note edited while the fusion ran is not overwritten.

Knowledge fusion creates or edits knowledge notes; it is not a lossless transcript backup or an importer for `~/.claude/projects`. Keep original conversation archives when using it to summarize history. The separate **立即同步 AI Workspace 对话** command synchronizes this plugin's own conversations with `AI Workspace/Conversations/` without calling a model.

## Development

```powershell
npm ci
npm test
npm run lint
npm run release:check
```

`main.js` is the self-contained runtime loaded by Obsidian. The smaller domain modules remain independently testable and must not be reintroduced as runtime-relative CommonJS dependencies without adding a bundling step.

For local quote UI checks, run `node test/quote-ui-preview.js` and open its loopback URL. This fixture loads the real view and stylesheet with a minimal Obsidian host; it never invokes a provider or reads Vault data. Browser artifacts belong in the ignored `output/playwright/` directory.

See [RELEASING.md](RELEASING.md) for the public-release gates and version workflow. Security reports should follow [SECURITY.md](SECURITY.md).

## Repository layout

```text
main.js                         Obsidian runtime entry
styles.css                      Plugin UI styles
manifest.json                   Obsidian plugin metadata
codex-app-server-client.js      JSON-RPC process and protocol domain
conversation-utils.js           Conversation, models, and branching domain
attachment-utils.js             Image attachment domain
conversation-sync-utils.js      Cross-device synchronization domain
fusion-utils.js                 Knowledge fusion domain (prompt, parsing, diff, state)
test/                           Dependency-free regression tests
```

## License

Licensed under the [MIT License](LICENSE).

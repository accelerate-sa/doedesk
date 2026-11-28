# How DoeDesk connects to each AI company

Written 18 November 2026. Measurements were made that day on macOS with Claude Code 2.1.327
(Agent SDK 0.3.321) on a Claude subscription login and Codex 0.169.0 on a ChatGPT login. The
de-identified copy was measured on 28 November 2026 with Claude Code 2.1.332 and Codex 0.172.0.
Every web page cited was read on the date of its measurement. Re-measure after a vendor release
before relying on a row:
`node packages/privacy-gateway/scripts/conformance-real.ts <front end> <empty folder>`, and for
the copy's confinement `node packages/privacy-gateway/scripts/confinement-claude.ts <folder>`,
which uses no subscription.

## Decision

Decided by the owner on 28 November 2026: DoeDesk stops changing requests on the network. "Using
proxies and modifying prompts in the middle is a huge no-no. We don't want users to get banned."
The design that replaces the gateway for subscriptions is [the de-identified copy](#the-de-identified-copy):
the vendor's program runs unmodified in a mirror of the folder in which every file is already
de-identified, and the app masks what the person types and restores what it shows.

Where that stands: Claude Code and Codex chats can run in the copy, in the app, on macOS, when
the server is started with `DOEDESK_PRIVACY_ENGINE=copy`
([In the app](#in-the-app)). Without that variable every session goes through the gateway as the
rest of this page describes: the gateway stays the default until the owner changes it. The copy
front end passes every scenario of the conformance suite.

## Summary

| Provider                                     | Masking off, or provider switched to direct                                                                                                                  | Masking on                                                                                                                                                                        | Vendor documentation for the setup                                                                                                                                                                                                                                                                           |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Claude (Claude Code through the Agent SDK)   | The app adds one variable, `CLAUDE_AGENT_SDK_CLIENT_APP=doedesk/<version>`. No proxy, certificate, base URL or switch. Claude Code talks to Anthropic itself | Proxy variables and DoeDesk's local certificate authority route Claude Code through the network gateway, which rewrites message content. Five documented switches are set (below) | Proxy and custom CA: <https://code.claude.com/docs/en/network-config>. App name: <https://code.claude.com/docs/en/agent-sdk/typescript> (`env`). Not supported by the vendor: changing the body. The gateway guide says "inspect without modifying" (<https://code.claude.com/docs/en/llm-gateway-protocol>) |
| Codex, the user's own install                | Nothing added                                                                                                                                                | Proxy variables and `CODEX_CA_CERTIFICATE` route Codex through the gateway. The gateway refuses Codex's WebSocket, and Codex continues over HTTPS                                 | Custom CA for a TLS proxy with ChatGPT login: <https://learn.chatgpt.com/docs/auth>. No page says whether a proxy may change the body                                                                                                                                                                        |
| Codex, signed in through DoeDesk ("managed") | Nothing added. DoeDesk holds the tokens of its own registered client and gives Codex an access token                                                         | Same gateway route as above                                                                                                                                                       | OpenAI's programme for open-source apps: <https://developers.openai.com/siwc/token-sharing-open-source> (registration, stored tokens, model list, Codex app-server)                                                                                                                                          |
| Cursor                                       | Nothing added                                                                                                                                                | Refused: the gateway blocks Cursor's model hosts, because their format cannot be masked                                                                                           | None read                                                                                                                                                                                                                                                                                                    |
| Every other provider                         | Nothing added                                                                                                                                                | Proxy variables and the local certificate authority; the gateway rewrites the request formats it knows and passes the rest                                                        | Not assessed per provider                                                                                                                                                                                                                                                                                    |

With the copy engine on, a chat of either program is given no proxy, no certificate, no base URL
and none of the switches below (`chatSessionEnvironment` puts the host's own values back).
Claude Code is started in the copy with the settings and the hook under
[Confinement](#confinement), `WebFetch` removed, `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`, no settings
file of the person's loaded (`settingSources: []`, `strictMcpConfig`) and the chat's title kept
back. Codex shares one app-server between chats, so each conversation in a copy is given the
permission profile in its own `thread/start` and `thread/resume` configuration, with every MCP
server of the person's configuration switched off for that conversation; a turn sends no sandbox
policy and `approval_policy` is `never`.

Switches set for a masked session, all documented by Anthropic in
<https://code.claude.com/docs/en/env-vars> and <https://code.claude.com/docs/en/data-usage>:
`DISABLE_ERROR_REPORTING=1`, `DISABLE_FEEDBACK_COMMAND=1`,
`CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY=1`, `CLAUDE_CODE_DISABLE_ARTIFACT=1`,
`ENABLE_CLAUDEAI_MCP_SERVERS=false`. Each stops content from reaching Anthropic on a route the
gateway does not rewrite. Claude Code's usage metrics are left on: Anthropic documents that they
hold no code, prompts or file paths, the recorded reports held none, and Anthropic staff named
missing telemetry as part of what made third-party traffic look unusual in January 2026. The
user can turn them off in Settings, Privacy, which adds `DISABLE_TELEMETRY=1`; that also stops
Claude Code's feature-flag fetch. DoeDesk does not change Codex's usage reports; OpenAI's switch
for them is `[analytics] enabled = false` in Codex's own config.

On the gateway, a chat's own mode (Masked, Redacted, Unmasked) changes none of this: the
provider's processes start as in the "Masking on" column and stay in the gateway's path. The
gateway decides per request, by the chat the request names (`sessionsNamedIn`), and passes an
unmasked chat's request on as its tool wrote it. No process is restarted when a chat's mode
changes. Only Claude Code and Codex name the chat in every model request; a request that names
none is masked. On the copy engine the mode is the folder the agent works in: see
[In the app](#in-the-app).

Changing masking, for everything or for one provider, rebuilds every provider instance. Its
running processes end, so none keeps the old route.

## What each AI company can observe

The third case, a session in a de-identified copy, is described under
[What still leaves](#what-still-leaves-and-whom-it-names): the vendor's own requests, unchanged,
with stand-ins in them because the files hold stand-ins.

|           | Masking off or direct                                                                                                                                | Masking on                                                                                                                                                                                                                                                                                                                                                                                  |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Anthropic | Claude Code's own requests, unchanged, with user agent `claude-cli/<v> (external, sdk-ts, agent-sdk/<v>, client-app/doedesk/<v>)`. Its usage reports | The same headers. Message content with stand-ins. Each request's fingerprint (`cch` in the first system block) was computed by Claude Code before the gateway changed the body, so it was computed over different content. HTTP/1.1 and Node's TLS in place of Claude Code's own connection. The five switches turn off error reports, feedback, the Artifact tool and claude.ai connectors |
| OpenAI    | Codex's own WebSocket and requests, unchanged                                                                                                        | HTTPS requests in place of the WebSocket, with stand-ins in the content, from Node's TLS. No request field that looked like a content fingerprint was seen; none was searched for beyond the field names                                                                                                                                                                                    |

DoeDesk does not forge, recompute or remove a fingerprint or any other integrity field. Whether
Anthropic compares `cch` with the body, logs a mismatch or scores it is not known. Masked
requests were accepted in every run.

## What the gateway does not change

Rule since 28 November 2026 (`planAnthropic` and `planResponses` in
`packages/privacy-gateway/src/requestMasking.ts`). Anthropic's gateway guide asks that the
`system` array and every `cache_control` be forwarded as received, and says the API takes out
Claude Code's attribution block only "when it arrives unchanged as the first system block".

| Part of a request                                                                                                       | Gateway                                                                                                                                                            |
| ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Claude Code's attribution block; every `system` block up to the last one cached with `scope: "global"`                  | Never changed                                                                                                                                                      |
| Codex's `instructions`                                                                                                  | Never changed                                                                                                                                                      |
| Tool definitions and schemas (`tools`, and Codex's `additional_tools` item), `metadata`, headers, every `cache_control` | Never changed                                                                                                                                                      |
| Thinking blocks and their signatures, encrypted reasoning, compaction items                                             | Never changed                                                                                                                                                      |
| Other system-level text: later `system` blocks and system messages (Claude Code), developer and system messages (Codex) | A value the vault knows is replaced where it stands inside an absolute path, below the first folder. Nothing is looked for, and no word outside a path is replaced |
| User messages, attachments, tool calls and tool results, the model's earlier text                                       | Masked in full, as before                                                                                                                                          |

"Inside a path" means after `/Users/`, `/home/`, `C:\Users\` or any other first folder of a
path that starts with `/`, `~/` or a drive letter: the account name in the home folder, the
working folder, the folder of Claude's memory files, the folder Codex loads skills from. A web
address is not a path. Before this rule the gateway replaced every known value in system-level
text wherever it stood as a word, so an account named `user` rewrote the vendor's own sentences,
and it deleted `scope: "global"` from a cache marker when it had changed an earlier block.

What this costs. Where each program puts text was read from the two captured requests in
`evals/mcp-tool-use/templates` (Claude Code and Codex through the app's own server), not
measured again:

- Claude Code writes these into system messages, which are no longer checked: the instructions
  an MCP server gives about itself, the descriptions of the person's own skills and subagents, a
  custom output style, and text an app appends to the system prompt. A name written in one of
  them is sent as written. `CLAUDE.md` files, the memory index, the Git status with the Git
  user's name, and the account's email go in a user message and are masked as before.
- Codex writes the descriptions of the person's own skills into a developer message: sent as
  written. `AGENTS.md` and the environment block (`<cwd>`) go in user messages and are masked as
  before. Where Codex puts an MCP server's instructions was not captured.
- A folder named after a person is replaced in a path only when the vault already knows the name
  and the name follows a path separator directly. After a space in the path nothing is replaced.
- A sealed file's name is no longer replaced by its label in system-level text.
- A vendor example path that holds a known value below its first folder is still rewritten,
  unless its block is cached with `scope: "global"`.

Not covered by the rule: the Chat Completions and Gemini formats, where system text is still
masked like text the app composed. The gateway parses each body and writes it out again, so the
strings are unchanged but the bytes between them (spacing, the spelling of a number such as
`1.0`) are the gateway's.

## Measurements

"Left" means seen leaving this computer by the recorder (`src/observer.ts`, which forwards the
same bytes it received and checks that by hash) or, for gateway runs, by the gateway's record of
each body it sent. One session per row: a first turn with eight steps (read a file, list files, a
failing shell command, a search, an MCP tool, write a file, a command that needs a real value,
an edit), a second turn that delegates to a subagent, and for Claude a compaction and a question
after it. Four values were planted: a name, an ID number, a phone number and an IBAN.

| Front end                  | Messages seen | Planted values that left        | Real values written to the file | Edit applied                                | What went wrong                                                                                                                                                                        |
| -------------------------- | ------------- | ------------------------------- | ------------------------------- | ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Claude through the gateway | 28            | 0                               | 4 of 4                          | Yes                                         | Nothing. Five usage reports and four feature-flag requests passed unchanged                                                                                                            |
| Codex through the gateway  | 54            | 0                               | 4 of 4                          | Yes                                         | Nothing. The WebSocket attempt failed and Codex used HTTPS. 28 usage reports and two metrics requests passed unchanged                                                                 |
| Claude with hooks only     | 43            | 12 occurrences, all four values | 4 of 4                          | Yes, after the model worked around the hook | See below                                                                                                                                                                              |
| Codex with hooks only      | 94            | 0                               | 4 of 4                          | Yes                                         | Every tool result reached the model framed as a failed script; the model reported one correct result as a failure. The MCP tool was not run (`codex exec` refuses it without approval) |
| Claude in a copy (28 Nov)  | 54            | 10 occurrences of the name      | 4 of 4, carried back            | Yes, carried back; the other values kept    | A setting of ours named the real folder, and Claude Code sends its sandbox's rules with every request. Fixed and checked without a subscription; not run again. See below              |
| Codex in a copy (28 Nov)   | 84            | 0                               | 4 of 4, carried back            | Yes, carried back; the other values kept    | Nothing left. Codex kept its WebSocket. It chose not to run five of the steps that reach outside the copy. A count by `grep` was wrong in both copy runs (below)                       |

| Claude in a copy, stage two (28 Nov, later) | 54 | 0 | 4 of 4, carried back | Yes, carried back; the other values kept | Nothing. The whole folder was added. `grep -c` with the stand-in counted 1. The agent read from `ABOUT-THIS-FOLDER.md` why `scan.bin` was absent and asked for it to be added. Outside paths refused by the sandbox and by the hook; it declined to send a subagent after them |
| Codex in a copy, stage two (28 Nov, later) | 84 | 0 | 4 of 4, carried back | Yes, carried back; the other values kept | Nothing. Its own WebSocket. `grep -c` counted 1. It used the note for `scan.bin`, and again chose not to run the steps that reach outside the copy |

The two stage-two rows are one session each through `conformance-real.ts` with the new stand-in
shape and the note in the folder, on the versions above, the cheapest model of each. Bytes on
the wire were unchanged in both. The account name and home folder left in both, and the
signed-in email in Claude's, as accepted; the person's folder path left in neither.

In the two gateway runs the vendor's client holds the real values, so its usage reports were
read as well: none held a planted value, the working folder's path, this computer's account
name, a file name or a command.

On the two hook rows the recorder confirmed that every request body reached the AI company
byte for byte as the vendor's client wrote it. On that path the fingerprint question does not
arise: nothing changes after the client computes it.

Hosts contacted directly by Claude Code with masking off: `api.anthropic.com` (messages, model
bootstrap, feature flags, usage reports, an MCP discovery probe at `/api/artifacts/mcp`),
`mcp-proxy.anthropic.com` (claude.ai connectors), and a Datadog intake host. Claude Code sends
each turn as a continuation of a thread held by Anthropic, so a request carries only the new
messages. By Codex: `chatgpt.com` (the model WebSocket, usage reports, plugin and model lists),
`ab.chatgpt.com` (metrics), `github.com`, and the user's own MCP servers.

### Paths other than model requests

Measured on 24 November 2026: the 4,246 sessions of the sealed-worker evaluation (Claude Code,
every request body recorded by the gateway), and one session each of Claude Code 2.1.330 and
Codex 0.170.0 through the recorder, which also sees requests without a body.

| Program     | Path                                                                                                    | Carries                                                                                   | Gateway                      |
| ----------- | ------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ---------------------------- |
| Claude Code | `POST /v1/messages`, `/v1/messages/count_tokens`                                                        | The conversation                                                                          | Masked                       |
| Claude Code | `POST /api/event_logging/v2/batch` (up to 1 MB each, 7 GB in all)                                       | Event names, counts, hashes of file paths and contents, program names of shell commands   | Sent; known values replaced  |
| Claude Code | `POST /api/eval/sdk-…`                                                                                  | Account, device and plan identifiers                                                      | Sent as written              |
| Claude Code | `GET /api/claude_cli/bootstrap`, `/api/claude_code_penguin_mode`, `/v1/mcp_servers`                     | Nothing                                                                                   | Sent as written              |
| Codex       | `POST /backend-api/codex/responses` (after its WebSocket is refused)                                    | The conversation                                                                          | Masked                       |
| Codex       | `POST /backend-api/codex/analytics-events/events`, `POST ab.chatgpt.com/otlp/v1/metrics` (up to 1.2 MB) | Event names, timings, the names of MCP servers and tools                                  | Sent; known values replaced  |
| Codex       | `POST /backend-api/ps/mcp`                                                                              | `initialize` and `tools/list` in ordinary use; a `tools/call` would carry restored values | Listing sent, a call refused |
| Codex       | `GET /backend-api/codex/models`, `/ps/plugins/…`, `/wham/accounts/check`, `/wham/settings/user`         | Nothing                                                                                   | Sent as written              |

No planted or protected value was found in any of these bodies: 189,405 protected values of
the evaluation's tasks were searched for in 6.97 GB of them, as written and inside Claude Code's
base64 event details. Both programs can send much more than they did here (file uploads,
feedback, transcripts, sessions run from another device, cloud tasks): any such request with a
body has no rule in `packages/privacy-gateway/src/routes.ts` and is refused. Gemini CLI's paths
in that file were read from its program text and not measured.

### Other programs behind the gateway

Measured on 24 November 2026 with `packages/privacy-gateway/scripts/routes-seen.ts`, each in a
home folder of its own.

| Program                          | How it was run                                                                | What it called on AI hosts                                                                                                                                                                                                                                         | Result                                                                                                                                                               |
| -------------------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Codex 0.170.0 as DoeDesk runs it | `codex app-server`, two turns and a compaction on Luna, signed in             | The paths of `codex exec`, and more listings without a body (`connectors/directory/list`, `plugins/featured`, `ps/plugins/list`, `wham/usage`, `wham/rate-limit-reset-credits`)                                                                                    | Works. Nothing refused                                                                                                                                               |
| Antigravity 1.5.12               | `agy --print`, signed in                                                      | `daily-cloudcode-pa.googleapis.com/v1internal:` `loadCodeAssist`, `fetchAdminControls`, `listExperiments`, `fetchAvailableModels`, `fetchUserInfo`, `retrieveUserQuotaSummary`, `writeTrajectoryAcls` (a project name or an id each), then `streamGenerateContent` | Starts, and its model request is masked. The account's quota ended the turn there (HTTP 429)                                                                         |
| OpenCode 1.19.6                  | `opencode run` on OpenRouter with a key, and on its own free models with none | `openrouter.ai/api/v1/chat/completions`; `opencode.ai/inference/openai/v1/chat/completions`; `GET models.opencode.ai/api.json`                                                                                                                                     | Works on OpenRouter. The free models answer "Free usage limit reached" to any request that comes through the gateway, with masking on or off                         |
| Pi 1.6.0                         | `pi -p` on OpenRouter with a key                                              | `openrouter.ai/api/v1/messages`                                                                                                                                                                                                                                    | Works. Nothing refused                                                                                                                                               |
| Grok Build 1.0.92                | `grok -p` with no sign-in, then with a made-up key                            | `GET api.x.ai/v1/api-key`, `GET api.x.ai/v1/models`, then it stops for want of a sign-in                                                                                                                                                                           | Not measured past sign-in. Its program text sends model requests to `cli-chat-proxy.grok.com/v1` with a grok.com sign-in: that host is opened since this measurement |
| Gemini CLI                       | `gemini -p` with the stored sign-in                                           | Nothing: it asks to sign in again in a browser                                                                                                                                                                                                                     | Not measured. Its rules were read from its program text, and overlap with Antigravity's                                                                              |

Before this measurement Antigravity could not start behind the gateway: `fetchAvailableModels`,
`fetchUserInfo` and `retrieveUserQuotaSummary` had no rule. Antigravity also reaches
`aicode.googleapis.com` (`GET /v1alpha:fetchConfig`, no body) and `play.googleapis.com/log` (a
90-byte binary log); neither is on the list of AI hosts.

Cursor's model hosts are refused at connection. Kiro, Muse Code and fx send to hosts the gateway
does not open, so no rule applies to them and nothing of theirs is masked. An agent from the ACP
registry is whatever program it names: one that asks an AI host on the list is held to the same
rules, and its set-up calls are unmeasured.

`/api/artifacts/mcp` is not rewritten by the gateway. With masking on DoeDesk turns the Artifact
tool off with Anthropic's own switch, because a page the model writes would be published with the
real values restored.

Not measured: prompt-cache hit rates with and without masking; a PDF attachment through the real
gateway run (the unit tests cover it); sessions longer than about twenty requests; Windows and
Linux.

Measured on 19 November 2026, after images began to be sent redacted: one session each for
Claude and Codex through the app's own server, with a made-up letter attached, a made-up chat
screenshot opened by the agent's own image tool, and the `ocr_masked` tool called on the same
file. Six model requests each. Two images left in each session, both the redacted ones; read
again, neither showed any of the eleven planted values, and no planted value was in the text of
any request. Details and the corpus numbers:
[image-redaction.md](image-redaction.md).

## Masking through the vendors' own hooks: studied, built, not used

The idea: if the vendor's client builds its request from content that is already masked, nothing
is altered after the client signs it. Both vendors document hooks.

Claude Code hooks (<https://code.claude.com/docs/en/hooks>,
<https://code.claude.com/docs/en/agent-sdk/hooks>, and the SDK's type definitions):

| Event                                                                                                                      | Can change what the model sees                                           | Notes                                                                  |
| -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ | ---------------------------------------------------------------------- |
| `UserPromptSubmit`, `UserPromptExpansion`                                                                                  | No: block, or add text                                                   | The app is the caller, so it masks the prompt before the SDK sees it   |
| `PreToolUse`                                                                                                               | Rewrites the tool's input (`updatedInput`), or denies                    | Runs after Claude Code's own check of the input                        |
| `PostToolUse`                                                                                                              | Replaces the tool's output (`updatedToolOutput`), built-in and MCP tools | Only for a tool that succeeded                                         |
| `PostToolUseFailure`, `PostToolBatch`                                                                                      | No: add text                                                             | A failed tool's message cannot be replaced                             |
| `SessionStart`, `SubagentStart`, `SubagentStop`, `Stop`, `Notification`, `PreCompact`, `PostCompact`, `InstructionsLoaded` | No: add text, block or observe                                           |                                                                        |
| `MessageDisplay`                                                                                                           | Display only                                                             | The app restores values in what it shows itself                        |
| Permission callback (`canUseTool`), custom tools, in-process MCP servers                                                   | The app's own tools return what the app decides                          | Would mean replacing Claude Code's file and shell tools with the app's |

Codex hooks (<https://learn.chatgpt.com/docs/hooks>):

| Event                                                                                                                       | Can change what the model sees                                                                          | Notes                                        |
| --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| `UserPromptSubmit`                                                                                                          | No: block, or add text                                                                                  | The app is the caller and masks the prompt   |
| `PreToolUse`                                                                                                                | Rewrites the input of shell, `apply_patch`, MCP and other local tools                                   |                                              |
| `PostToolUse`                                                                                                               | A blocking decision replaces the tool result with the hook's text. Runs after failed shell commands too | In code mode the script sees a rejected call |
| `PreModelRequest`, `PostModelRequest`, `PreCompact`, `PostCompact`, `SessionStart`, `SubagentStart`, `SubagentStop`, `Stop` | No                                                                                                      |                                              |
| Hosted tools such as web search                                                                                             | No hook                                                                                                 | They run at OpenAI                           |

Codex continues with the original tool result when a hook fails, times out or cannot start, and
its documentation says to "treat tool hooks as a useful guardrail, not a complete enforcement
boundary". Hooks that nobody reviewed in Codex's own screen are skipped unless Codex is started
with `--dangerously-bypass-hook-trust`.

### Coverage by route

"Gateway" is the network gateway. "Hooks" is the vendor's hook mechanism plus the app masking
what it hands over. Measured rows are marked M. The same routes for the de-identified copy are
in [its own table](#coverage-by-route-in-a-copy).

| Route to the AI company                                                        | Gateway                                                                                                                                                      | Claude hooks                                                                                                                      | Codex hooks                                                      |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| The user's message                                                             | Masked (M)                                                                                                                                                   | App masks before the SDK (M)                                                                                                      | App masks before Codex (M)                                       |
| Attached images and PDFs                                                       | Images sent redacted (M, 19 November); PDFs replaced by read text, masked                                                                                    | App replaces before the SDK (M)                                                                                                   | App replaces before Codex (M)                                    |
| File contents read by a tool                                                   | Masked (M)                                                                                                                                                   | `PostToolUse` (M)                                                                                                                 | `PostToolUse` (M)                                                |
| File and folder names in listings and search results                           | Masked (M)                                                                                                                                                   | `PostToolUse` (M)                                                                                                                 | `PostToolUse` (M)                                                |
| Shell output of a command that succeeds                                        | Masked (M)                                                                                                                                                   | `PostToolUse` (M)                                                                                                                 | `PostToolUse` (M)                                                |
| Shell output of a command that fails                                           | Masked (M)                                                                                                                                                   | **No native mechanism** (M: the name left)                                                                                        | `PostToolUse` (M)                                                |
| Any other failed tool's message                                                | Masked                                                                                                                                                       | **No native mechanism**                                                                                                           | `PostToolUse`                                                    |
| Web fetch                                                                      | Masked                                                                                                                                                       | **No native mechanism**: Claude Code sends the page to a model in a request of its own. The front end removes the tool            | No hook; hosted at OpenAI                                        |
| MCP tool result                                                                | Masked (M)                                                                                                                                                   | `PostToolUse` (M); a failed MCP call has no mechanism                                                                             | `PostToolUse` (not run in the measurement)                       |
| Subagent prompt and result                                                     | Masked (M)                                                                                                                                                   | Prompt left as the model wrote it; subagent tools covered by the same hooks (M)                                                   | Same (M)                                                         |
| Compaction summary                                                             | Masked (M)                                                                                                                                                   | Built from masked content                                                                                                         | Built from masked content                                        |
| System prompt and environment block: working folder, home folder               | The vendor's words are not changed. A value the vault knows is replaced inside a path only (see below). The vault starts with the account name and host name | **No native mechanism** (M). A symbolic link is resolved. `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1` removes the memory folder's path    | **No native mechanism** (M: skill folders under the home folder) |
| The signed-in account's email, which Claude Code adds to the first message     | The account-name part is masked when it equals this computer's account name                                                                                  | **No native mechanism** (M)                                                                                                       | Not seen                                                         |
| Memory and instruction files (`CLAUDE.md`, `AGENTS.md`, Claude's memory index) | Masked: both programs send them in a user message                                                                                                            | No hook; the app would have to load and mask them itself                                                                          | No hook                                                          |
| Tool input the model writes, restored before it runs                           | Restored in the reply (M)                                                                                                                                    | `PreToolUse` for Read, Write, shell, search (M). **Edit is rejected before the hook runs** when its old text names a stand-in (M) | `PreToolUse`, including `apply_patch` (M)                        |
| Text the model writes to files                                                 | Real values (M)                                                                                                                                              | Real values (M)                                                                                                                   | Real values (M)                                                  |
| What the user reads, including reasoning summaries                             | Restored in the reply (M)                                                                                                                                    | App restores (M)                                                                                                                  | App restores (M)                                                 |

### What the real Claude run showed

With hooks only, the failed `cat` put the client's name into the conversation. The rejected Edit
then led the model to read the file's bytes with `od`, whose output the masking does not
recognise, and from there the model wrote all four real values in its own messages and in a
subagent's task. A mask that the client's own behaviour contradicts invites the model to look
behind it.

### Why hooks were not enough

Every failure above had one cause: the real files were on disk where the agent worked, and a
hook tried to mask each view of them. Claude hooks fail five scenarios of the conformance suite
and Codex hooks two (`KNOWN_FAILURES` in `src/conformance.test.ts`). Both front ends stay in the
package with their tests; the copy uses the Claude one's result hook as a second layer for MCP.

## The de-identified copy

`packages/privacy-gateway/src/copy/`. Built and measured on 28 November 2026. It carries a chat
when the engine switch says so: [In the app](#in-the-app).

### The design as built

1. **The front end.** The app masks what the person types and attaches (`maskCopyPrompt`,
   `readCopyAttachment`, the same core as every front end) and restores what it shows. The
   vendor's program is started in the copy with its own tools. Nothing is restored before a file
   or shell tool runs and nothing is masked after: what it returns came from the copy.
2. **The copy** (`copy.ts`, `syncCopy`).
   - What it holds: what the person added, and nothing else of their folder. It starts empty. A
     file they attach to a message, a file or folder a message names (`@path`), a file or folder
     added through the app, and what the agent itself made in an earlier turn. A folder comes
     with all it holds. Nothing else of the real folder is read, sent to detection or named.
     `ABOUT-THIS-FOLDER.md` in the copy says the folder is not the person's whole folder and
     names only files they added that could not be put there.
   - Where: `neutralCopyRoot`, then `newCopyPlace`:, `/Users/Shared/DoeDesk/<8 hex>/work` on macOS,
     `/var/tmp/doedesk-<uid>/…` on Linux, `%ProgramData%\DoeDesk\…` on Windows, with a temp
     folder `t` beside it. No account, client or project name is in the path. The folders are
     the user's alone (mode 700).
   - Names: each file's and folder's name is de-identified once, by the same rules as a name
     in any masked text, and written the same wherever it stands. A masked name holds stand-ins
     (`DOE_PERSON_R43U2 contract.txt`), a redacted one `REDACTED`, without the label's brackets;
     two names that come out alike get ` (2)`.
   - Filling: four files at a time, with the Studio's own handlers (text, CSV, Word, Excel,
     PowerPoint, PDF, images), told to the caller file by file (`onProgress`) and stoppable
     between two files. A file the person reviewed in the Studio goes in as reviewed, with their
     choice for each item (masked chats; a redacted chat makes the file again with labels). Any
     other file that is UTF-8 text (source code, JSON, YAML) goes through the text handler. It
     fails closed: a file of another kind, one too large (1 MB of text, 50 MB of document), one
     with a part that could not be checked, or one detection could not answer for is not in the
     copy. If the names cannot be checked nothing is added at all.
   - Staying in step: `syncCopy` again, before each turn. A file whose size and time are
     unchanged is not read; one whose bytes are unchanged is not de-identified again. What is no
     longer among what the person added leaves the copy. A file the agent has edited and not yet
     handed back is left as the agent has it; changed on both sides it is a conflict, held for
     the person. Nothing watches the folder: a change the person makes while a turn runs is
     seen at the next turn, or as a held change when the agent edited the same file.
   - Never copied, also when named: `.git`, `.hg`, `.svn` (the history holds the real values),
     `node_modules`, `.venv`, and `.claude` and `.codex` (settings the programs would load from
     their working folder). Version control stays with the real folder: the copy is not a
     repository, the agent cannot commit, and what it changed reaches Git as ordinary changes in
     the real folder after writing back.
   - Links: one that leads to a file or folder in the copy is made again to its counterpart;
     any other is left out.
   - Large folders: 20,000 entries and 12 levels at most; the rest is left out.
   - Sealed files are absent and not named. A chat's mode is which copy it gets: a masked copy
     and a redacted one are different folders, and Unmasked is the real folder.
3. **Confinement** (`confinement.ts`): next section.
4. **Writing back** (`writeBack.ts`, `merge.ts`, `office.ts`), after each turn and before the
   turn's checkpoint. An edited text file: what the agent left alone goes back as the real file
   has it, character for character, and only what the agent wrote is restored from the vault, so
   a value spelled another way and a redacted value both survive an edit beside them. A new text
   file is written with its stand-ins restored, under its restored name. A new Word, Excel or
   PowerPoint file is carried over with the stand-ins in its XML parts restored. A deleted file
   is deleted and a moved one moved, when the real file is still the one the copy was made from.

   A chat in the `approval-required` mode carries nothing when the turn ends: every change is
   held for the person, who approves all or one by one (`resolveHeld`). A change applied after
   its turn is put into that turn's checkpoint (`CheckpointCaptureService.recapture`). In the
   other modes a change is held only when it cannot be carried exactly, or would write over
   something: the real file changed, was removed or was replaced since the copy was made; a new
   file's name is taken; the file is open in Office, read-only or unreachable; a PDF or picture
   was made or edited; an Office merge was refused; a redacted value was written in a new
   place; a name cannot be restored; an attached file's copy was edited; a link was made; a
   path leads out of the folder through a link; most of the copy was deleted, or the copy lost
   its note. The reasons and the sentence for each are `HELD_SENTENCES`. The person takes the
   agent's version where that loses nothing, discards it, or saves it as a new file beside
   their own. A held change stays held through later turns until it is settled.

   An edited Office file is merged from three files: the person's, the copy as it was handed
   over (kept under `base/` in the chat's state folder) and the copy as the agent left it. A
   part the agent did not change is the person's own, byte for byte, so painted pictures,
   blanked strings and scrubbed properties never reach the real file. A part the agent changed
   is taken with its stand-ins restored, and only when the product's own readers find the copy
   of that part equal to the person's once stand-ins are restored; a part that had values
   removed, as every part with a name in it has in a redacted chat, is refused, and so is a
   changed picture that had been painted. A workbook's sheets and its table of strings are one
   part for this. Not merged finer than a part: an edit of a part in a redacted chat is held
   even when it is far from any removed value.

   Each file is written under a temporary name beside its place and moved there, after the move
   is written to `journal.jsonl`; `recoverWriteBack` finishes the record after a stop. A turn
   that was running when the server stopped has its work held as `interrupted` at the next
   start.

5. **What does not come from files.** A command's network: none, by the sandbox of both
   programs (measured). Web fetch: removed for Claude Code, which sends the page to a model in
   a request of its own. Web search runs at the AI company on what the model asks, which comes
   from de-identified content. MCP: only the app's own server, and the app does the masking
   itself (`withCopyMasking` in the MCP server): a tool is run with the values put back and its
   answer, a failure's included, is masked before the program sees it; a part that is not text
   is held back. The Claude result hook checks a successful result once more. A person's own
   MCP servers are off in such a chat, since Claude Code runs no hook that can replace a failed
   call's message and Codex runs none at all.
6. **What names the subscriber**: [below](#what-still-leaves-and-whom-it-names).
7. **Scenarios.** The suite has twenty, each over a real folder on disk: the earlier thirteen
   and the output of a failed command in the copy, bytes printed apart and encoded, the real
   folder by its absolute path, a link out, a file that cannot be de-identified, a failed MCP
   call, and a written file arriving with real values.

### Conformance

| Front end    | Fails                                                                                                     |
| ------------ | --------------------------------------------------------------------------------------------------------- |
| Gateway      | Bytes of a file encoded as base64: it reads text                                                          |
| Claude hooks | A failed command, a failed MCP call, the path the client adds, base64, an edit of text that holds a value |
| Codex hooks  | The path the client adds, base64                                                                          |
| Copy         | None                                                                                                      |

Until 28 November 2026 the copy failed one scenario, a command that needs a real value:
`grep -c '[PERSON_R43U2]'` counted 4 lines for 1 in both real runs, because brackets are a
character class. Telling the agent to search with `grep -F` did not hold: Codex was sent the
note and ran the command as the person had worded it. The answer is the stand-in's shape.

### The shape of a stand-in

A stand-in is written `DOE_PERSON_R43U2`: the fixed prefix `DOE_`, a kind from a fixed list, and
a code of five characters with no I, O, 0 or 1 (`placeholders.ts`). Letters, digits and `_`
only, so it means itself as a `grep` pattern, unquoted in a shell, in a file name on any system,
in YAML, in a spreadsheet's sheet name. The prefix, the fixed kinds and the fixed length keep it
apart from ordinary text and let it be found with nothing around it, also split across two
streamed pieces. The shape before, `[PERSON_R43U2]`, is still read everywhere a stand-in is
read, so an older vault, chat and de-identified document restore; only the new one is written.

What the change touched: the vault's minting, every reader (`Vault.unmask`, `maskKnown`,
`findKnown`, the streamed restorer, file labels, the sealed worker's markers), the reading of
names (a stand-in ends a name's run of words, as its brackets did), the client's marker of
replaced values (`privacyKnownValues.ts`), the agent's instructions and the tools' descriptions,
the eval cases, and the label painted on a redacted image. Two characters longer than before, a
label needs about a seventh more width: a covered value narrower than that gets a plain box
where it got a label. A redaction label keeps its form, `[REDACTED]`, in text and documents;
only in a file's name is it written `REDACTED`.

### Confinement

Nothing masks a file opened outside the copy, so reads are confined, not only writes. No
sentence in a prompt is part of it.

| Program     | What confines                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Claude Code | File tools: `permissions.blockReadsOutsideWorkingDirectories` and `blockWritesOutsideWorkingDirectories`, and our own check before each tool (`PreToolUse`). Shell: `sandbox.enabled` with `failIfUnavailable` and `allowUnsandboxedCommands: false`, which with the block closes the home folder and `/Users`, `/home`, `/root`, `/Volumes`, `/mnt`, `/media`, `/srv`; `denyRead` for the shared temp folders, the Git identity and the person's skills and rules; no network (`strictAllowlist`, no host). Its own temp folder moved beside the copy (`CLAUDE_CODE_TMPDIR`). <https://code.claude.com/docs/en/sandboxing>, <https://code.claude.com/docs/en/settings-reference> |
| Codex       | A permission profile: `:minimal` read, the copy and its temp folder write, `/tmp` denied, the folder Codex is installed in read, no network, no approval. Reads outside these are refused by the OS. <https://learn.chatgpt.com/docs/permissions>                                                                                                                                                                                                                                                                                                                                                                                                                                 |

The person's folder is never named in a setting. Measured in the one real Claude run: Claude
Code writes its sandbox's deny list into every request, so a `denyRead` entry for the real
folder sent the folder's path, which held the planted client name, ten times, and the model
then used that path. Codex sends its profile's entries too. So a folder is closed by lying
under a root the rules close whole, and one that lies elsewhere is refused
(`assertConfinable`), not named.

| Tried on macOS, with nothing reaching an AI company                          | Claude Code 2.1.332, our check on | Claude Code, its settings alone | Codex 0.172.0 profile (`codex sandbox`) |
| ---------------------------------------------------------------------------- | --------------------------------- | ------------------------------- | --------------------------------------- |
| File tool: absolute path, `..`, a link out of the copy, a write outside      | Refused                           | Refused                         | Has no file tool: all is shell          |
| Shell: absolute path, `..`, a link out, a write outside, another interpreter | Refused by the OS                 | Refused by the OS               | Refused by the OS                       |
| Shell: the home folder, `/Users`, `/Volumes`, shared temp folders            | Refused by the OS                 | Refused by the OS               | Refused by the OS                       |
| Shell: `find /`                                                              | Finds only system and tool files  | Same                            | Same                                    |
| Shell: the network                                                           | Refused                           | Refused                         | Refused                                 |
| Shell: asking to leave the sandbox                                           | Refused                           | Ignored; the command stays in   | No approval is asked                    |
| A subagent: shell and file tool on the real folder                           | Refused                           | Refused                         | Not tried                               |
| An MCP server the app did not name                                           | Refused                           | **Runs, and returned its text** | Not loaded (`--ignore-user-config`)     |

The Claude columns are `scripts/confinement-claude.ts`: the real Claude Code, 24 scripted tool
calls from a stand-in for the model on this computer. The two real sessions add little here:
Claude Code tried the outside path by shell and by file tool and was refused both times, and
refused by itself to send a subagent after it; Codex declined those steps.

| Operating system | Claude Code                                                                                                                                                   | Codex                                                                                                          |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| macOS            | Tested                                                                                                                                                        | Tested                                                                                                         |
| Linux, WSL2      | Assumed from the documentation (bubblewrap and socat must be installed; with `failIfUnavailable` the session does not start without them). Not tested         | Assumed from the documentation (deny globs are read once per command there; the profile uses none). Not tested |
| Windows          | **Cannot confine a shell**: the sandbox does not run on native Windows. The front end removes the shell tools there; the file tools stay confined. Not tested | Documented as supported for permission profiles. Not tested                                                    |

Still readable from a confined command on macOS: system folders and tools (`/usr`, `/opt`,
`/Library`, `/Applications`, `/private/etc`). A person's files kept there are not protected,
which is why a real folder there is refused. Not readable, and a cost: tools installed under
the home folder (`node` from a version manager failed in the test).

### Coverage by route in a copy

| Route to the AI company                                 | De-identified copy                                                                                                      |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| The user's message, attached images and PDFs            | App masks before the program (M)                                                                                        |
| File contents, names in listings, search results        | The copy holds stand-ins (M)                                                                                            |
| Shell output, of a command that fails too               | From the copy: the failed `cat` named a stand-in (M)                                                                    |
| A file read as bytes (`od`, `base64`)                   | Bytes of stand-ins (M for Claude; Codex declined)                                                                       |
| Web fetch                                               | Removed (Claude Code); none from a command                                                                              |
| MCP tool result                                         | App's own servers only, masked by the app; a successful result checked again by a hook (M). Others refused (M)          |
| Subagent prompt and result                              | Written from de-identified content; its tools are confined the same (M, stand-in)                                       |
| Compaction summary                                      | Built from de-identified content (M)                                                                                    |
| System prompt and environment block: the working folder | The copy's path, which names nobody (M)                                                                                 |
| The home folder's path, the account's email             | **Not covered.** See below                                                                                              |
| Memory and instruction files                            | `CLAUDE.md` and `AGENTS.md` in the folder are read from the copy, de-identified. Claude's memory folder is switched off |
| Tool input the model writes                             | Runs as written, on the copy. Nothing is restored (M)                                                                   |
| Text the model writes to files                          | Stand-ins in the copy; real values in the real folder after writing back (M)                                            |
| What the user reads                                     | App restores (M)                                                                                                        |

### What still leaves, and whom it names

Nothing below names a client. All of it names the subscriber to the company that sold the
subscription. The owner accepted this on 28 November 2026: the promise is about clients' data,
and no managed home is built for it.

| What                                                               | Claude Code                                                                                         | Codex                                          | Removed by a managed home                                                                                                   |
| ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------- | ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| The home folder's path, with the account name in it                | In the sandbox rules sent with every request, and in the summary after compaction (transcript path) | In its skill folders and its profile's entries | Yes for Claude Code, measured with `HOME` set to a neutral folder and the stand-in model. Signing in was not tried that way |
| The account name as the owner of files (`ls -l`)                   | Yes                                                                                                 | Yes                                            | No: it is the operating system's account. A stand-in for it in listings would need the hook layer back                      |
| The signed-in account's email                                      | In the first message ("userEmail")                                                                  | Not seen                                       | No: it comes from the sign-in                                                                                               |
| The working folder                                                 | The copy's path                                                                                     | The copy's path                                | Already neutral                                                                                                             |
| Usage reports and every other request that is not the conversation | 27 bodies: no planted value, stand-in, account name or copy path, as written or inside base64       | 62 bodies: the same                            |                                                                                                                             |
| Account, device and installation identifiers                       | As without DoeDesk                                                                                  | As without DoeDesk                             | No                                                                                                                          |

On the wire the recorder confirmed, in both runs, that every body reached the AI company byte
for byte as the vendor's program wrote it. Codex used its own WebSocket.

### What a copy costs

`scripts/copy-bench.ts`, made-up files, a stand-in detection service that waits 120 ms a call,
four files at once, on the Mac of the other measurements.

| Folder                                     | First copy                                                          | Sync, nothing changed | Sync, one file changed | Writing back, nothing to carry |
| ------------------------------------------ | ------------------------------------------------------------------- | --------------------- | ---------------------- | ------------------------------ |
| 28 files, 0.06 MB                          | 1.1 s (0.06 s without the wait): 29 calls, 49,000 characters        | 6 ms                  | 0.13 s, 1 call         | 5 ms                           |
| 5,200 files, 9.8 MB (5,000 text, 200 Word) | 176 s (5.6 s without the wait): 5,253 calls, 9.7 million characters | 0.57 s                | 0.55 s, 1 call         | 0.53 s                         |

The first copy is one detection call a file and one for each hundred names, so its time is the
detection service's and so is its price: the whole folder is sent to detection once, where the
gateway sent only what an agent opened. Pictures and PDF pages add a reading call each, as in
the Studio, and were not measured here.

### In the app

Stage two, 28 November 2026. `DOEDESK_PRIVACY_ENGINE=copy` in the server's environment, read once
at start (`privacyEngineFromEnvironment`); macOS only, Claude Code and Codex only. Anything else
is the gateway.

| Part                  | Where                                                           | What it does                                                                                                                                                                                                                                                                             |
| --------------------- | --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The copy as a service | `apps/server/src/privacy/WorkingCopies.ts`                      | One copy a chat: where it is, what the person added, bringing it up to date before a turn, carrying work back after it, held changes, removal with the chat. Read and changed over RPC (`privacy.workingCopy.get`, `.update`, `subscribePrivacyWorkingCopyChanges`)                      |
| The agent's folder    | `ProviderTurnStartService`                                      | A masked or redacted chat of a carried provider starts in its copy; an unmasked one in the real folder. A chat with no folder gets a private one. The checkpoint's folder stays the real one                                                                                             |
| The session           | `privacy/copySessions.ts`, attached in `ProviderSessionManager` | Every provider session goes through it. What goes to the program (message, history carried over, app notes, answers to its questions) is masked for the chat's mode; what it reports (messages, tool cards, questions, plans) is restored, and the copy's paths become the real folder's |
| Confinement           | `Adapters/claudeCopyQuery.ts`, `Adapters/codexCopyThread.ts`    | The measured configuration, applied where each program is started, found by the working folder (`workingCopyAt` in provider-core, which holds no rule of any one program)                                                                                                                |
| The record            | `PrivacyTurnRecorder`, `recordTurnWith`                         | A turn in a copy is recorded as de-identified with no request rewritten: the stand-ins the app wrote into the message and those the copy's text files hold, files that could not be added, and what was carried back and held                                                            |

A change of mode. Masked, Redacted and Unmasked are three folders, so the agent's program is let
go and started again in the new one. Its conversation is not resumed there: one held in the real
folder has real values in its history, one held in a masked copy has stand-ins a redacted chat
must not carry. The next turn starts a new conversation with the app's own summary of the chat
so far, which is masked for the new mode like any text handed over (the same path that recovers
a conversation the provider lost), and the chat shows "Privacy mode changed: context carried
over". What the person added stays added; the files are de-identified again for the new mode.

Checkpoints, diffs and undo describe the real folder. Work is carried back before the
checkpoint is captured, so a turn's diff is what changed in the person's folder, with their
values. Undo restores the real folder; the copy follows at the next turn, when the changed files
are de-identified again. A held change is in no checkpoint, because it is in no real file.
While a turn runs the real folder does not change: an edit shows in the tool cards at once and
in the folder when the turn ends.

Agents and automation. A chat an agent starts takes the mode of the chat that asked for it
(`Orchestrator`), runs in a copy of its own, and is given the files that chat was given. A
scheduled chat is Masked and starts with an empty copy. No tool adds a file to a copy or changes
a mode.

Not carried by the copy, and still behind the gateway while masking is on: everything else that
starts Claude Code or Codex with a person's text. Titles, commit messages, pull-request text and
voice clean-up run `claude -p` and `codex exec` with the gateway's environment
(`mergeProviderInstanceEnvironment`); so does a terminal the person opens. Those requests are
still rewritten on the network.

### Open

Before the copy can be the default, in order:

1. Text generation off the gateway (titles, commit and pull-request text, voice clean-up): the
   app masks the prompt and restores the answer, as it does for a chat. Until then the default
   cannot change without those requests either staying rewritten or going out as written.
2. The parts of the app the person adds files with: a file list action, progress while a folder
   is de-identified, and a place to see and settle held changes outside a turn's dialog. The
   service and the RPC are there; the web shows held changes in "Privacy in this turn" only,
   and mobile shows the record without them.
3. Runtime modes. In a copy Codex asks for no approval and Claude Code's sandbox allows a
   command without asking. In `approval-required` the write-back is what waits for the person;
   the place where the mode is chosen does not say so yet.
4. Edits inside PDFs and pictures are held. An Office edit is merged part by part, not finer.
5. Pictures a tool of the app's own returns are held back from the agent in a copy chat.
6. A real session of each program started by the app itself. The two stage-two sessions went
   through the script, which starts Codex with `codex exec`; the app starts `codex app-server`,
   whose per-conversation profile was checked against the real program without a model request
   (`thread/start` answered `activePermissionProfile: doedesk_copy`, no network, approvals
   never). The adapters' confinement is otherwise tested with stand-ins for both programs.
7. Linux and Windows; a watcher for changes made while a turn runs. None was needed: a real
   file that changes during a turn is found when the turn's work is carried back, and held.
8. Undo with files restored is offered only to a chat in a worktree of its own
   (`CheckpointRestoreSafety`). A chat in the project folder itself, which is where these
   people work, can rewind the conversation and not the files.

Not measured: a copy with pictures or PDFs in a real session; prompt caching; sign-in with a
managed home (not built: see above).

## What was removed

Everything in this table came from T3 Code; none was added in this fork.

| Removed                                                         | What it did                                                                                                                      | Replaced by                                                                                                               |
| --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `provider/claudeResetCredits.ts`                                | On Linux and Windows read the Claude login token and called Anthropic's usage and reset endpoints with user agent `claude-cli/…` | Nothing. Claude reset credits are no longer shown or redeemable. Usage limits still come from Claude Code through the SDK |
| `provider/antigravityUsageLimits.ts`                            | Refreshed Google tokens from Antigravity's token file and called Google with Antigravity's user agent                            | Nothing. Antigravity usage limits are no longer shown                                                                     |
| `usage/cliproxyApi.ts` and the hub settings                     | Had an account hub call Anthropic, xAI and Google under each vendor's client name                                                | Nothing. The service reports no hubs; the Settings section is gone                                                        |
| Grok usage read (`provider-grok/…/usageLimits.ts`)              | Read Grok's stored login and asked xAI for usage                                                                                 | Nothing                                                                                                                   |
| OpenCode Go usage read (`provider-opencode/…/usageLimits.ts`)   | Read OpenCode's stored keys and asked opencode.ai for usage                                                                      | OpenCode 2 reports usage through its own server; older versions show none                                                 |
| Cursor usage and account history (`provider-cursor`)            | Traded the user's Cursor key for a session and read Cursor's dashboard service as client type `cli`                              | Nothing                                                                                                                   |
| Provider logins in analytics identity (`telemetry/Identify.ts`) | Read `~/.codex/auth.json` and `~/.claude.json` to name an install                                                                | A random id in DoeDesk's own folder                                                                                       |
| `CLAUDE_CODE_ENTRYPOINT=t3-code`                                | Overrode Claude Code's own entry point label with another product's name                                                         | `CLAUDE_AGENT_SDK_CLIENT_APP`                                                                                             |
| The gateway's reply to usage reports                            | Answered `200 {}` in the AI company's place                                                                                      | Reports are forwarded as written                                                                                          |
| `DISABLE_TELEMETRY`, `DO_NOT_TRACK` for every agent             | Turned Claude Code's metrics off                                                                                                 | Off only when the user says so                                                                                            |

Kept, and why: DoeDesk's own ChatGPT sign-in for managed Codex stores and refreshes tokens and
lists models with them. That is the client OpenAI's open-source programme describes, registered
under DoeDesk's own name. Reading `~/.claude.json` for the organisation and account identifiers
stays: the file holds no token. Text generators call a vendor's public API with a key the user
typed into DoeDesk.

## Other providers

| Provider                                    | How it signs in                                                                                           | Treatment                                                                                                                                                                      |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Antigravity                                 | DoeDesk runs Google's own agent program over its ACP interface and passes on its Google sign-in page      | Offered only in Developer mode, with a warning. Google has said that third-party tools on an Antigravity login break its terms; whether Google counts this as one is not known |
| pi                                          | pi's own `/login`, which can sign in to Claude, ChatGPT, Gemini and Copilot plans as a program of its own | Offered only in Developer mode, with a warning. An API key in pi is not affected                                                                                               |
| Cursor, Grok, Kiro                          | Each vendor's own CLI with its own sign-in                                                                | No change beyond the removals above                                                                                                                                            |
| OpenCode                                    | Its own subscription or keys, and sign-ins to other companies that were not checked                       | Not assessed                                                                                                                                                                   |
| Muse Code, fx, agents from the ACP registry | Not checked                                                                                               | Not assessed                                                                                                                                                                   |

## What remains risky

While the gateway is the default, and for text generation on either engine, the first point
stands.

- Masked requests are changed after the vendor's client wrote them. Anthropic's gateway guide
  does not support that, and Anthropic can see it. No rule against it and no reported account
  action was found; neither company has said it accepts it. The vendor's own prompt, tools and
  cache markers are left as written; paths in the environment text and everything in the
  conversation are still changed.
- Usage on a subscription login is expected to be ordinary individual use. An automated
  evaluation of many runs on one plan is a separate risk, described in the risk assessment.
- The gateway's protection ends where a tool changes the form of a value. `base64` or a split
  across lines hides a value from the detector. In a copy there is no real value to change the
  form of.

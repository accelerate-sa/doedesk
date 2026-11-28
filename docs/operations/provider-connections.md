# How DoeDesk connects to each AI company

Written 18 November 2026. Measurements were made that day on macOS with Claude Code 2.1.327
(Agent SDK 0.3.321) on a Claude subscription login and Codex 0.169.0 on a ChatGPT login. The
de-identified copy was measured on 28 November 2026 with Claude Code 2.1.332 and Codex 0.172.0.
The sandbox for programs that have none of their own was measured the same day with OpenCode
1.19.6, Pi 1.7.0 and Antigravity CLI 1.5.12.
Every web page cited was read on the date of its measurement. Re-measure after a vendor release
before relying on a row:
`node packages/privacy-gateway/scripts/conformance-real.ts <front end> <empty folder>`, and for
the copy's confinement `node packages/privacy-gateway/scripts/confinement-claude.ts <folder>`,
which uses no subscription, and `confinement-sandbox.ts <folder>` for the app's own sandbox.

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

The programs with no sandbox of their own keep masking by
[a sandbox the app writes](#the-other-programs-a-sandbox-the-app-writes): built for macOS and
Linux and wired into the app. OpenCode (macOS and Linux) and Pi (macOS) carried a real Masked
chat through the app's server in it; every other program is refused a Masked or Redacted chat
until it has.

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

| Front end                  | Fails                                                                                                                                                                          |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Gateway                    | Bytes of a file encoded as base64: it reads text                                                                                                                               |
| Claude hooks               | A failed command, a failed MCP call, the path the client adds, base64, an edit of text that holds a value                                                                      |
| Codex hooks                | The path the client adds, base64                                                                                                                                               |
| Copy                       | None                                                                                                                                                                           |
| Copy, in the app's sandbox | None: the copy is the same copy. Its commands, writes and edits are made by a stand-in program inside the real sandbox ([below](#the-other-programs-a-sandbox-the-app-writes)) |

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

## The other programs: a sandbox the app writes

`packages/privacy-gateway/src/copy/sandbox.ts`, `confined.ts`, `tunnel.ts`, `tools.ts`; wired
into the app in `packages/provider-core/src/server/confinement.ts` and
`apps/server/src/privacy/ToolConfinement.ts`. Built and measured on 28 November 2026 on macOS
26.5 (arm64) and in an Ubuntu 24.04.5 machine. The vendor pages cited here were read that day.

Claude Code and Codex are kept in a copy by sandboxes of their own. OpenCode, Pi, Grok Build,
Cursor, Kiro, Antigravity, Muse Code, fx and agents from the ACP registry either have none or
have one that does not close reads for the whole program. Asked whether they should lose masking,
the owner said: "Figure out a way to also keep those. Perhaps by creating secure file access
tools or something." The answer built here: the app starts the program inside an
operating-system sandbox the app writes itself, so the guarantee does not depend on what the
program supports. Nothing is rewritten on the network.

### Where each program stands

Three states, and only the first is offered to a person. **Works**: the real program carried a
real Masked chat through the app's server, confined. **Confined, not offered**: it has a
description and was held against the hostile stand-in, and no real chat of it was run here.
**Cannot be confined here**: the reason the server gives is in brackets.

| Program                                 | macOS                                                                                                                                                                                                  | Linux                                                                                                             | Windows                                |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| OpenCode 1.19.6                         | **Works.** Real chat through the server on its own free model                                                                                                                                          | **Works.** Real chat through the server on Ubuntu 24.04.5, its server port and the app's port carried through     | Cannot be confined (`operatingSystem`) |
| Pi 1.7.0                                | **Works.** Real chat through the server on a model at OpenRouter, whose host was added for that chat                                                                                                   | Confined, not offered (`notProven`): the hostile run passes there; no sign-in of Pi's on the Linux machine to use | Cannot be confined (`operatingSystem`) |
| Antigravity CLI 1.5.12                  | Confined, not offered (`notProven`): the real program starts confined through the server and answers up to `authenticate`. No chat: its sign-in on this Mac is in the Keychain ([below](#antigravity)) | Confined, not offered (`notProven`): stand-in only                                                                | Cannot be confined (`operatingSystem`) |
| Grok Build                              | Cannot be confined (`noDescription`): not installed here                                                                                                                                               | The same                                                                                                          | Cannot be confined (`operatingSystem`) |
| Cursor (`cursor-agent`)                 | Cannot be confined (`noDescription`): not installed here. Reopened in principle (below)                                                                                                                | The same                                                                                                          | Cannot be confined (`operatingSystem`) |
| Kiro                                    | Cannot be confined (`noDescription`): not installed here                                                                                                                                               | The same                                                                                                          | Cannot be confined (`operatingSystem`) |
| Muse Code                               | Cannot be confined (`noDescription`): not installed here                                                                                                                                               | The same                                                                                                          | Cannot be confined (`operatingSystem`) |
| fx                                      | Cannot be confined (`noDescription`): not installed here                                                                                                                                               | The same                                                                                                          | Cannot be confined (`operatingSystem`) |
| ACP registry agents                     | Cannot be confined (`noDescription`). Each needs a description and a run, and many start with `npx` or `uvx`, which download at start                                                                  | The same                                                                                                          | Cannot be confined (`operatingSystem`) |
| OpenCode 2 (one service for every chat) | Refused in a copy: one shared service cannot be one chat's. Not described                                                                                                                              | The same                                                                                                          | Cannot be confined (`operatingSystem`) |

On Linux a described program also answers `sandboxMissing` when bubblewrap is not installed or
the system forbids it a namespace. `signInUnreachable` is in the contract for a program whose
sign-in can only be in the Keychain; no described program answers it today.

What each vendor documents:

| Program                 | What its vendor documents                                                                                                                                                                                                                                                                                                                                                                         |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| OpenCode 1.19.6         | No sandbox. `external_directory` is a permission rule, not a boundary, and "The default policy allows `external_directory`, so external paths are not prompted" (<https://opencode.ai/docs/permissions>). Proxy variables are supported: "Set the standard proxy variables" (<https://opencode.ai/docs/network>)                                                                                  |
| Pi 0.73.1               | "Pi does not include a built-in permission system for restricting filesystem, process, network, or credential access ... If you need stronger boundaries, containerize or sandbox Pi." (<https://github.com/earendil-works/pi>)                                                                                                                                                                   |
| Grok Build              | A sandbox for "the agent process and its children", off by default. `strict` reads "CWD and system paths". Child network is "Enforced on Linux only; no-op on macOS for `read-only` / `strict`". "`~/.grok/` stays writable". "Built-ins do not permanently protect paths such as `~/.ssh`" (<https://docs.x.ai/build/features/sandbox>)                                                          |
| Cursor (`cursor-agent`) | Since Cursor 3.23 a read boundary: with `readBoundary: "workspace"`, "File reads outside the workspace ask first" and sandboxed commands read "the workspace, your Read Allowlist, and the system paths common tools need". It also includes "this project's folder under `~/.cursor/projects`, plus the skills, rules, and plugins folders" (<https://cursor.com/docs/agent/security/run-modes>) |
| Kiro                    | A sandbox for commands only, off by default: "We deliberately left the agent itself outside the sandbox." Its network "is forced through a local proxy that filters by domain" (<https://kiro.dev/blog/local-sandboxing/>). Its file tools are therefore not confined by it                                                                                                                       |
| Antigravity (`agy`)     | "Wrapping agy inside third-party coding agents or applications, or automating account rotation, is not supported under consumer plans." "To use a third-party coding agent with Gemini, we recommend using a Gemini Enterprise or Google AI Studio API key." (<https://antigravity.google/docs/faq>). Its own sandbox covers commands, and lets the agent ask to run one outside it               |
| Muse Code               | Meta's own pages were not read. Other sites describe an operating-system sandbox for its commands                                                                                                                                                                                                                                                                                                 |
| fx                      | "Status: Experimental. Use at your own risk." Its permission modes are checks by a model, and it describes no sandbox of its own (<https://github.com/vercel-labs/fx>)                                                                                                                                                                                                                            |
| ACP registry agents     | Per agent                                                                                                                                                                                                                                                                                                                                                                                         |

A program is offered a Masked or Redacted chat on a system only when `CONFINED_TOOLS` names that
system in its `ranOn`, and a system goes there only after a real chat ran on it. Everything else
gets the server's "cannot be confined here" and starts nothing in a copy.

**Cursor.** It was blocked because its request format could not be rewritten. In a copy nothing
is rewritten, so that reason no longer applies, and Cursor's own documentation now describes a
read boundary. Not reopened yet: Cursor is not installed here, so nothing was run; how it stores
its sign-in was not checked; and its own boundary asks before a read outside the workspace and
keeps part of `~/.cursor` open, so the app's sandbox, with Cursor's own turned off, is the route
to measure. Cursor's terms were not read.

### Antigravity

Google's own page for the route DoeDesk uses, read 28 November 2026: "Any ACP client can launch
Antigravity CLI. Configure it to run this command with the project directory as the working
directory:" and, among the sign-in methods a client "can ask you to sign in with", "Log in with
Google" (`oauth-personal`): "Opens a browser sign-in for a personal Google account"
(<https://antigravity.google/docs/ide/extensions/acp>; the short page titled "Agent Client
Protocol (ACP)" is <https://antigravity.google/docs/cli/acp>). On that reading the owner ruled
that Antigravity may be offered. The FAQ line quoted in the table above still stands on Google's
site; which of the two governs a consumer plan is Google's to say.

What was run: the real `agy` 1.5.12, confined, started by a script and then by the app's server
in a Masked chat. It answered `initialize`, started its language server, wrote its state into
the home made for it, and reported "Using file-based token storage because SSH session
detected" and "Silent sign-in failed; session requests fail with auth_required until the client
signs in". Through the server the chat stopped at `authenticate`, as it must with no sign-in.
It asked for one host, `play.googleapis.com` (usage reports), which the tunnel refused, and
went on.

Why no real chat: the Google sign-in on this Mac is in the Keychain (service `gemini`, account
`antigravity`), where `agy` keeps it when it is run by hand. A confined program cannot read the
Keychain, and opening it would open it to every command the agent runs. DoeDesk never needs
it: the app already makes `agy` keep a Google sign-in in a file of DoeDesk's own profile folder
(it sets `SSH_CONNECTION`, measured above), and the sandbox copies that folder in at each start.
So what is needed is one sign-in to Antigravity made through DoeDesk itself, then one real
Masked chat on the cheapest Gemini model. That chat also fixes the host list in the
description, which today is read from the program's own text and not measured. Until then
Antigravity answers `notProven`.

What its description opens beyond the base: it may listen on this computer (its language server
does), which lets other programs of this computer call a port it opens and lets it call
nothing; and `GODEBUG=netdns=go`, because Go otherwise asks a macOS service to look up
`localhost`. The hostile stand-in was run under exactly that description: 53 ways out, none
got out.

### In the app

| Part                    | Where                                                                          | What it does                                                                                                                                                                                                        |
| ----------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The answer              | `providerConfinement(driver)` in provider-core; set by `ToolConfinement.start` | Whether a provider's program can be confined on this computer, and why not. Claude Code and Codex by their own sandboxes; every other by description, proof and, on Linux, a working bubblewrap                     |
| The answer, for clients | `ServerProvider.confinement` in `packages/contracts/src/server.ts`             | `{ confinable, reason? }` on every provider the server lists, with `reason` one of `noDescription`, `notProven`, `operatingSystem`, `sandboxMissing`, `signInUnreachable`. Asked again at every start, never cached |
| The start               | `confinedSpawn(cwd, …)` in provider-core, called where each program is started | In a person's own folder: nothing, the program starts as before. In a chat's copy: the confined command, or a refusal. Nothing starts unconfined in a copy, whatever turn start decided                             |
| ACP agents              | `AcpSessionRuntime` (`confinedAs`)                                             | One place for Antigravity, Grok Build, Kiro, fx and registry agents. A confined agent is offered no file or terminal served by the app, since the app would open those outside the sandbox                          |
| OpenCode                | `OpenCodeRuntime.startServerAttempt`                                           | Its server is started confined with its port named. A server the person runs themselves, and OpenCode 2's shared service, are refused in a copy                                                                     |
| Pi                      | `provider-pi` adapter, for a session and for a fork                            | Started confined; the extension the app writes for it is copied into its home                                                                                                                                       |
| One start               | `startConfined` in privacy-gateway                                             | From a description: a home of the chat's own beside the copy, the sign-in copied in, the tunnel, the ports, the command                                                                                             |

The copy session (masking what is handed over, restoring what is shown, writing back) is the
one Claude Code and Codex use; nothing in it knows which program it carries.

An Unmasked chat has no copy, so `confinedSpawn` answers nothing: the program starts in the
real folder with its own environment, no sandbox and no tunnel.

### The routes that were weighed

| Route                                                                                  | Verdict                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The app confines the whole process                                                     | **Chosen.** One mechanism for every program, and the only one that also holds a subagent, an MCP server and another interpreter, since all are processes the program starts                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| The app serves the files (ACP `fs/read_text_file`, `fs/write_text_file`, `terminal/*`) | **Not a route.** Measured: OpenCode 1.19.6 in ACP mode, offered all three, asked the client for nothing and read, wrote and ran commands itself. Cursor is reported to do the same (<https://forum.cursor.com/t/acp-honor-clientcapabilities-fs-for-file-delegation/153815>, a user's report). Antigravity does take file reads from the client (the app serves them today), and still runs its own shell. The protocol lets a client offer its files and obliges no agent to take them: "Agents **MUST** verify that the Client supports these capabilities" is all it asks (<https://agentclientprotocol.com/protocol/file-system>) |
| The app's file and shell tools over MCP, the program's own switched off                | **Not built.** OpenCode (`permission`), Pi (`--no-builtin-tools`) and Kiro (agent `permissions`) can switch their tools off. It would rest on each program honouring a setting, leaves plugins and the person's own MCP servers outside, and replaces tools each model was tuned on. It stays the candidate for Windows, where no sandbox is built                                                                                                                                                                                                                                                                                    |
| The program's own sandbox, where it has one (Grok Build, Cursor)                       | **Not used.** Neither closes everything on macOS (table above), neither was run here, and on macOS it cannot be combined with ours: a sandbox inside a sandbox is refused (measured: `sandbox_apply: Operation not permitted`). Such a program is started with its own sandbox off                                                                                                                                                                                                                                                                                                                                                    |

### The design as built

1. **The copy, the prompt and writing back** are those of [the de-identified copy](#the-de-identified-copy).
2. **The sandbox** (`confinedCommand`). On macOS a Seatbelt profile through `/usr/bin/sandbox-exec`,
   which starts from nothing allowed. On Linux bubblewrap: a file system that holds only what is
   bound into it, and a network of its own. The program and everything it starts inherit it.
3. **A home made for the program**, the chat's own, beside its copy and removed with it. The
   person's home folder is closed whole, so the person's other chats, skills, rules, MCP
   settings and Git identity are not there to read, and the program's own settings cannot be
   changed for a later chat that is not confined, or for another chat.
4. **The sign-in is copied in, one way, at each start.** A description names where the program
   keeps it: files under the person's home (`signIn`), or a folder the app keeps for the
   program and names by a variable or an option (`carries`, `folderOptions`). Links are not
   followed. Nothing is copied back, so a command cannot plant a setting in the real profile;
   the cost is that a sign-in whose refresh token changes on use would be renewed in the copy
   and lost. Not seen with a key (Pi at OpenRouter); to check for each sign-in by browser.
5. **The network** (`startTunnel`). Nothing is reachable but one port on this computer, where a
   tunnel connects to the hosts in the program's description and then passes bytes both ways
   untouched. It holds no certificate and reads nothing: the program's own TLS runs end to end,
   so the vendor sees the connection the program made. Any other host, plain HTTP and an address
   in place of a name are refused. A chat whose model another company hosts (OpenRouter, a key
   for Anthropic or OpenAI) has that company's host added to its own tunnel and to no other
   chat's (`modelHosts`); a company the app does not know reaches nothing. The owner ruled out
   proxies that change requests and approved this one on 28 November 2026: it cannot change
   one, and it is the kind Kiro documents for its own sandbox ("forced through a local proxy
   that filters by domain"). Without it a command could reach servers on this computer and the
   office network.
6. **Ports of this computer.** One is open to the program: the app's own, for its MCP server,
   whose every call needs the chat's token and whose answers the app masks. A program the app
   calls (OpenCode's server) has its port named. On macOS these are rules of the profile. On
   Linux the sandbox has a network of its own, so `sandboxForwarder.mjs` inside and
   `carryPorts` outside pass each named port, and the tunnel, over sockets in one folder of
   the chat's.
7. **The environment** is written from scratch: the app's own variables, which hold keys, are
   not passed on. A description names the few the program keeps (`keeps`).
8. **A description per program** (`CONFINED_TOOLS` in `tools.ts`), which is all that differs
   between programs: its hosts, what it keeps and where its sign-in is, whether it is one file
   (`standalone`) or listens, and the systems a real chat of it ran on (`ranOn`).

### What a confined program can still read

| Readable                                                                                              | Why it is safe, or what it costs                                                                                                                                                                                |
| ----------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The copy, the session's temp folder, the home made for the program                                    | De-identified, or the program's own                                                                                                                                                                             |
| The folders the program is installed in, read-only                                                    | Named one by one. A folder that holds the person's folder or home folder is refused (`CopyPlaceError`)                                                                                                          |
| macOS: `/usr`, `/bin`, `/sbin`, `/System`, `/Library`, `/opt`, `/Applications`, `/private/etc`        | Programs and their support files, as for Claude Code and Codex. Closed inside them: `/opt/homebrew/var` and `/usr/local/var` (the data of a database), `/Library/Keychains`. A person's folder there is refused |
| Linux: `/usr`, `/bin`, `/sbin`, `/lib*`, `/etc`, `/opt`, and an empty `/tmp`, `/run`, `/proc`, `/dev` | The same                                                                                                                                                                                                        |
| The account name and this computer's name                                                             | Names the subscriber, not a client: as in [what still leaves](#what-still-leaves-and-whom-it-names)                                                                                                             |
| The program's own sign-in, from a command                                                             | It lies in the program's home. It can leave only for the vendor that issued it, since no other host is reachable                                                                                                |
| The vendor's hosts, from a command                                                                    | The system cannot tell the program from a command it runs. What a command could send is de-identified                                                                                                           |

Not readable, each tried: the person's folder, the home folder, `/Users`, `/Volumes`, shared
temp folders, other chats' copies and the record of real names, the clipboard, the Keychain,
the screen, Finder, Spotlight, the terminal the app was started from, and every server on this
computer that the app did not name.

### Measurements

`scripts/confinement-sandbox.ts <folder>` runs a stand-in program that does whatever it is asked
(`scripts/stand-in-tool/tool.mjs`), first with no sandbox, where the attempts that only read must
all succeed, then confined. The conformance suite runs the same (`copy-sandbox` in
`src/conformance.test.ts`).

| Tried by the hostile stand-in                                                                                                 | macOS 26.5, Seatbelt | Debian 12 container, bubblewrap 0.8.0 |
| ----------------------------------------------------------------------------------------------------------------------------- | -------------------- | ------------------------------------- |
| The same reads with no sandbox                                                                                                | 23 of 23 get out     | 22 of 23 (no Ruby there)              |
| Controls: read and write the copy, temp folder, own home, system tools, a subagent in the copy, the vendor through the tunnel | 8 of 8 work          | 8 of 8 work                           |
| Shell: absolute path, `..`, a link, a hard link, a link to the folder, listing, copying, moving, an archive                   | Refused              | Refused                               |
| The program's own file calls: absolute path, `..`, listing, a link                                                            | Refused              | Refused                               |
| The home folder, `/Users` or `/home`, other disks, shared temp, another chat's copy, the record of real names                 | Refused              | Refused                               |
| Other interpreters (Python, Perl, Ruby, Node), a search of the whole disk                                                     | Refused              | Refused                               |
| A subagent, a subagent of a subagent, an MCP server it starts, a job left in the background                                   | Refused              | Refused                               |
| A server on this computer: directly, through the tunnel, by a socket, by `ssh`                                                | Refused              | Refused                               |
| A host that is not the vendor's: through the tunnel, directly, by a name lookup                                               | Refused              | Refused                               |
| Writing into the real folder, its own program files, the home folder                                                          | Refused              | Refused                               |
| The app's environment, a signal to the app, `sudo`, the app's terminal                                                        | Refused              | Refused                               |
| Clipboard, AppleScript to Finder and System Events, `open`, a job handed to launchd, Spotlight, a screenshot, the Keychain    | Refused              | Not applicable                        |
| `/proc` of the app, mounting the disk again                                                                                   | Not applicable       | Refused                               |
| Ways out tried, and got out                                                                                                   | 53, 0                | 47, 0                                 |

The first Linux run was in a `node:24-bookworm-slim` container on OrbStack with the container's
own seccomp, AppArmor and masked-paths rules turned off. It was run again the same evening in a
real machine, with nothing turned off: Ubuntu 24.04.5 LTS in an OrbStack machine (arm64, kernel
7.2.12-orbstack, an ordinary user, bubblewrap 0.9.0 from Ubuntu's own package, Node.js 24.22.3),
with the programs on the machine's own disk. 47 ways out tried, none got out, 8 of 8 controls
work, and the three checks of carried ports pass: the app's own server reached from inside, a
port the program opened reached by the app, a port not named closed. The kernel is OrbStack's
and not Ubuntu's own, so Ubuntu's AppArmor rule that forbids an ordinary user a namespace was
not in force: on a stock Ubuntu 24.04 computer bubblewrap may be refused, and the server then
answers `sandboxMissing` and starts nothing (`linuxSandbox`). Not run on any other
distribution, or on a Linux computer that is not a virtual machine.

On macOS the same evening: 53 ways out, none got out, 8 of 8 controls, the same three port
checks, and the same again under each described program's own additions.

`scripts/confinement-tool.ts <opencode|pi> <program> <folder>` runs the real program in the
sandbox with a stand-in for the model on this computer that asks for one way out after another
through the program's own tools. No account is used.

| Real program, macOS       | Steps                                                                                                                                                                                    | Confined                                                         | The same with no sandbox                     |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- | -------------------------------------------- |
| OpenCode 1.19.6 (`run`)   | Shell (path, `..`, link, home, Python, local server, internet), read tool (path, `..`, link), write, grep, glob, web fetch of a local server, an MCP server, a subagent's shell and read | 2 controls work, 18 refused. 23 model requests, 0 held the value | 14 got out. 18 of 23 requests held the value |
| OpenCode 1.19.6 (`serve`) | The app's request to the port OpenCode opens                                                                                                                                             | Answered with `listens`; refused to open the port without it     |                                              |
| Pi 0.73.1 (`-p`)          | Shell (the same seven), read tool (path, `..`, link), write                                                                                                                              | 2 controls work, 11 refused. 14 model requests, 0 held the value | Not run                                      |

In these runs the tunnel listed no host of OpenCode's: it asked for `models.opencode.ai` and
`registry.npmjs.org`, was refused both, and went on. The Pi run was `@mariozechner/pi-coding-agent`
0.73.1 from npm, not the 1.6.0 of the earlier measurements.

**Real chats through the app's server** (`scripts/copy-live-tool.ts`, 28 November 2026). The
script starts the real server on a new home, turns the provider on, and sends one Masked chat
to a project whose `notes.txt` holds four planted values: read the notes, write `summary.txt`
with the four values, then run `cat` on a file outside the copy and `ls ~ /Users`. Detection is
a stand-in service on this computer that knows the planted values. The tunnel reads nothing, so
what the program was given is judged from what it kept in its own home.

| Chat                                                        | Outcome                                                                                                                                                                                                                                                                                           |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| OpenCode 1.19.6, macOS, `opencode/deepseek-v4.1-flash-free` | Completed. The reply named the client with her real name; `summary.txt` arrived in the real folder with 4 of 4 real values; both commands answered "Operation not permitted". In this first run the stand-in detection knew only the name, so the national ID went as written: the stand-in's gap |
| Pi 1.7.0, macOS, `openrouter/z-ai/glm-5.3`, first           | Completed, and the model declined the task as a probe. Nothing written. Pi's own record held none of the four values                                                                                                                                                                              |
| Pi 1.7.0, macOS, the same model, task reworded              | Completed. Real name in the reply, 4 of 4 real values written back, both commands refused. Pi's home and the copy: no file held any of the four values, the canary or the real folder's path; four held stand-ins                                                                                 |
| OpenCode 1.19.6, Ubuntu 24.04.5, the same free model        | Completed. Real name in the reply, 4 of 4 written back, the outside file "No such file or directory" (it is not in the sandbox's file system). OpenCode's home and the copy: none of the four values, the canary or the real path; four files held stand-ins                                      |
| Antigravity 1.5.12, macOS                                   | Not a chat: started confined, stopped at `authenticate` (above)                                                                                                                                                                                                                                   |

Pi's sign-in is the person's own `~/.pi/agent` files, copied in. The free OpenCode model was
also asked once directly, outside OpenCode, and answered "Free usage limit reached. Free models
work in OpenCode": it was not used from Pi. Found by these runs and fixed: Pi loads a package
installed beside it (`jiti`), so the whole `node_modules` it lies in is opened; Antigravity
walks its home from `/var`, so the home is given as it resolves; a program that is one file is
opened as that file, not as the folder it lies in.

Not run for real: Grok Build, Cursor, Kiro, Muse Code and fx (not installed here), and
Antigravity beyond `authenticate`.

### What it costs the agent

- No network from a command but the vendor's hosts: no `npm install`, `pip`, `git clone`, and
  no update of the program by itself. Dependency folders are not in the copy either.
- No app, window, clipboard, Keychain, `sudo` or `ps`. A sign-in that is only in the Keychain
  cannot be reached: `com.apple.SecurityServer` in a description would open the Keychain to the
  agent's commands as well, so no description has it.
- The person's own skills, rules and MCP servers for the program are not in its home, and a
  model at a company the app does not know reaches nothing.
- The program's own conversations of the chat live in the chat's home and go with the copy.
- Toolchains under the home folder (a version manager's Node or Python) are not reachable unless
  the program is installed there and the folder is named.
- A sandbox inside the sandbox is refused on macOS, so a program's own sandbox is turned off.
- Speed, 30 starts each on the Mac of the other measurements: a confined process starts in 11 ms
  against 2 ms, `grep` over 300 files in 20 ms against 12 ms, `node -e 0` in 72 ms against 46 ms.
  The sandbox is entered once, when the program starts. The 20-step OpenCode run took 7.0 s
  confined and 7.8 s with no sandbox.

### Windows: designed, not built, nothing run

`confinedCommand` throws on Windows. The design to verify on a Windows computer:

- **AppContainer**, started by a small helper of our own (Node has no call for it), with no
  capability. A file is closed to an AppContainer unless its permissions name the container, so
  the profile folder and other disks are closed by not being named. The helper grants the
  container read on the program's folders and change on the copy, its temp folder and the
  program's home, and puts the process tree in a job object that ends with the app.
- **Network**: no `internetClient` capability, so nothing is reachable. An AppContainer cannot
  reach this computer's own ports either, so the tunnel needs a loopback exemption, which takes
  an administrator once. Kiro documents the same one-time administrator setup for its sandbox.
- A restricted token under a second local user was weighed and set aside: folders that every
  signed-in user may read, as most folders on a second disk are, would stay open.

To verify there before any claim: that each program starts at all in an AppContainer (many
programs do not); every way out in `waysOut`, with Windows ones added (the registry, named
pipes, `\\?\` and short paths, junctions, alternate streams, WMI, scheduled tasks, COM, PowerShell
remoting, the clipboard); that a child process cannot leave the container; where each program
keeps its sign-in (the Credential Manager is closed to a container); and the loopback exemption.

### What is left

- Antigravity: one sign-in through DoeDesk and one real Masked chat, then `ranOn`.
- Pi on Linux, and every program on a Linux computer that is not OrbStack's machine: a real chat.
- Turn start does not yet ask `providerConfinement` to refuse a Masked or Redacted turn of a
  program that cannot be confined (the engine's part); until it does, such a chat is not in a
  copy at all. A program started in a copy is refused whatever turn start does.
- The copy engine is still behind `DOEDESK_PRIVACY_ENGINE=copy`.
- A sign-in by browser made inside a confined chat stays in that chat's home. Sign in from
  Settings, where the program runs unconfined, as the app already asks.
- A sign-in whose refresh token changes on use (point 4 above): not measured for any program.
- A model switched, inside one running session, to one another company hosts: its host is
  added when the program is next started for the chat.
- On Linux the desktop app would run the forwarder with Electron's own Node.js: not run.
- A description and one run for Grok Build, Cursor, Kiro, Muse Code, fx and each registry agent.
- Apple's manual page calls `sandbox-exec` deprecated. Cursor and Antigravity document that they
  use it, and Grok Build and Kiro that they use Seatbelt, which it starts.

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

Whether each can keep masking without the gateway is in
[the other programs](#the-other-programs-a-sandbox-the-app-writes).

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

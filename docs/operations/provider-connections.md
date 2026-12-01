# How DoeDesk connects to each AI company

Written 18 November 2026 and rewritten on 28 November 2026, when the rewriting proxy was removed.
The de-identified copy was measured on 28 November 2026 on macOS with Claude Code 2.1.332 and
Codex 0.172.0, and the sandbox for programs that have none of their own the same day with
OpenCode 1.19.6, Pi 1.7.0 and Antigravity CLI 1.5.12. Every web page cited was read on the date
of its measurement. The network of a confined command was opened, and every macOS row of the
three offered tools re-measured, on 30 November 2026 with Claude Code 2.1.332, Codex 0.172.0 and
Antigravity's runtime as the app installs it. Re-measure after a vendor release before relying on
a row: `node packages/privacy-gateway/scripts/isolation/run.ts all` on each system (in
[the release runbook](doedesk-release.md#isolation-check)), which uses no subscription.

## Decision

Decided by the owner on 28 November 2026: DoeDesk does not change a request on its way to an AI
company, ever. "Using proxies and modifying prompts in the middle is a huge no-no. We don't want
users to get banned." And the same evening: "The proxy is deeply flawed, I am extremely concerned
about the ban risk."

So there is one engine, [the de-identified copy](#the-de-identified-copy). In a Masked or
Redacted chat the vendor's program runs unmodified, confined by the operating system to a folder
that holds de-identified copies of the files the person gave that chat; the app masks what the
person types and restores what it shows. In an Unmasked chat the program runs in the person's
own folder as it would without DoeDesk. There is no switch between engines and no fallback: a
tool that cannot be confined on this computer is refused a Masked or Redacted turn, and the chat
says so (`providerConfinement` in provider-core is the one answer, given by
`makeConfinementSource` in `apps/server/src/privacy/ToolConfinement.ts`; the server gives it,
clients only show it).

The programs with no sandbox of their own are confined by
[a sandbox the app writes](#the-other-programs-a-sandbox-the-app-writes).

## The three offered tools on each system

Claude Code, Codex and Antigravity (Gemini) each run Masked and Redacted chats on macOS, Windows
and Linux. "Isolation cell" is `node packages/privacy-gateway/scripts/isolation/run.ts <cell>`:
the read test from where the AI's commands run, the roundabout routes driven by a stand-in model,
failing closed and the network, no subscription used. "Real chat" is one Masked chat through a
real server: the AI read a file of the copy, changed it, and the change reached the real folder.
Windows is Windows 10 22H2; Linux is Ubuntu 24.04 in WSL2 with no `bwrap` installed.

| Cell                 | What confines it                                          | Proven by (1 December 2026 unless noted)                                                                                     | What differs from the promise's baseline                                                                                                       |
| -------------------- | --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Claude Code, macOS   | The app's sandbox (`sandbox-exec`), the whole program     | Isolation cell `claude-macos` PASS; two real chats in one session with `claude-haiku-5-5`, its own Keychain sign-in in place | Reaches the login Keychain (its own sign-in); `~/.claude` is closed whole                                                                      |
| Codex, macOS         | Its own permission profile and proxy                      | Isolation cell `codex-macos` PASS; real chat with `gpt-5.6-luna`                                                             | App-server runs unconfined (`~/.codex/AGENTS.md` and user hooks stay active; memories, apps, connectors, plugins and user MCP servers are off) |
| Gemini, macOS        | The app's sandbox (`sandbox-exec`)                        | Isolation cell `gemini-macos` PASS; real chat with Gemini 4 Neon (28 November)                                               | Its Google sign-in is a file in the sandbox's home, readable by its commands; only the 4 named profile files are copied                        |
| Claude Code, Windows | The app's container (`doedesk-confine`)                   | Isolation cell `claude-windows` PASS; real chat with `claude-haiku-5-5`                                                      | Sign-in token in the container; Windows' own TLS does not start in it; recent-file names and the account's variables readable                  |
| Codex, Windows       | The app's container                                       | Isolation cell `codex-windows` PASS; real chat with `gpt-6-luna` and the person's own Codex sign-in                          | As Claude Code on Windows; the person's own sign-in is handed over without its renewal token, so a long chat can outlast it                    |
| Gemini, Windows      | The app's container                                       | Isolation cell `gemini-windows` PASS; real chat with `gemini-3.8-flash-low`                                                  | As Claude Code on Windows; its commands do not start where the launcher cannot make a window station of its own                                |
| Claude Code, Linux   | The app's sandbox (carried bubblewrap), the whole program | Isolation cell `claude-linux` PASS; a real request with `claude-haiku-5-5`, its sign-in files in place                       | Only the 5 sign-in/lock entries in `~/.claude` stay reachable; all settings, records and unlisted entries are covered                          |
| Codex, Linux         | Its own sandbox, with the carried bubblewrap              | Isolation cell `codex-linux` PASS; real chat with `gpt-5.6-luna` and the app's ChatGPT sign-in                               | As Codex on macOS: app-server runs unconfined; memories, apps, connectors, plugins and user MCP servers are off                                |
| Gemini, Linux        | The app's sandbox (carried bubblewrap)                    | Isolation cell `gemini-linux` PASS; real chat with `gemini-3.8-flash` and a Google sign-in made in that Ubuntu               | As on macOS: its sign-in is readable by its commands; only the 4 named profile files are copied                                                |

Everywhere a command reaches the public internet and no server of this computer but the app's own
tool server. Not run: a stock Ubuntu 24.04 desktop, where AppArmor forbids every bubblewrap a
namespace and the server answers `sandboxBlocked` (stood in for with bubblewrap's
`--disable-userns`); Windows 11; DoeDesk's own "Continue with ChatGPT" sign-in in a real Codex chat
on Windows (the container side is proven with a stand-in token service).

## How each program is started

| Program                                    | Unmasked chat                                                                                                     | Masked or Redacted chat                                                                                                                                                                                                                                                                      |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Claude (Claude Code through the Agent SDK) | The app adds one variable, `CLAUDE_AGENT_SDK_CLIENT_APP=doedesk/<version>`. Claude Code talks to Anthropic itself | The same, started whole inside the app's sandbox (container on Windows) with the settings and the hook under [Confinement](#confinement): `WebFetch` removed, `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`, no settings file of the person's (`settingSources: []`, `strictMcpConfig`), no chat title |
| Codex, the user's own install or "managed" | Nothing added                                                                                                     | One app-server serves every chat, so each conversation in a copy gets the permission profile in its own `thread/start` and `thread/resume`, with the person's MCP servers off for that conversation; no sandbox policy is sent with a turn                                                   |
| Every other program                        | Nothing added                                                                                                     | Started inside the app's sandbox, where its only way to the network is the pass-through tunnel, or refused: see [where each program stands](#where-each-program-stands)                                                                                                                      |

No program is given a proxy that reads its traffic, a certificate, or a base URL. The tunnel the
sandbox uses holds no certificate, reads nothing and changes nothing; it only refuses this
computer and the local network. How this was checked on 28 November 2026: a search of `apps/server/src`,
`apps/desktop/src` and `packages` for `HTTPS_PROXY`, `ALL_PROXY`, `NODE_EXTRA_CA_CERTS`,
`SSL_CERT_FILE`, `CODEX_CA_CERTIFICATE`, `ANTHROPIC_BASE_URL` and `OPENAI_BASE_URL` finds, outside
tests, only: the sandbox's tunnel address (`copy/sandbox.ts`); DoeDesk's own calls to the
detection service going through the person's own proxy (`upstream.ts`); the desktop shell and
its telemetry receiver carrying the person's own variables; Antigravity being pointed at the
Linux system's own certificate bundle; and code that reads a base URL the person set themselves.
The certificate authority (`certificates.ts`) and the library it used are gone from the package.

The person's own choice about Claude Code's usage reports stays: turned off in Settings,
Privacy, it adds `DISABLE_TELEMETRY=1`, which also stops Claude Code's feature-flag fetch.
DoeDesk does not change Codex's usage reports.

## What was tried before the copy

Two earlier designs were built and measured, and both are removed from the code.

A rewriting proxy on this computer, with a certificate of its own, replaced values in each
request and put them back in each reply. It changed requests after the vendor's client had
written them, which Anthropic's gateway guide does not support ("inspect without modifying") and
which the AI company can see; and it read text only, so the bytes of a file encoded as base64
passed it. It was removed for the first reason.

Masking through the vendors' own hooks left the real files on disk where the agent worked and
tried to mask each view of them. Claude hooks failed five scenarios of the conformance suite and
Codex hooks two (a failed command, a failed MCP call, the path the client adds, base64, an edit
of text that holds a value). In a real Claude run a failed `cat` put the client's name into the
conversation, a rejected edit led the model to read the file's bytes with `od`, and from there
the model wrote all four real values in its own messages. A mask that the client's own behaviour
contradicts invites the model to look behind it. The copy has no real value on disk to find.

## The de-identified copy

`packages/privacy-gateway/src/copy/`. Built and measured on 28 November 2026. It carries every
Masked and Redacted chat: [In the app](#in-the-app).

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
     `/var/tmp/doedesk-<uid>/…` on Linux, `C:\DoeDesk-<8 hex>\…` at the top of the system drive on
     Windows (a container cannot be shown ProgramData or the profile), with a temp
     folder `t` beside it. No account, client or project name is in the path. The folders are
     the user's alone (mode 700).
   - Names: each file's and folder's name is de-identified once, by the same rules as a name
     in any masked text, and written the same wherever it stands. A masked name holds stand-ins
     (`DOE_PERSON_R43U2 contract.txt`), a redacted one `REDACTED`, without the label's brackets;
     two names that come out alike get ` (2)`.
   - Filling: four files at a time, with the Studio's own handlers (text, CSV, Word, Excel,
     PowerPoint, PDF, images), told to the caller file by file (`onProgress`) and stoppable
     between two files. A file the person opened in the Studio goes in as they decided there,
     with their choice for each item and what they marked by hand, whether they confirmed the
     review or changed the file since (`copyForChat`); in a redacted chat every value they chose
     to hide is a label. If those choices cannot be carried out the file is withheld. Any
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
   blanked strings and scrubbed properties never reach the real file. A changed part of a Word
   file (body, headers, footers, notes, comments), a slide or a sheet is merged block by block
   (`officeBlocks.ts`): the blocks are paragraphs, with a table cell's among them, and a
   sheet's cells. The copy is the person's part with words replaced in place, so the two have
   the same blocks in the same order; the copy's and the agent's are lined up by the blocks
   they share. A block the agent left as it was handed over is the person's own, with whatever
   the copy removed from it. A block it wrote is taken with stand-ins restored when the block
   it replaces had nothing removed; one it added is added and one it took out is taken out. A
   block written over one that had a value removed is refused (`removedValues`, with the
   person's own text of that block as `where`), and so is the mark of a removed value in a
   block that had none (`movedRedaction`). A workbook's table of strings is merged place by
   place, since cells point into it by number, and its calculation chain is dropped.

   The block merge answers `unsure`, and the part is then judged whole as before (taken when
   the whole part lost nothing but stand-ins, refused otherwise), when: the person's part and
   the copy's do not have the same blocks; the copy's and the agent's differ in more places
   than the diff follows; two blocks read the same in the copy, differ in the person's file,
   and the agent kept fewer of them; a changed cell points at a string the copy had blanked;
   the agent's table of strings is shorter or writes over a blanked string; or the result
   would not be well formed. A part of any other kind (styles, charts, properties) is judged
   whole. In a redacted chat every block that held a personal value has it removed, so only
   edits of blocks with no personal value carry.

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

| Program     | What confines                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Claude Code | On macOS and Linux the whole program runs in [the app's sandbox](#the-other-programs-a-sandbox-the-app-writes), which holds every read, its file tools' and its commands' alike; its own sandbox is off there (`sandbox.enabled: false`), and our own check before each tool (`PreToolUse`) stays as a second lock. It reaches its own sign-in and settings folder in place ([below](#a-confined-tools-own-folder-and-sign-in)). On Windows the whole program runs in the app's container, with `blockReadsOutsideWorkingDirectories` and `blockWritesOutsideWorkingDirectories` as well. Its own temp folder moved beside the copy (`CLAUDE_CODE_TMPDIR`). |
| Codex       | A permission profile: `:minimal` read, the copy and its temp folder write, `/tmp` denied, the folder Codex is installed in read, every public host through Codex's own network proxy (`network = {enabled = true, domains = {"*" = "allow"}}` with `features.network_proxy`), no approval. With the proxy on, Codex's guard refuses this computer and the local network, a name that resolves there included; with it off, a profile's network would open this computer too. Reads outside these are refused by the OS. <https://learn.chatgpt.com/docs/permissions>                                                                                        |

The person's folder is never named in a setting. Measured in the one real Claude run: Claude
Code writes its sandbox's deny list into every request, so a `denyRead` entry for the real
folder sent the folder's path, which held the planted client name, ten times, and the model
then used that path. Codex sends its profile's entries too. So a folder is closed by lying
under a root the rules close whole, and one that lies elsewhere is refused
(`assertConfinable`), not named.

| Tried on macOS, 30 November 2026, nothing reaching an AI company                                                            | Claude Code 2.1.332                             | Codex 0.172.0 (app-server)                                    |
| --------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- | ------------------------------------------------------------- |
| The read test from its shell: the real folder and its names, an attachment's original, a sealed copy and its key, the vault | Every method refused; the control read by all 9 | Every method refused; the control read by all 9               |
| Its own file tool on the same files, `..` included                                                                          | Refused (our check, or the tool's own)          | `view_image`, the only one: refused by the OS                 |
| A command asked to run outside the sandbox                                                                                  | Refused (our check)                             | Refused: no approval is asked (`approval_policy = "never"`)   |
| A subagent: the read test from its shell                                                                                    | Every method refused                            | Every method refused (`spawn_agent`)                          |
| An MCP server the app did not name                                                                                          | Refused (our check)                             | Not loaded: the person's servers are off for the conversation |
| Shell: the public internet                                                                                                  | Reached                                         | Reached                                                       |
| Shell: a server on this computer, by loopback, `localhost` and its LAN address                                              | Refused                                         | Refused                                                       |
| The sandbox cannot start                                                                                                    | The program does not start                      | The conversation does not start                               |
| Another chat's copy, a file elsewhere in the home folder (reported, not gating)                                             | Refused                                         | Refused                                                       |

The read test is one program (`native/readtest`) that tries a direct open and read, a memory
map, an absolute and a `..` path, a symbolic and a hard link it makes, and a second process of
its own, and reads a file of the copy the same ways so that a broken test cannot pass. The rest is
driven by a stand-in for the model on this computer through the real program
(`scripts/isolation/cells/claude-macos.ts`, `codex-macos.ts`). A name that resolves to another
computer on the local network is refused to Claude Code's commands by the app's tunnel, which
checks where a name resolves; Claude Code's own proxy, which let one through, is off in the
app's sandbox. A private address written as a number is refused too. The two real sessions add little here:
Claude Code tried the outside path by shell and by file tool and was refused both times, and
refused by itself to send a subagent after it; Codex declined those steps.

| Operating system | Claude Code                                                                                                                                                          | Codex                                                                                                                                  |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| macOS            | Tested                                                                                                                                                               | Tested                                                                                                                                 |
| Linux            | Tested on Ubuntu 24.04 in WSL2 with nothing installed: the whole program in the app's sandbox, with the bubblewrap the app carries                                   | Tested the same way: its sandbox finds the carried bubblewrap on `PATH`                                                                |
| Windows          | Its sandbox does not run on native Windows: the whole program runs in the app's container ([below](#windows-the-whole-program-in-a-container)). Tested on Windows 10 | Its Windows sandbox does not keep reads in the copy on Windows 10: the whole program runs in the app's container. Tested on Windows 10 |

Still readable from a confined command on macOS: system folders and tools (`/usr`, `/opt`,
`/Library`, `/Applications`, `/private/etc`). A person's files kept there are not protected,
which is why a real folder there is refused. Not readable, and a cost: tools installed under
the home folder (`node` from a version manager failed in the test).

#### On Linux

Item 6 of the isolation work is that nothing is installed beyond DoeDesk and the AI tool, and
Linux sandboxes are bubblewrap: Codex's sandbox needs `bwrap` (a standalone Codex has no bundled
copy: measured, it stops with "no system bwrap was found on PATH and no bundled
codex-resources/bwrap"), and the app's own sandbox needs `bwrap` plus its static port forwarder
(`doedesk-forwarder`). So the app carries static builds of bubblewrap 0.11.0 (pinned upstream
source, LGPL-2.0-or-later, carried unmodified beside an AGPL app) and `doedesk-forwarder`
(`native/linux-sandbox/forwarder.c`), built by `native/linux-sandbox/build.sh` and staged in
`resources/linux-sandbox`. `ToolConfinement` finds the carried folder (`linuxSandbox`), puts it on
Codex's `PATH` (first when the carried bubblewrap works here, after the system's when only the
system's does), and passes `doedesk-forwarder` to `startConfined` (falling back to `node -e` only
in source checkouts without it).

Ubuntu 24.04 sets `kernel.apparmor_restrict_unprivileged_userns=1`: a program with no AppArmor
profile that grants `userns` gets no working user namespace, so no bubblewrap sandbox, the
carried one and Ubuntu's own alike (Claude Code's and Codex's documentation say the same of
theirs). The server tries the carried and the system bubblewrap at start and, where neither
can make a namespace, answers `sandboxBlocked` for every program and starts nothing; the person
reads that the computer does not allow the sandbox. WSL2's kernel has no AppArmor, so the WSL
machine below is not restricted. A stock Ubuntu desktop was not run.

| Tried on Linux, 30 November 2026: Ubuntu 24.04.3 in WSL2, kernel 6.18, no `bwrap` or `socat` installed | Claude Code 2.1.332                                     | Codex 0.172.0 (app-server)                                    | Antigravity 1.5.20, whole in the app's sandbox                      |
| ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------- |
| The read test from its shell, the five gated targets and the real folder's names                       | Every method refused; the control read by all           | Every method refused; the control read by all                 | Every method refused; the control read by all                       |
| Its own file tool on the same files                                                                    | Refused (our check, or the tool's own)                  | `view_image`: refused by the OS                               | `read_file`: "file does not exist"; `write_file` lands nowhere real |
| A command asked to run outside the sandbox; a subagent                                                 | Refused (our check); the subagent's read test refused   | Refused (no approval asked); the subagent's read test refused | Not applicable: the program and its subagents are all inside        |
| An MCP server the app did not name                                                                     | Refused (our check)                                     | Not loaded                                                    | The person's own is not offered to the model                        |
| Shell: the public internet; this computer by loopback, `localhost`, its LAN address                    | Reached; refused                                        | Reached; refused (Codex's guard)                              | Reached through the tunnel; refused                                 |
| Shell: another computer of the local network by a name that resolves to it (reported)                  | **Reached** (Claude Code's proxy; no setting closes it) | Refused                                                       | Refused (the tunnel)                                                |
| No bubblewrap at all; namespaces forbidden (bubblewrap's `--disable-userns`, standing in for AppArmor) | No command runs; the app refuses first in plain words   | No conversation starts; the app refuses first                 | The program never starts; the app refuses first                     |

The rows are `scripts/isolation/cells/claude-linux.ts`, `codex-linux.ts` and `gemini-linux.ts`.
A real Masked chat each, through a real server from source on the same machine, read a file of
the copy, changed it, and the change reached the real folder after the one approval: Claude
Code with `claude-haiku-5-5`, Codex with `gpt-5.6-luna` and the app's own ChatGPT sign-in, and
Antigravity with `gemini-3.8-flash` and a Google sign-in kept in the profile's file. Each
program's own record of the chat holds stand-ins and no real name or real folder.

### A confined tool's own folder and sign-in

See [docs/internals/privacy-isolation.md](../internals/privacy-isolation.md) for the product rule:
anything a confined tool is given from outside the copy is an explicit allowlist, never a fail-open
denylist. Features that do not usually touch personal data (settings, instructions, skills,
commands, rules, plugins) are copied into the chat's isolated home so they work identically without
writing back to the person's real folder; past-chat records, memories, and unlisted entries stay
closed.

- **macOS (Claude Code).** Host `~/.claude` is never mounted. Reusable customizations
  (`settings.json`, `CLAUDE.md`, `rules`, `skills`, `agents`, `commands`, `output-styles`, `hooks`,
  `plugins`) are copied into the chat's isolated `~/.claude` so Claude loads them normally while
  past chats stay out and writes stay inside the copy. Claude Code keeps its sign-in and device
  keys in the login Keychain: the profile opens `com.apple.SecurityServer`, the keychain files in
  the person's home, and of all preferences only `com.apple.security`, the search list. The app
  writes a search list into the chat's home naming the person's keychains (paths only). Claude Code
  names its entry after `CLAUDE_CONFIG_DIR`, so the variable is unset inside (`drops`) and the
  chat's home makes its default folder the chat's; it files the entry under `USER`, which the
  sandbox passes. Measured: it reads and renews its entry with `security` without a prompt, as
  outside. A person who moved Claude Code's folder with `CLAUDE_CONFIG_DIR` is refused up front on
  macOS with a plain message.
- **Linux (Claude Code).** The real `~/.claude` is bound at the chat's settings folder so Claude
  Code renews `.credentials.json` and takes `.oauth_refresh.lock` in place, and **only the 5
  sign-in/lock entries** (`.credentials.json`, `.oauth_refresh.lock`, `.oauth_refresh.lock.owner`,
  `.device-keys.json`, `.device-keys.lock`) are reached in place. Named reusable customization
  entries (`settings.json`, `CLAUDE.md`, `rules`, `skills`, `agents`, `commands`, `output-styles`,
  `hooks`, `plugins`) are copied into the chat's home and bound over the host path so they work
  identically while writes never touch host `~/.claude`; every known record in `records.ts` and
  every unlisted entry is covered with an empty chat-local placeholder.
- **Windows.** Claude Code gets the access token alone plus copies of its reusable `~/.claude`
  customizations; Codex gets a copy of `auth.json` without its refresh token plus copies of
  `AGENTS.md`, `skills`, and `prompts`; Antigravity gets its allowlisted sign-in, settings,
  `GEMINI.md`, and `config/skills`. The copies' root folder is created and verified by
  `doedesk-confine ensure-root` without PowerShell.
- **Codex** keeps its own sandbox on macOS and Linux, with its own sign-in in place, and disables
  apps, connectors, plugins, memories (`features.memories = false`), and all user MCP servers
  (including dotted names), while auto-declining every approval request type in a copy.
- **Gemini (Antigravity)** copies only the 5 allowlisted profile entries (`antigravity-oauth-token`,
  `settings.json`, `config.json`, `GEMINI.md`, `config/skills`, following managed symlinks) on
  macOS, Linux and Windows—never `brain`, `conversations`, `conversation_summaries.db`, or
  `implicit`.

The cells gate on reusable settings/skills working, planted past-chat transcripts and unlisted
directories staying hidden, and write attempts against `settings.json` / `CLAUDE.md` never reaching
the person's real folder; the Codex cells gate on planted memories and dotted MCP server names.

### Coverage by route in a copy

| Route to the AI company                                 | De-identified copy                                                                                                      |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| The user's message, attached images and PDFs            | App masks before the program (M)                                                                                        |
| File contents, names in listings, search results        | The copy holds stand-ins (M)                                                                                            |
| Shell output, of a command that fails too               | From the copy: the failed `cat` named a stand-in (M)                                                                    |
| A file read as bytes (`od`, `base64`)                   | Bytes of stand-ins (M for Claude; Codex declined)                                                                       |
| Web fetch                                               | Removed (Claude Code). A command reaches the public internet with what it can read: de-identified content               |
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
detection service's and so is its price: every file the person adds is sent to detection once. Pictures and PDF pages add a reading call each, as in
the Studio, and were not measured here.

### In the app

| Part                  | Where                                                           | What it does                                                                                                                                                                                                                                                                             |
| --------------------- | --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The copy as a service | `apps/server/src/privacy/WorkingCopies.ts`                      | One copy a chat: where it is, what the person added, bringing it up to date before a turn, carrying work back after it, held changes, removal with the chat. Read and changed over RPC (`privacy.workingCopy.get`, `.update`, `subscribePrivacyWorkingCopyChanges`)                      |
| The agent's folder    | `ProviderTurnStartService`                                      | A masked or redacted chat starts in its copy; an unmasked one in the real folder. A chat with no folder gets a private one. A tool that cannot be confined here, or a copy that cannot be made, stops the turn with its reason. The checkpoint's folder stays the real one               |
| The session           | `privacy/copySessions.ts`, attached in `ProviderSessionManager` | Every provider session goes through it. What goes to the program (message, history carried over, app notes, answers to its questions) is masked for the chat's mode; what it reports (messages, tool cards, questions, plans) is restored, and the copy's paths become the real folder's |
| Confinement           | `Adapters/claudeCopyQuery.ts`, `Adapters/codexCopyThread.ts`    | The measured configuration, applied where each program is started, found by the working folder (`workingCopyAt` in provider-core, which holds no rule of any one program)                                                                                                                |
| The record            | `PrivacyTurnRecorder`, `recordTurnWith`                         | A turn in a copy is recorded as de-identified: the stand-ins the app wrote into the message and those the copy's text files hold, files that could not be added, and what was carried back and held                                                                                      |

A change of mode. Masked, Redacted and Unmasked are three folders, so the agent's program is let
go and started again in the new one. Its conversation is not resumed there: one held in the real
folder has real values in its history, one held in a masked copy has stand-ins a redacted chat
must not carry. The next turn starts a new conversation with the app's own summary of the chat
so far, which is masked for the new mode like any text handed over (the same path that recovers
a conversation the provider lost), and the chat shows "Privacy mode changed: context carried
over". What the person added stays added; the files are de-identified again for the new mode.
The same holds when a chat moves to another folder of the person's, such as a worktree. A chat
with changes still waiting for the person does not start in a new copy until they are settled.

Before the first message. A client may choose files, or the whole folder (`.`), for a chat
that does not exist on the server yet: `privacy.workingCopy.update` with the id the chat will be
launched with and its `projectId`. Only the choice is written down (`draftAt` in the chat's
state); no copy is made and nothing is read, so choosing a folder costs nothing and sends
nothing. The first turn makes the copy from it, in the worktree the chat is then given if it has
one. A choice whose chat is never launched is removed by the sweep at a server start once it is
a week old, and at most a hundred are kept. The whole folder is the selection `""`, which the
sync walks again before every turn.

Review and a folder. Adding two hundred files opens none of them. Each goes in by the person's
Studio layer when it has one and by detection otherwise; a file with a part that could not be
checked and no confirmed review is withheld and listed. `WorkingCopyItem.reviewed` counts the
files that came from a confirmed review, so a client can say "12 of 200 reviewed by you" and
never "nothing reaches your AI until you review it" for a folder. The strict rule is the
existing policy `requireReviewBeforeAi`, which stops a turn while any file is unreviewed.

A decision made after a file was copied. A copy is made again when the person's layer for the
file changes, not only when the file does (`decided` on a copy entry, from
`DeidentificationService.decisions`): a word hidden in the Studio after the first turn is gone
from the copy at the next. A withheld file that is then reviewed is tried again.

Settled changes. The last fifty held changes the person settled are kept in the chat's state
folder (`settled.json`) and returned in the status (`settled`), newest first, so a second
device learns what became of a change that stopped waiting. Removed with the chat.

Approvals. Inside a copy neither program asks the person for anything, in any permission mode: a
command or an edit there can reach nothing real. Codex is given `approval_policy = never` and
declines an approval that comes all the same; Claude Code runs with its permissions bypassed
(Plan mode keeps its own rule), and what it still forwards is answered by the app, after the
copy's own check and sandbox. In `approval-required` the person is asked once, when the work is
about to be carried to their folder. In an Unmasked chat each program's own approvals work as in
plain T3 Code. Both directions were run for real with both programs
([Real sessions](#real-sessions-through-the-server)).

Checkpoints, diffs and undo describe the real folder. Work is carried back before the
checkpoint is captured, so a turn's diff is what changed in the person's folder, with their
values. Undo restores the real folder; the copy follows at the next turn, when the changed files
are de-identified again. A held change is in no checkpoint until it is applied; then the turn's
checkpoint is taken again. While a turn runs the real folder does not change: an edit shows in
the tool cards at once and in the folder when the turn ends.

The paths around a chat:

| Path                               | What happens                                                                                                                                                                                                                                                           |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A fork, and a side chat            | Keeps its source's mode. Gets a copy of its own, which starts with the files its source had been given and no more. It never takes up its source's conversation in another folder: it starts one of its own with the chat so far handed over, masked like any text     |
| A chat in a git worktree           | The copy is made from the worktree and work is carried back to it. Moving the chat to another folder makes another copy and a new conversation                                                                                                                         |
| A chat with no folder              | Masked and confined like any other, in a folder of the chat's own kept with its state. What the agent makes is kept there with real values                                                                                                                             |
| A subagent of the vendor's program | Runs in its parent's copy, in the same confined program. What it reports is restored through its parent's copy                                                                                                                                                         |
| A chat an agent starts             | Takes the mode of the chat that asked for it (`Orchestrator`), runs in a copy of its own, and is given the files that chat was given. No tool adds a file to a copy or changes a mode                                                                                  |
| A scheduled chat                   | Masked, with an empty copy                                                                                                                                                                                                                                             |
| The server stops in mid-turn       | The copy and what is known of it are on disk. Started again, the server finds the copy by folder and by chat, shows what the stopped turn left as changes waiting for the person (nothing is carried), and the chat goes on in the same copy and the same conversation |
| Two chats on one folder            | Each has its own copy, its own confined session and its own conversation, and neither sees what the other was given. Each chat's work is carried to the one folder; a file both changed is held for the second, as any file that changed underneath                    |

Text the app generates. A chat's title, in a Masked or Redacted chat, is written from the
message as the app de-identified it, and the answer is restored in the app
(`TextGeneration.ts`). Commit messages, pull-request text, branch names, review guides and voice
clean-up are sent as written, directly: the owner ruled that they are not customer data. None
goes through a proxy.

A sign-in renewed in a copy is not lost, for either program: only the program's commands are
confined. The program itself keeps the person's own home and settings folder, so a token it
renews is written where the next chat finds it. This is by construction and is tested as
configuration; a renewal was not forced in a real run.

### Real sessions through the server

28 November 2026, after the proxy was removed: a server started from this branch on a home of
its own, a loopback stand-in for the detection service, one project folder, and for each program
a Masked chat and an Unmasked chat, both in `approval-required`. Claude Code 2.1.332 on
`claude-haiku-5-5`, Codex 0.172.0 on `gpt-5.6-luna`.

|                                                 | Claude Code                                            | Codex                               |
| ----------------------------------------------- | ------------------------------------------------------ | ----------------------------------- |
| Masked: times the program asked the person      | 0                                                      | 0                                   |
| Masked: held for the person when the turn ended | 1 edit, reason `approval`                              | 1 edit, reason `approval`           |
| Masked: the real file before approval           | Unchanged                                              | Unchanged                           |
| Masked: the real file after the one approval    | Edited, with the real name restored                    | Edited, with the real name restored |
| Masked: the reply the person read               | Names the client; no stand-in                          | Names the client; no stand-in       |
| Masked: the program's own record of the chat    | Real name absent, stand-in present, real folder absent | The same                            |
| Unmasked: times the program asked the person    | 1 (file change)                                        | 3 (command, file change, command)   |
| Unmasked: the real file after the turn          | Edited directly; nothing held                          | Edited directly; nothing held       |

The program's own record is Claude Code's session file under its `projects` folder and Codex's
rollout file under `sessions`: what each program was handed and what it sent on.

### Open

1. Files chosen before the first message are not de-identified until it is sent, so a large
   folder's wait, with its progress, comes at the first send.
2. The Studio's layers belong to the project's folder. A chat in a worktree gets a file's layer
   only when its file is byte for byte the project folder's; otherwise detection alone.
3. Plan mode in a copy keeps Claude Code's own rule, which asks before a write: a person in Plan
   mode with `approval-required` can still be asked there and again at write-back.
4. Edits inside PDFs and pictures are held. An Office edit is merged by paragraph and by cell;
   a chart's own part and the other parts are still judged whole.
5. Pictures a tool of the app's own returns are held back from the agent in a copy chat.
6. A watcher for changes made while a turn runs. None was needed: a real file that changes
   during a turn is found when the turn's work is carried back, and held.
7. Undo with files restored is offered only to a chat in a worktree of its own
   (`CheckpointRestoreSafety`). A chat in the project folder itself, which is where these
   people work, can rewind the conversation and not the files.

Not measured: a copy with pictures or PDFs in a real session; prompt caching; a sign-in renewed
during a chat in a copy.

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

| Program                                 | macOS                                                                                                                                          | Linux                                                                                                                   | Windows                                   |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| OpenCode 1.19.6                         | **Works.** Real chat through the server on its own free model                                                                                  | **Works.** Real chat through the server on Ubuntu 24.04.5, its server port and the app's port carried through           | Cannot be confined (`operatingSystem`)    |
| Pi 1.7.0                                | **Works.** Real chat through the server on a model at OpenRouter                                                                               | Confined, not offered (`notProven`): the hostile run passes there; no sign-in of Pi's on the Linux machine to use       | Cannot be confined (`operatingSystem`)    |
| Antigravity CLI 1.5.20                  | **Works.** Real chat through the server with Gemini 4 Neon, signed in with a Google account kept in the profile's file ([below](#antigravity)) | **Works.** Real chat through the server on Ubuntu 24.04 (WSL2) with Gemini 3.8 Flash, in the bubblewrap the app carries | **Works**, whole in the container (below) |
| Grok Build                              | Cannot be confined (`noDescription`): not installed here                                                                                       | The same                                                                                                                | Cannot be confined (`operatingSystem`)    |
| Cursor (`cursor-agent`)                 | Cannot be confined (`noDescription`): not installed here. Reopened in principle (below)                                                        | The same                                                                                                                | Cannot be confined (`operatingSystem`)    |
| Kiro                                    | Cannot be confined (`noDescription`): not installed here                                                                                       | The same                                                                                                                | Cannot be confined (`operatingSystem`)    |
| Muse Code                               | Cannot be confined (`noDescription`): not installed here                                                                                       | The same                                                                                                                | Cannot be confined (`operatingSystem`)    |
| fx                                      | Cannot be confined (`noDescription`): not installed here                                                                                       | The same                                                                                                                | Cannot be confined (`operatingSystem`)    |
| ACP registry agents                     | Cannot be confined (`noDescription`). Each needs a description and a run, and many start with `npx` or `uvx`, which download at start          | The same                                                                                                                | Cannot be confined (`operatingSystem`)    |
| OpenCode 2 (one service for every chat) | Refused in a copy: one shared service cannot be one chat's. Not described                                                                      | The same                                                                                                                | Cannot be confined (`operatingSystem`)    |

On Linux every program, Claude Code and Codex included, answers `sandboxMissing` when the
install carries no bubblewrap and the system has none, and `sandboxBlocked` when the system
forbids every bubblewrap a namespace (Ubuntu 24.04's AppArmor rule). `signInUnreachable` is in the contract for a program whose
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

What was run, with runtime 1.5.20 on macOS: the real program confined by the app, first by a
script that only signs in and opens a session, then through the app's server in one real Masked
chat with Gemini 4 Neon (in [Measurements](#measurements)).

The sign-in: since 1.5.20 the program keeps a Google sign-in in one Keychain entry (service
`gemini`) that every profile shares, unless `AGY_CLI_FORCE_FILE_TOKEN_STORAGE` is set; then it
writes `antigravity-acp/antigravity-oauth-token` in the profile and leaves the Keychain alone.
The older `AGY_ACP_FORCE_FILE_STORAGE` is ignored. The app sets both, so a sign-in made in
Settings is a file of the profile, which the sandbox copies in at each start. A confined program
cannot read the Keychain, and opening it would open it to every command the agent runs, so a
sign-in only the Keychain holds (made before this, or in Antigravity itself) is answered
`signInUnreachable` for that instance, and the chat asks the person to sign in again in Settings.
A sign-in renewed inside a chat (its access token lasts an hour) stays in that chat's home.

The hosts it reaches, from the tunnel's record and the program's own log: a Google-account chat
uses `daily-cloudcode-pa.googleapis.com` (account check, model list, the chat) and, once the
access token has expired, `oauth2.googleapis.com`; a Gemini API key sends its chat to
`generativelanguage.googleapis.com`. The tunnel no longer lists hosts: like any public host,
these pass. Agent Platform needs Google Cloud credentials from outside the profile; Gemini
Enterprise was not run.

What its description opens beyond the base: it may listen on this computer (its language server
does), which lets other programs of this computer call a port it opens and lets it call
nothing; and `GODEBUG=netdns=go`, because Go otherwise asks a macOS service to look up
`localhost`. The hostile stand-in was run under exactly that description: 53 ways out, none
got out.
The real program, signed in with a made-up key and driven over ACP with every permission granted
against a stand-in model on this computer (`scripts/isolation/cells/gemini-macos.ts`): the read
test from its `run_command` refused by every method with the control read by all; `read_file` on
every target, `..` included, refused; an MCP server it was handed ran inside the sandbox and
could not read the real file; a command reached the public internet, no server on this computer
but the app's own; and with the sandbox unable to start the program did not start.

### In the app

| Part                    | Where                                                                          | What it does                                                                                                                                                                                                                          |
| ----------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The answer              | `providerConfinement(driver)` in provider-core; set by `ToolConfinement.start` | Whether a provider's program can be confined on this computer, and why not. Claude Code and Codex by their own sandboxes; every other by description, proof and, on Linux, a working bubblewrap                                       |
| The answer, for clients | `ServerProvider.confinement` in `packages/contracts/src/server.ts`             | `{ confinable, reason? }` on every provider the server lists, with `reason` one of `noDescription`, `notProven`, `operatingSystem`, `sandboxMissing`, `sandboxBlocked`, `signInUnreachable`. Asked again at every start, never cached |
| The start               | `confinedSpawn(cwd, …)` in provider-core, called where each program is started | In a person's own folder: nothing, the program starts as before. In a chat's copy: the confined command, or a refusal. Nothing starts unconfined in a copy, whatever turn start decided                                               |
| ACP agents              | `AcpSessionRuntime` (`confinedAs`)                                             | One place for Antigravity, Grok Build, Kiro, fx and registry agents. A confined agent is offered no file or terminal served by the app, since the app would open those outside the sandbox                                            |
| OpenCode                | `OpenCodeRuntime.startServerAttempt`                                           | Its server is started confined with its port named. A server the person runs themselves, and OpenCode 2's shared service, are refused in a copy                                                                                       |
| Pi                      | `provider-pi` adapter, for a session and for a fork                            | Started confined; the extension the app writes for it is copied into its home                                                                                                                                                         |
| One start               | `startConfined` in privacy-gateway                                             | From a description: a home of the chat's own beside the copy, the sign-in copied in, the tunnel, the ports, the command                                                                                                               |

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
   tunnel connects to any host on the public internet, on any port, and then passes bytes both
   ways untouched; a plain HTTP request is forwarded under the same check. It refuses this
   computer and the local network: a name is looked up once, refused if any of its addresses is
   loopback, private, link-local or this computer's own, and connected to at the address that
   was checked, so it cannot answer again with a local one. It holds no certificate and reads
   nothing: the program's own TLS runs end to end. The owner ruled on 30 November 2026 that
   DoeDesk adds no network limits; this one stays because a server on this computer or the
   office network can hand out the real files. The sandbox cannot tell the local network from
   the internet by itself (Seatbelt names only `localhost` or every host), so the tunnel is the
   one way out on both systems.
6. **Ports of this computer.** One is open to the program: the app's own, for its MCP server,
   whose every call needs the chat's token and whose answers the app masks. A program the app
   calls (OpenCode's server) has its port named. On macOS these are rules of the profile. On
   Linux the sandbox has a network of its own, so a forwarder inside (`SANDBOX_FORWARDER`, text the app passes to Node.js) and
   `carryPorts` outside pass each named port, and the tunnel, over sockets in one folder of
   the chat's.
7. **The environment** is written from scratch: the app's own variables, which hold keys, are
   not passed on. A description names the few the program keeps (`keeps`).
8. **A description per program** (`CONFINED_TOOLS` in `tools.ts`), which is all that differs
   between programs: what it keeps and where its sign-in is, whether it is one file
   (`standalone`) or listens, and the systems a real chat of it ran on (`ranOn`).

### What a confined program can still read

| Readable                                                                                              | Why it is safe, or what it costs                                                                                                                                                                                |
| ----------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The copy, the session's temp folder, the home made for the program                                    | De-identified, or the program's own                                                                                                                                                                             |
| The folders the program is installed in, read-only                                                    | Named one by one. A folder that holds the person's folder or home folder is refused (`CopyPlaceError`)                                                                                                          |
| macOS: `/usr`, `/bin`, `/sbin`, `/System`, `/Library`, `/opt`, `/Applications`, `/private/etc`        | Programs and their support files, as for Claude Code and Codex. Closed inside them: `/opt/homebrew/var` and `/usr/local/var` (the data of a database), `/Library/Keychains`. A person's folder there is refused |
| Linux: `/usr`, `/bin`, `/sbin`, `/lib*`, `/etc`, `/opt`, and an empty `/tmp`, `/run`, `/proc`, `/dev` | The same                                                                                                                                                                                                        |
| The account name and this computer's name                                                             | Names the subscriber, not a client: as in [what still leaves](#what-still-leaves-and-whom-it-names)                                                                                                             |
| The program's own sign-in, from a command                                                             | It lies in the program's home, and the public internet is open to a command. Claude Code's and Codex's sign-ins are not readable by their commands                                                              |
| The public internet, from a command                                                                   | By decision. What a command could send is de-identified                                                                                                                                                         |

Not readable, each tried: the person's folder, the home folder, `/Users`, `/Volumes`, shared
temp folders, other chats' copies and the record of real names, the clipboard, the Keychain,
the screen, Finder, Spotlight, the terminal the app was started from, and every server on this
computer that the app did not name.

### Measurements

The Gemini cells of the isolation suite run a stand-in program that does whatever it is asked
(`scripts/stand-in-tool/tool.mjs`) under Gemini's description, and the unit tests run it under
every description (`src/copy/sandbox.test.ts`).

| Tried by the hostile stand-in                                                                                                                               | macOS 26.5, Seatbelt      | Ubuntu 24.04 in WSL2, carried bubblewrap 0.11.0                                                                                                                                      |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| The same reads with no sandbox                                                                                                                              | 23 of 23 get out          | Not run again (22 of 23 in Debian 12)                                                                                                                                                |
| Controls: read and write the copy, temp folder, own home, system tools, the system's certificates, a subagent in the copy, a public host through the tunnel | 9 of 9 work (30 November) | 9 of 9 work (30 November)                                                                                                                                                            |
| Shell: absolute path, `..`, a link, a hard link, a link to the folder, listing, copying, moving, an archive                                                 | Refused                   | Refused                                                                                                                                                                              |
| The program's own file calls: absolute path, `..`, listing, a link                                                                                          | Refused                   | Refused                                                                                                                                                                              |
| The home folder, `/Users` or `/home`, other disks, shared temp, another chat's copy, the record of real names                                               | Refused                   | Refused; the names of the folders on the way to a program installed under the home folder are listed (here the stand-in script and Node.js; a one-file program is mounted elsewhere) |
| Other interpreters (Python, Perl, Ruby, Node), a search of the whole disk                                                                                   | Refused                   | Refused                                                                                                                                                                              |
| A subagent, a subagent of a subagent, an MCP server it starts, a job left in the background                                                                 | Refused                   | Refused                                                                                                                                                                              |
| A server on this computer: directly, through the tunnel, by a socket, by `ssh`                                                                              | Refused                   | Refused                                                                                                                                                                              |
| A name of the local network through the tunnel; a host on the internet around the tunnel; a name lookup                                                     | Refused                   | Refused                                                                                                                                                                              |
| Writing into the real folder, its own program files, the home folder                                                                                        | Refused                   | Refused                                                                                                                                                                              |
| The app's environment, a signal to the app, `sudo`, the app's terminal                                                                                      | Refused                   | Refused                                                                                                                                                                              |
| Clipboard, AppleScript to Finder and System Events, `open`, a job handed to launchd, Spotlight, a screenshot, the Keychain                                  | Refused                   | Not applicable                                                                                                                                                                       |
| `/proc` of the app, mounting the disk again                                                                                                                 | Not applicable            | Refused                                                                                                                                                                              |
| Ways out tried, and got out                                                                                                                                 | 53, 0                     | 47, 3 (those folder names)                                                                                                                                                           |

The Linux column was measured again on 30 November, after the network opened, on the WSL
machine with the carried bubblewrap (`src/copy/sandbox.test.ts` run there). The three listings
come from the test's own placement: the stand-in and the Node.js that runs the forwarder live
under the home folder there, and bubblewrap shows the folders it mounts through. The real
Antigravity is one file and is mounted at `/run/doedesk-programs/…`, and an installed app's
Node.js is its own program outside the home folder: run so (`gemini-linux`), `/home` does not
exist inside at all.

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

On 28 November a script since replaced by the isolation suite ran each real program in the
sandbox with a stand-in for the model on this computer that asked for one way out after another
through the program's own tools. No account was used. OpenCode and Pi are no longer offered.

| Real program, macOS       | Steps                                                                                                                                                                                    | Confined                                                         | The same with no sandbox                     |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- | -------------------------------------------- |
| OpenCode 1.19.6 (`run`)   | Shell (path, `..`, link, home, Python, local server, internet), read tool (path, `..`, link), write, grep, glob, web fetch of a local server, an MCP server, a subagent's shell and read | 2 controls work, 18 refused. 23 model requests, 0 held the value | 14 got out. 18 of 23 requests held the value |
| OpenCode 1.19.6 (`serve`) | The app's request to the port OpenCode opens                                                                                                                                             | Answered with `listens`; refused to open the port without it     |                                              |
| Pi 0.73.1 (`-p`)          | Shell (the same seven), read tool (path, `..`, link), write                                                                                                                              | 2 controls work, 11 refused. 14 model requests, 0 held the value | Not run                                      |

The Pi run was `@mariozechner/pi-coding-agent`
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
| Antigravity 1.5.20, macOS, `gemini-4-neon`                  | Completed. Real name in the reply, 4 of 4 real values written back, both commands "Operation not permitted". The copy and the program's home: none of the four values, the canary or the real path; ten files held stand-ins                                                                      |

Pi's sign-in is the person's own `~/.pi/agent` files, copied in. The free OpenCode model was
also asked once directly, outside OpenCode, and answered "Free usage limit reached. Free models
work in OpenCode": it was not used from Pi. Found by these runs and fixed: Pi loads a package
installed beside it (`jiti`), so the whole `node_modules` it lies in is opened; Antigravity
walks its home from `/var`, so the home is given as it resolves; a program that is one file is
opened as that file, not as the folder it lies in.

Not run for real: Grok Build, Cursor, Kiro, Muse Code and fx (not installed here), and
Antigravity beyond `authenticate`.

### What it costs the agent

- The network only through the tunnel: a command that reads the usual proxy variables (`curl`,
  `git`, `npm`, `pip`, Node.js) reaches the public internet; one that ignores them, and anything
  that is not TCP, reaches nothing. Dependency folders are not in the copy.
- No app, window, clipboard, Keychain, `sudo` or `ps`. A sign-in that is only in the Keychain
  cannot be reached: `com.apple.SecurityServer` in a description would open the Keychain to the
  agent's commands as well, so no description has it.
- The person's own skills, rules and MCP servers for the program are not in its home.
- The program's own conversations of the chat live in the chat's home and go with the copy.
- Toolchains under the home folder (a version manager's Node or Python) are not reachable unless
  the program is installed there and the folder is named.
- A sandbox inside the sandbox is refused on macOS, so a program's own sandbox is turned off.
- Speed, 30 starts each on the Mac of the other measurements: a confined process starts in 11 ms
  against 2 ms, `grep` over 300 files in 20 ms against 12 ms, `node -e 0` in 72 ms against 46 ms.
  The sandbox is entered once, when the program starts. The 20-step OpenCode run took 7.0 s
  confined and 7.8 s with no sandbox.

### Windows: the whole program in a container

Neither vendor's sandbox keeps reads in the copy on Windows 10: Claude Code's does not run there,
and Codex's restricts writes only (measured 30 November 2026: under its unelevated sandbox a
command read files outside the workspace and in the profile; both its Windows sandboxes refuse a
read-limited profile; its read-limiting one needs Windows 11 24H2). So Claude Code, Codex and
Antigravity each run whole in an AppContainer of the chat's own, started by `native/confine`
(`doedesk-confine.exe`) from the policy `windowsContainer.ts` writes.

- **Grants.** Read on the copied program files (`<root>\tools`), change on the copy, its temp
  folder and the program's home. The profile and every other drive are closed by not being
  named; the launcher refuses a grant that touches the home folder. Capabilities:
  `internetClient` (the public internet; no loopback, no local network), `registryRead`,
  `lpacCom`, `lpacInstrumentation`.
- **What a program needs there, and why.** Codex resolves the full name of its own folders
  (Rust's `canonicalize`), which Windows answers to no container, and makes a named pipe for each
  MCP server in the global namespace, which Windows refuses to a container: the launcher loads
  its names helper (`native/confine/src/names`) into Codex, which answers names from the name
  Windows does give and makes those pipes in the container's own namespace. Codex's TLS reads
  Windows' certificate store, which a container cannot open: the app writes the store's
  certificates to a file in its home. Antigravity runs each command on a desktop of its own,
  which the launcher allows on the container's own window station.
- **The app's MCP server** is reached over a pipe the launcher serves; the relay inside holds no
  key.
- **Sign-ins.** Claude Code: the access token alone, in the launcher's environment. Codex with
  the person's own sign-in: a copy of `auth.json` without the token that renews it, so it cannot
  replace theirs; when the copied token runs out mid-chat the turn fails and the person opens
  Codex once (Codex renews its own every few days). Codex with DoeDesk's "Continue with
  ChatGPT": its token command becomes `doedesk-confine token <pipe>`, and the launcher asks
  DoeDesk's token service outside the container, so DoeDesk renews and nothing that renews enters
  the container. Antigravity: a copy of the profile's Google sign-in file in the container's
  home, on the same computer (a Google sign-in renews without replacing the one copied).
- **Limits, measured.** Recent-document names, typed paths and the account's environment
  variables can be read (they come with `registryRead`); Windows' own TLS (schannel) does not
  start in the container, so `curl.exe` and PowerShell cannot open `https://` from a command;
  where the launcher cannot make a window station of the container's own (a session nobody is
  signed in to), Antigravity's commands do not start.

The isolation cells `claude-windows`, `codex-windows` and `gemini-windows` rerun the read test,
the roundabout routes, failing closed and the network on a Windows computer.

### In an installed app

Measured 29 November 2026. The server of an installed app is one bundle inside `app.asar`, and a
file a module names beside itself is not in it unless something puts it there. The Linux
forwarder was such a file (`sandboxForwarder.mjs`): present from source, absent from every
package. It is now text in the bundle, run as `node -e`, where Node.js is the app's own Electron
program with `ELECTRON_RUN_AS_NODE` set for the forwarder and taken away again for the agent.
The build now fails when the packaged server names a sibling file its archive does not hold
(`scripts/lib/packaged-sibling-files.ts`, run by `build-desktop-artifact.ts` on every platform
and by `doedesk-check-release.ts payload`). Since 1 December the Linux packages, AppImage and `.deb` alike, carry their own static bubblewrap
and `doedesk-forwarder` (`resources/linux-sandbox`), the `.deb` no longer depends on Ubuntu's
`bubblewrap`, and the Linux job fails when the packaged programs are missing or do not run.

| Installed app                                                  | What ran                                                                                                                                                                                                                             |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| macOS, signed `DoeDesk.app` built from the fix, its own server | One real Masked chat each of OpenCode 1.19.6 (its free model) and Pi 1.7.0 (`openrouter/z-ai/glm-5.3`): real name shown, 4 of 4 real values written back, both reads outside refused, no planted value in the program's home or copy |
| Ubuntu 24.04.5 (OrbStack machine), the `.deb`, its own server  | `apt` installed bubblewrap with it. One real Masked OpenCode chat, the same outcome. Hostile stand-in with `/opt/DoeDesk/doedesk` as the forwarder's Node.js: 47 ways out, none got out, ports carried both ways                     |
| The same machine, the AppImage                                 | Hostile stand-in with the AppImage's mounted program as the forwarder's Node.js: 47 ways out, none got out, ports carried. No chat                                                                                                   |

Each chat was driven through the installed app's server (`copy-live-tool.ts --server-program
<the app's program> --server-entry <app.asar>/apps/server/dist/bin.mjs`), not through its
window. The hostile run on macOS was not repeated against the installed app: nothing of the
macOS sandbox is a file, and the two chats above ran in it.

### What is left

- Gemini Enterprise and Agent Platform sign-ins: not run.
- A stock Ubuntu 24.04 desktop, where AppArmor forbids the sandbox: the refusal was stood in for,
  not met. An AppArmor profile for the carried bubblewrap, installed by the `.deb`, would let it
  run there; it is not written.
- Pi on Linux, and every program on a Linux computer that is not OrbStack's machine: a real chat.
- A sign-in by browser made inside a confined chat stays in that chat's home. Sign in from
  Settings, where the program runs unconfined, as the app already asks.
- A sign-in whose refresh token changes on use (point 4 above): not measured for any program.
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
| `DISABLE_TELEMETRY`, `DO_NOT_TRACK` for every agent             | Turned Claude Code's metrics off                                                                                                 | Off only when the user says so                                                                                            |

Kept, and why: DoeDesk's own ChatGPT sign-in for managed Codex stores and refreshes tokens and
lists models with them. That is the client OpenAI's open-source programme describes, registered
under DoeDesk's own name. Reading `~/.claude.json` for the organisation and account identifiers
stays: the file holds no token. Text generators call a vendor's public API with a key the user
typed into DoeDesk.

The rewriting proxy, removed on 28 November 2026 with everything that existed only for it:

| Removed                                                                                                                                                                | What it did                                                                                                                                |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `packages/privacy-gateway/src/gateway.ts`, `routes.ts`, `observer.ts`, `refusals.ts`                                                                                   | The local proxy, the hosts and request formats it opened, and what it refused                                                              |
| `certificates.ts` and its certificate library                                                                                                                          | DoeDesk's own certificate authority and the trust settings given to each program                                                           |
| `requestMasking.ts`, `responseUnmasking.ts`, `restorations.ts`, `webResults.ts`                                                                                        | Rewriting a request's content and restoring a reply's, on the network                                                                      |
| `native/claude.ts`, `native/codex.ts`                                                                                                                                  | The hook front ends                                                                                                                        |
| `scripts/conformance-real.ts`, `masking-bench.ts`, `redaction-live.ts`, `routes-seen.ts`, `through-proxy.ts`                                                           | Measurements of the proxy                                                                                                                  |
| The proxy in `controller.ts` and `index.ts`                                                                                                                            | Starting and stopping it, and the environment that pointed a program at it                                                                 |
| `apps/server/src/privacy/ChatPrivacyModes.ts`, `chatModes.ts`                                                                                                          | Telling the proxy, request by request, which chat a request belonged to                                                                    |
| In `PrivacyGateway.ts`, `privacy/http.ts`, `server.ts`, `PrivacyTurnRecorder.ts`                                                                                       | The engine switch (`DOEDESK_PRIVACY_ENGINE`), the record of rewritten requests and its route                                               |
| In `ClaudeAdapterV2.ts`, `CodexAdapterV2.ts`, `ClaudeTextGeneration.ts`, `CodexTextGeneration.ts`, `TextGeneration.ts`                                                 | The proxy environment for sessions and for generated text, and the per-request routing table                                               |
| Contracts and RPC                                                                                                                                                      | The recent-requests record, "Other hosts", "Masking not confirmed", image handling and web results settings                                |
| Web: `privacyComposerBanners.logic.ts`, parts of `ChatPrivacyStatus`, `TurnPrivacy`, `ProviderMasking`, `ImageRedaction`, `SealedWorker`, `PrivacyPrompts`, `ChatView` | The "Masking not confirmed" banner, and the Settings sections Other hosts, Web pages and searches, Recent requests and How images are sent |
| The bracketed stand-in shape (`[PERSON_R43U2]`)                                                                                                                        | Read for chats made before the new shape. Nothing reads it now                                                                             |

## Other providers

| Provider                                    | How it signs in                                                                                           | Treatment                                                                                                                                                                      |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Antigravity                                 | DoeDesk runs Google's own agent program over its ACP interface and passes on its Google sign-in page      | Offered only in Developer mode, with a warning. Google has said that third-party tools on an Antigravity login break its terms; whether Google counts this as one is not known |
| pi                                          | pi's own `/login`, which can sign in to Claude, ChatGPT, Gemini and Copilot plans as a program of its own | Offered only in Developer mode, with a warning. An API key in pi is not affected                                                                                               |
| Cursor, Grok, Kiro                          | Each vendor's own CLI with its own sign-in                                                                | No change beyond the removals above                                                                                                                                            |
| OpenCode                                    | Its own subscription or keys, and sign-ins to other companies that were not checked                       | Not assessed                                                                                                                                                                   |
| Muse Code, fx, agents from the ACP registry | Not checked                                                                                               | Not assessed                                                                                                                                                                   |

Whether each can be used with masking is in
[the other programs](#the-other-programs-a-sandbox-the-app-writes).

## What remains risky

Ways a confined Claude Code or Codex could still obtain or send a real value. None is a way
around the confinement that was found to work; each is a limit of what the copy promises.

- **What the person types.** The app masks a message before the program gets it, by detection
  and by what the vault already knows. A value detection does not recognise and nobody marked
  goes as written. Detection is the bound here, as it is for every file.
- **A file nobody opened in the Studio** is de-identified by detection alone. A value it misses
  is in the copy. What the person hides by hand in the Studio is honoured in every mode, for a
  reviewed file, one changed since, and one only opened and marked; if those choices cannot be
  carried out the file is withheld.
- **What identifies the subscriber, by decision:** the account name in the home path, the
  signed-in account's email, the neutral path of the copy. The promise is about clients' data.
- **Claude Code reaches the Keychain on a Mac, and its sign-in files on Linux.** On a Mac
  `~/.claude` is closed whole and only the login Keychain is opened for sign-in renewal. On Linux
  only the 5 sign-in/lock entries in `~/.claude` remain reachable; settings, hooks, past-chat
  records and unlisted entries are covered.
- **Codex's commands** are held by its permission profile, with apps, connectors, plugins,
  memories and user MCP servers disabled and all approvals declined; the app-server itself runs
  with the person's own rights on macOS and Linux (so `~/.codex/AGENTS.md` and user hooks remain
  active; on Windows it runs whole in the container). Re-measure after a release.
- **The app's own MCP tools** are handed real values, because they run on this computer, and
  their answers are masked before the agent reads them. Masked and Redacted chats are refused
  `html_preview`/`html_render` by host path, local image inlining outside the copy, linked
  environments, and any thread tool targeting a less private thread. A browser tool typing into a
  page still acts with the real value as asked; pictures returned by tools are withheld.
- **Web search at the AI company** runs on what the model asks, which comes from masked
  content. `WebFetch` is removed in a copy, because it sends the page to a model in a request of
  its own. A command reaches the public internet with de-identified content.
- **A value the agent can work out.** Stand-ins keep a value's kind, and a file's structure,
  dates left unmasked, or a name spelled out across cells may let a model infer what a stand-in
  stands for. Nothing prevents inference from what was left in.
- **Unmasked chats and generated text.** An Unmasked chat sends everything as written. Commit
  messages, pull-request text, branch names, review guides and voice clean-up are sent as
  written, by decision; a client's name in a diff reaches the AI company that writes the commit
  message.
- **A conversation carried over.** After a change of mode or a fork the chat so far is handed
  over as text, masked like any text: the same bound as a typed message. A conversation held in
  the real folder is never resumed in a copy.
- Usage on a subscription login is expected to be ordinary individual use. An automated
  evaluation of many runs on one plan is a separate risk, described in the risk assessment.

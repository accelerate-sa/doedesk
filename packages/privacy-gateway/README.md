# Privacy gateway

The package keeps its name; nothing in it stands between an AI tool and its AI company any more.
It de-identifies what an AI tool is given and restores what a person reads. One core decides
what is masked; the copy is the one way it reaches a chat.

| Part                                                            | File                                                                        |
| --------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Core: detection, vault, stand-ins, restoration, refusal wording | `src/core.ts`, `src/pseudonymizer.ts`, `src/vault.ts`, `src/attachments.ts` |
| The de-identified copy, its confinement and its write-back      | `src/copy/`                                                                 |
| De-identifying one file, for the Studio and for the copy        | `src/deidentify/`, `src/redaction/`                                         |
| Sealed documents and the worker                                 | `src/worker/`                                                               |
| The built-in browser's tools                                    | `src/browser.ts`                                                            |

A stand-in is written `DOE_PERSON_FBJD2` (`src/placeholders.ts`): letters, digits and `_`, so it
means itself in a pattern, a shell and a file name.

`src/conformance.test.ts` runs the scenarios against the copy. Results, what was tried before
it and why the rewriting proxy was removed are in
[docs/operations/provider-connections.md](../../docs/operations/provider-connections.md).

## The de-identified copy

`src/copy/` keeps, for one chat, a folder that holds de-identified copies of the files the
person added and nothing else of theirs, runs the vendor's program there unmodified, and carries
what the agent wrote back to the real folder. Nothing is rewritten on the network. The server's
side of it is `apps/server/src/privacy/WorkingCopies.ts`. The design, its limits and its
measurements are in the operations document above; these are easy to get wrong:

- **Never name the real folder in a setting.** Both programs send their sandbox's rules to the
  AI company with every request. `assertConfinable` refuses a folder that could only be closed
  by naming it.
- **Short paths.** Claude Code gives sandboxed commands the shared temp folder when the path of
  its own is long, and the shared one is denied: commands then fail. `newCopyPlace` keeps the
  path at 44 characters or fewer.
- **A manifest is for one copy.** `syncCopy` takes a missing copy file for the agent's deletion
  only while the copy is the one the manifest was written for; `writeBack` deletes nothing when
  the copy is gone or most of it is.
- **What the agent made must be added.** `syncCopy` removes what is not among the selection. A
  caller adds the files write-back created to the selection before the next sync, as the
  server's service does.
- **Write-back plans, then carries.** `writeBack` holds a change it cannot carry exactly, and
  with `hold` carries nothing: each change waits for the person, and goes on waiting through
  later calls until `resolveHeld` settles it. A file is written under a temporary name and
  moved into place, and each move is written to `journal.jsonl` first: call `recoverWriteBack`
  before a sync after a stop, as the server's service does, or a carried file reads as one the
  person changed.
- **An Office edit needs the copy as it was handed over.** `syncCopy` keeps it under `base/`
  in the state folder (a clone where the disk clones). `mergeOfficeEdit` takes a part the agent
  did not change from the person's file, and merges a changed one paragraph by paragraph or
  cell by cell (`officeBlocks.ts`). A block that matches the copy's goes back as the person's
  own, so the comparison may be loose; a block the agent wrote goes back as written, so the
  check that its predecessor lost nothing may not be. When blocks cannot be lined up for
  certain the answer is `unsure` and the part is judged whole: never widen that into a guess.
  A workbook's cells point into its table of strings by number, so the table is merged place
  by place and never reordered.
- **Sweeping.** `/Users/Shared/DoeDesk` is shared by every DoeDesk on the computer. A place
  carries the mark of the server that made it, and `sweepCopyPlaces` removes no other's.
- **Another program.** A third CLI needs a builder of its own beside `claudeCopySession` and
  `codexCopyConfig`, called where that program is started with `workingCopyAt(cwd)` from
  provider-core. The copy, write-back and the session's masking are not specific to a program.

`scripts/isolation/run.ts <cell>|all` is the isolation suite: for each AI tool on each system
(`scripts/isolation/cells/<tool>-<system>.ts`) it runs the read test (`native/readtest`) from
where the tool's commands run, a fixed list of roundabout routes driven by a stand-in for the
model on this computer, a check that nothing runs when the sandbox cannot start, and a network
check. No subscription is used. Run it after a release of any of the three tools.
`scripts/copy-bench.ts <folder>` measures what a copy costs to make and to keep.

A program with no sandbox of its own to set (OpenCode, Pi, Antigravity and the rest) is confined
by one the app writes: `startConfined` in `src/copy/confined.ts` over `confinedCommand` in
`src/copy/sandbox.ts`, Seatbelt on macOS and bubblewrap on Linux, with `startTunnel` as its only
way to the network: any public host, never this computer or the local network. A provider reaches it through `confinedSpawn` in provider-core, where it
starts its program. Things that are easy to get wrong there:

- **A program is added by describing it**, in `src/copy/tools.ts`. No per-program code. It is
  offered to nobody until a real chat of it has run through the server on that operating system
  (`scripts/copy-live-tool.ts`) and the system is named in its `ranOn`.
- **The home folder is never opened.** The program gets a home of the chat's own. Its sign-in
  and what the app hands it are copied in, one way, at each start; nothing is copied back.
- **Nothing the app serves a confined program may open a file or run a command for it.** The
  app is outside the sandbox. `AcpSessionRuntime` offers a confined agent no files and no
  terminal for that reason.
- **The tunnel passes bytes and holds no certificate.** It must never parse, log or change what
  passes; its tests prove a TLS session through it ends at the vendor. It checks the address a
  name resolves to and connects to that address, so a name cannot answer again with a local one.

The Gemini cells of the isolation suite also run a hostile stand-in program (`sandbox.testkit.ts`)
against the sandbox of their operating system.

On Windows no program has a sandbox of its own to set, Claude Code included. The whole program
starts in an AppContainer of the chat's own: `startWindowsContainer` in
`src/copy/windowsContainer.ts` writes a policy and `native/confine` (`doedesk-confine.exe`)
enforces it, behind the same `confinedSpawn`. No administrator is involved at install or at
run time. Things that are easy to get wrong there:

- **Windows closes its null device to every AppContainer**, and only an administrator can open
  it. A program that starts another with "no input" opens `NUL` first, so nothing can be started
  from inside. The launcher gives the container's processes a device map in which `NUL` is a
  pipe it serves. A process does not hand the map on: the launcher gives it to each new process
  of the job as Windows reports it, which is after the process exists.
- **Every folder above the copy must be visible to the container** (that it exists, nothing
  more), or PowerShell starts in `C:\` and relative paths miss. The drive's own top cannot be
  changed without an administrator, and `ProgramData` and the home folder are not the app's to
  open, so `neutralCopyRoot` is a folder at the top of the drive.
- **Disallowing Claude Code's Bash tool takes PowerShell with it.** Both stay, and the
  session's check refuses Bash: Git Bash's runtime makes a shared name a container may not.
- **The sign-in goes in as the access token alone**, read outside and passed in the launcher's
  environment. A container that held the renewing token could replace it and sign the person
  out of their own Claude Code. An expired token is a refusal that says to open Claude Code.
- **The app's MCP server is a relay** (`doedesk-confine mcp <pipe>`): a container has no
  loopback, and the server's key stays with the launcher.
- **The capabilities are the four that were measured.** Without `registryRead` Winsock does not
  start in a less-privileged container; without `lpacCom` and `lpacInstrumentation` PowerShell
  does not. `registryRead` is also why parts of `HKCU` can be read; a deny entry does not
  close them.
- **Windows answers a container no full name of a file** (`GetFinalPathNameByHandleW`, behind
  Rust's `canonicalize`, asks the mount manager) **and makes no named pipe for it in the global
  namespace.** Codex needs both: it resolves its own home, and makes a pipe for each MCP server
  it starts. The launcher loads its names helper (`native/confine/src/names`) into a program whose
  description asks for it: names come from the name Windows does give and the program's own
  drive, and the pipes it makes go to the container's own namespace (`\\.\pipe\LOCAL\`).
- **Codex's TLS reads Windows' certificate store**, which a container cannot open: the app
  writes the store's certificates to a file in its home (`CODEX_CA_CERTIFICATE`).
- **Codex's sign-in**: with the person's own, a copy of `auth.json` without the token that
  renews it; with DoeDesk's "Continue with ChatGPT", its token command becomes
  `doedesk-confine token <pipe>` and the launcher asks DoeDesk's token service from outside.
- **Antigravity runs each command on a desktop of its own**: the job lets the container make
  desktops, which the container's own window station allows. Where the launcher shares its own
  window station (a session nobody is signed in to), Antigravity's commands do not start.
- **Parts of the person's registry stay readable** (their environment variables, names of
  recently opened files, paths typed into Explorer, file-dialog history): Windows opens those
  keys to every packaged app and to `registryRead`. Tried on 2026-11-29, each without effect: a
  deny entry for the container, for the identity all DoeDesk containers hold, for `registryRead`
  and for ALL RESTRICTED APPLICATION PACKAGES, on the key and inherited; and a "no read from
  below" label at medium. A label at high closes the key, but an ordinary account cannot set
  one, and it would close the key to the person's own programs. A child process cannot be given
  another `HKCU`. What is left is taking Windows' own allow entries off those keys, which changes
  them for every packaged app on the account: a decision, not a fix.

A program is offered on Windows only when it is in `WINDOWS_CONTAINER_TOOLS`, after a real chat
of it ran through the server there. The isolation cells `claude-windows`, `codex-windows` and
`gemini-windows` (the first also runs the hostile run, `scripts/confinement-windows.mjs`) are
rerun on a Windows computer after a change to the launcher or a Windows feature update.

## Detection

DoeDesk's own calls (detection, the reading service, the worker) go through the proxy the person
had configured and trust the certificates they had added (`upstream.ts`). An AI tool's process
is given none of this.

### Names of files and paths

A detector reads words, and a file's name joins them: `Sara_AlDossari_bank_letter.txt`,
`KhalidAlOtaibi-diabetes.pdf`. Read as prose, such a name goes out with part of a person's name
in it. So a name is read a second time with its joins opened (a separator, a capital after a
small letter, a letter beside a digit, a change of script), and what is found is replaced where
it stands in the name, which keeps its shape: `DOE_PERSON_X_AlDOE_PERSON_Y_bank_letter.txt`
(`fileNameTokens.ts`, `Pseudonymizer`). A sealed file's name is not read again at all: its kept
label is written (`fileLabels.ts`).

What is taken for a name, in any text that is masked (a message, a tool's result, a command, a
diff): a run of characters with no space, quote, bracket, comma, colon, semicolon, equals sign
or bar, that is one of

- a path: it holds `/` and starts as one (`/`, `./`, `../`, `~/`), ends in one, has two or more,
  or ends in a file type; a backslash parts folders only after a drive letter or a leading `\\`,
  since everywhere else it is an escape of quoted text; a run whose every part starts with a
  digit is a date or a ratio and is left;
- a file's name: it ends in a file type from a fixed list (`.txt`, `.pdf`, `.py`, ...) and no
  `(` follows it, which would make it a call (`rows.map(`);
- a name with no type, as a listing prints a folder: words joined by `_`, each an Arabic word or
  a capital followed by small letters (`Sara_AlDossari`).

Everything else is left as it is: `handleClick`, `user.name`, `MAX_RETRY`, `snake_case`,
`and/or`. Being taken for a name changes nothing by itself. Only a part that joins two or more
words is read again. It is put to the detection service, in the same call as the text it stands
in, when it holds a capital or a letter outside ASCII, or when it is the name of a document
(`.txt`, `.md`, `.pdf`, Word, Excel and the like), which people call after whom it is about:
`quote_helvetia.txt`. That is what a sealed file's label is asked, so a listing masks what a
label would. The rest (`user_service.ts`) are looked up among the values already known. A text
met before is not gone through again unless a value learned since stands in it or in one of its
names.

A name can also write only a part of a value the vault holds whole, which no reading above
finds. Two such parts are looked for among the words of every folder's and file's name, with no
call to the detection service (`knownParts.ts`):

- The serial of a record's number. A record number is a known identifier written as letters and
  then runs of digits, the last of them (the serial) three digits or more: `MNT-2025-8042`,
  `INV-26-701`. A name writes it where a word of the name is the serial and either the number's
  letters stand before it, in any case and with any join (`amendment_mnt_8042.txt`, `MNT8042`,
  `mnt_2025_8042`), or the serial stands apart as a number of its own, exactly one known record
  number ends with it, and it is not a year from 1900 to 2099 (`credit_note_701.txt`). Left as
  written: a middle run (`report_2025.txt`, `invoice_26.txt`), a longer number that holds the
  serial, digits inside a code (`3a701e`), a serial two known numbers share, and any number in
  prose.
- The first words of an organisation's name, in any case: `quote_meridian_crest.txt` for
  "Meridian Crest Reinsurance Holdings". The first word has four letters or more and is not one
  many organisations start with ("National", "Saudi", "Bank"); an article counts with the word
  after it (`al_rajhi`, `alrajhi`); a body named for what it does ("Placement Committee") is
  not looked for. A word that several known names start with gets a stand-in of its own.

The part gets the stand-in of the whole value, in the name only: it does not become a spelling
of the value, so the same number in prose is left, and the name comes back as it was spelled.
When a sealed file's label is made, the record numbers of the file's own text count as known.
One the vault does not hold gets the stand-in the worker gives that identifier and stays a
sealed value; its part of the label is turned back in what a tool is run with too, since a
tool finds the file by its name.

On the way back the name is given as it was spelled: a stand-in's value is "Khalid Al Otaibi",
the path wrote `Khalid_Al_Otaibi`, and a tool has to be run with the path. The names met are
kept in memory with their stand-ins for that, the newest four thousand.

### Images

`src/redaction/` turns an image into the image that is sent. It opens the file as plain pixels
(no metadata, no alpha, first frame, EXIF orientation applied), asks the reading service where
each word is, covers every word of a detected or known value and every word it cannot trust,
writes the value's stand-in on the box, reads the result again, and sends it only if nothing
that should be hidden is legible. Anything else ends in the masked text of the image or in the
withheld note, never in the image as it came.

QR codes and barcodes are decoded on this computer (`src/redaction/barcodes.ts`) and covered
when what they hold names someone or opens the document: a verification link, a link to a
record, an identifier, a ZATCA invoice. A code that decodes and holds none of that is left open,
and reported. If the decoder cannot be loaded the image is not sent.

The rules, the measurements behind each number in `DEFAULT_REDACTION_POLICY`, what still leaks
and what is not covered at all (faces, signatures) are in
[docs/operations/image-redaction.md](../../docs/operations/image-redaction.md).
`src/redaction/fixtures/` holds recorded answers of the real reading and detection services for
made-up documents; `scripts/redaction-corpus.ts` records them.

## De-identifying files

`src/deidentify/` makes a de-identified copy of a file a person chose: `.txt`, `.md`, `.png`,
`.jpg`, `.jpeg`, `.webp`, `.pdf`, `.csv`, `.xlsx`, `.docx`, `.pptx`. Legacy `.doc` is refused.

- **Two steps, a person between them.** `deidentifyFile` finds what is in a file and returns a
  layer (`layer.ts`): one item for each value found, with where it is and what is to be done
  about it. `applyLayer` and `exportDeidentified` write the copy. The file itself is never
  written to. A layer holds real values, like the vault, and stays on this computer.
- **Mask or redact.** A masked value gets a stand-in and goes to the vault; a redacted one
  becomes `[REDACTED]` or a black box and goes nowhere. Finding makes no stand-in
  (`Pseudonymizer.find`): the vault is written only when a layer is applied, and only for
  masked items, so a redacted document leaves nothing behind. The document has a mode and each
  item may differ from it, `keep` included.
- **A PDF is its pages as pictures** (`pdfPages.ts`). A PDF's own text is not what a person
  sees: Arabic is stored in drawing order and a filled form keeps its answers in annotations.
  Each page is drawn here with pdf.js, read like any picture, and the copy is a new PDF made of
  the painted pages only: no text layer, annotation, link or metadata is carried over.
- **Office files are edited in place** (`formats/ooxml.ts`): only the characters that change are
  rewritten in the XML, so layout and styles come out as they went in. Embedded pictures go
  through the same reading and painting as any picture. An `.xlsx` cell is rewritten in the
  cell and its old shared string blanked.
- **An edited file makes its layer stale** (`reconcileLayerOnFileChange`): the layer is kept by
  project and path, compared by content hash, and a person's choices and marks are carried over
  where they still hold.

Three things to know before wiring it in:

- `pdfjs-dist`, `@napi-rs/canvas`, `zxing-wasm` and `jszip` are loaded on first use and read
  files from their own packages (fonts, WebAssembly). A packaged server has to ship them as it
  ships `sharp`.
- Every picture and every PDF page is one call to the reading service (`verify` is off here: a
  person reviews the result). Without a reader, pictures and pages are checked for codes only
  and hidden whole until a person opens them.
- A layer's `warnings` name what was not checked: drawings that are not pixels in Office files,
  and an `.xlsx` file's comments, drawings, pictures and pivot tables.

## Sealed documents and the worker

`src/worker/` holds what `ask_documents` and `fill_sealed` do: the encrypted store, the worker
client (Chat Completions or Responses, any OpenAI-compatible address), the checks of each answer
against the document, the interpreter for the agent's programs, the sealing of values, the count
of answers given in clear and the record of them. A sealed file is never in a copy; a text
that holds wording of a sealed document is not handed to an agent (`withholdSealedText`).

The decisions and their reasons are in `docs/internals/sealed-documents.md`.

## What a turn is told

`src/turns.ts` adds up, chat by chat, what the app did for a turn in a copy: messages not handed
over because they could not be checked, the distinct stand-ins in what the agent was given (its
message and the copy's files), files that could not be put in the copy, and whether the chat was
redacted. The server takes a chat's share when a run ends (`takeTurn`). The stand-ins of the
last 500 turns are kept in `turns.json` beside the vault, so the app can show each beside its
value; that file holds no value. Nothing here says what detection missed, and no screen may word
it as if it did.

## Evaluation switches

`DOEDESK_EVAL_EVENTS_FILE`, `DOEDESK_EVAL_WORKER_FILE`, `DOEDESK_EVAL_WORKER_UNCHECKED`,
`DOEDESK_EVAL_WORKER_FREETEXT`, `DOEDESK_EVAL_BROWSER_AT_SOURCE` and
`DOEDESK_EVAL_SEALED_ASK_FREELY` are read by the server at start, never from settings. The files
they name hold confidential text.

# Privacy

DoeDesk keeps personal data away from the AI model. Before your AI is given a message or a file,
names, phone numbers, IDs, emails, IBANs, addresses and organization names in it are replaced
with stand-ins such as `DOE_PERSON_FBJD2`. The model works with the stand-ins. What you read in
the chat and what lands in your folder has the real values, put back on your computer.

## How it works

- Your AI works in a de-identified copy of the files you give a chat, and the operating system
  keeps it there: it cannot open your real files. See
  [Working on a de-identified copy](#working-on-a-de-identified-copy).
- DoeDesk changes nothing on the way to the AI company. There is no proxy between your AI tool
  and its company and no certificate to trust: the tool sends its own requests, as it would
  without DoeDesk, and what it has to send already holds stand-ins.
- The table that maps real values to stand-ins is the vault. It is a file in the DoeDesk data
  folder (`privacy/vault.json`) and never leaves the computer. Stand-ins are random; one cannot be
  turned back into a value without the vault.
- If a message or a file cannot be checked, for example because the detection service is
  unreachable, it is not given to your AI. The chat says what happened and what to do, and you
  send your message again. Nothing is ever sent unchecked instead.
- If your computer is set to use a proxy (`HTTPS_PROXY`, `NO_PROXY`), DoeDesk's own calls to the
  detection service, the reading service, the worker and DoeDesk Cloud go through it. A host
  named in `NO_PROXY`, and an address on this computer, is reached directly.
- The names of files and folders are checked too, wherever they are written: in your messages
  and in the copy. A person's name joined to other words by underscores, hyphens or capital
  letters, as in `Sara_AlDossari_bank_letter.txt`, is found and replaced, and the name is put
  back exactly as it was on your computer. So is the part of a company's name or of a record
  number that DoeDesk already masks: `quote_helvetia.txt`, or `amendment_mnt_8042.txt` for
  agreement MNT-2025-8042.
- Usage reports that AI tools send to their vendors are theirs, and DoeDesk does not touch
  them. They hold timings, counts and the names of tools. Claude Code's reports can be switched
  off in **Settings → Privacy → Advanced**.

**Settings → Privacy** shows whether masking is on and the folder's sealed files. What few
people change is under **Advanced**: who reads sealed files, masking per AI company, and the
vault.

### When a word is masked that should not be

A detector can take an ordinary word for a name. DoeDesk leaves the words of code and the names
of files in your project alone, but other words can still end up in the vault. To stop that, open
**Settings → Privacy → Stand-ins on this computer**, show the list, and choose **Stop masking**
next to the word. From the next request the word is sent to the AI as written, in every
conversation, including earlier messages of a conversation that is still open. Its old stand-in
still turns back into the word if the AI writes it. What was already sent cannot be taken back,
so do this only for words that are not personal. **Mask again**, under **No longer masked**,
undoes it. Values of sealed files cannot be released.

### Web search

In a Masked or Redacted chat your AI can search the web through its AI company, which runs the
search on what the model asks. It cannot fetch a page itself, and the commands it runs have no
network. What it asks for was written from de-identified content, so it holds stand-ins.

### The built-in browser

A page an agent opens in DoeDesk's own browser can be full of other people's details: a CRM, a
webmail inbox, an admin console. What the browser tools hand the agent is de-identified in the
chat's mode before the agent's program ever holds it, in every mode of connection and for every
AI tool: stand-ins in a masked chat, `[REDACTED]` in a redacted one. In a masked chat the agent
types a stand-in and the real value goes into the page, on the site it was read from or on your
own computer or network. See [Built-in browser](./browser.md#in-a-masked-or-redacted-chat) for
the rule and its limits.

## Choosing how a chat is sent

Not all work is confidential. Beside the message box, each chat has three modes:

- **Masked.** What this page describes: each value found is replaced with a stand-in, and put
  back in the reply on your computer. A chat is masked until you choose otherwise.
- **Redacted.** Each value found is sent as `[REDACTED]` instead of a stand-in, in what you
  type, in files and tool results, and as the label on a covered part of an image. The AI holds
  nothing that could be turned back into the value, so nothing is put back: where it refers to
  a redacted value, the reply says `[REDACTED]`. DoeDesk still remembers the value on your
  computer, so that it is found again.
- **Unmasked.** The chat is sent to the AI company as written, as it would be without DoeDesk.
  Nothing is replaced and nothing is put back.

The mode belongs to the chat. It is kept with the chat on the computer the chat runs on, so it
is the same after a restart and from every device, and other chats are not affected: a masked
chat stays masked while an unmasked one runs beside it with the same AI tool. A change holds from
the chat's next request. A new chat starts in the mode you used last. While a chat is unmasked
the control is tinted, and so is the shield beside it.

- The first time you choose **Unmasked**, DoeDesk asks once and says what it means. After that
  it switches without asking.
- An unmasked message sends the chat's earlier messages again, as written: every request
  carries the whole chat. Switching a chat that was masked to **Unmasked** sends its earlier
  values to the AI company with the next message. Switching back does not take them back.
- Sealed files stay sealed in every mode. In an unmasked chat a passage copied from a sealed
  file is still taken out, and a sealed value still reaches the AI as its stand-in. That
  stand-in is not put back in an unmasked chat's reply: you read the stand-in.
- **Review before sending** does not hold up an unmasked chat. In a redacted chat a file opens
  in the De-identification Studio set to redact, and the Studio's own Mask or Redact choice
  follows the chat. What you chose for single values stays.
- Only you choose the mode. Agents have no tool for it. A chat an agent starts takes the mode of
  the chat that asked for it, never a less protected one, and a scheduled task's chat is masked.
- The three modes are offered for Claude and Codex, whose requests say which chat they belong
  to. Other AI tools send requests DoeDesk cannot tell apart by chat, so every chat of theirs
  is masked; to use one of them as written, switch it off under **Settings → Privacy →
  Advanced**, which the chat then shows as **Unmasked** and says where it is set. A request
  DoeDesk cannot place in a chat is always masked.
- Where the composer is narrow the control is one chip; click it for the three modes. The
  command palette has them too. On a phone the mode is shown above the message box and changed
  on a computer; a chat started on a phone is masked. A chat that runs on another computer shows
  its mode here and is changed there.

## Working on a de-identified copy

Every Masked and Redacted chat works this way: your AI works in a de-identified copy of your
files, and the AI company's own program runs there untouched. A turn's **Privacy in this turn**
says **Your AI worked on a de-identified copy**. An Unmasked chat has no copy: your AI works in
your real folder, as it would without DoeDesk.

What your AI can read:

- Only what you add to the chat. A file you attach, a file or folder you name with `@` in a
  message, and files your AI made in earlier turns. A folder comes with everything in it, and
  each file is checked for personal details once before your AI sees it, so a large folder takes
  a while the first time.
- You can give a chat files, or the whole folder, before you send its first message. Nothing is
  read or sent when you choose: each file is checked when the message is sent. The whole folder
  stays one choice and is kept current, so a file you add to the folder later joins before the
  next turn and one you remove leaves. A chat you never send keeps its choice for a week.
- Adding a folder does not open its files for review one by one. A file you opened in the
  De-identification Studio goes in as you decided there; every other file is checked for
  personal details automatically. The chat's file list says how many of a folder's files came
  from a review you confirmed, and lists any file that was held back with the reason.
- Before a message gives your AI files it has not been given before, DoeDesk stops once and
  shows you what will be given and how many personal details were found in each file. **Review**
  takes you through the files in the De-identification Studio; **Send** sends with what was
  found automatically. A whole folder is summed up in a line, with how many of its files you
  have reviewed already. Files the chat already has do not bring the stop back, except a file
  you reviewed that has changed since: it is shown once more.
- You choose what happens for each folder, in **Review files**, under **Before a message gives
  your AI new files**: **Ask me each time** is how every folder starts; **Always require my
  review** leaves no sending without it, and a turn then does not start while a file in the
  folder is unreviewed; **Do not ask** sends without stopping.
- For a chat that runs on another computer you are connected to, the stop names the files and
  folders that will be given and offers **Send** and **Cancel**. Their files cannot be opened
  for review from here: they are checked automatically on that computer, and you review them in
  DoeDesk there. From here that folder's choice cannot be read, so the stop is shown each time;
  **Always require my review** is still kept by that computer.
- A message sent from the phone, and a chat that an agent or a schedule starts, is not stopped:
  its files are checked automatically, and only **Always require my review** holds it.
- It cannot look through the rest of your folder, and is not told what else is there. When it
  needs a file you did not add, it asks you for it.
- A file you opened in the De-identification Studio goes in as you decided there: your choice
  for each value, and every word you marked yourself, whether or not you confirmed the review.
  In a redacted chat every value you chose to hide is removed instead of replaced.
- A file that cannot be de-identified is not given to your AI: a kind of file DoeDesk does not
  read, one that is too large or opens only with a password, one with a part that could not be
  checked. A folder is copied up to 20,000 files and 2 GB; the rest is left out. **Privacy in
  this turn** lists them under **Not given to your AI**, with the reason.
- A file you change between turns is de-identified again before the next turn. What you chose
  in the De-identification Studio is kept wherever the value still stands in the file,
  including a word you hid by hand. A choice you make in the Studio after your AI was given a
  file takes effect at the next turn. What your AI already read, it has read.
- A fork of a chat gets a copy of its own, with the files the chat had been given. Two chats on
  the same folder each have their own copy, and neither sees what the other was given.
- Sealed files are never in the copy. Your AI asks about them as before.

What is different while it works:

- Stand-ins look the same as elsewhere, such as `DOE_PERSON_FBJD2`, and appear in file names
  too. You read your own names and values, and your own file names, in the chat.
- Its commands have no internet access, and it cannot open web pages. Web search still works.
- A program installed in your home folder, such as a language runtime from a version manager,
  will not run for it: it can read system folders and its own working folder only.
- Your own MCP servers are off in such a chat. DoeDesk's own tools stay.
- Your folder does not change while a turn runs. When the turn ends, what your AI edited,
  created, renamed and deleted is carried to your folder, with your real values in it. The
  turn's diff and undo work on your folder as they do in any chat.

In the **Supervised** permission mode nothing reaches your folder until you approve it. When the
turn ends, each change your AI made is listed under **Changes waiting for you**, with your file
as it is and as it would be, in your own values. Approve them all or one by one, or discard the
ones you do not want. That is the one time you are asked: what your AI does inside the copy,
commands and edits alike, needs no approval in any mode, because it cannot reach your files. In the other modes the changes are carried over when the turn
ends.

Your file is never written over without a word. A change waits for you, and your file is left
as it was, when:

- you changed, moved or deleted the file after your AI got its copy (saving it in Word while
  your AI worked counts, and so does another chat that changed it first);
- your folder already has a file with the name your AI gave a new one;
- the file is open in Word, Excel or PowerPoint, is read-only, or its drive cannot be reached;
- your AI edited a PDF or a picture, where real values cannot be put back;
- your AI changed a paragraph or a cell of a Word, Excel or PowerPoint file from which a value
  had been removed and not replaced by a stand-in, or changed a picture that had been partly
  covered;
- it removed most of the files it was given.

Each waiting change says which of these it is and offers what fits: **Use the AI's version**,
**Discard the AI's version**, which puts your own file back in its copy, or **Save as a new
file**, which keeps both: your file stays as it is and the AI's version is written beside it as
`name (AI version)`. A change you leave waiting keeps waiting through later turns, and your AI
keeps working on its own version meanwhile. Deleting the chat discards what is still waiting.
The privacy mode cannot be changed while changes wait: settle them first.

An edit of a Word, Excel or PowerPoint file is carried into your own file paragraph by
paragraph and cell by cell. What your AI did not touch is your file's, unchanged: every other
paragraph and cell, with any value you redacted still in it, and styles, comments, tracked
changes, charts and pictures. A paragraph or a cell your AI changed gets your real values back
in place of its stand-ins. So you can redact an account number in a contract and ask for an edit
to another clause: the clause is edited in your file, and the account number is where it was.

What waits instead is a change to the very paragraph or cell that had a value removed: a
removed value is kept nowhere, so it cannot be put into the AI's new wording. The waiting change
shows which paragraph or cell that was. In a Redacted chat every personal value is removed, so
this applies to each paragraph that held one: an edit to a paragraph with no personal value in
it is carried over, and an edit to a paragraph that named someone waits, with **Save as a new
file** as the way to keep it. Use a Masked chat for a file you want edited in place.

What became of each change is kept with the chat: applied, discarded, or saved as a new file
and under which name, and when. You see it on every device that shows the chat. The list holds
the last fifty and goes when you delete the chat.

A change you apply after its turn has ended is added to that turn: the turn's diff shows it,
and undoing the turn takes it back.

The copies are on this computer, in `/Users/Shared/DoeDesk` on a Mac, a folder named
`DoeDesk-…` at the top of the system drive on Windows (`C:\DoeDesk-1a2b3c4d`, which only your
Windows account can open) and `/var/tmp/doedesk-…` on Linux, one folder for each chat. A copy takes about as
much disk as the files you added to its chat. It is removed when you delete the chat. On Windows the whole folder is removed once no chat
uses it, and when you uninstall DoeDesk. If you
delete the folder yourself, the copy is made again at the chat's next turn, and your own files
are not touched.

The three modes are three folders. Masked is a copy with stand-ins that are put back, Redacted
a copy with `[REDACTED]` and nothing to put back, Unmasked your real folder with no confinement,
as without DoeDesk. When you change a chat's mode, your AI starts over in the other folder: it
gets a summary of the chat so far, de-identified for the new mode, and the chat shows **Privacy
mode changed: context carried over**. The files you added stay added. Switching to **Unmasked**
sends that summary with your real values.

What the AI company still learns about you, not about your clients: the account name of this
computer, which is part of the path of your home folder, the email address you signed in to the
AI tool with, and that the work happens in a folder called `/Users/Shared/DoeDesk/…`. DoeDesk
does not hide these.

A chat's title is written from your message as your AI was given it, with stand-ins, and shown
to you with the real values. Commit messages, pull-request text, branch names and voice clean-up
are sent as written: DoeDesk does not treat them as client data.

## Seeing it in a chat

- Beside the message box, a small shield says where this chat stands: its mode (**Masked**,
  **Redacted** or **Unmasked**, which it also reads while de-identification is off, or off for
  this AI tool), **Unconfirmed** (DoeDesk has not been tested with this AI tool, or could not
  confirm the chat's last turn), or **Held** (requests are held back, for example until
  de-identification is set up). Click it for the reason.
- Under each answer, a small badge says what DoeDesk did for that turn, such as **De-identified
  · 4** for four values replaced, **Redacted · 4** for four values removed, or **Unmasked** for
  a turn sent as written. It stays on the turn however the chat is sent later. Rest the pointer
  on it for the sentence, and click it for the values by kind. **Show real values** puts each real value beside its stand-in. The real values
  are read from the vault on the computer the chat runs on.
- When the AI asked about sealed files in a turn, the badge adds a lock and their number. Click
  it for each of those files with its handle, and each answer that reached the AI as it is with
  the question that was asked. On another computer the files show by handle only: their names
  and the answers stay on the computer that holds them.
- The counts are of what DoeDesk found and replaced. They say nothing about a detail it did not
  recognize, which was sent as written. Each turn sends the whole chat again, so a value from an
  earlier message is counted in later turns too.
- In your messages and in the replies, a value that a turn sent as a stand-in has a faint tint
  once the turn has finished. A redacted turn sent no stand-in, and an unmasked turn sent the
  earlier messages as written, so neither leaves a tint. Rest the pointer on it, or tap it, to see the stand-in the AI
  company received and its kind. The tint changes nothing in the text: what you select and copy
  is exactly what was written. A chat that runs on another computer, and a shared chat, show no
  tint: the real values stay on the computer the chat runs on.

## Seeing it in a file

Open a text file, a table, a PDF or a spreadsheet in the file panel and press the shield in the
panel's header, **Highlight what DoeDesk replaces**. The values in the file that DoeDesk has
replaced before are tinted; the pointer shows the stand-in sent in each one's place. The switch
stays as you leave it.

The highlight shows only values DoeDesk already knows. It does not check the file: that happens
when an agent reads it, and anything DoeDesk does not recognize then is sent as written. A file
with nothing highlighted is not a file with no personal details.

Scanned pages and images have no text to highlight. Settings → Privacy → **What was sent in
place of files** shows the copies that were sent in their place. In a web browser, PDFs open in
the browser's own viewer and are not highlighted; the desktop app highlights them.

## Word, PowerPoint and Excel files in the De-identification Studio

The Studio shows a Word file as its pages, a PowerPoint file as its slides and an Excel file as
its sheets, with every value DoeDesk found marked where it stands. Click a mark to mask it,
redact it or keep it, or select words to mark them yourself. The copy DoeDesk writes is the same
file with those values replaced.

A file holds more text than its pages show, and DoeDesk searches all of it:

- **What a deck's master and layouts put on every slide**, such as a "Confidential" line that
  names a client. It is marked on each slide that shows it and listed once: one choice changes
  every slide.
- **Charts.** The title, the axis titles, the names of the series, the labels and the values are
  marked on the chart itself. Column, bar, line, pie and doughnut charts are drawn; another
  kind is shown as a box that names the kind and the title. The workbook a chart was drawn from
  travels inside the file. A value you hide on the chart is hidden in that workbook too, and
  anything found only in the workbook is listed under **Also in this file**.
- **Diagrams** (SmartArt), drawn as their shapes in a deck and as their words in a Word file.
- **Comments, headers and footers of every section, footnotes, text boxes, field codes, deleted
  text that is still tracked, watermarks and the descriptions of pictures.**
- **Who the file says wrote it**: the author, the last person to save it, the manager and the
  company in the file's properties, and the name on each comment and tracked change. These are
  listed whether or not a detector knows the name, and one name is one item wherever it stands.
  The same name is then marked everywhere else in the file: in a footer, in a chart's legend, in
  a picture. So is a name under a column header such as "Full Name".
- **In a workbook, what stands beside the cells**: the names of sheets, formulas, named ranges,
  comments, text boxes, link texts and page headers. A sheet whose name is hidden is renamed in
  the copy, and the formulas and charts that point at it still work.
- **The addresses of links.** A link whose address is hidden leads nowhere in the copy.

Text that is drawn nowhere, such as a picture's description or a chart's source, is listed
under the page or slide, or under **Also in this file**, once something in it is found or marked.

The copy also leaves out the small picture of the first page that Office saves in a file, and a
workbook's printer settings, which name a printer and often a computer.

A file you reviewed with an earlier version of DoeDesk comes back as **Changed** and is searched
again, because that version did not read all of the above. Your choices for values that are
found again are kept.

What DoeDesk cannot read in a file, it says: the Studio shows that some parts could not be
checked. That covers a drawing that is not made of pixels (EMF, WMF), a file of another kind
embedded in the document, and pictures inside an embedded workbook.

## Finding the names

Fixed-format identifiers (phones, national IDs, IBANs, emails) are found on your computer.
Names, organizations and addresses need a detection service. Choose one in the welcome page or in
**Settings → Privacy**:

- **DoeDesk Cloud.** Sign in with an account. The text being checked is sent to DoeDesk Cloud for
  detection and is not stored there.
- **Your own service.** Enter its address. Text is sent only to that address.
- **Without masking.** Nothing is checked or replaced: messages and files reach the AI as
  written. You can turn masking on later in **Settings → Privacy**.

### Choosing each service

**Settings → Privacy** lists three services, and each is chosen on its own, with or without a
DoeDesk Cloud account:

- **Document reading** turns scanned pages and images into text: DoeDesk Cloud, Azure AI Document
  Intelligence, DEEP.SA, Reducto, Mistral OCR, Google Cloud Document AI, AWS Textract, or your
  own service.
- **Entity detection** finds names, organizations and addresses: DoeDesk Cloud, Microsoft
  Presidio, Azure AI Language, AWS Comprehend, Google Cloud Sensitive Data Protection, a model
  behind an OpenAI-compatible address, or your own service. **Local rules only** sends nothing
  anywhere and finds the fixed-format identifiers alone: names are not masked.
- **Sealed files model** is the worker (see Who runs the worker).

So you can stay signed in to DoeDesk Cloud for reading and use your own detection, or use no
account at all. Text and files go only to the service chosen for that step. A service with an
address or a key is asked one small test question before it is saved, and is not saved if it
does not answer; **Test** asks again at any time. A key you saved is never shown again: leave
its field empty to keep it.

With a worker connected (see Sealed files), a second check can be switched on in **Settings →
Privacy → Advanced**. The worker then reads each message before it is masked and finds reference numbers,
districts and similar details that point to a person. Messages then go to the worker as written,
through DoeDesk Cloud when the worker is the one it hosts, and replies start a little later. It
is off unless you switch it on.

### Running your own service

Any HTTP service that answers these two calls works. A bearer token is optional.

`POST /v1/detect`

```json
{ "texts": ["Applicant: Khalid Al-Otaibi, phone 0551234567."] }
```

answers one result per text, in order:

```json
{ "results": [{ "entities": [{ "start": 11, "end": 27, "kind": "PERSON" }] }] }
```

`start` and `end` are offsets in UTF-16 code units, as in JavaScript strings. `kind` is one of
`PERSON`, `ORG`, `LOCATION`, `ADDRESS`, `PHONE`, `EMAIL`, `ID`, `IBAN`, `ACCOUNT`, `DATE`, `URL`,
`OTHER`. DoeDesk sends at most 25 texts of at most 4,000 characters per call.

`POST /v1/ocr` (optional) takes an image or PDF as the request body, with its media type in
`content-type`, and answers `{ "text": "..." }`. Without it, images and PDFs are withheld.

## Sealed files

Masking hides names inside text the model still reads. Sealing keeps a whole file away from the
model. A sealed file is stored encrypted in the DoeDesk data folder. Its contents are never sent
to your AI company. What is sent about it is a short handle such as `DOC_3` and a label, so the
agent can tell your files apart (see "What your AI company is told about a sealed file" below).
When the agent needs something from the file, a small second model, the worker, is sent the file, reads it whole and answers typed questions: a date, an amount, a yes
or no, one of a list of options, or the rows of a table such as an invoice's line items. You
connect the worker: a model on your own server, or a hosted service you have a key for. An
organization can instead take a worker that DoeDesk Cloud manages in its region, under an
agreement (see Who runs the worker).

- Each answer must come with the passage that states it, and DoeDesk checks that the passage and
  the value are in the file before using them. An answer that fails the check is not passed
  on.
- Numbers, dates and reference numbers reach the agent's model as stand-ins. To compute with
  them the agent writes a small program, which DoeDesk runs on your computer over the real
  values, including Hijri dates and Arabic-Indic digits. The results come back as stand-ins too,
  and the model is shown only what the program asks to be shown: a yes or no, such as "late",
  or which of a few answers written in the program a result is, such as "high" or "low". The
  agent can also keep a yes-or-no or a category sealed when it needs it only for the
  calculation.
- The real values appear in what you read and in the files the agent fills in for you. A
  finished file shows in the agent's reply with **Open** and **Save**; it is kept in the DoeDesk
  data folder, not in your folder, so the agent cannot read it back. Saving it puts a copy where
  you choose. Finished files are also listed in **Settings → Privacy**. The real values are never
  put into a command or another tool call.
- A yes or no, a choice from a list and "not stated" reach the agent's model as they are. Each
  sealed file gives a limited number of such answers, and every one is kept for you: **Settings →
  Privacy → Show answers** lists which file was asked, what was asked, the answer and when,
  and every program the agent ran with what it was shown. A program counts against every
  file it was run over: once, and once more for each yes or no it shows (a choice among
  several answers counts as the yes-or-no answers it takes). Past the limit the agent is told so;
  reset it there if the work is legitimate. The limit stops a file being read out wholesale.
  It does not stop an agent
  that sets out to learn one short value, such as an identity number, from a few dozen
  questions; the list of answers is where you would see that.
- A sealed value cannot be put into a command or a tool. Work that has to feed real values into
  another program needs those files masked rather than sealed.

### Sealing and unsealing a file

Seal a file where you meet it: right-click it in the folder's file list (or use the row's menu
button) and choose **Seal…**, press the seal button in the header of an open file, or press
**Seal** on a file or an image you attached to a message. A PDF or an image is read by your reading
service first, as it is for masking, and the worker reads that text. With a DoeDesk Cloud
account the reading service is DoeDesk Cloud, in Saudi Arabia, whichever worker you use, unless
you chose another under **Document reading**. A file
you only mentioned with `@` is sealed from the file list, from its header, or from its chip in
the message.

The first time you seal, DoeDesk says in a few lines what sealing does and where sealed files
are read: your own server's address, or DoeDesk Cloud and your region's worker. **Details**
holds the rest: the name your AI company will receive, the box for a neutral label, and your
account's region with **Change** beside it. After you confirm once, **Seal** seals the file at
once, and the notice that follows has **Undo**, which unseals it. The neutral-label choice you
made last is used until you change it. DoeDesk remembers this on your computer, not in the
browser, and asks again when someone else reads sealed files: another server, region or operator.

The question comes back, with the one sentence that matters, only when sealing would leave
something your AI can still read: Git holds earlier versions of the file, chats already read it,
or only the attached copy can be sealed while a file in the folder stays readable. Several files
at once and a folder always ask first. If nobody is connected to read sealed files, DoeDesk asks
for your own server's address first. An account that has DoeDesk Cloud's worker can choose it
there instead.

### What your AI company is told about a sealed file

The agent is told each sealed file's handle, a label for it, where it was, and whether it can be
asked about yet. All of that reaches your AI company. The file's own name does not.

- **The label is the file's name with what the detection service finds in it replaced by
  stand-ins**: a person's name, an ID number, a phone number and the like.
  `Adel_AlAmri_1293040015_PulmonaryEmbolism.txt` is sent as
  `DOE_PERSON_K2M4P_DOE_ID_8AXB8_PulmonaryEmbolism.txt`. A number that is none of these is sent as
  it is: `leave-request-0412.txt` and `salary-review-2026.txt` keep their names. The exception
  is the last number of a record number written in the file itself: `amendment_mnt_8042.txt`,
  whose text names agreement MNT-2025-8042, is sent as `amendment_DOE_ID_7QK2M.txt`. That is
  found when the file is read, so the confirmation before sealing may still show the number;
  the label under the file in **Settings → Privacy** is the one sent. DoeDesk looks
  for these values in the name
  as you wrote it and with its joined words taken apart, so a name joined by underscores,
  hyphens, dots or capital letters is found too. The folders in the file's former path, and the
  path of a sealed folder, are checked in the same way.
- **Masking hides who, not what.** Everything else in the name is sent as it is: a diagnosis,
  the name of a deal, the kind of document, a date, a reference number. In the example above
  the diagnosis is still sent.
- **You can send a neutral label instead**: the handle and the file type, such as `DOC_3.txt`,
  and nothing of the name or the path. Under **Details**, the confirmation shows the label that
  will be sent, with a box to send only a neutral label: for the file, for all the selected
  files, or for a folder. Your choice stays the default for files you seal later. For a folder the choice also holds for files that arrive later, and
  the folder's own path is still sent, masked, because the agent can list the folder anyway.
  You can change a sealed file's label afterwards in **Settings → Privacy**, under the file.
- With a neutral label the agent can still ask about the file and compute over it by its
  handle. What it loses is the ability to tell which file you mean when you name one, or to
  pick the relevant file by its name: say the handle, or let it ask each file what it is.
- A name that cannot be checked, because the detection service did not answer, is sent as a
  neutral label and checked again before the next turn.

- A file in the folder moves out of the folder, so the AI cannot open it there. DoeDesk keeps it
  encrypted in its data folder. **Unseal** puts the same file back where it was. If another file
  of that name has appeared meanwhile, yours comes back beside it as `name (unsealed).ext`.
- A file in the folder is sealed whether or not DoeDesk can read it. One it cannot read, such as
  a video, a spreadsheet, a scan with no text, a file over 20 MB, or a PDF met while your reading
  service is not answering, moves out and is kept encrypted like any other. The list shows it as
  **Sealed, but cannot be asked about yet** with the reason, and the AI is told the same if it
  asks. **Try reading again** reads it from the kept copy, and DoeDesk also tries by itself the
  next time the AI asks about a file the reading service had not answered for. The notice after
  sealing says when a file is of a kind DoeDesk cannot read.
- A file attached to a message reaches DoeDesk as a copy. Before it is sealed, DoeDesk looks in
  the folder for the file itself. If exactly one file there has the same contents and the same
  name, that file is sealed: it moves out of the folder like any other. An image DoeDesk made
  smaller or converted before sending is looked for as the file you attached, not as the
  smaller copy. If DoeDesk cannot tell
  which file is meant, or the file is not in the folder, only the attached copy is sealed, and
  the confirmation names the files in the folder that your AI can still open; seal those from
  the file list with **Seal…**. A file that is nowhere in the folder stays on your computer
  untouched. A copy that cannot be read is not sealed, and DoeDesk says why: sealing it would
  take nothing away from the AI.
- Sealed files are listed under the folder's file list and in **Settings → Privacy**, each with
  **Unseal**. The short name beside each one, such as `DOC_3`, is what the AI calls it. A file
  you unseal and later seal again in the same place gets the short name it had, changed or not,
  so a chat that knew it still does. What the worker had answered about it is not kept across
  that: it is asked again.
- If the folder is your own Git repository and your own commits hold the file, DoeDesk says so
  before you confirm: those earlier versions stay in Git's history, where the AI can read them,
  and Git shows the file as deleted until you unseal it. DoeDesk does not change your commits.
- DoeDesk keeps its own copies of your files so you can undo a turn: in a history of its own
  for a folder that is not a Git repository, and beside your commits in one that is. Those
  copies include text you never committed. Sealing a file removes every copy of it that DoeDesk
  made, in both kinds of folder, and DoeDesk keeps no copies of that file afterwards, also once
  it is unsealed: changes to it no longer appear in the changes view and undo leaves it as it
  is. The same holds for several files sealed at once, for a sealed folder, and for a file that
  turns up in a sealed folder later. Nothing in a sealed folder is copied for undo at all.
- Sealing cannot take back what was already sent. If chats ran in the folder while the file
  could be opened, DoeDesk says so before you confirm.
- Work that uses sealed files is slower, weaker for drafting long text, and closed to shell
  commands. While a folder has sealed files, the shield beside the message box says so when you
  click it.

To seal several files at once, select them in the file list and choose **Seal N files**, in the
bar under the list or in the menu of one of the selected rows. One confirmation covers them all,
and says how many are sealed without being read. Several files have no **Undo**; unseal them
one by one.

When you attach a text file or a table that holds many ID numbers, IBANs or phone numbers, or
whose header row names payroll or identity columns, the lock on the attachment is tinted and
reads **Seal**. Rest the pointer on it for the reason. DoeDesk decides on your computer, from
the file itself, and sends nothing anywhere to do so. A PDF or an image is not checked this way,
because reading one needs your reading service. The suggestion never blocks sending.

Only you can seal or unseal. Agents have no tool for either.

### Sealing a folder

Right-click a subfolder in the file list and choose **Seal folder…**. A sealed folder holds
nothing an AI can read: every file in it is sealed, and every file that appears in it later. DoeDesk
always asks before sealing a folder, because the rule keeps holding for new files, and says
where they are read. The folder you
opened in DoeDesk cannot be sealed itself, only a subfolder of it. A folder that holds a Git
repository of its own, or more than 5,000 files, cannot be sealed.

- The folder stays where it is, and DoeDesk remembers that it is sealed. DoeDesk watches it while
  it runs, checks it again right after every command, file change and tool call of an AI, and
  checks it before every turn of an AI, because files can arrive while DoeDesk is closed.
- A turn does not start while the folder holds a readable file. If a file is still being copied
  in when you send a message, DoeDesk waits up to two minutes for the copy to finish and says so
  above the message box; it never removes a file that is still being written. If the copy is not
  done by then, or a file cannot be moved out because another program has it open, the turn ends
  without starting the AI and says which file is in the way. Send the message again afterwards.
- A file DoeDesk cannot read is sealed too, as described above, hidden files included. Only the
  small files your system writes about a folder (`.DS_Store`, `Thumbs.db`, `desktop.ini`) stay.
- A document saved again under the same name replaces the sealed one and keeps its short name,
  such as `DOC_3`, so what the AI knew it by still works. The earlier version is not kept: this
  is saving over a file, and the folder cannot ask you first because it looks empty.
- In the file list the folder's row says how many of its files are sealed, such as
  `contracts 40 sealed`. Under the list and in **Settings → Privacy** the folder is one row that
  opens to its files and their handles.
- A sealed folder does not stop an AI from writing a file into it, except Claude's own file tools,
  which are refused; whatever any AI writes there by another way is sealed within moments, so no
  AI can read it back. Finished files still go through `fill_sealed` to **Settings → Privacy**.
- **Unseal folder** puts every file back as it was, byte for byte, and stops sealing new ones. A
  file of a sealed folder is not unsealed on its own: it would be sealed again at once.
- A chat that works in its own copy of the folder, a Git worktree, has other files. Seal the
  folder in the project's own folder.

### What to expect

We measured sealing on 120 tasks in English and Arabic against the same agent reading the
documents itself. No name, identity number, account number or other identifier reached the
model's provider in any sealed run. Registers and calculations across documents came out as
correct as unsealed work. Sealed work took about twice as long. Letters and memos written from
sealed files stated the right values and read worse, and work whose logic the arithmetic of
that version could not express lost accuracy; programs were added for that and are not in these
measurements. The figures are in
[the article](https://doedesk.com/blog/sealed-documents).

### Who runs the worker

The worker reads sealed files whole, with nothing masked. Choose who runs it in **Settings →
Privacy**, under **Sealed files model** or **Advanced → Who reads sealed files**:

- **My own server**: any address that supports the Chat Completions or Responses format, with a
  model name and, if the server asks for one, a key. Sealed files then go from your computer
  straight to that address and not to DoeDesk Cloud. That can be a model on your own machine,
  or a hosted service you have a key for; with a hosted service, sealed files go to that
  service. If DoeDesk Cloud is your reading service, it still reads PDFs and images when you
  seal them.
- **None**. Masking works as before and sealed files stay sealed; agents cannot ask about them
  until a worker is chosen again.
- **DoeDesk Cloud**, for organizations. A worker that DoeDesk Cloud manages in your region is
  offered under an agreement and switched on for the organization's accounts; the choice
  appears only for a signed-in account that has it, and is then what the account uses unless
  you choose otherwise. Each time your AI asks about a sealed file, DoeDesk Cloud's server in
  Saudi Arabia receives the file's text and passes it to the worker model for your account's
  region, and passes the answer back. DoeDesk Cloud stores neither; it keeps counts of
  requests and tokens. To ask about it for a team, write to hello@doedesk.com.

Masking does not depend on any of this: it runs automatically for every account, with DoeDesk
Cloud or with your own detection server.

Settings shows which worker is in use, whether it is answering and, for DoeDesk Cloud's worker,
its region and model.

If your account stops having DoeDesk Cloud's worker, your sealed files stay sealed and
encrypted on your computer and nothing is sent anywhere else, not to DoeDesk Cloud and not to
another server. Settings and the chat's privacy status say the worker is not included, and
agents are told that no worker reads sealed files now. Connect your own server to ask about
the files again, or unseal them.

### Your account's region

An account that has DoeDesk Cloud's worker has a region. It decides one thing: where that
worker runs. Other accounts are not shown a region, because nothing else depends on it.

| Region         | The worker model runs at                                             |
| -------------- | -------------------------------------------------------------------- |
| Saudi Arabia   | deep.sa, in Saudi Arabia according to deep.sa                        |
| European Union | Not offered yet. An account in this region seals with its own server |
| Global         | OpenRouter's global endpoint, with no region restriction             |

DoeDesk Cloud's worker is always an open-weight model: one whose weights you, or DoeDesk, can
run on hardware under your own control. DoeDesk Cloud never passes a sealed file to an AI
company's own model.

DoeDesk Cloud does not offer a worker in the European Union region yet. An account in that
region is told so in Settings and before it seals a file, and DoeDesk sends nothing to another
region's worker in its place. Connect your own server ([Who runs the worker](#who-runs-the-worker)) to seal and ask about
files.

Whichever region you choose, your account, detection, the reading of PDFs and images, and the
worker's requests on their way all pass through DoeDesk Cloud's one server in Saudi Arabia.
If your rules need a sealed file's text to stay in one country, use your own server for detection
and for the worker.

The region is set when the account is created, from where you signed up: a Saudi mobile number
or a sign-up from Saudi Arabia starts in Saudi Arabia; the EU, the EEA, the United Kingdom and
Switzerland start in European Union; everywhere else starts in Global. Signing in later from
another country does not change it. Change it in **Settings → Privacy → DoeDesk Cloud account →
Region**, beside the worker, or in the question DoeDesk asks before sealing a file.

- A change takes effect with the next question about a sealed file. Files already sealed stay
  as they are, encrypted on your computer, and their next questions go to the new region. If
  you have sealed files, DoeDesk says so and asks before changing.
- DoeDesk never sends a sealed file to another region's worker. If your region's worker is not
  answering, agents are told it did not answer, Settings and the chat's privacy status say so,
  and masking carries on. You can wait or use your own server.
- A region's worker answers a limited number of questions at a time, for everyone who uses it,
  and people take turns. When it cannot take a question within a few seconds it says it is
  busy: Settings and the chat's privacy status show "busy" with how many are waiting, your AI
  is told to ask again shortly, and nothing is sent to another region. Busy is not a fault.
- Each answer that reached your AI as it is, is kept with the worker that gave it: the region,
  or your own server's host. Earlier entries are not rewritten.
- DoeDesk Cloud keeps your region, when you last changed it and the history of changes. They
  are in **Download my data** and are deleted with the account.

## Which AI tools are covered

A chat can be Masked or Redacted with every AI tool DoeDesk can keep in a copy on your
computer. Claude Code and Codex are, on macOS and Linux. On Windows, Claude Code is; Codex and
the other tools are not yet. For other tools it depends on the tool and the operating system.

On Windows nothing has to be installed or allowed by an administrator. Claude Code runs in a
container Windows itself enforces: it can open the chat's copy and its own program files, and
none of your folders, drives, network shares, or programs on this computer or your office
network. Three things differ from a Mac:

- Your AI runs commands in PowerShell. Bash is not available in a Masked or Redacted chat.
- A command your AI runs can reach the public internet, as Claude Code itself must. It can send
  only what is in the copy, which is de-identified.
- Windows lets every contained program read some of your account's settings: the names of
  recently opened files and folders among them, never their contents. See [Limits](#limits).

A tool that cannot be kept in a copy here is never used without telling you. Your message is
not sent, the chat says so, and you choose: use a tool that can be kept in a copy, or send this
chat Unmasked.

## Limits

- On Windows, a contained AI tool can read the names, never the contents, of files and
  folders you opened recently or typed into Explorer, and your account's environment variables:
  Windows opens these to every contained program and DoeDesk cannot close them without an
  administrator. If a file's name names a client, that name is not de-identified.
- Detection is not perfect. A name the service misses is given to your AI as written, unless
  the same name was caught earlier or you marked it in the De-identification Studio. Check **Settings → Privacy** when the material matters.
- Details that are not identifiers on their own, such as a plot number, a district or a date, are
  not masked, and together they can point to a person.
- In a Word, PowerPoint or Excel file, a name that only a detector could recognize is hidden
  where the detector finds it. The initials on a comment, and names that appear only in the
  names of styles or in settings DoeDesk does not read as text, can stay in the copy. Look
  through **Also in this file** when the material matters.
- Sealing limits what a sealed file's answers reveal; it does not make them reveal nothing. An
  agent that asks many yes-or-no questions about one file learns a little with each, up to the
  file's limit. The agent is told to ask no more than the work needs.
- A yes-or-no answer and a choice from a list reach the model as they are. What the agent asks
  that way, such as whether a patient has a named allergy, is disclosed. Numbers, dates, names
  and reference numbers are not.
- A sealed file is only as private as the worker that reads it. With DoeDesk Cloud's worker,
  the file's text goes through DoeDesk Cloud to the company that runs the model for your
  region; what each of them keeps is in the Privacy Policy. With your own server, if it is not
  a server you control, the file leaves your control when it is read.
- Questions that need a reading of the whole file, such as "which of these proposals is the
  strongest", are answered less well from typed answers than by a model that reads the file.
- Turning masking off sends everything as written. DoeDesk says so in **Settings → Privacy**.
- What still tells the AI company about you, not about your clients: your computer's account
  name, the email you signed in to the AI tool with, and the path of the copy.
- A picture one of DoeDesk's own tools would show your AI is held back from it in a Masked or
  Redacted chat, and the built-in terminal is not part of any copy: a program you start there
  yourself works in your real folder.

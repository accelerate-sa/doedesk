# Privacy

DoeDesk keeps personal data away from the AI model. Before your AI is given a message or a file,
names, phone numbers, IDs, emails, IBANs, addresses and organization names in it are replaced
with stand-ins such as `DOE_PERSON_FBJD2`. The model works with the stand-ins. What you read in
the chat and what lands in your folder has the real values, put back on your computer.

What you will do most:

- [Choose how a chat is sent](#choosing-how-a-chat-is-sent): Masked, Redacted or Unmasked.
- [Give your AI files or the whole folder](#give-your-ai-files-or-the-whole-folder).
- [Review before sending](#review-before-sending).
- [Decide on a change that is waiting for you](#when-a-change-is-waiting-for-you).
- [Have a Word, Excel or PowerPoint file edited](#editing-word-excel-and-powerpoint-files).

What to know before you rely on it:

- [Which AI tools work on confidential files](./ai-tools.md), on which computer.
- [DoeDesk on Windows](./windows.md).
- [What DoeDesk does not protect](./limits.md).

## How it works

- Your AI works in a de-identified copy of the files you give a chat, and the operating system
  keeps it there: it cannot open your real files. See
  [Working on a de-identified copy](#working-on-a-de-identified-copy).
- DoeDesk changes nothing on the way to the AI company. The AI tool sends its own requests, as
  it would without DoeDesk, and what it has to send already holds stand-ins.
- The table that maps real values to stand-ins is the vault. It is a file DoeDesk keeps on this
  computer (`privacy/vault.json` in the DoeDesk data folder) and it never leaves the computer.
  Stand-ins are random; one cannot be turned back into a value without the vault.
- If a message or a file cannot be checked, for example because the detection service is
  unreachable, it is not given to your AI. The chat says what happened and what to do, and you
  send your message again. Nothing is ever sent unchecked instead.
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
people change is under **Advanced**: who reads sealed files, Claude Code's usage reports, and
the vault.

### Folder protection

Choose **Folder protection** in the project's settings or in **Review files**. On a phone, go
to **Settings → Privacy → Folder protection and sealed files** and choose a folder. The choice
is kept on the computer that holds the folder. It applies to files, messages and tool results
in Masked and Redacted chats. It does not turn an Unmasked chat into a protected one.

- **General** is the starting point. It looks for names, contact details, identity and account
  numbers, birth dates and references someone could use to look up a private record. For
  example, a claim number is hidden but the amount claimed and the date it was filed normally
  stay readable. **Identifier** does not mean DoeDesk verified a national ID.
- **Enhanced** also looks for event dates, ages, job titles, places and pay. Use it when those
  details together could give someone away. It leaves other amounts available for calculations.
- **Custom** starts with the protections in General. Choose the extra details to hide. For
  example, keep dates for a deadline calculation but hide pay. If you hide all amounts, your AI
  cannot calculate with them.

In a **Masked** chat, **Show days apart** lets your AI see the gap between clearly labelled,
year-first Gregorian dates. The first such date used in the folder is day zero. Birth dates,
Hijri dates and dates with an uncertain day or month get no day count. **Show age ranges** can
show that someone aged 37 is in their thirties. Ages below 20 or above 109 get no range. A
**Redacted** chat gives neither hint.

Under **Always hide in this folder**, put a name or phrase on each line, such as the code name
of a deal. These words stay on the list when you change presets and take priority over a
matching **Never hide** entry. Remove a line and save to stop applying that rule. Switching to
General alone does not clear the list.

Choose by what your AI needs to do, even within the same line of work:

| Task                                        | What to leave readable                                                                                                                                 |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Check a filing deadline                     | Keep dates if the calculation depends on a particular weekday, holiday or Hijri date. A gap alone is not enough.                                       |
| Reconcile invoices or review payroll        | Keep the amounts you want added up. For payroll, leave **Salaries and pay** visible too. Check that client references and employee numbers are hidden. |
| Compare applicants or summarize a complaint | Hide pay and places. Keep a job title only if the job matters to the comparison.                                                                       |
| Summarize a course of treatment             | Use days apart and age ranges if those are enough. If the condition itself is confidential, seal the file.                                             |

Changing these settings makes a previous file review out of date. Check the new copy before
sending. A second scan of an unchanged file can find a shorter name or miss a number it
found before. DoeDesk keeps the earlier protection rather than revealing the missing part.
If it hid an ordinary date by mistake, check the date in the Studio and choose **Keep**.

Changing the settings cannot take back information already shared. If even the story in
the document must stay private, [seal the file](#sealed-files).

### When a word is masked that should not be

A detector can take an ordinary word for a name: a city, a ministry, your own firm, a term your
documents define. DoeDesk leaves the words of code and the names of files in your project alone,
but other words can still be masked, forty times in one file.

In the De-identification Studio, choose **Keep** beside the value: every place it stands at in
that file is kept. To keep it from then on, choose **Never hide these words…** under it and say
where:

- **In this folder**: in the files of this folder and the messages of its chats, and nowhere
  else. A word that is harmless for one client can be confidential for another.
- **Everywhere on this computer**: in every chat. This needs the right to change settings.

DoeDesk asks first, and it refuses an ID or account number, a phone number, an email address,
anything with five or more digits, and a value of a sealed file: those are always hidden. A file
you attach from outside the folder follows only the list of the whole computer. The words are kept only where they stand
whole. A longer name that holds them stays hidden: with "Riyadh" on a list, "Riyadh Bank" is
still masked.

What a list keeps is never silent. The Studio lists it under **Never hidden, by your list**, with
**Hide again** beside it, and the stop before sending says how many places each file keeps by
your list. A folder's words are listed in **Review files**, under **Never hidden in this
folder**.

You can also open **Settings → Privacy → Stand-ins on this computer**, show the list, and choose
**Stop masking** next to a word. The word is then given to the AI as written in every chat: in
new messages, and in files the next time they are given. Its old stand-in still turns back into
the word if the AI writes it. What was already sent cannot be taken back, so do this only for
words that are not personal. **Mask again**, under **No longer masked**, undoes it.

### Web search

In a Masked or Redacted chat your AI can search the web through its AI company, which runs the
search on what the model asks. Claude's own tool for opening web pages is off, though commands
your AI runs can reach the public internet. What it asks for was written from de-identified
content, so it holds stand-ins.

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
  Nothing is replaced and nothing is put back. Your AI is not confined: it works in your real
  folder and can reach your whole computer, DoeDesk's data folder included. That holds in every
  folder.

Use **Masked** for most confidential work, and always for a Word, Excel or PowerPoint file you
want edited in place. Use **Redacted** when the AI must hold nothing that could be turned back.

The mode belongs to the chat. It is kept with the chat on the computer the chat runs on, so it
is the same after a restart and from every device, and other chats are not affected: a masked
chat stays masked while an unmasked one runs beside it with the same AI tool. A new chat starts
in the mode you used last, except in a folder with sealed files, where it starts Masked. While a
chat is unmasked the control is tinted, and so is the shield beside it.

- The first time you choose **Unmasked**, DoeDesk asks once and says what it means. After that
  it switches without asking.
- Changing the mode starts your AI again with a summary of the chat so far, and the chat shows
  **Privacy mode changed: context carried over**. The files you added stay added. Switching a
  masked chat to **Unmasked** sends that summary with your real values, and your AI then works
  in your real folder. Switching back does not take them back.
- The mode cannot be changed while changes are waiting for you. Settle them first.
- In a Masked or Redacted chat your AI cannot read a sealed file. An Unmasked chat could reach
  one where DoeDesk keeps it, so a folder that has sealed files or a sealed folder runs only
  Masked and Redacted chats:
  - Unmasked cannot be chosen there, and DoeDesk says why.
  - A chat that was Unmasked before a file in its folder was sealed is not sent. Switch it to
    Masked or Redacted from the notice above the message box.
  - Sealing a file, several files or a folder from an Unmasked chat asks once: seal it and switch
    this chat to Masked. If you cancel, nothing is sealed.
  - Once the folder's last sealed file and folder are unsealed, Unmasked can be chosen there
    again.
  - Chats with no folder share one place for the files sealed in them: once a file is sealed in
    one of them, they all follow this rule.
  - With de-identification off, every chat would work unconfined, so a chat in a folder with
    sealed files is not sent until you turn it back on or unseal the files.
- **Review before sending** does not hold up an unmasked chat. In a redacted chat a file opens
  in the De-identification Studio set to redact, and the Studio's own Mask or Redact choice
  follows the chat. What you chose for single values stays.
- Only you choose the mode. Agents have no tool for it. A chat an agent starts takes the mode of
  the chat that asked for it, never a less protected one, and is Masked in a folder with sealed
  files. A scheduled task's chat is masked.
- Masked and Redacted are offered for every AI tool DoeDesk can keep to a chat's files on this
  computer. With any other tool a Masked or Redacted message is not sent: the chat says so and
  offers another tool or **Unmasked**. See
  [Which AI tools work on confidential files](./ai-tools.md).
- Where the composer is narrow the control is one chip; click it for the three modes. The
  command palette has them too. On a phone the mode is shown above the message box and changed
  on a computer; a chat started on a phone is masked. A chat that runs on another computer shows
  its mode here and is changed there.

## Working on a de-identified copy

Every Masked and Redacted chat works this way: your AI works in a de-identified copy of the
files you gave the chat, and the AI company's own program runs there untouched. A turn's
**Privacy in this turn** says **Your AI worked on a de-identified copy**. An Unmasked chat has
no copy: your AI works in your real folder, as it would without DoeDesk.

### Give your AI files or the whole folder

Your AI sees only what you give the chat. It cannot look through the rest of your folder, and
is not told what else is there. When it needs a file you did not add, it asks you for it.

- **One file:** attach it to your message, or type `@` and its name.
- **Several files or a folder:** open **Files your AI can see** beside the message box, find the
  file or folder, and press **Add**.
- **Everything in the folder:** press **Add the whole folder** there. The whole folder stays one
  choice and is kept current: a file you add to the folder later joins before the next turn,
  and one you remove leaves.
- Files your AI made in earlier turns stay with the chat.

You can choose files before you send the first message. Nothing is read or sent when you
choose: each file is checked when the message is sent. A chat you never send keeps its choice
for a week.

Each file is checked for personal details once before your AI sees it, so a large folder takes
a while the first time. **Files your AI can see** shows the progress, how many of a folder's
files you have reviewed, and any file that was left out with the reason.

The folder has to be under your home folder. For a folder anywhere else, such as an external
drive or a network share, DoeDesk says "This folder is outside your home folder, where your AI
cannot be kept to the files you give it." Move it under your home folder, or send the chat
Unmasked.

A fork of a chat gets a copy of its own, with the files the chat had been given. Two chats on
the same folder each have their own copy, and neither sees what the other was given. Sealed
files are never in a copy; your AI asks about them (see [Sealed files](#sealed-files)).

### Review before sending

Before a message gives your AI files it has not been given before, DoeDesk stops once and shows
**Review before sending**: what will be given, and how many personal details were found in each
file.

- **Review** takes you through the files in the De-identification Studio, where you see every
  value found and can mask, redact or keep each one, and hide words that were missed (see
  [Deciding by value](#deciding-by-value)).
- **Send** sends with what was found automatically.
- **Cancel** keeps your message as a draft.

A file also says how many places are **kept by your list**: words you said are never hidden
(see [When a word is masked that should not be](#when-a-word-is-masked-that-should-not-be)).

A whole folder is summed up in one line, with how many of its files you have reviewed already.
Files the chat already has do not bring the stop back, except a file you reviewed that has
changed since: it is shown once more.

To count what is in a file, DoeDesk has by then sent its text to your detection service. The
stop is before your AI, not before detection (see
[What DoeDesk does not protect](./limits.md#who-sees-your-text-before-your-ai-does)).

You choose what happens for each folder. Open **Review files** from the chat's header and pick
one of three under **Before a message gives your AI new files**:

| Choice                       | What happens                                                                                          |
| ---------------------------- | ----------------------------------------------------------------------------------------------------- |
| **Ask me each time**         | The stop above. Every folder starts this way.                                                         |
| **Always require my review** | There is no sending without a review: a turn does not start while a file in the folder is unreviewed. |
| **Do not ask**               | Files are checked automatically and given without stopping.                                           |

Where the stop is different:

- For a chat that runs on another computer you are connected to, the stop names the files and
  folders that will be given and offers **Send** and **Cancel**. Their files cannot be opened
  for review from here: they are checked automatically on that computer, and you review them in
  DoeDesk there. From here that folder's choice cannot be read, so the stop is shown each time;
  **Always require my review** is still kept by that computer.
- On the phone the stop lists the same files and offers the same three choices. **Review**
  shows the personal details found in each file, by name, each value once with the number of
  places it stands at. You mask, redact or keep each value, at all its places, and mark the file
  as reviewed. The phone does not show the file itself: to read the whole file
  and mark something that was missed, review it in DoeDesk on a computer. A file with more than
  150 details is reviewed on a computer too.
- A chat that an agent or a schedule starts is not stopped: its files are checked automatically,
  and only **Always require my review** holds it.

A file you opened in the De-identification Studio goes in as you decided there: your choice for
each value, and every word you marked yourself, whether or not you confirmed the review. In a
redacted chat every value you chose to hide is removed instead of replaced. Every other file is
checked for personal details automatically.

A file you change between turns is de-identified again before the next turn. What you chose in
the De-identification Studio is kept wherever the value still stands in the file, including a
word you hid by hand. A choice you make in the Studio after your AI was given a file takes
effect at the next turn. What your AI already read, it has read.

### Deciding by value

In the De-identification Studio you decide about a value, not about one place it stands at.

- **The list beside the file shows each value once**, with the number of places it stands at,
  in whatever capital letters or Arabic spelling. The control beside a value decides every place.
  Open the value to see its places and decide one of them differently.
- **A choice made on a mark in the file is made for every mention of that value.** A notice
  says how many places changed, with **Only here** to take the choice back to the one place.
- **Find and hide** hides words that nothing found: a deal's code name, a matter, a name a
  detector does not know. Type the words above the list. DoeDesk says how many places they stand
  at in this file and hides them all. From then on the same words are hidden in every file and
  message on this computer, in any capital letters. Selecting words in the file and choosing
  **Mask** or **Redact** does the same; **Only here** marks the one place.
- **Also written as** offers the parts of a hidden name that the file writes on their own, such
  as a family name after a full name, each with its number of places. They are offered and never
  hidden unasked: part of one name can be an ordinary word, or another person.

A word you hide this way is kept in the vault on this computer as yours. **Settings → Privacy →
Stand-ins on this computer** lists these under **Always hidden, added by you**.

Files you gave a chat before you hid a word are made again at the chat's next turn, with the
word hidden. A page that could not be read, such as a faint scan, cannot be searched: the
Studio says so, and you mark it by drawing a box.

### Files that are left out

A file that cannot be de-identified is not given to your AI. **Privacy in this turn** lists
these under **Not given to your AI**, with the reason:

- a kind of file DoeDesk does not read;
- a file that opens only with a password;
- a file with a part that could not be checked;
- a text file larger than 1 MB, or a Word, Excel, PowerPoint, PDF, CSV or picture file larger
  than 50 MB;
- in a folder, whatever is past 20,000 files, 12 folders deep, or 2 GB in all.

### Scans, pictures and PDFs

A picture is given to your AI as a picture, with a box over each value found. The box carries
the value's stand-in, or `[REDACTED]` in a redacted chat. A PDF is given as its pages, each as
a picture covered the same way. QR codes and barcodes are read on your computer and covered
when they name someone or lead to a record.

Reading the words in a picture needs your reading service (see
[Finding the names](#finding-the-names)). A picture or a page that could not be read or checked
is left out. Faces, signatures and logos are not covered.

### What is different while your AI works

- Stand-ins look the same as elsewhere, such as `DOE_PERSON_FBJD2`, and appear in file names
  too. You read your own names and values, and your own file names, in the chat.
- Its commands can reach the public internet, with only the de-identified copy to send, but no
  program on your computer (the differences between systems are in
  [What DoeDesk does not protect](./limits.md#masked-and-redacted-chats-on-each-system)). Claude's own tool for opening web pages is off; web search still
  works.
- A program installed only for your account, in your home folder, may not run for it: it can
  read system folders and its own working folder only.
- Extra tools you connected to your AI yourself (MCP servers) are off in such a chat. DoeDesk's
  own tools stay.
- Your folder does not change while a turn runs. When the turn ends, what your AI edited,
  created, renamed and deleted is carried to your folder, with your real values in it. The
  turn's diff shows what changed.

### When a change is waiting for you

A notice above the message box says how many changes are waiting for you. Nothing in your
folder changes until you decide. Each change shows your file as it is and as it would be, in
your own values, and offers what fits:

- **Use the AI's version** writes it to your folder. **Apply all** does so for every change
  that can be applied.
- **Discard the AI's version** leaves your file as it is, and puts your own file back in the
  AI's copy.
- **Save as a new file** keeps both: your file stays as it is and the AI's version is written
  beside it as `name (AI version)`.

A change waits in two cases.

**You asked to approve changes.** With the permission mode **Ask first**, nothing reaches your
folder until you approve it: when the turn ends, each change your AI made waits. That is the one
time you are asked. What your AI does inside its copy, commands and edits alike, needs no
approval in any mode, because it cannot reach your files. With **Don't ask**, which is how a new
chat starts, the changes are carried over when the turn ends. See
[Permission modes](./permission-modes.md).

**Writing it would lose something of yours.** Your file is never written over without a word.
In any permission mode a change waits, and your file is left as it was, when:

- you changed, moved or deleted the file after your AI got its copy (saving it in Word while
  your AI worked counts, and so does another chat that changed it first);
- your folder already has a file with the name your AI gave a new one;
- the file is open in Word, Excel or PowerPoint, is read-only, or its drive cannot be reached;
- your AI made or edited a PDF or a picture, where real values cannot be put back;
- your AI changed a paragraph or a cell of a Word, Excel or PowerPoint file from which a value
  had been removed and not replaced by a stand-in, or changed a picture that had been partly
  covered;
- it removed most of the files it was given.

Each waiting change says which of these it is.

A change you leave waiting keeps waiting through later turns, and your AI keeps working on its
own version meanwhile. Deleting the chat discards what is still waiting. The privacy mode
cannot be changed, and the chat cannot be moved to another folder, while changes wait.

What became of each change is kept with the chat: applied, discarded, or saved as a new file
and under which name, and when. It is listed in **Files your AI can see** under **What was done
with your AI's changes**, on every device that shows the chat. The list holds the last fifty
and goes when you delete the chat.

A change you apply after its turn has ended is added to that turn: the turn's diff shows it.

Rewinding a chat (**Edit from here**) takes back the conversation. It does not put your files
back as they were, except in a chat that works in a worktree of its own, a Developer mode
feature. To keep an earlier version of a file, use **Save as a new file** or your own copy.

### Editing Word, Excel and PowerPoint files

An edit of a Word, Excel or PowerPoint file is carried into your own file paragraph by
paragraph and cell by cell. What your AI did not touch is your file's, unchanged: every other
paragraph and cell, with any value you redacted still in it, and styles, comments, tracked
changes, charts and pictures. A paragraph or a cell your AI changed gets your real values back
in place of its stand-ins. So you can redact an account number in a contract and ask for an edit
to another clause: the clause is edited in your file, and the account number is where it was.

**Use a Masked chat for a file you want edited in place.** A masked value has a stand-in, and
the stand-in is turned back into your value wherever the AI writes it. A removed value is kept
nowhere, so it cannot be put into the AI's new wording. That is why:

- In a Masked chat, an edit waits only when it changes the very paragraph or cell from which
  you chose to remove a value. The waiting change shows which paragraph or cell that was.
- In a Redacted chat every personal value is removed, so this applies to each paragraph that
  held one. An edit to a paragraph with no personal value in it is carried over. An edit to a
  paragraph that named someone waits, with **Save as a new file** as the way to keep it.

Close the file in Word, Excel or PowerPoint before the turn ends: a change to a file that is
open there waits until you close it.

### Where the copies are kept

The copies are on this computer, one folder for each chat, and only your account can open them:

| System  | Place                                                                             |
| ------- | --------------------------------------------------------------------------------- |
| Mac     | `/Users/Shared/DoeDesk`                                                           |
| Windows | a folder named `DoeDesk-…` at the top of the system drive (`C:\DoeDesk-1a2b3c4d`) |
| Linux   | `/var/tmp/doedesk-…`                                                              |

A copy takes about as much disk as the files you added to its chat. It is removed when you
delete the chat. On Windows the whole folder is removed once no chat uses it, and when you
uninstall DoeDesk. If you delete the folder yourself, the copy is made again at the chat's next
turn, and your own files are not touched.

The three modes are three folders. Masked is a copy with stand-ins that are put back, Redacted
a copy with `[REDACTED]` and nothing to put back, Unmasked your real folder, as without
DoeDesk.

A chat's title is written from your message as your AI was given it, with stand-ins, and shown
to you with the real values. Some text is sent as written even from a masked chat, and the AI
company still learns a few things about you: see
[What is sent as written](./limits.md#what-is-sent-as-written).

## Seeing it in a chat

- Beside the message box, a small shield says where this chat stands: its mode (**Masked**,
  **Redacted** or **Unmasked**, which it also reads while de-identification is off), or
  **Held** (your messages are held back, for example until de-identification is set up). Click
  it for the reason.
- Under each answer, a small badge says what DoeDesk did for that turn, such as **De-identified
  · 4** for four values replaced, **Redacted · 4** for four values removed, or **Unmasked** for
  a turn sent as written. It stays on the turn however the chat is sent later. Rest the pointer
  on it for the sentence, and click it for the values by kind. **Show real values** puts each
  real value beside its stand-in. The real values are read from the vault on the computer the
  chat runs on.
- When the AI asked about sealed files in a turn, the badge adds a lock and their number. Click
  it for each of those files with its handle, and each answer that reached the AI as it is with
  the question that was asked. On another computer the files show by handle only: their names
  and the answers stay on the computer that holds them.
- The counts are of what DoeDesk found and replaced. They say nothing about a detail it did not
  recognize, which was given to your AI as written.
- In your messages and in the replies, a value that a turn sent as a stand-in has a faint tint
  once the turn has finished. A redacted turn and an unmasked turn sent no stand-in, so neither
  leaves a tint. Rest the pointer on it, or tap it, to see the stand-in the AI company received
  and its kind. The tint changes nothing in the text: what you select and copy is exactly what
  was written. A chat that runs on another computer, and a shared chat, show no tint: the real
  values stay on the computer the chat runs on.

## Seeing it in a file

Open a text file, a table, a PDF or a spreadsheet in the file panel and press the shield in the
panel's header, **Highlight what DoeDesk replaces**. The values in the file that DoeDesk has
replaced before are tinted; the pointer shows the stand-in sent in each one's place. The switch
stays as you leave it.

The highlight shows only values DoeDesk already knows. It does not check the file: that happens
when you give the file to a chat, and anything DoeDesk does not recognize then is given to your
AI as written. A file with nothing highlighted is not a file with no personal details.

Scanned pages and images have no text to highlight. Settings → Privacy → **What was sent in
place of files** shows the copies that were sent in their place. In a web browser, PDFs open in
the browser's own viewer and are not highlighted; the desktop app highlights them.

## Word, PowerPoint and Excel files in the De-identification Studio

The Studio shows a Word file as its pages, a PowerPoint file as its slides and an Excel file as
its sheets, with every value DoeDesk found marked where it stands. Click a mark to mask it,
redact it or keep it at every place it stands, or select words to hide them (see
[Deciding by value](#deciding-by-value)). The copy DoeDesk writes is the same file with those
values replaced.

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

Your computer checks formats such as phones, IDs, IBANs and emails. It also looks at the words
beside a number and the headings in a table. For example, **تاريخ الصك** describes a date,
**رقم الصك** a deed number and **تاريخ الميلاد** a birth date. Even the same digits can mean
different things. To find names, organizations and addresses in ordinary writing, choose a
detection service on the welcome page or in **Settings → Privacy**:

- **DoeDesk Cloud.** Sign in with an account. The text being checked is sent to DoeDesk Cloud for
  detection and is not stored there.
- **Your own service.** Enter its address. Text is sent only to that address.
- **Without masking.** Nothing is checked or replaced: messages and files reach the AI as
  written. You can turn masking on later in **Settings → Privacy**.

DoeDesk Cloud checks text in memory in Saudi Arabia and does not store it. Checking can start
when you attach a file, before you press **Send** or review the copy.

**If DoeDesk Cloud is busy**, DoeDesk waits for a place before uploading the text or document
for that check. The queue holds no document or message content. You can keep writing while
your message waits. Choose **Keep waiting** to continue automatically or **Try later** to stop
and send again yourself. Cancelling a review leaves the draft and attachments in the message
box. Stopping cannot undo a check that has already started.

**The monthly allowance.** Changing a file or its protection can require another check.
During the beta a DoeDesk Cloud account can check 3,000,000 characters and read 200
pages a month, and an organization's accounts share the allowance of its agreement. A large
folder can use much of that in one go. When the allowance is used up, DoeDesk Cloud refuses
further checks until the next month, and your AI is not started rather than given unchecked
files. Your own detection service has no allowance.

**Office networks.** If your organization's network needs a proxy server, DoeDesk's own calls
to the detection service, the reading service, the worker and DoeDesk Cloud go through it
(`HTTPS_PROXY`, `NO_PROXY`). A host named in `NO_PROXY`, and an address on this computer, is
reached directly.

### Choosing each service

**Settings → Privacy** lists three services, and each is chosen on its own, with or without a
DoeDesk Cloud account:

- **Document reading** turns scanned pages and images into text: DoeDesk Cloud, Azure AI Document
  Intelligence, DEEP.SA, Reducto, Mistral OCR, Google Cloud Document AI, AWS Textract, or your
  own service.
- **Entity detection** finds names, organizations and addresses: DoeDesk Cloud, Microsoft
  Presidio, Azure AI Language, AWS Comprehend, Google Cloud Sensitive Data Protection, a model
  behind an OpenAI-compatible address, or your own service. **Local rules only** sends nothing
  to a detection service. It can find known formats and some labelled fields but is not
  enough to find names in ordinary writing.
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
model. A sealed file is stored encrypted in the DoeDesk data folder. In a Masked or Redacted chat
your AI cannot read it, and a folder with sealed files runs only those (see
[Choosing how a chat is sent](#choosing-how-a-chat-is-sent)). Its contents are never sent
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

Only you can seal or unseal. Agents have no tool for either. Sealing from an Unmasked chat also
switches that chat to Masked, after one question.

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
[the article](https://doedesk.com/blog/first-principles).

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

A chat can be Masked or Redacted with every AI tool DoeDesk can keep to a chat's files on your
computer: today Claude, Codex and Gemini on a Mac, on Windows and on Linux. A tool that
cannot be kept to them is never used without telling you. Your message is not sent, the chat
says so, and you choose another tool or send the chat Unmasked.

In a Masked or Redacted chat the AI tool can reach its own sign-in and settings, as it does
without DoeDesk, and on a Mac, for Claude, your Keychain. Your files in the real folder, the
originals of files you attached, sealed files, the table of real values, and what the tool
recorded of your earlier chats stay out of its reach.

The table for every tool and system, and what to do when a chat says a tool cannot be used, is
in [Which AI tools work on confidential files](./ai-tools.md). What is different on Windows is
in [DoeDesk on Windows](./windows.md).

## Limits

De-identification is automatic and has limits: a detail it misses is given to your AI as
written, what a document says is not hidden, the detection service sees your text before you
review it, and some text is sent as written. All of them, with the limits of Windows and of
sealed files, are in [What DoeDesk does not protect](./limits.md).

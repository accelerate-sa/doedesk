# What DoeDesk does not protect

DoeDesk replaces the details that identify people before your AI sees a file. It is automatic,
and it has limits. They are all here, so you can decide what to send. When a file matters,
review it in the De-identification Studio before you send it (see
[Review before sending](./privacy.md#review-before-sending)).

## What is found, and what is not

- **Detection is not perfect.** A name the detection service misses is given to your AI as
  written, unless the same name was caught earlier or you hid it in the De-identification
  Studio. A value that is known is found again in other capital letters, with or without Arabic
  marks, and behind an attached و ف ب ل ك. DoeDesk can also find a first or family name on
  another page of the same document. A misspelling, an abbreviation, a shared surname or a
  faint scan can still lead to a miss or a wrong match.
- **A word you said is never hidden can be sent as written.** A matching **Always hide in this
  folder** rule takes priority. DoeDesk refuses IDs, account numbers,
  phone numbers and emails on such a list, and a longer name that holds the word stays hidden.
  It cannot tell that a word you listed for one matter names a person in another: a folder's
  list is safer than the whole computer's, and every file says what your lists keep before it
  is sent.
- **Some phone numbers are missed.** Phone numbers, national IDs, IBANs and emails in known
  formats are found on your computer. A phone number written as bare digits in a format those
  rules do not know is found only if your detection service finds it.
- **De-identification does not hide the story.** Your AI can still read the clauses of a
  contract or a diagnosis. An unusual sequence of events alone may identify someone.
- **A number's meaning is not always clear.** A private reference can look like a date or an
  amount. A missing heading or a misread digit can change what is hidden. Check both the
  details someone could use to find a record and the figures your AI needs to work with.
- **Details can identify someone in combination.** General normally leaves event dates, ages,
  job titles and amounts readable. [Folder protection](./privacy.md#folder-protection) can hide
  more, but it does not recognize every spelling, place or profession. Day counts reveal the
  gaps between events. Someone who knows one date might work out the others. If that matters,
  hide the dates in full.
- **Office files.** In a Word, PowerPoint or Excel file, a name that only a detector could
  recognize is hidden where the detector finds it. The initials on a comment, and names that
  appear only in the names of styles or in settings DoeDesk does not read as text, can stay in
  the copy. Look through **Also in this file** in the Studio.
- **Scans, pictures and PDFs.** Writing is covered; faces, signatures and logos are not.

## Who sees your text before your AI does

- **The detection service sees your text before you review it.** Names, organizations and
  addresses are found by a detection service. With DoeDesk Cloud, the text of your messages and
  of every file you give a chat is sent to DoeDesk Cloud in Saudi Arabia to be checked, and
  scanned pages are sent to be read. It keeps no copy. The stop before sending is before your
  AI, not before detection. To keep text from DoeDesk Cloud too, use your own detection service
  (see [Finding the names](./privacy.md#finding-the-names)).

## What is sent as written

- **An Unmasked chat** sends everything as written, and turning masking off does the same for
  every chat. Switching a Masked chat to Unmasked sends a summary of the chat so far with your
  real values.
- **An Unmasked chat is not confined, in any folder.** Your AI works in your real folder and can
  reach your whole computer, DoeDesk's data folder included. The same is true of every chat
  while masking is off. DoeDesk does not limit what such a chat can open; that is why a folder
  with sealed files runs only Masked and Redacted chats.
- **Text DoeDesk writes for you outside the chat.** Commit messages, pull-request text and branch
  names are sent as written, even when the chat is Masked. If a client's name is in a change,
  it reaches the AI company that writes the commit message. A chat's title is different: it is
  written from your message with stand-ins.
- **[Transcript cleanup](./voice-input.md#improve-recognition-and-cleanup)** sends your transcript
  and surrounding draft text as written to the cleanup model. Masked and Redacted chats skip
  cleanup in the message box. That protection doesn't extend to other editors such as issue comments.
- **What identifies you.** The AI company still learns the account name of your computer, the
  email you signed in to the AI tool with, and the path of the chat's copy. DoeDesk hides your
  clients' details, not yours.
- **The built-in terminal** is not part of any copy. A program you start there yourself works
  in your real folder.

## Masked and Redacted chats on each system

Claude, Codex and Gemini can each be used in Masked and Redacted chats on a Mac, on Windows and on
Linux (see [Which AI tools work on confidential files](./ai-tools.md)). In such a chat the AI
tool runs inside a sandbox (DoeDesk's, or for Codex on a Mac and on Linux, Codex's own), and the
operating system stops it, its commands and its own file tools alike, from opening your real
files, the originals of files you attached, sealed files, or DoeDesk's table of real values, on
every system. These are the differences that remain:

- **A command can reach the internet.** A command your AI runs in a Masked or Redacted chat can
  reach the public internet, with no access to your real files. Programs on your computer and
  other computers on your office network stay closed to it.
- **The AI tool reaches its own sign-in and settings.** As when you use it without DoeDesk, the
  AI tool reaches its own sign-in and settings where they already are, and its commands can read
  them. On a Mac this means Claude reaches your Keychain, where it keeps its sign-in: a command
  it runs can read other Keychain entries that let any program read them, and can ask you for
  others (say no). These hold your sign-ins, not a client's details. What the tool recorded of
  your earlier chats, which can hold real names and file contents, stays out of its reach, as do
  your real files, attachments' originals, sealed files and the table of real values.
- **A second Claude account on a Mac.** An account you keep in another folder (the
  **CLAUDE_CONFIG_DIR path** of a Claude account in Settings) works in Masked and Redacted chats:
  DoeDesk reads its access token from the login Keychain outside the sandbox and hands only that
  token to the chat (without the refresh token). A long chat can outlast it; open Claude Code once
  with that account to renew it, and send again.
- **Ubuntu 24.04 desktops.** A standard Ubuntu 24.04 desktop forbids the sandbox DoeDesk keeps
  an AI tool in until an administrator allows it. Until then DoeDesk refuses Masked and Redacted
  chats there and says so; Unmasked chats work. See
  [Linux and Ubuntu 24.04](./install.md#linux-and-ubuntu-2404).
- **Secure web requests from Windows' own tools.** On Windows a command cannot open secure
  (`https://`) addresses with Windows' own tools, such as `curl.exe` and PowerShell. The AI
  tool's own connections are not affected.
- **Sign-ins on Windows.** On Windows DoeDesk hands Claude, and your own Codex sign-in rather
  than **Continue with ChatGPT**, a sign-in without the part that renews it, so a long chat can
  outlast it. The chat then says so; open the tool once to renew it, and send again.
- **Names of recent files on Windows.** On Windows the AI tool can read the names, never the
  contents, of recently opened files and folders, and your account's environment variables. The
  details are in [DoeDesk on Windows](./windows.md).

If DoeDesk cannot start the sandbox for a chat, nothing is sent and the chat says why. It never
falls back to a chat that can reach your real files.

## Sealed files

- In a Masked or Redacted chat your AI cannot read a sealed file. An Unmasked chat could, so it
  cannot be used in a folder that has sealed files (see
  [Choosing how a chat is sent](./privacy.md#choosing-how-a-chat-is-sent)). A file sealed while
  an Unmasked chat in its folder is already working stays within that chat's reach until the
  chat's current turn ends.
- Sealing needs a worker to read sealed files: a model on your own server, or one DoeDesk Cloud
  hosts for organizations under an agreement. Without one, a sealed file stays sealed and
  cannot be asked about.
- Sealing limits what a sealed file's answers reveal; it does not make them reveal nothing. An
  agent that asks many yes-or-no questions about one file learns a little with each, up to the
  file's limit.
- A yes-or-no answer and a choice from a list reach the model as they are. What the agent asks
  that way, such as whether a patient has a named allergy, is disclosed. Numbers, dates, names
  and reference numbers are not.
- A sealed file is only as private as the worker that reads it. With DoeDesk Cloud's worker,
  the file's text goes through DoeDesk Cloud to the company that runs the model for your
  region; what each of them keeps is in the Privacy Policy. With your own server, if it is not
  a server you control, the file leaves your control when it is read.
- Questions that need a reading of the whole file, such as "which of these proposals is the
  strongest", are answered less well from typed answers than by a model that reads the file.

See [Sealed files](./privacy.md#sealed-files).

## What your AI does not get

- A picture that one of DoeDesk's own tools would show your AI is held back from it in a Masked
  or Redacted chat.
- A file that cannot be checked is not given to your AI at all. See
  [Files that are left out](./privacy.md#files-that-are-left-out).

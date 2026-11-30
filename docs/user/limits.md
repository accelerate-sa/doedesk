# What DoeDesk does not protect

DoeDesk replaces the details that identify people before your AI sees a file. It is automatic,
and it has limits. They are all here, so you can decide what to send. When a file matters,
review it in the De-identification Studio before you send it (see
[Review before sending](./privacy.md#review-before-sending)).

## What is found, and what is not

- **Detection is not perfect.** A name the detection service misses is given to your AI as
  written, unless the same name was caught earlier or you marked it in the De-identification
  Studio.
- **Some phone numbers are missed.** Phone numbers, national IDs, IBANs and emails in known
  formats are found on your computer. A phone number written as bare digits in a format those
  rules do not know is found only if your detection service finds it.
- **De-identification hides who a document is about, not what it says.** Everything that is not
  a personal detail is read by your AI as written: the clauses of a contract, a diagnosis, the
  amounts in a statement.
- **Details that identify only in combination stay.** A plot number, a district, a date or a
  job title is not replaced, and together they can point to a person.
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
- **Text DoeDesk writes for you outside the chat.** Commit messages, pull-request text, branch
  names and voice clean-up are sent as written, also when the chat is Masked. If a client's
  name is in a change, it reaches the AI company that writes the commit message. A chat's title
  is different: it is written from your message with stand-ins.
- **What identifies you.** The AI company still learns the account name of your computer, the
  email you signed in to the AI tool with, and the path of the chat's copy. DoeDesk hides your
  clients' details, not yours.
- **The built-in terminal** is not part of any copy. A program you start there yourself works
  in your real folder.

## Masked and Redacted chats on each system

Claude, Codex and Gemini can each be used in Masked and Redacted chats on a Mac, on Windows and on
Linux (see [Which AI tools work on confidential files](./ai-tools.md)). In such a chat the operating
system stops your AI from opening your real files, the originals of files you attached, sealed
files, or DoeDesk's table of stand-ins, on every system, with one exception for Claude listed
first below. These are the differences that remain:

- **Claude's own file tools on a Mac and on Linux.** There the operating system holds every
  command Claude runs. The tools Claude uses to open and change files directly are kept to the
  copy by Claude itself and by a check DoeDesk makes before each one, not by the operating
  system. On Windows, and with Codex and Gemini on every system, the operating system holds
  everything the AI tool does.
- **A command can reach the internet.** A command your AI runs in a Masked or Redacted chat can
  reach the public internet, with no access to your real files. Programs on your computer stay
  closed to it. With Claude on a Mac or on Linux, a command can also reach another computer on
  your office network by its name; with Codex and Gemini it cannot, and on Windows no tool's
  command can.
- **The AI tool's own sign-in.** In a Gemini chat on any system, and in every tool's chat on
  Windows, the sign-in the AI tool uses sits where its own commands can read it, as when you use
  the tool without DoeDesk. It is your sign-in to the AI company, not a client's detail.
- **Ubuntu 24.04 desktops.** A standard Ubuntu 24.04 desktop forbids the sandbox DoeDesk keeps
  an AI tool in until an administrator allows it. Until then DoeDesk refuses Masked and Redacted
  chats there and says so; Unmasked chats work. See
  [Linux and Ubuntu 24.04](./install.md#linux-and-ubuntu-2404).
- **Secure web requests from Windows' own tools.** On Windows a command cannot open secure
  (`https://`) addresses with Windows' own tools, such as `curl.exe` and PowerShell. The AI
  tool's own connections are not affected.
- **Your own Codex sign-in on Windows.** If you use your own Codex sign-in on Windows rather than
  **Continue with ChatGPT**, a long chat can outlast the sign-in DoeDesk hands to it. The chat
  then says so; open Codex once to renew it, and send again.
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

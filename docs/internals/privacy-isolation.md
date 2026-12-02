# Privacy and isolation

This page records what DoeDesk's sandbox is for and which threats it must answer. It is the
test for any security or sandbox decision in a Masked or Redacted chat. How each tool is
confined on each system, and what was measured, is in
[provider connections](../operations/provider-connections.md); sealed files are in
[sealed documents](sealed-documents.md).

## The promise

In a Masked or Redacted chat, the agent's program cannot send a real client file, a client
file's name, or a real personal value to an AI provider. It works in a de-identified copy of
the files the person gave that chat, and the operating system keeps it there.

The promise is about where data flows, not about weakening the program. It keeps the power it
has without DoeDesk:

- The vendor's program runs unmodified. DoeDesk never sits between it and its AI company: no
  network interception, no prompt rewriting (the owner's decision of 28 November 2026, in
  provider connections).
- Its commands reach the public internet. This computer and the local network are refused,
  since a server there can hand back the real files the copy keeps out.
- **Any feature that does not usually touch personal or client data must work the same.** Skills,
  slash commands, global instructions (`CLAUDE.md`, `GEMINI.md`, `AGENTS.md`), rules, subagents,
  output styles, themes, extensions, settings, plugins, developer toolchains on `PATH`, modes, and
  workspace-local tools work as they do outside DoeDesk. Where a tool keeps customizations in a
  folder that also holds past chats, DoeDesk copies those reusable entries into the chat's isolated
  home (so past chats never leak) and syncs edits back to the person's folder according to the
  chat's execution policy: automatically in no-approval sessions, or held for approval in
  `approval-required`. User-installed developer toolchain folders under the home folder are opened
  read-only.
- What stays off in Masked and Redacted chats is specifically what usually holds or reaches
  personal or client data: past conversations and transcripts, cross-chat memories, personal
  account connectors, arbitrary host files outside the copy, and Unmasked chats.

The isolation is of files. Everything the program can read is de-identified, so whatever it
sends, through its provider, a command's network or a web search, is drawn from de-identified
content. That is why the boundary is what the program can read and not where it can connect:
a network limit would cost the person power and protect nothing the confinement does not.

## What DoeDesk answers for

Responsibility is split with the harness. A threat that exists, with the same friction, when
the person runs the vendor's program without DoeDesk is the harness's to handle: prompt
injection acting within the program's own permissions, a destructive command the person
approved, what the vendor does with what it is sent. DoeDesk does not add machinery for those.

A threat is DoeDesk's when either holds:

1. **It can leak a real client file, its name, or a real personal value to a provider.** That
   includes values from past Unmasked chats: their transcripts, the program's own history and
   memory files, DoeDesk's database, vault and sealed store. Such a leak is DoeDesk's however it
   happens, through the vendor's program included, because the person chose Masked or Redacted
   to rule it out.
2. **It became silent because DoeDesk bypassed the harness's approvals.** Inside the copy
   DoeDesk may run the program with its tool approvals off, since nothing there is real until
   written back. In `approval-required` the approval moves to write-back, where every change is
   held for the person. An action that the vanilla program would have asked about, and that
   now reaches outside the copy or past write-back without a prompt, is DoeDesk's: DoeDesk
   removed the friction that stood in its way.

## Invariants

**The copy, confined by the operating system, failing closed.** A Masked or Redacted turn runs
only in a de-identified copy under OS-level confinement that holds every read, the program's
file tools' and its commands' alike. A sentence in a prompt is never part of it. If the
confinement cannot start, or the copy cannot be confined, the turn is refused; it never runs
unconfined. The vendor's settings never name a real folder: programs send their sandbox rules
to their provider, so a deny rule for the real path leaks the path. A real folder is closed by
lying under a root the rules close whole.

**Allowlists, not denylists.** Any tool folder, profile, sign-in or state a confined program is
given is the smallest set of entries it needs, granted by name. A denylist fails open: a past
chat's transcript, a memory file, or a cache that a new vendor release starts writing is
readable until someone notices and adds it. Where a program needs its own folder, grant the
parts it uses rather than the folder minus the parts known to be dangerous. An exposure that
is still a denylist is a debt to close, not a pattern to copy.

**Only a person stops hiding a value.** The lists of what is never hidden (a folder's, in its
policy; the computer's, as released vault entries) are the one setting that sends more. They are
changed only by a person's own request to the server, after the guard in `neverHideRefusal`: no
MCP tool, agent, scheduled task or file in a workspace adds to them, and no detail of a fixed
form or sealed value is ever on one. A list never opens a longer value that holds its words.

**DoeDesk's own tools keep the boundary.** An MCP tool or server bridge that DoeDesk offers runs
outside the sandbox with the server's rights, so it is a way around confinement unless it
holds the boundary itself. Called from a Masked or Redacted thread, it resolves paths within
that thread's copy and never reads an arbitrary host path; it masks what it returns, failures
included; and it never reads, lists, steers or starts an Unmasked thread or one less protected
than its caller. The test for a new tool: could a Masked thread use it to learn something its
own confined program could not read? If so, it leaks.

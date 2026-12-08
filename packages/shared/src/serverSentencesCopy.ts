import { mFallback, msg, part, plural } from "gt-i18n";
import type { M } from "gt-i18n";

// The server writes these in English and stays English; a client says them in its language.
const FIXED: ReadonlyMap<string, string> = new Map([
  [
    "Cancelled because the server shut down before the provider work completed.",
    msg("Cancelled because the server shut down before the provider work completed."),
  ],
  [
    "Cancelled because the server restarted before the provider work completed.",
    msg("Cancelled because the server restarted before the provider work completed."),
  ],
  ["Server shut down", msg("Server shut down")],
  ["Claude is not installed yet.", msg("Claude is not installed yet.")],
  ["Server restarted", msg("Server restarted")],
  ["DoeDesk restarted and resumed this turn", msg("DoeDesk restarted and resumed this turn")],
  [
    "DoeDesk restarted and stopped background work",
    msg("DoeDesk restarted and stopped background work"),
  ],
  [
    "The agent runtime exited and stopped background work",
    msg("The agent runtime exited and stopped background work"),
  ],
  // An Unmasked chat refused in a folder with sealed files (`UNMASKED_SEALED_REFUSAL`).
  [
    "Unmasked mode is unavailable while this folder has sealed files, because it lets your AI access your computer freely. Use Masked or Redacted, or unseal them first.",
    msg(
      "Unmasked mode is unavailable while this folder has sealed files, because it lets your AI access your computer freely. Use Masked or Redacted, or unseal them first.",
    ),
  ],
  [
    "Unmasked mode is unavailable in this folder",
    msg("Unmasked mode is unavailable in this folder"),
  ],
  [
    "De-identification is off in Settings, so your AI could reach your whole computer, including this folder's sealed files. Turn de-identification on in Settings, under Privacy, or unseal the files first.",
    msg(
      "De-identification is off in Settings, so your AI could reach your whole computer, including this folder's sealed files. Turn de-identification on in Settings, under Privacy, or unseal the files first.",
    ),
  ],
  [
    "De-identification is off in a folder with sealed files",
    msg("De-identification is off in a folder with sealed files"),
  ],
  // Why a message was not sent to the AI: the de-identified copy, as `WorkingCopyError` says it.
  [
    "This chat works in your own folder, so there is no de-identified copy to change.",
    msg("This chat works in your own folder, so there is no de-identified copy to change."),
  ],
  [
    "This folder lies outside your home folder, where your AI cannot be kept from the real files. Move it under your home folder to work on it with de-identification, or switch this chat to Unmasked.",
    msg(
      "This folder lies outside your home folder, where your AI cannot be kept from the real files. Move it under your home folder to work on it with de-identification, or switch this chat to Unmasked.",
    ),
  ],
  [
    "DoeDesk privacy is not set up yet, so files cannot be checked for personal data. Open Settings, then Privacy.",
    msg(
      "DoeDesk privacy is not set up yet, so files cannot be checked for personal data. Open Settings, then Privacy.",
    ),
  ],
  [
    "The files could not be checked for personal data, so nothing was given to your AI. Try again in a moment.",
    msg(
      "The files could not be checked for personal data, so nothing was given to your AI. Try again in a moment.",
    ),
  ],
  [
    "Your AI is working in this chat's copy right now. Try again when its turn has ended.",
    msg("Your AI is working in this chat's copy right now. Try again when its turn has ended."),
  ],
  [
    "Changes your AI made in this chat are still waiting for you. Apply or discard them first: changing the privacy mode starts a new copy, and they would be lost.",
    msg(
      "Changes your AI made in this chat are still waiting for you. Apply or discard them first: changing the privacy mode starts a new copy, and they would be lost.",
    ),
  ],
  [
    "Changes your AI made in this chat are still waiting for you. Apply or discard them first: moving this chat to another folder starts a new copy, and they would be lost.",
    msg(
      "Changes your AI made in this chat are still waiting for you. Apply or discard them first: moving this chat to another folder starts a new copy, and they would be lost.",
    ),
  ],
  ["This change is not waiting any more.", msg("This change is not waiting any more.")],
  [
    "The de-identified copy could not be prepared.",
    msg("The de-identified copy could not be prepared."),
  ],
  [
    "DoeDesk cannot keep an AI tool to a de-identified copy of your files on this operating system yet, so your message was not sent. Choose an AI tool that can, or switch this chat to Unmasked.",
    msg(
      "DoeDesk cannot keep an AI tool to a de-identified copy of your files on this operating system yet, so your message was not sent. Choose an AI tool that can, or switch this chat to Unmasked.",
    ),
  ],
  [
    "The program that keeps an AI tool to a de-identified copy of your files is missing on this computer, so your message was not sent. Choose an AI tool that can, or switch this chat to Unmasked.",
    msg(
      "The program that keeps an AI tool to a de-identified copy of your files is missing on this computer, so your message was not sent. Choose an AI tool that can, or switch this chat to Unmasked.",
    ),
  ],
  [
    "This computer does not allow the protection that keeps an AI tool inside a de-identified copy of your files, so your message was not sent. Ask an administrator to allow it (required on Ubuntu 24.04), or switch this chat to Unmasked.",
    msg(
      "This computer does not allow the protection that keeps an AI tool inside a de-identified copy of your files, so your message was not sent. Ask an administrator to allow it (required on Ubuntu 24.04), or switch this chat to Unmasked.",
    ),
  ],
  [
    "This AI tool keeps its sign-in where it could not reach it from a de-identified copy of your files, so your message was not sent. Sign in to it again in Settings, under AI accounts, then send again.",
    msg(
      "This AI tool keeps its sign-in where it could not reach it from a de-identified copy of your files, so your message was not sent. Sign in to it again in Settings, under AI accounts, then send again.",
    ),
  ],
  [
    "This AI tool cannot be kept to a de-identified copy of your files on this computer, so your message was not sent. Choose an AI tool that can, or switch this chat to Unmasked.",
    msg(
      "This AI tool cannot be kept to a de-identified copy of your files on this computer, so your message was not sent. Choose an AI tool that can, or switch this chat to Unmasked.",
    ),
  ],
  // Why a chat's sandbox did not start (`SandboxUnavailableError`, `CONFINEMENT_START_FAILURE`).
  [
    "DoeDesk could not start the protection that keeps your AI inside the copy of your files, so your message was not sent. Send it again; if this keeps happening, install DoeDesk again.",
    msg(
      "DoeDesk could not start the protection that keeps your AI inside the copy of your files, so your message was not sent. Send it again; if this keeps happening, install DoeDesk again.",
    ),
  ],
  [
    "This AI tool cannot be kept inside the de-identified copy on this computer.",
    msg("This AI tool cannot be kept inside the de-identified copy on this computer."),
  ],
  [
    "This AI tool cannot be kept inside the de-identified copy on Windows.",
    msg("This AI tool cannot be kept inside the de-identified copy on Windows."),
  ],
  [
    "This copy of DoeDesk lacks the program that keeps an AI tool inside its copy on Windows. Install DoeDesk again.",
    msg(
      "This copy of DoeDesk lacks the program that keeps an AI tool inside its copy on Windows. Install DoeDesk again.",
    ),
  ],
  [
    "This copy of DoeDesk lacks a part of the program that keeps an AI tool inside its copy on Windows. Install DoeDesk again.",
    msg(
      "This copy of DoeDesk lacks a part of the program that keeps an AI tool inside its copy on Windows. Install DoeDesk again.",
    ),
  ],
  [
    "Install Claude in Settings, under AI accounts, and try again.",
    msg("Install Claude in Settings, under AI accounts, and try again."),
  ],
  [
    "Install Codex in Settings, under AI accounts, and try again.",
    msg("Install Codex in Settings, under AI accounts, and try again."),
  ],
  [
    "Install Antigravity in Settings, under AI accounts, and try again.",
    msg("Install Antigravity in Settings, under AI accounts, and try again."),
  ],
  [
    "This copy of DoeDesk lacks the program that keeps an AI tool inside its copy on Linux. Install DoeDesk again.",
    msg(
      "This copy of DoeDesk lacks the program that keeps an AI tool inside its copy on Linux. Install DoeDesk again.",
    ),
  ],
  [
    "This computer does not allow the protection that keeps an AI tool inside its copy. Ubuntu 24.04 forbids it unless an administrator allows it.",
    msg(
      "This computer does not allow the protection that keeps an AI tool inside its copy. Ubuntu 24.04 forbids it unless an administrator allows it.",
    ),
  ],
  // What to do about a file that could not be given: the second half of that refusal.
  [
    "Checking for personal data is not available right now. Try again in a moment.",
    msg("Checking for personal data is not available right now. Try again in a moment."),
  ],
  [
    "It could not be opened. Check that it is still there and can be opened, then send again.",
    msg("It could not be opened. Check that it is still there and can be opened, then send again."),
  ],
  [
    "It is too large to check for personal data. Send a smaller file, or send your message without it.",
    msg(
      "It is too large to check for personal data. Send a smaller file, or send your message without it.",
    ),
  ],
  [
    "A part of it could not be checked for personal data. Review it in the Studio, or send your message without it.",
    msg(
      "A part of it could not be checked for personal data. Review it in the Studio, or send your message without it.",
    ),
  ],
  [
    "This kind of file cannot be checked for personal data. Save it as a PDF, Word, Excel, PowerPoint, text or picture file, or send your message without it.",
    msg(
      "This kind of file cannot be checked for personal data. Save it as a PDF, Word, Excel, PowerPoint, text or picture file, or send your message without it.",
    ),
  ],
  // The titles kept with a refused turn, and a folder that requires the person's review.
  [
    "This AI tool cannot be used with masking here",
    msg("This AI tool cannot be used with masking here"),
  ],
  [
    "The de-identified copy could not be prepared",
    msg("The de-identified copy could not be prepared"),
  ],
  [
    "Folder files need review before AI reads them",
    msg("Folder files need review before AI reads them"),
  ],
  [
    "DoeDesk could not check this folder's de-identification review status, so the turn was not started. Open Review files in the header and try again.",
    msg(
      "DoeDesk could not check this folder's de-identification review status, so the turn was not started. Open Review files in the header and try again.",
    ),
  ],
]);

const STATUS_NOT_CHECKED = /^(.+) provider status has not been checked in this session yet\.$/u;
// The Windows container's refusals, which name the AI tool (`windowsContainer.ts`).
const NOT_SIGNED_IN =
  /^(.+) is not signed in on this computer\. Open \1, sign in, and try again\.$/u;
const SIGN_IN_TO_RENEW =
  /^(.+)'s sign-in has to be renewed before a Masked or Redacted chat can use it\. Open \1 once, then try again\.$/u;
const NEEDS_PROGRAM_FILE =
  /^A Masked or Redacted chat on Windows needs (.+)'s own program file \(\.exe\)\. ([\s\S]+)$/u;
const WORKER_ANSWERED = /^The worker answered (\d{3}): ([\s\S]*)$/u;
// `"lease.pdf", "notes.docx" could not be given …. <what to do>`: the names, then the next step.
const FILE_NOT_GIVEN =
  /^([\s\S]+) could not be given to your AI, so your message was not sent\. ([\s\S]+)$/u;
const FILES_NOT_REVIEWED =
  /^(\d+) files? in this folder ha(?:s|ve) not been reviewed yet \(([\s\S]*)\)\. Open Review files in the header to review them, or choose another answer than "Always require my review" there\.$/u;

/**
 * A sentence the server wrote, in the app's language when it is one of the fixed sentences a
 * person meets in ordinary use. Any other text is returned as the server wrote it.
 */
export function serverSentence(text: string, resolve: M = mFallback): string {
  const fixed = FIXED.get(text.trim());
  if (fixed !== undefined) return resolve(fixed);
  const notChecked = STATUS_NOT_CHECKED.exec(text.trim());
  if (notChecked !== null) {
    const provider = notChecked[1]!;
    return resolve(msg`${{ provider }} provider status has not been checked in this session yet.`);
  }
  const notSignedIn = NOT_SIGNED_IN.exec(text.trim());
  if (notSignedIn !== null) {
    const tool = notSignedIn[1]!;
    return resolve(
      msg`${{ tool }} is not signed in on this computer. Open ${{ tool }}, sign in, and try again.`,
    );
  }
  const toRenew = SIGN_IN_TO_RENEW.exec(text.trim());
  if (toRenew !== null) {
    const tool = toRenew[1]!;
    return resolve(
      msg`${{ tool }}'s sign-in has to be renewed before a Masked or Redacted chat can use it. Open ${{ tool }} once, then try again.`,
    );
  }
  const needsProgram = NEEDS_PROGRAM_FILE.exec(text.trim());
  if (needsProgram !== null) {
    const tool = needsProgram[1]!;
    const next = FIXED.get(needsProgram[2]!);
    const opening = resolve(
      msg`A Masked or Redacted chat on Windows needs ${{ tool }}'s own program file (.exe).`,
    );
    return `${opening} ${next === undefined ? needsProgram[2]! : resolve(next)}`;
  }
  const worker = WORKER_ANSWERED.exec(text.trim());
  if (worker !== null) {
    const status = worker[1]!;
    const detail = worker[2]!;
    return resolve(msg`The worker answered ${{ status }}: ${{ detail }}`);
  }
  const notGiven = FILE_NOT_GIVEN.exec(text.trim());
  if (notGiven !== null) {
    const names = notGiven[1]!;
    const opening =
      names === "A file"
        ? resolve(msg("A file could not be given to your AI, so your message was not sent."))
        : resolve(msg`${{ names }} could not be given to your AI, so your message was not sent.`);
    const next = FIXED.get(notGiven[2]!);
    return `${opening} ${next === undefined ? notGiven[2]! : resolve(next)}`;
  }
  const notReviewed = FILES_NOT_REVIEWED.exec(text.trim());
  if (notReviewed !== null) {
    const count = Number(notReviewed[1]);
    const sample = notReviewed[2]!;
    return resolve(
      msg`${plural(
        { count },
        {
          one: part`${{ count }} file in this folder has not been reviewed yet (${{ sample }}). Open Review files in the header to review them, or choose another answer than "Always require my review" there.`,
          other: part`${{ count }} files in this folder have not been reviewed yet (${{ sample }}). Open Review files in the header to review them, or choose another answer than "Always require my review" there.`,
        },
      )}`,
    );
  }
  return text;
}

/**
 * The name a person reads for one of the sealed-file tools, whose own names are written for
 * agents. Undefined for any other tool. `label` is the tool's name or the title made from it.
 */
export function sealedToolTitle(
  label: string | null | undefined,
  resolve: M = mFallback,
): string | undefined {
  const tool = label
    ?.trim()
    .toLowerCase()
    .replace(/^.*(?:__|[.:/])/u, "")
    .replace(/[\s_-]+/gu, "_");
  switch (tool) {
    case "ask_documents":
      return resolve(msg("Ask about sealed files"));
    case "fill_sealed":
      return resolve(msg("Make a finished file"));
    case "list_sealed":
      return resolve(msg("List sealed files"));
    default:
      return undefined;
  }
}

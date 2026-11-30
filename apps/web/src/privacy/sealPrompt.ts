import { sha256 } from "@noble/hashes/sha2";
import {
  MAX_SEALED_AT_ONCE,
  type PrivacySealedResult,
  type ProviderDriverKind,
} from "@t3tools/contracts";
import { msg } from "gt-react";
import { create } from "zustand";

import { fileHasUnsavedEdits } from "~/components/files/fileSaveSessions";
import { sealConfirmedWith } from "~/components/privacy/sealReader";
import { unreadReason } from "~/components/privacy/unreadReason";
import { toastManager } from "~/components/ui/toast";
import { m } from "~/i18n/messages";
import { fileNameInText } from "~/lib/fileNameText";
import { readOpenChatMode } from "./openChatMode";
import { changeSealedDocuments, privacyStatusNow, reloadPrivacyStatus } from "./privacyClient";

/**
 * The chat a seal was asked from, so the confirmation can name its model and the company behind
 * it. `model` is the name the model picker shows; null when the chat has not settled on one.
 */
export interface SealAi {
  readonly driver: ProviderDriverKind;
  readonly model: string | null;
}

/** A file the person asked to seal: one in the folder, by its path, or one attached to a message. */
export interface SealRequest {
  readonly projectId: string;
  readonly name: string;
  /** Absent when sealing was asked outside any chat. */
  readonly ai?: SealAi | undefined;
  /** Absolute path on the machine that holds the folder. The file is moved out when sealed. */
  readonly path?: string;
  /**
   * An attached file, which is a copy. Where the project's folder holds the file itself, the
   * server seals that; otherwise the copy is sealed and the person is told what stays readable.
   */
  readonly file?: File;
  /**
   * The file `file` was made from, when the app changed its bytes to send it: a picture made
   * smaller. It is the one looked for in the folder; `file` is what is sealed when it is not there.
   */
  readonly source?: File | undefined;
  /** Called once sealed, with the handle the AI knows the document by. */
  readonly onSealed?: (handle: string) => void;
  /** Called when the person took the sealing back with Undo, after the file was unsealed. */
  readonly onUndone?: (handle: string) => void;
}

export interface UnsealRequest {
  readonly projectId: string;
  readonly handle: string;
  readonly name: string;
  /** False when it was sealed from a copy, so nothing goes back into a folder. */
  readonly movedOut: boolean;
}

/** Several files of the folder, picked in the file list and sealed under one confirmation. */
export interface SealFilesRequest {
  readonly projectId: string;
  readonly ai?: SealAi | undefined;
  /** Absolute paths on the machine that holds the folder. */
  readonly paths: ReadonlyArray<string>;
}

/** A subfolder of the project: its files are sealed now, and each new one as it arrives. */
export interface SealFolderRequest {
  readonly projectId: string;
  readonly name: string;
  readonly ai?: SealAi | undefined;
  /** Absolute path on the machine that holds the folder. */
  readonly path: string;
}

export interface UnsealFolderRequest {
  readonly projectId: string;
  readonly name: string;
  readonly path: string;
  /** Sealed files that go back into the folder. */
  readonly files: number;
}

/**
 * Switches the chat a seal was asked from to Masked, when that chat is Unmasked: a folder with
 * sealed files runs only Masked and Redacted chats. Resolves true once it is Masked.
 */
export type SwitchChat = () => Promise<boolean>;

/** For a seal asked from a chat (`ai` set) that is Unmasked: the switch the seal waits for. */
const switchFor = (ai: SealAi | undefined): SwitchChat | undefined => {
  if (ai === undefined) return undefined;
  const leave = readOpenChatMode()?.leaveUnmasked;
  return leave === undefined ? undefined : () => leave("masked");
};

/** What the server found before a confirmation. Null until it answers. */
export type SealInspection = NonNullable<PrivacySealedResult["inspected"]> | null;

/**
 * What the AI company would be told the first few files are called: each name with the values
 * found in it masked, or null for one that cannot be checked now. Null until the server answers.
 */
export type SealLabels = NonNullable<PrivacySealedResult["labels"]> | null;

/**
 * For a file that is attached to a message and so came as a copy: what the project's folder
 * holds of it. `pending` until the server has looked; `unknown` when it could not say.
 */
export type SealCopy = NonNullable<PrivacySealedResult["copy"]> | "pending" | "unknown";

export type SealPrompt =
  | {
      readonly kind: "seal";
      readonly request: SealRequest;
      /** The person's own repository keeps earlier versions of the file. */
      readonly inGit: boolean;
      /** Chats ran in the folder while the file could be read there. */
      readonly seenByChats: boolean;
      /** The file is of a kind DoeDesk cannot read: sealed, it cannot be asked about. */
      readonly unreadable: boolean;
      readonly labels: SealLabels;
      /** Set for an attached file. Undefined for one sealed where it lies. */
      readonly copy?: SealCopy;
      /**
       * Whether the dialog says what sealing is and does. False when the person already confirmed
       * sealing with this reader and the dialog is back only for what sealing cannot cover.
       */
      readonly explain: boolean;
      readonly switchChat?: SwitchChat | undefined;
    }
  | {
      readonly kind: "sealFiles";
      readonly request: SealFilesRequest;
      readonly inspected: SealInspection;
      readonly seenByChats: boolean;
      readonly labels: SealLabels;
      readonly switchChat?: SwitchChat | undefined;
    }
  | {
      readonly kind: "sealFolder";
      readonly request: SealFolderRequest;
      readonly inspected: SealInspection;
      readonly seenByChats: boolean;
      readonly labels: SealLabels;
      readonly switchChat?: SwitchChat | undefined;
    }
  | { readonly kind: "unseal"; readonly request: UnsealRequest }
  | { readonly kind: "unsealFolder"; readonly request: UnsealFolderRequest };

/**
 * `prompt` outlives `open` so the dialog keeps its words while it closes. `working`: files being
 * sealed with no dialog, which their Seal controls show as busy.
 */
export const useSealPrompt = create<{
  prompt: SealPrompt | null;
  open: boolean;
  working: ReadonlyArray<SealRequest>;
}>(() => ({ prompt: null, open: false, working: [] }));

export const closeSealPrompt = (): void => useSealPrompt.setState({ open: false });

/** Whether this file is being sealed with no dialog right now: its Seal control waits. */
export function useSealWorking(target: {
  readonly path?: string | null;
  readonly file?: File | null;
}): boolean {
  return useSealPrompt((state) =>
    state.working.some(
      (request) =>
        (target.path != null && request.path === target.path) ||
        (target.file != null && request.file === target.file),
    ),
  );
}

type SealFilePrompt = Extract<SealPrompt, { kind: "seal" }>;

/**
 * What sealing this file would leave readable or cannot take back, each of which the person is
 * told before it is sealed: Git's earlier versions, what chats already read, and a file in the
 * folder that stays readable when only an attached copy is sealed.
 */
export const sealCaveats = (
  prompt: Pick<SealFilePrompt, "inGit" | "seenByChats" | "copy">,
): { readonly inGit: boolean; readonly seenByChats: boolean; readonly copy: boolean } => {
  const { copy } = prompt;
  return {
    inGit: prompt.inGit,
    seenByChats: prompt.seenByChats,
    copy:
      copy !== undefined &&
      copy !== "pending" &&
      (copy === "unknown" ||
        (copy.original === null && (copy.readable.length > 0 || !copy.complete))),
  };
};

const hasCaveat = (prompt: SealFilePrompt): boolean =>
  Object.values(sealCaveats(prompt)).some(Boolean);

type Unsealed = NonNullable<PrivacySealedResult["unsealed"]>;

/** What is said once a file is unsealed, from the dialog or by Undo. */
export const unsealedToast = (unsealed: Unsealed): Parameters<typeof toastManager.add>[0] => {
  const name = fileNameInText(unsealed.name);
  if (unsealed.path === null) {
    return {
      type: "success",
      title: m(msg("{name} is no longer sealed", { name })),
      description: m(
        msg("DoeDesk no longer keeps a copy. The file on your computer is unchanged."),
      ),
    };
  }
  return unsealed.renamed
    ? {
        type: "warning",
        title: m(msg("{name} is no longer sealed", { name })),
        description: m(
          msg(
            "Another file named {name} is in the folder now, so the unsealed file was saved as {restoredName}.",
            {
              name,
              restoredName: fileNameInText(unsealed.path.split(/[\\/]/).at(-1) ?? unsealed.path),
            },
          ),
        ),
      }
    : { type: "success", title: m(msg("{name} is back in the folder", { name })) };
};

const undoSeal = (request: SealRequest, handle: string): void => {
  const failed = (message?: string | null) =>
    toastManager.add({
      type: "error",
      title: m(msg("The file could not be unsealed.")),
      ...(message == null ? {} : { description: message }),
    });
  void changeSealedDocuments({ action: "remove", projectId: request.projectId, handle }).then(
    (result) => {
      if (!result.ok || result.unsealed === undefined) return void failed(result.message);
      request.onUndone?.(handle);
      toastManager.add(unsealedToast(result.unsealed));
    },
    () => failed(),
  );
};

/**
 * Seals the file and says what happened, with Undo. Resolves to what went wrong, in words for
 * the person, or to null once the file is sealed.
 */
export const performSeal = async (
  request: SealRequest,
  neutralLabel: boolean,
): Promise<string | null> => {
  const neutral = neutralLabel ? { neutralLabel: true } : {};
  const generic = () => m(msg("The file could not be sealed."));
  const result = await (
    request.path !== undefined
      ? changeSealedDocuments({
          action: "addPath",
          projectId: request.projectId,
          path: request.path,
          move: true,
          ...neutral,
        })
      : request.file === undefined
        ? Promise.reject(new Error("nothing to seal"))
        : Promise.all([
            fileToBase64(request.file),
            request.source === undefined ? undefined : digestOf(request.source),
          ]).then(([data, madeFrom]) =>
            changeSealedDocuments({
              action: "add",
              projectId: request.projectId,
              name: request.name,
              data,
              ...(madeFrom === undefined || request.source === undefined
                ? {}
                : { madeFrom: { name: request.source.name || request.name, ...madeFrom } }),
              ...neutral,
            }),
          )
  ).catch(() => null);
  if (result === null) return generic();
  const { handle } = result;
  if (!result.ok || handle === null) return result.message ?? generic();
  request.onSealed?.(handle);
  const unread = result.listing.documents.find((document) => document.handle === handle)?.unread;
  // An attached file is a copy. The server says whether it sealed the folder's own file.
  const movedOut = request.path !== undefined || (result.copy?.original ?? null) !== null;
  const staysReadable =
    !movedOut &&
    result.copy !== undefined &&
    (result.copy.readable.length > 0 || !result.copy.complete);
  const name = fileNameInText(request.name);
  const id = toastManager.add({
    ...(staysReadable
      ? {
          type: "warning",
          title: m(msg("Only the attached copy of {name} is sealed", { name })),
          description: m(
            msg(
              "The file in the folder stays readable by your AI. To seal it there, open the file list and choose Seal… on the file.",
            ),
          ),
        }
      : unread !== undefined
        ? {
            type: "warning",
            title: m(msg("{name} is sealed, but cannot be asked about yet", { name })),
            description: `${unreadReason(unread, m)} ${m(
              msg("It moved out of the folder, so your AI cannot open it."),
            )}`,
          }
        : {
            type: "success",
            title: m(msg("{name} is sealed", { name })),
            description: movedOut
              ? m(msg("It moved out of the folder. Your AI can ask about it, but cannot open it."))
              : m(
                  msg(
                    "It was removed from your message. Your AI can ask about it, but cannot open it.",
                  ),
                ),
          }),
    actionProps: {
      children: m(msg("Undo")),
      onClick: () => {
        toastManager.close(id);
        undoSeal(request, handle);
      },
    },
  });
  return null;
};

const digests = new WeakMap<File, Promise<{ readonly sha256: string; readonly size: number }>>();

/** A file's digest and size, read once: the server finds the folder's own file by them. */
const digestOf = (file: File): Promise<{ readonly sha256: string; readonly size: number }> => {
  const known = digests.get(file);
  if (known !== undefined) return known;
  const read = file.arrayBuffer().then((buffer) => {
    const bytes = new Uint8Array(buffer);
    return {
      sha256: [...sha256(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join(""),
      size: bytes.length,
    };
  });
  digests.set(file, read);
  // A file that could not be read is read again the next time it is asked for.
  read.catch(() => digests.delete(file));
  return read;
};

/** What the server knows of the file before it is sealed. `failed`: it could not say. */
const inspectSeal = async (
  request: SealRequest,
): Promise<Partial<SealFilePrompt> & { readonly failed?: true }> => {
  if (request.path !== undefined) {
    // Asked before the file is sealed: what sealing cannot take back.
    const result = await changeSealedDocuments({
      action: "inspect",
      projectId: request.projectId,
      path: request.path,
    }).catch(() => null);
    return result === null
      ? { failed: true }
      : {
          inGit: result.inGit === true,
          seenByChats: result.seenByChats === true,
          unreadable: (result.inspected?.unsupported ?? 0) > 0,
          labels: result.labels ?? [],
        };
  }
  // An attached file is a copy with no path: the server looks for the file itself in the
  // folder by its digest, so the person is told what sealing will and will not cover.
  const { file } = request;
  if (file === undefined) return { copy: "unknown", labels: [] };
  try {
    // A picture made smaller to send is looked for by the file it was made from.
    const lookedFor = request.source ?? file;
    const result = await changeSealedDocuments({
      action: "inspectCopy",
      projectId: request.projectId,
      name: (request.source?.name ?? "") || request.name,
      ...(await digestOf(lookedFor)),
    });
    return {
      copy: result.copy ?? "unknown",
      labels: result.labels ?? [],
      inGit: result.inGit === true,
      seenByChats: result.seenByChats === true,
      unreadable: (result.inspected?.unsupported ?? 0) > 0,
    };
  } catch {
    return { copy: "unknown", labels: [] };
  }
};

/**
 * Seals a file. The first time with whoever reads sealed files now, a short dialog says what
 * sealing does and where the file is read. After that the file is sealed at once, and the dialog
 * comes back only for what sealing would leave readable or cannot take back.
 */
export const requestSeal = (request: SealRequest): void => {
  // Whichever screen asked: a save still on its way would write the file back into the folder.
  if (request.path !== undefined && fileHasUnsavedEdits(request.path)) {
    toastManager.add({
      type: "warning",
      title: m(msg("{name} has edits that are not saved yet", { name: request.name })),
      description: m(msg("Seal it once they are saved, which takes a moment.")),
    });
    return;
  }
  if (useSealPrompt.getState().working.includes(request)) return;
  const switchChat = switchFor(request.ai);
  const start: SealFilePrompt = {
    kind: "seal",
    request,
    inGit: false,
    seenByChats: false,
    unreadable: false,
    labels: null,
    explain: true,
    switchChat,
    ...(request.path === undefined ? { copy: "pending" as const } : {}),
  };
  // A worker connected from another window or device since this one last read the status.
  const reloaded = reloadPrivacyStatus().catch(() => undefined);
  const inspected = inspectSeal(request);
  if (!sealConfirmedWith(privacyStatusNow())) {
    useSealPrompt.setState({ prompt: start, open: true });
    void inspected.then(({ failed: _failed, ...found }) => {
      const { prompt } = useSealPrompt.getState();
      if (prompt?.kind === "seal" && prompt.request === request) {
        useSealPrompt.setState({ prompt: { ...prompt, ...found } });
      }
    });
    return;
  }
  const settle = () =>
    useSealPrompt.setState((state) => ({
      working: state.working.filter((other) => other !== request),
    }));
  useSealPrompt.setState((state) => ({ working: [...state.working, request] }));
  void Promise.all([inspected, reloaded])
    .then(async ([{ failed, ...found }]) => {
      const prompt = { ...start, ...found };
      const status = privacyStatusNow();
      // Asked again after the status was read again: the reader may have changed elsewhere.
      const confirmed = sealConfirmedWith(status);
      // From an Unmasked chat the dialog always comes: sealing there switches the chat first.
      if (!confirmed || failed === true || hasCaveat(prompt) || switchChat !== undefined) {
        useSealPrompt.setState({
          prompt: {
            ...prompt,
            explain: !confirmed || (!hasCaveat(prompt) && switchChat === undefined),
          },
          open: true,
        });
        return;
      }
      const problem = await performSeal(request, status?.sealConfirmed?.neutralLabel === true);
      if (problem !== null) {
        toastManager.add({
          type: "error",
          title: m(msg("{name} could not be sealed", { name: fileNameInText(request.name) })),
          description: problem,
        });
      }
    })
    .finally(settle);
};

const lastPart = (filePath: string): string => filePath.split(/[\\/]/).at(-1) ?? filePath;

/** Fills in what the server found, unless the person has moved on to another prompt. */
const inspectFor = (
  request: SealFilesRequest | SealFolderRequest,
  payload: Parameters<typeof changeSealedDocuments>[0],
): void => {
  const current = () => {
    const { prompt } = useSealPrompt.getState();
    return (prompt?.kind === "sealFiles" || prompt?.kind === "sealFolder") &&
      prompt.request === request
      ? prompt
      : null;
  };
  // The confirmation states the count: with no count there is nothing to confirm.
  const failed = () => {
    if (current() === null) return;
    closeSealPrompt();
    toastManager.add({
      type: "error",
      title: m(msg("The files could not be counted, so nothing was sealed")),
    });
  };
  void changeSealedDocuments(payload).then((result) => {
    const prompt = current();
    if (result.inspected === undefined) failed();
    else if (prompt !== null) {
      useSealPrompt.setState({
        prompt: {
          ...prompt,
          inspected: result.inspected,
          seenByChats: result.seenByChats === true,
          labels: result.labels ?? [],
        },
      });
    }
  }, failed);
};

/** Several files from the file list, under one confirmation. One file takes the usual prompt. */
export const requestSealFiles = (request: SealFilesRequest): void => {
  const [only] = request.paths;
  if (only === undefined) return;
  if (request.paths.length === 1) {
    requestSeal({ projectId: request.projectId, name: lastPart(only), path: only, ai: request.ai });
    return;
  }
  const unsaved = request.paths.find(fileHasUnsavedEdits);
  if (unsaved !== undefined) {
    toastManager.add({
      type: "warning",
      title: m(msg("{name} has edits that are not saved yet", { name: lastPart(unsaved) })),
      description: m(msg("Seal the files once they are saved, which takes a moment.")),
    });
    return;
  }
  if (request.paths.length > MAX_SEALED_AT_ONCE) {
    toastManager.add({
      type: "warning",
      title: m(
        msg("Seal up to {limit} files at a time", { limit: MAX_SEALED_AT_ONCE.toLocaleString() }),
      ),
      description: m(msg("To seal everything in a folder, seal the folder.")),
    });
    return;
  }
  useSealPrompt.setState({
    prompt: {
      kind: "sealFiles",
      request,
      inspected: null,
      seenByChats: false,
      labels: null,
      switchChat: switchFor(request.ai),
    },
    open: true,
  });
  void reloadPrivacyStatus().catch(() => undefined);
  inspectFor(request, {
    action: "inspectPaths",
    projectId: request.projectId,
    paths: request.paths,
  });
};

export const requestSealFolder = (request: SealFolderRequest): void => {
  useSealPrompt.setState({
    prompt: {
      kind: "sealFolder",
      request,
      inspected: null,
      seenByChats: false,
      labels: null,
      switchChat: switchFor(request.ai),
    },
    open: true,
  });
  void reloadPrivacyStatus().catch(() => undefined);
  inspectFor(request, {
    action: "inspectFolder",
    projectId: request.projectId,
    path: request.path,
  });
};

export const requestUnseal = (request: UnsealRequest): void =>
  useSealPrompt.setState({ prompt: { kind: "unseal", request }, open: true });

export const requestUnsealFolder = (request: UnsealFolderRequest): void =>
  useSealPrompt.setState({ prompt: { kind: "unsealFolder", request }, open: true });

/**
 * Where an attached file lies on this computer, when the desktop app can say and it is inside
 * `folder`: such a file is sealed in place, or its readable copy would stay in the folder.
 */
export const attachedFilePathInFolder = (file: File, folder: string | null): string | undefined => {
  if (folder === null) return undefined;
  let filePath: string | undefined;
  try {
    filePath = window.desktopBridge?.getPathForFile?.(file) || undefined;
  } catch {
    return undefined;
  }
  if (filePath === undefined) return undefined;
  const root = folder.replace(/[\\/]+$/, "");
  return filePath.startsWith(`${root}/`) || filePath.startsWith(`${root}\\`) ? filePath : undefined;
};

const fileToBase64 = async (file: File): Promise<string> => {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
};

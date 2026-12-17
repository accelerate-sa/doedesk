import {
  isGivenPath,
  type NewlyGiven,
  type ReviewStopFolderRow,
  reviewStopOf,
  reviewStopRows,
} from "@t3tools/client-runtime/state/chat-copy";
import type {
  ChatPrivacyMode,
  DeidentifyFileRef,
  DeidentifyWorkspace,
  EnvironmentId,
} from "@t3tools/contracts";
import { fileBasename } from "@t3tools/shared/path";
import { useEffect, useRef, useState } from "react";

import { type DeidentifyClient, liveDeidentifyClient } from "~/privacy/deidentifyClient";
import { rememberDeidentifyPolicy, useKnownDeidentifyPolicy } from "~/privacy/deidentifyPolicy";

import type { StudioQueue } from "./DeidentifyStudioDialog";
import { canDeidentify, hiddenCount, listKeptCount } from "./deidentifyModel";
import { useDeidentificationPlace } from "./useDeidentificationOffered";

/** A file attached to a message that has not been sent: its bytes, or where they were uploaded. */
export interface PreSendAttachment {
  readonly id: string;
  readonly name: string;
  readonly file?: File | null | undefined;
  readonly uploadedAttachmentId?: string | undefined;
  /** True while the composer is still uploading this file to the server's pending attachment store. */
  readonly uploading?: boolean | undefined;
}

/** `ready`: checked and waiting for a look. `stale`: changed since it was reviewed. */
type AttachmentStatus = "scanning" | "ready" | "stale" | "reviewed" | "failed";

/** `plain`: named only: a file of the folder the Studio does not open, checked when sent. */
export type PreSendStatus = AttachmentStatus | "plain";

interface Checked {
  readonly ref: DeidentifyFileRef | null;
  readonly status: AttachmentStatus;
  readonly itemCount: number;
  readonly listKept: number;
}

export interface PreSendEntry {
  readonly id: string;
  readonly name: string;
  readonly status: PreSendStatus;
  /** How many values the copy would hide. */
  readonly itemCount: number;
  /** How many places are sent as written because a list of the person's says so. */
  readonly listKept: number;
  readonly openStudio: () => void;
}

/** An attachment's entry: its file was read here, so its status is never `plain`. */
type AttachmentEntry = PreSendEntry & { readonly status: AttachmentStatus };

/** A folder, or more single files than are listed one by one, summed up in a line. */
export interface PreSendFolderRow extends Omit<ReviewStopFolderRow, "path"> {
  /** The folder's name. Null for the whole folder and for a sum of single files. */
  readonly name: string | null;
}

/** What the person is shown before a message gives the AI files it has not been given before. */
export interface PreSendStop {
  /** `strict`: the folder requires the person's review, so there is no sending without it. */
  readonly kind: "ask" | "strict";
  /** Attachments still waiting for a review, then the folder's files the message gives. */
  readonly files: ReadonlyArray<PreSendEntry>;
  readonly folders: ReadonlyArray<PreSendFolderRow>;
  /** Everything listed has the person's review. */
  readonly allReviewed: boolean;
  /**
   * The chat runs on another computer: its files are named, not counted, and cannot be opened
   * for review from here. That computer checks them and keeps its folder's own rule.
   */
  readonly elsewhere: boolean;
  /** A file is still being checked, so there is nothing to open yet. */
  readonly checking: boolean;
}

/** What the composer knows of the message at the moment it is sent. */
export interface PreSendGiven {
  /** False where the chat is not de-identified at all: nothing in it stops. */
  readonly deidentified: boolean;
  /** What the message would newly give the AI from the person's folder. */
  readonly items: ReadonlyArray<NewlyGiven>;
}

export interface PreSendController {
  readonly deidentify: DeidentifyClient;
  /** The attachments that can be de-identified, in the order they were attached. */
  readonly entries: ReadonlyArray<AttachmentEntry>;
  /** Lookup one attachment's live review entry by composer attachment id. */
  readonly entryOf: (id: string) => AttachmentEntry | undefined;
  /**
   * Call before sending. True: send now. False: the message waits for the person, and `send`
   * is called once they choose to send.
   */
  readonly guardSend: (
    send: () => void,
    chatMode?: ChatPrivacyMode,
    given?: PreSendGiven,
  ) => boolean;
  /** What a held message shows. Null when no message is held. */
  readonly stop: PreSendStop | null;
  readonly sendHeld: () => void;
  readonly releaseHeld: () => void;
  readonly reviewWaiting: () => void;
  readonly studio: {
    readonly file: DeidentifyFileRef;
    readonly queue: StudioQueue | undefined;
    readonly onReviewed: () => void;
    readonly onClose: () => void;
  } | null;
  /** The folder's own review list, opened for a folder that is given whole. */
  readonly folderReview: {
    readonly projectId: string;
    readonly onClose: () => void;
  } | null;
}

type Listing = Extract<DeidentifyWorkspace, { readonly ok: true }>;

interface Held {
  readonly send: () => void;
  readonly kind: "ask" | "strict";
  readonly items: ReadonlyArray<NewlyGiven>;
  readonly elsewhere: boolean;
}

const SCANNING: Checked = { ref: null, status: "scanning", itemCount: 0, listKept: 0 };

const NONE_GIVEN: ReadonlyArray<string> = [];

const WORKSPACE_ID = "workspace:";

/** The folder's files a held message gives, as single rows and as folders summed up. */
const givenRows = (
  items: ReadonlyArray<NewlyGiven>,
  listing: Listing | null,
): {
  readonly single: ReadonlyArray<string>;
  readonly folders: ReadonlyArray<PreSendFolderRow>;
} => {
  const rows = reviewStopRows(items, listing?.files ?? null);
  return {
    single: rows.single,
    folders: rows.folders.map(({ path, ...folder }) => ({
      ...folder,
      name: path === null ? null : fileBasename(path),
    })),
  };
};

/**
 * Checks each attached file as it is attached, and stops a message that gives the AI files it
 * has not been given before: the person reviews what will be given, or sends. A folder can
 * require the review or ask for no stop. Only for a chat on this computer, where files open.
 */
export function usePreSendDeidentification({
  client = liveDeidentifyClient,
  environmentId,
  projectId,
  attachments,
  givenBefore = NONE_GIVEN,
}: {
  readonly client?: DeidentifyClient;
  /** Where the message will run. Files are checked on this computer, so only its own chats are. */
  readonly environmentId: EnvironmentId | null;
  readonly projectId: string | null | undefined;
  readonly attachments: ReadonlyArray<PreSendAttachment>;
  /** What the chat already holds: a file of it that changed since its review stops once more. */
  readonly givenBefore?: ReadonlyArray<string>;
}): PreSendController {
  const place = useDeidentificationPlace(environmentId);
  const here = place === "here";
  // A chat with no folder has attachments to check, and no folder's files or policy to read.
  const enabled = here && projectId !== null && projectId !== undefined;
  const [checked, setChecked] = useState<Readonly<Record<string, Checked>>>({});
  const policy = useKnownDeidentifyPolicy(enabled ? projectId : null);
  const [held, setHeld] = useState<Held | null>(null);
  // The folder's files as the server lists them, read while a message is held for them.
  const [listing, setListing] = useState<Listing | null>(null);
  const [listed, setListed] = useState(false);
  const [folderOpen, setFolderOpen] = useState(false);
  const [reviewing, setReviewing] = useState<{
    readonly files: ReadonlyArray<{ readonly id: string; readonly ref: DeidentifyFileRef }>;
    readonly index: number;
  } | null>(null);
  const started = useRef(new Set<string>());
  const scans = useRef(new Map<string, AbortController>());
  const [paused, setPaused] = useState<ReadonlySet<string>>(() => new Set());
  const passing = useRef(false);
  const listingRun = useRef<AbortController | null>(null);
  // Files the chat holds whose review no longer covers them: they changed since. Read ahead of
  // sending, so a message never waits for the folder to be listed.
  const [changedGiven, setChangedGiven] = useState<ReadonlyArray<string>>([]);
  // The changed files the person was already stopped for: said once, not with every message.
  const [shownChanged, setShownChanged] = useState<ReadonlyArray<string>>([]);

  const supported = here ? attachments.filter((attachment) => canDeidentify(attachment.name)) : [];
  const check = async (
    attachment: PreSendAttachment,
    known: DeidentifyFileRef | null,
    signal?: AbortSignal,
  ): Promise<Checked> => {
    let ref = known;
    if (ref === null && attachment.uploadedAttachmentId !== undefined) {
      ref = {
        kind: "attachment",
        ...(projectId ? { projectId } : {}),
        attachmentId: attachment.uploadedAttachmentId,
        name: attachment.name,
      };
    }
    if (ref === null && attachment.file !== null && attachment.file !== undefined) {
      const staged = await client.stage(attachment.file);
      if (staged.ok)
        ref = {
          kind: "staged",
          ...(projectId ? { projectId } : {}),
          stagedId: staged.stagedId,
          name: attachment.name,
        };
    }
    const result =
      ref === null || signal?.aborted
        ? null
        : await client.inspect(ref, signal ? { signal } : undefined);
    return result === null || !result.ok
      ? { ref, status: "failed", itemCount: 0, listKept: 0 }
      : {
          ref,
          status:
            result.layer.reviewState === "reviewed"
              ? "reviewed"
              : result.layer.reviewState === "stale"
                ? "stale"
                : "ready",
          itemCount: hiddenCount(result.layer.items),
          listKept: listKeptCount(result.layer.items),
        };
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the folder's review policy from the server
  useEffect(() => {
    if (!enabled || projectId === null || projectId === undefined) return;
    let live = true;
    void client.policy({ projectId }).then((next) => {
      if (live && next !== null) rememberDeidentifyPolicy(projectId, next);
    });
    return () => {
      live = false;
    };
  }, [client, enabled, projectId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts the server's check of a file the moment it is attached
  useEffect(() => {
    for (const [id, scan] of scans.current) {
      if (supported.some((file) => file.id === id)) continue;
      scan.abort();
      scans.current.delete(id);
      started.current.delete(id);
    }
    for (const attachment of supported) {
      if (started.current.has(attachment.id) || paused.has(attachment.id)) continue;
      // Wait for an in-flight upload so inspection targets the pending attachmentId claimed on Send.
      if (attachment.uploading === true && attachment.uploadedAttachmentId === undefined) continue;
      started.current.add(attachment.id);
      const scan = new AbortController();
      scans.current.set(attachment.id, scan);
      void check(attachment, null, scan.signal).then((next) => {
        if (scan.signal.aborted) return;
        scans.current.delete(attachment.id);
        setChecked((current) => ({ ...current, [attachment.id]: next }));
      });
    }
    // Runs again whenever the attachments do: a file already started is passed over.
  }, [supported, check, paused]);

  const stopKind = reviewStopOf(policy);
  const watchesGiven = enabled && stopKind !== "off" && givenBefore.length > 0;
  const givenKey = givenBefore.join("\n");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the server which given files changed since their review, when the chat opens and when the person comes back to the window
  useEffect(() => {
    if (!watchesGiven || projectId === null || projectId === undefined) return;
    let live = true;
    const read = () =>
      void client.workspace(projectId).then((result) => {
        if (!live || !result.ok) return;
        const given = givenKey.split("\n");
        setChangedGiven(
          result.files
            .filter((file) => file.status === "stale" && isGivenPath(given, file.path))
            .map((file) => file.path),
        );
      });
    read();
    window.addEventListener("focus", read);
    return () => {
      live = false;
      window.removeEventListener("focus", read);
    };
  }, [client, watchesGiven, projectId, givenKey]);

  /**
   * Counts the folder's files for a held message. Single files that were never checked are
   * checked now, so each says what was found in it; a folder is only counted, never waited for.
   */
  const loadListing = async (items: ReadonlyArray<NewlyGiven>, scan: boolean) => {
    if (!enabled || projectId === null || projectId === undefined) return;
    listingRun.current?.abort();
    const run = new AbortController();
    listingRun.current = run;
    const first = await client.workspace(projectId);
    if (run.signal.aborted) return;
    if (!first.ok) {
      setListed(true);
      return;
    }
    setListing(first);
    const unchecked = givenRows(items, first).single.filter((path) => {
      const status = first.files.find((file) => file.path === path)?.status;
      return status === "notScanned" || status === "stale";
    });
    if (scan && unchecked.length > 0) {
      const next = await client.scan(projectId, unchecked, run.signal);
      if (run.signal.aborted) return;
      if (next.ok) setListing(next);
    }
    setListed(true);
  };

  const openStudio = (
    files: ReadonlyArray<{ readonly id: string; readonly ref: DeidentifyFileRef }>,
    id: string,
  ) => {
    const index = files.findIndex((file) => file.id === id);
    if (index !== -1) setReviewing({ files, index });
  };

  const attachmentFiles = supported.flatMap((attachment) => {
    const ref = checked[attachment.id]?.ref;
    return ref == null ? [] : [{ id: attachment.id, ref }];
  });
  const entries = supported.map((attachment): AttachmentEntry => {
    const state = checked[attachment.id] ?? SCANNING;
    return {
      id: attachment.id,
      name: attachment.name,
      status: state.status,
      itemCount: state.itemCount,
      listKept: state.listKept,
      openStudio: () => openStudio(attachmentFiles, attachment.id),
    };
  });
  const entryById = new Map(entries.map((entry) => [entry.id, entry]));
  const unreviewed = entries.filter((entry) => entry.status !== "reviewed");

  const guardSend = (
    send: () => void,
    chatMode?: ChatPrivacyMode,
    given?: PreSendGiven,
  ): boolean => {
    if (passing.current) {
      passing.current = false;
      return true;
    }
    // An unmasked chat is sent as written: nothing in it waits for a review.
    if (chatMode === "unmasked" || given?.deidentified === false) return true;
    const fresh = given?.items ?? [];
    if (place === "elsewhere") {
      // Another computer's folder: its choice about the stop cannot be read from here, so the
      // person is shown what goes, by name, and sends or cancels.
      if (attachments.length === 0 && fresh.length === 0) return true;
      setHeld({ send, kind: "ask", items: fresh, elsewhere: true });
      setListing(null);
      return false;
    }
    if (!here || stopKind === "off") return true;
    // A file the chat holds that changed since its review is given anew, once.
    const changed = watchesGiven
      ? changedGiven.filter(
          (path) => !shownChanged.includes(path) && !fresh.some((item) => item.path === path),
        )
      : [];
    const items = [...fresh, ...changed.map((path): NewlyGiven => ({ path, kind: "file" }))];
    if (unreviewed.length === 0 && items.length === 0) return true;
    if (changed.length > 0) setShownChanged([...shownChanged, ...changed]);
    if (paused.size) setPaused(new Set());
    setHeld({ send, kind: stopKind, items, elsewhere: false });
    setListing(null);
    setListed(false);
    if (items.length > 0) void loadListing(items, true);
    return false;
  };

  const rows = held === null ? null : givenRows(held.items, listing);
  const projectFiles =
    rows === null || projectId === null || projectId === undefined
      ? []
      : rows.single.flatMap((path) =>
          listing?.files.some((file) => file.path === path) === true
            ? [
                {
                  id: `${WORKSPACE_ID}${path}`,
                  ref: { kind: "workspace", projectId, path } satisfies DeidentifyFileRef,
                },
              ]
            : [],
        );
  const reviewable = [
    ...attachmentFiles.filter((file) => entryById.get(file.id)?.status !== "reviewed"),
    ...projectFiles.filter(
      (file) =>
        listing?.files.find((entry) => `${WORKSPACE_ID}${entry.path}` === file.id)?.status !==
        "reviewed",
    ),
  ];
  const stopFiles: ReadonlyArray<PreSendEntry> =
    rows === null
      ? []
      : [
          ...(held?.elsewhere === true
            ? attachments.map((attachment): PreSendEntry => ({
                id: attachment.id,
                name: attachment.name,
                status: "plain",
                itemCount: 0,
                listKept: 0,
                openStudio: () => {},
              }))
            : unreviewed),
          ...rows.single.map((path): PreSendEntry => {
            const file = listing?.files.find((entry) => entry.path === path);
            const id = `${WORKSPACE_ID}${path}`;
            const status: PreSendStatus = !enabled
              ? "plain"
              : file === undefined || file.status === "skipped"
                ? listed
                  ? "plain"
                  : "scanning"
                : file.status === "reviewed"
                  ? "reviewed"
                  : file.status === "notScanned"
                    ? listed
                      ? "plain"
                      : "scanning"
                    : file.status === "stale"
                      ? "stale"
                      : "ready";
            return {
              id,
              name: fileBasename(path),
              status,
              itemCount: file?.itemCount ?? 0,
              listKept: file?.listKept ?? 0,
              openStudio: () => openStudio(reviewable, id),
            };
          }),
        ];
  const allReviewed =
    held?.elsewhere !== true &&
    stopFiles.every((entry) => entry.status === "reviewed") &&
    (rows?.folders ?? []).every(
      (folder) => folder.files !== null && folder.reviewed === folder.files,
    );
  const stop: PreSendStop | null =
    held === null || rows === null
      ? null
      : {
          kind: held.kind,
          files: stopFiles,
          folders: rows.folders,
          allReviewed,
          elsewhere: held.elsewhere,
          checking: stopFiles.some((entry) => entry.status === "scanning"),
        };

  const release = () => {
    listingRun.current?.abort();
    listingRun.current = null;
    setHeld(null);
    setListing(null);
    setListed(false);
    setFolderOpen(false);
  };

  const reviewed = reviewing?.files[reviewing.index];

  return {
    deidentify: client,
    entries,
    entryOf: (id) => (paused.has(id) ? undefined : entryById.get(id)),
    guardSend,
    stop,
    sendHeld: () => {
      if (held === null) return;
      // A folder that requires the review is not sent from without it.
      if (held.kind === "strict" && !allReviewed) return;
      release();
      passing.current = true;
      held.send();
    },
    releaseHeld: () => {
      setPaused(new Set(scans.current.keys()));
      for (const [id, scan] of scans.current) {
        started.current.delete(id);
        scan.abort();
      }
      scans.current.clear();
      release();
    },
    reviewWaiting: () => {
      const [first] = reviewable;
      if (first !== undefined) {
        openStudio(reviewable, first.id);
        return;
      }
      if ((rows?.folders.length ?? 0) > 0) setFolderOpen(true);
    },
    studio:
      reviewing === null || reviewed === undefined
        ? null
        : {
            file: reviewed.ref,
            queue:
              reviewing.files.length > 1
                ? {
                    position: reviewing.index + 1,
                    total: reviewing.files.length,
                    onPrevious:
                      reviewing.index > 0
                        ? () => setReviewing({ ...reviewing, index: reviewing.index - 1 })
                        : null,
                    onNext:
                      reviewing.index < reviewing.files.length - 1
                        ? () => setReviewing({ ...reviewing, index: reviewing.index + 1 })
                        : null,
                  }
                : undefined,
            onReviewed: () => {
              if (!reviewed.id.startsWith(WORKSPACE_ID)) {
                setChecked((current) => {
                  const state = current[reviewed.id];
                  return state === undefined
                    ? current
                    : { ...current, [reviewed.id]: { ...state, status: "reviewed" } };
                });
                return;
              }
              const path = reviewed.id.slice(WORKSPACE_ID.length);
              setListing((current) =>
                current === null
                  ? current
                  : {
                      ...current,
                      files: current.files.map((file) =>
                        file.path === path ? { ...file, status: "reviewed" } : file,
                      ),
                    },
              );
            },
            onClose: () => {
              setReviewing(null);
              // What was decided in the studio may have changed the counts and the state.
              for (const attachment of supported) {
                const state = checked[attachment.id];
                if (state?.ref != null) {
                  void check(attachment, state.ref).then((next) =>
                    setChecked((current) => ({ ...current, [attachment.id]: next })),
                  );
                }
              }
              if (held !== null && held.items.length > 0) void loadListing(held.items, false);
            },
          },
    folderReview:
      folderOpen && held !== null && projectId !== null && projectId !== undefined
        ? {
            projectId,
            onClose: () => {
              setFolderOpen(false);
              void loadListing(held.items, false);
            },
          }
        : null,
  };
}

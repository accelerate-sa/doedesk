import {
  type ChatFiles,
  isGivenPath,
  LEFT_OUT_REASONS,
  type ReviewStop,
  reviewStopOf,
  reviewStopPolicy,
  sameProtection,
  type WorkingCopyAttachedFile,
} from "@t3tools/client-runtime/state/chat-copy";
import type {
  DeidentifyFileRef,
  DeidentifyMode,
  DeidentifyPolicy,
  DeidentifyWorkspace,
  DeidentifyWorkspaceFile,
} from "@t3tools/contracts";
import { msg, T, useGT, useMessages, type Msg } from "gt-react";
import {
  ChevronRightIcon,
  FileIcon,
  FolderSearchIcon,
  ScanSearchIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { useEffect, useId, useState } from "react";

import { FileName } from "~/components/FileName";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Radio, RadioGroup } from "~/components/ui/radio-group";
import { Sheet, SheetPopup, SheetTitle } from "~/components/ui/sheet";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { Spinner } from "~/components/ui/spinner";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { cn } from "~/lib/utils";
import { type DeidentifyClient, liveDeidentifyClient } from "~/privacy/deidentifyClient";
import { rememberDeidentifyPolicy } from "~/privacy/deidentifyPolicy";

import { FolderProtection } from "./FolderProtection";
import { FoundCount } from "./DeidentifyControls";
import { DeidentifyStudioDialog } from "./DeidentifyStudioDialog";
import { FAILURE_LABELS, FAMILY_ICONS, STATUS_DOTS, STATUS_LABELS } from "./deidentifyLabels";
import { canDeidentify, matchesFilter, type QueueFilter } from "./deidentifyModel";

type Listing = Extract<DeidentifyWorkspace, { readonly ok: true }>;

/** The chat the list was opened from: what its AI was given, and the mode it is sent in. */
export interface DrawerChat {
  readonly files: ChatFiles;
  readonly mode: DeidentifyMode;
}

/** `inChat`: the files of the chat on screen, attached ones first. The rest sort the folder. */
type DrawerFilter = QueueFilter | "inChat";

const IN_CHAT_FILTER = {
  value: "inChat",
  label: msg({ context: "filter: the files of the chat on screen" })`This chat`,
} as const;

const FILTERS: ReadonlyArray<{ readonly value: DrawerFilter; readonly label: string | Msg }> = [
  { value: "needsReview", label: msg("Needs review") },
  {
    value: "changed",
    label: msg({ context: "files that changed since their review" })`Changed`,
  },
  { value: "reviewed", label: msg("Reviewed") },
  { value: "all", label: msg({ context: "all files" })`All` },
];

/** What happens before a message gives the AI new files of this folder: one of three. */
const REVIEW_STOPS: ReadonlyArray<{
  readonly value: ReviewStop;
  readonly label: string;
  readonly detail: string;
}> = [
  {
    value: "ask",
    label: msg("Ask me each time"),
    detail: msg("You are shown what will be given, and review it or send."),
  },
  {
    value: "strict",
    label: msg("Always require my review"),
    detail: msg("No message is sent while a file in this folder has not been reviewed."),
  },
  {
    value: "off",
    label: msg("Do not ask"),
    detail: msg("Files are checked automatically and given without stopping."),
  },
];

const isReviewStop = (value: unknown): value is ReviewStop =>
  REVIEW_STOPS.some((stop) => stop.value === value);

/** A few files for each request, so the list fills in while a long folder is checked. */
const SCAN_BATCH = 3;

const isFilter = (value: unknown): value is DrawerFilter =>
  value === IN_CHAT_FILTER.value || FILTERS.some((filter) => filter.value === value);

/** The chat has something a person may want to look at again: an attachment, or folder files. */
const chatHasFiles = (chat: DrawerChat | null): chat is DrawerChat =>
  chat !== null && (chat.files.attachedFiles.length > 0 || chat.files.rows.length > 0);

const sameFile = (a: DeidentifyFileRef, b: DeidentifyFileRef): boolean =>
  JSON.stringify(a) === JSON.stringify(b);

/** Drawn inside a row that is itself the button: says what pressing the row does. */
function ReviewCue() {
  const gt = useGT();
  return (
    <span
      className="flex shrink-0 items-center gap-0.5 text-muted-foreground text-xs group-hover:text-foreground group-focus-visible:text-foreground"
      data-review-cue
    >
      {gt`Review masking`}
      <ChevronRightIcon aria-hidden className="size-3.5 rtl:rotate-180" />
    </span>
  );
}

/** A file attached to a message of the chat. One the studio cannot read is listed, not opened. */
function AttachedRow({ file, onOpen }: { file: WorkingCopyAttachedFile; onOpen: () => void }) {
  const gt = useGT();
  const m = useMessages();
  const note =
    file.withheld !== undefined
      ? gt`Left out: ${{ reason: m(LEFT_OUT_REASONS[file.withheld]) }}`
      : file.reviewed
        ? gt`Attached · Reviewed`
        : gt({ context: "state of a file: it was attached to a message" })`Attached`;
  const identity = (
    <>
      <FileIcon className="size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1">
        <span className="file-name block truncate text-sm">
          <FileName name={file.name} />
        </span>
        <span className="block text-muted-foreground text-xs">{note}</span>
      </span>
    </>
  );
  return (
    <li data-attached-file={file.id}>
      {canDeidentify(file.name) ? (
        <button
          className="group flex w-full items-center gap-2.5 px-4 py-2 text-start outline-none hover:bg-accent focus-visible:bg-accent"
          onClick={onOpen}
          type="button"
        >
          {identity}
          {file.reviewed ? (
            <span
              aria-hidden="true"
              className={cn("size-2 shrink-0 rounded-full", STATUS_DOTS.reviewed)}
            />
          ) : null}
          <ReviewCue />
        </button>
      ) : (
        <div className="flex w-full items-center gap-2.5 px-4 py-2">{identity}</div>
      )}
    </li>
  );
}

function FileRow({
  file,
  onOpen,
  inChatLabel = false,
}: {
  file: DeidentifyWorkspaceFile;
  onOpen: () => void;
  /** Listed among the chat's files: says it comes from the folder, beside the attached ones. */
  inChatLabel?: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const Icon = FAMILY_ICONS[file.family];
  const slash = file.path.lastIndexOf("/");
  const folder = slash === -1 ? "" : file.path.slice(0, slash);
  const status = m(STATUS_LABELS[file.status]);
  return (
    <li>
      <button
        className="group flex w-full items-center gap-2.5 px-4 py-2 text-start outline-none hover:bg-accent focus-visible:bg-accent"
        data-path={file.path}
        data-status={file.status}
        onClick={onOpen}
        type="button"
      >
        <Icon className="size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1">
          <span className="file-name block truncate text-sm">
            <FileName name={file.path.slice(slash + 1)} />
          </span>
          {inChatLabel ? (
            <span className="block truncate text-muted-foreground text-xs">
              {gt({ context: "state of a file: it comes from the chat's folder" })`From folder`}
              {folder === "" ? null : (
                <>
                  {" · "}
                  <bdi className="file-name" dir="ltr">
                    {folder}
                  </bdi>
                </>
              )}
            </span>
          ) : folder === "" ? null : (
            <span className="file-name block truncate text-muted-foreground text-xs" dir="ltr">
              {folder}
            </span>
          )}
        </span>
        {file.itemCount > 0 ? <FoundCount count={file.itemCount} /> : null}
        <SharedTooltipTrigger
          label={status}
          render={
            <span
              aria-label={status}
              className={cn("size-2 shrink-0 rounded-full", STATUS_DOTS[file.status])}
              role="img"
            />
          }
        />
        <ReviewCue />
      </button>
    </li>
  );
}

function DrawerBody({
  client,
  projectId,
  chat,
  onStudioClosed,
}: {
  client: DeidentifyClient;
  /** Null for a chat with no folder: only what was attached to it is listed. */
  projectId: string | null;
  chat: DrawerChat | null;
  onStudioClosed: (() => void) | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const stopLabelId = useId();
  const [listing, setListing] = useState<DeidentifyWorkspace | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const [neverHidden, setNeverHidden] = useState<ReadonlyArray<string>>([]);
  // Opened from a chat that has files, the list starts at them: what the person just sent.
  const [chosenFilter, setFilter] = useState<DrawerFilter>(() =>
    chatHasFiles(chat) ? "inChat" : "needsReview",
  );
  const [query, setQuery] = useState("");
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  // The files being gone through, kept as they were when the first was opened: a file does
  // not leave the list under the person the moment it is marked reviewed.
  const [session, setSession] = useState<{
    files: ReadonlyArray<DeidentifyFileRef>;
    index: number;
  } | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the folder's files from the server when the drawer opens
  useEffect(() => {
    if (projectId === null) return undefined;
    let live = true;
    void client.workspace(projectId).then((result) => {
      if (live) setListing(result);
    });
    void client.rules({ projectId }).then((result) => {
      if (live && result.ok) setNeverHidden(result.neverHide);
    });
    return () => {
      live = false;
    };
  }, [client, projectId]);

  const refresh = async () => {
    if (projectId === null) return;
    setListing(await client.workspace(projectId));
    const words = await client.rules({ projectId });
    if (words.ok) setNeverHidden(words.neverHide);
  };

  const hideAgain = async (words: string) => {
    if (projectId === null) return;
    const result = await client.rules({ projectId, change: { type: "hideAgain", phrase: words } });
    if (result.ok) setNeverHidden(result.neverHide);
  };

  const scanAll = async (current: Listing) => {
    const paths = current.files
      .filter((file) => file.status === "notScanned" || file.status === "stale")
      .map((file) => file.path);
    if (paths.length === 0 || projectId === null) return;
    setProgress({ done: 0, total: paths.length });
    for (let from = 0; from < paths.length; from += SCAN_BATCH) {
      setListing(await client.scan(projectId, paths.slice(from, from + SCAN_BATCH)));
      setProgress({ done: Math.min(paths.length, from + SCAN_BATCH), total: paths.length });
    }
    setProgress(null);
  };

  const setPolicy = async (policy: Partial<DeidentifyPolicy>, current: Listing) => {
    if (projectId === null || saving) return false;
    setSaving(true);
    setSaveFailed(false);
    const saved = await client.policy({ projectId, policy }).catch(() => null);
    if (
      saved === null ||
      (policy.protection && !sameProtection(saved.protection, policy.protection))
    ) {
      setSaving(false);
      setSaveFailed(!policy.protection);
      return false;
    }
    // A profile change can invalidate approvals, even with no file changes.
    const next = policy.protection ? await client.workspace(projectId) : current;
    setListing(next.ok ? { ...next, policy: saved } : next);
    setSaving(false);
    rememberDeidentifyPolicy(projectId, saved);
    return true;
  };

  // A chat with no folder has no listing to wait for.
  if (projectId !== null && listing === null) {
    return (
      <div className="flex flex-1 items-center justify-center">
        <Spinner />
      </div>
    );
  }
  if (listing !== null && !listing.ok) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center text-muted-foreground">
        <TriangleAlertIcon className="size-6 opacity-60" />
        <p className="text-sm">{m(FAILURE_LABELS[listing.reason])}</p>
      </div>
    );
  }

  const inChatOffered = chatHasFiles(chat);
  // A chat with no folder lists its attachments and nothing else; a chat whose last file was
  // taken back falls to the folder's own list.
  const filter: DrawerFilter =
    projectId === null
      ? "inChat"
      : chosenFilter === "inChat" && !inChatOffered
        ? "needsReview"
        : chosenFilter;
  const given = (chat?.files.rows ?? []).flatMap((row) =>
    row.state === "missing" ? [] : [row.path],
  );
  const inChatPath = (path: string): boolean => chat !== null && isGivenPath(given, path);
  const needle = query.trim().toLowerCase();
  const matches = (name: string): boolean => needle === "" || name.toLowerCase().includes(needle);
  const shownAttached =
    filter === "inChat"
      ? (chat?.files.attachedFiles ?? []).filter((file) => matches(file.name))
      : [];
  const shown = (listing?.files ?? []).filter(
    (file) =>
      (filter === "inChat" ? inChatPath(file.path) : matchesFilter(file.status, filter)) &&
      matches(file.path),
  );
  // What the studio steps through: the attachments it can read, then the folder's files.
  const queue: ReadonlyArray<DeidentifyFileRef> = [
    ...shownAttached.flatMap((file): ReadonlyArray<DeidentifyFileRef> =>
      canDeidentify(file.name)
        ? [
            {
              kind: "attachment",
              ...(projectId ? { projectId } : {}),
              attachmentId: file.id,
              name: file.name,
            },
          ]
        : [],
    ),
    ...(projectId === null
      ? []
      : shown.map((file): DeidentifyFileRef => ({
          kind: "workspace",
          projectId,
          path: file.path,
        }))),
  ];
  const openFrom = (file: DeidentifyFileRef) =>
    setSession({ files: queue, index: queue.findIndex((entry) => sameFile(entry, file)) });
  const openFile = session === null ? undefined : session.files[session.index];
  // A file of the chat follows the chat's mode, and a change to it reaches the AI's copy.
  const openInChat =
    chat !== null &&
    openFile !== undefined &&
    (openFile.kind === "attachment" ||
      (openFile.kind === "workspace" && inChatPath(openFile.path)));
  const scanLabel = gt`Scan all`;

  return (
    <>
      <div className="flex shrink-0 items-center gap-2 ps-4 pe-12 pt-3 pb-3">
        <div className="min-w-0 flex-1">
          <SheetTitle>
            <T>Review files</T>
          </SheetTitle>
        </div>
        {listing === null ? null : (
          <Button
            disabled={progress !== null || saving}
            onClick={() => void scanAll(listing)}
            size="sm"
            variant="outline"
          >
            {progress === null ? <ScanSearchIcon /> : <Spinner />}
            {progress === null ? (
              scanLabel
            ) : (
              <span dir="ltr">{`${progress.done} / ${progress.total}`}</span>
            )}
          </Button>
        )}
      </div>
      <div className="flex shrink-0 flex-col gap-2 border-b px-4 pb-3">
        {projectId === null ? null : (
          <ToggleGroup
            aria-label={gt({ context: "which files are listed" })`Filter`}
            className="w-full flex-wrap *:flex-auto"
            onValueChange={(next) => {
              if (isFilter(next[0])) setFilter(next[0]);
            }}
            value={[filter]}
          >
            {(inChatOffered ? [IN_CHAT_FILTER, ...FILTERS] : FILTERS).map((option) => (
              <Toggle key={option.value} value={option.value}>
                {m(option.label)}
              </Toggle>
            ))}
          </ToggleGroup>
        )}
        <Input
          aria-label={gt`Search files`}
          onChange={(event) => setQuery(event.currentTarget.value)}
          placeholder={gt({ context: "placeholder of a search box" })`Search`}
          size="compact"
          type="search"
          value={query}
        />
      </div>
      {shown.length + shownAttached.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 text-muted-foreground">
          <FolderSearchIcon className="size-6 opacity-60" />
          <p className="text-xs">
            <T>No files</T>
          </p>
        </div>
      ) : (
        <ul className="min-h-0 flex-1 divide-y overflow-y-auto" data-review-files-list={filter}>
          {shownAttached.map((file) => (
            <AttachedRow
              file={file}
              key={file.id}
              onOpen={() =>
                openFrom({
                  kind: "attachment",
                  ...(projectId ? { projectId } : {}),
                  attachmentId: file.id,
                  name: file.name,
                })
              }
            />
          ))}
          {projectId === null
            ? null
            : shown.map((file) => (
                <FileRow
                  file={file}
                  inChatLabel={filter === "inChat"}
                  key={file.path}
                  onOpen={() => openFrom({ kind: "workspace", projectId, path: file.path })}
                />
              ))}
        </ul>
      )}
      {listing === null ? null : (
        <FolderProtection
          current={listing.policy.protection}
          disabled={saving || progress !== null}
          save={(protection) => setPolicy({ protection }, listing)}
        />
      )}
      {listing === null ? null : (
        <div className="flex shrink-0 flex-col gap-2 border-t px-4 py-3 text-xs">
          {saveFailed ? (
            <p role="alert" className="text-destructive">
              <T>Your review preference could not be saved.</T>
            </p>
          ) : null}
          <p className="font-medium" id={stopLabelId}>
            <T>Before a message gives your AI new files</T>
          </p>
          <RadioGroup
            aria-labelledby={stopLabelId}
            disabled={saving || progress !== null}
            data-review-stop-choice={reviewStopOf(listing.policy)}
            onValueChange={(value) => {
              if (isReviewStop(value)) void setPolicy(reviewStopPolicy(value), listing);
            }}
            value={reviewStopOf(listing.policy)}
          >
            {REVIEW_STOPS.map((stop) => (
              <label className="flex items-start gap-2" key={stop.value}>
                <Radio value={stop.value} />
                <span className="flex min-w-0 flex-col">
                  <span>{m(stop.label)}</span>
                  <span className="text-muted-foreground">{m(stop.detail)}</span>
                </span>
              </label>
            ))}
          </RadioGroup>
        </div>
      )}
      {neverHidden.length === 0 ? null : (
        <div
          className="flex max-h-40 shrink-0 flex-col gap-1 overflow-y-auto border-t px-4 py-3 text-xs"
          data-never-hidden-in-folder
        >
          <p className="font-medium">
            <T>Never hidden in this folder</T>
          </p>
          <p className="text-muted-foreground">
            <T>These words are sent to your AI as written, in this folder's files and chats.</T>
          </p>
          <ul>
            {neverHidden.map((words) => (
              <li className="flex items-center gap-2 py-0.5" key={words}>
                <span className="min-w-0 flex-1 truncate" dir="auto">
                  {words}
                </span>
                <Button onClick={() => void hideAgain(words)} size="xs" variant="ghost">
                  <T>Hide again</T>
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <DeidentifyStudioDialog
        client={client}
        file={openFile ?? null}
        {...(openInChat && chat !== null
          ? { chatMode: chat.mode, inChatCopy: !chat.files.draft }
          : {})}
        onOpenChange={(open) => {
          if (open) return;
          setSession(null);
          void refresh();
          onStudioClosed?.();
        }}
        onReviewed={() => void refresh()}
        open={openFile !== undefined}
        {...(session === null
          ? {}
          : {
              queue: {
                position: session.index + 1,
                total: session.files.length,
                onPrevious:
                  session.index > 0
                    ? () => setSession({ ...session, index: session.index - 1 })
                    : null,
                onNext:
                  session.index < session.files.length - 1
                    ? () => setSession({ ...session, index: session.index + 1 })
                    : null,
              },
            })}
      />
    </>
  );
}

/**
 * A folder's files, to review one after another before an agent works with them: which need a
 * look, which changed since their review, and which are done. Opened from a chat, it starts at
 * that chat's own files, so one already sent can be looked at again.
 */
export function WorkspaceDeidentifyDrawer({
  client = liveDeidentifyClient,
  projectId,
  chat = null,
  open,
  onOpenChange,
  onStudioClosed,
}: {
  readonly client?: DeidentifyClient;
  /** Null for a chat with no folder, which lists what was attached to it. */
  readonly projectId: string | null;
  /** The chat the list is opened from. Its files come first, under "This chat". */
  readonly chat?: DrawerChat | null;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** Told when the person closes a file they opened from the list. */
  readonly onStudioClosed?: () => void;
}) {
  return (
    <Sheet onOpenChange={onOpenChange} open={open}>
      {/* Below the top bar, where the window's buttons and the panel controls are drawn. */}
      <SheetPopup
        className="mt-(--workspace-topbar-height) h-[calc(100%-var(--workspace-topbar-height))] max-h-[calc(100%-var(--workspace-topbar-height))] w-[min(92vw,28rem)] max-w-none"
        side="right"
        data-review-files-drawer
      >
        {open && (projectId !== null || chatHasFiles(chat)) ? (
          <DrawerBody
            chat={chat}
            client={client}
            key={projectId ?? "chat"}
            onStudioClosed={onStudioClosed}
            projectId={projectId}
          />
        ) : null}
      </SheetPopup>
    </Sheet>
  );
}

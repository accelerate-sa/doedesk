import {
  type ChatFileRow,
  type ChatFiles,
  chatFileNote,
  LEFT_OUT_REASONS,
  type WorkingCopyAttachedFile,
} from "@t3tools/client-runtime/state/chat-copy";
import type { ChatPrivacyMode, DeidentifyFileRef, EnvironmentId } from "@t3tools/contracts";
import { fileBasename } from "@t3tools/shared/path";
import { useGT, useMessages } from "gt-react";
import {
  FileIcon,
  FolderIcon,
  FolderOpenIcon,
  PlusIcon,
  ShieldCheckIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { useClientSettings } from "~/hooks/useSettings";
import { useProjectPathSearch } from "~/state/queries";
import { formatRecordTimestamp } from "~/timestampFormat";
import { canDeidentify } from "../deidentify/deidentifyModel";
import { FileName } from "../FileName";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";

/** A file or folder named or attached in the message that has not been sent yet. */
export interface PendingChatFile {
  readonly key: string;
  readonly name: string;
  /** The path in the chat's folder, for a file or folder the message names. */
  readonly path: string | null;
  readonly folder: boolean;
}

/** One line of the chat's record of what was done with a change of the AI's. */
export interface SettledRecordRow {
  readonly id: string;
  readonly text: string;
  /** When it was done, as an ISO time. */
  readonly at: string;
}

const SEARCH_LIMIT = 30;

/** A row that is skipped while it is off screen, so a long list costs what is seen of it. */
const ROW_CLASS =
  "flex min-h-9 items-center gap-2 px-1 py-1 [contain-intrinsic-size:auto_2.25rem] [content-visibility:auto]";

/** Opens one file of the chat in the De-identification Studio. */
function ReviewButton({
  name,
  onReview,
}: {
  readonly name: string;
  readonly onReview: () => void;
}) {
  const gt = useGT();
  return (
    <Button
      size="xs"
      variant="ghost"
      aria-label={gt("Review masking for {label}", { label: name })}
      onClick={onReview}
      data-chat-file-review
    >
      <ShieldCheckIcon />
      {gt("Review masking")}
    </Button>
  );
}

/** One file attached to a message of this chat: its name, and whether the AI has it. */
function AttachedFileRow({
  file,
  onReview,
}: {
  readonly file: WorkingCopyAttachedFile;
  readonly onReview: (() => void) | null;
}) {
  const gt = useGT();
  const resolve = useMessages();
  return (
    <li className={ROW_CLASS} data-chat-attached-file={file.id}>
      <FileIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="file-name truncate text-sm">
          <FileName name={file.name} />
        </span>
        <span className="text-muted-foreground text-xs">
          {file.withheld !== undefined
            ? gt("Left out: {reason}", { reason: resolve(LEFT_OUT_REASONS[file.withheld]) })
            : file.reviewed
              ? gt("Attached · Reviewed")
              : gt("Attached", { $context: "state of a file: it was attached to a message" })}
        </span>
      </span>
      {onReview === null ? null : <ReviewButton name={file.name} onReview={onReview} />}
    </li>
  );
}

function FileRow({
  row,
  folderName,
  onRemove,
  onReview,
  busy,
}: {
  readonly row: ChatFileRow;
  readonly folderName: string;
  readonly onRemove: (() => void) | null;
  /** Null where this row is not one file the studio can open. */
  readonly onReview: (() => void) | null;
  readonly busy: boolean;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const name = row.kind === "wholeFolder" ? folderName : fileBasename(row.path);
  const parent = row.kind === "wholeFolder" ? "" : row.path.slice(0, -name.length - 1);
  const note =
    row.kind === "wholeFolder" && (row.state === "ready" || row.state === "chosen")
      ? `${gt("The whole folder")} · ${chatFileNote(row, resolve) ?? ""}`
      : chatFileNote(row, resolve);
  const Icon = row.kind === "file" ? FileIcon : row.kind === "folder" ? FolderIcon : FolderOpenIcon;
  return (
    <li className={ROW_CLASS} data-chat-file={row.state} data-chat-file-path={row.path}>
      {row.state === "preparing" ? (
        <Spinner className="size-4 shrink-0" />
      ) : (
        <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      )}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="file-name truncate text-sm">
          <FileName name={name} />
        </span>
        {note !== null ? (
          // A note is a sentence: it wraps instead of being cut off at the dialog's width.
          <span className="text-muted-foreground text-xs">{note}</span>
        ) : row.kind !== "file" ? (
          parent === "" ? null : (
            <span className="file-name truncate text-muted-foreground text-xs">
              <bdi dir="ltr">{parent}</bdi>
            </span>
          )
        ) : (
          <span className="truncate text-muted-foreground text-xs">
            {gt("From folder", { $context: "state of a file: it comes from the chat's folder" })}
            {parent === "" ? null : (
              <>
                {" · "}
                <bdi dir="ltr" className="file-name">
                  {parent}
                </bdi>
              </>
            )}
          </span>
        )}
      </span>
      {onReview === null ? null : <ReviewButton name={name} onReview={onReview} />}
      {onRemove === null ? null : (
        <Button
          size="icon-xs"
          variant="ghost-muted"
          disabled={busy}
          aria-label={gt("Remove {name} from this chat", { name })}
          onClick={onRemove}
        >
          <XIcon />
        </Button>
      )}
    </li>
  );
}

/**
 * The files the AI has in this chat, and the way to give it more or take one back. The list is
 * the server's, before the first message too: what is chosen then is read when it is sent.
 */
export function ChatFilesDialog({
  open,
  onOpenChange,
  environmentId,
  cwd,
  folderName,
  mode,
  files,
  pending,
  settled,
  canChange,
  busy,
  problem,
  onAdd,
  onAddWholeFolder,
  onRemove,
  projectId = null,
  onReview,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId: EnvironmentId;
  /** The chat's folder on the computer it runs on. Null for a chat with no folder. */
  readonly cwd: string | null;
  readonly folderName: string;
  readonly mode: ChatPrivacyMode;
  /** What the server says the AI has, or will be given. Null until it answers. */
  readonly files: ChatFiles | null;
  readonly pending: ReadonlyArray<PendingChatFile>;
  /** What was done with the AI's changes in this chat, newest first. */
  readonly settled: ReadonlyArray<SettledRecordRow>;
  /** False where this connection may only read the chat. */
  readonly canChange: boolean;
  readonly busy: boolean;
  /** Why the last change did not happen. */
  readonly problem: string | null;
  readonly onAdd: (paths: ReadonlyArray<string>) => void;
  readonly onAddWholeFolder: () => void;
  readonly onRemove: (path: string) => void;
  /** The chat's folder as a project: what a file of the folder is reviewed under. */
  readonly projectId?: string | null;
  /** Opens a file in the De-identification Studio. Unset where files cannot be reviewed here. */
  readonly onReview?: ((file: DeidentifyFileRef) => void) | undefined;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const [query, setQuery] = useState("");
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const unmasked = mode === "unmasked";
  const search = useProjectPathSearch(
    { environmentId: open && !unmasked && canChange ? environmentId : null, cwd, query },
    SEARCH_LIMIT,
    { allowEmptyQuery: true },
    resolve,
  );
  // Hidden entries, such as version history, are never given to the AI, so they are not offered.
  const found = search.entries.filter(
    (entry) => !entry.path.split("/").some((part) => part.startsWith(".")),
  );
  // What the AI has, and what the unsent message already names.
  const given = new Set([
    ...(files?.rows.map((row) => row.path) ?? []),
    ...pending.flatMap((file) => (file.path === null ? [] : [file.path])),
  ]);
  const wholeFolderGiven = files?.rows.some((row) => row.kind === "wholeFolder") === true;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>{gt("Files your AI can see in this chat")}</DialogTitle>
          <DialogDescription>
            {unmasked
              ? gt(
                  "This chat is Unmasked: your AI works in your folder itself and can read every file on your computer, as written.",
                )
              : gt(
                  "Your AI sees only the files you give this chat, with personal details already taken out. It sees nothing else in the folder.",
                )}
          </DialogDescription>
        </DialogHeader>
        {unmasked ? null : (
          <DialogPanel>
            <div className="flex flex-col gap-3 text-start" data-chat-files>
              {files?.progress != null ? (
                <div className="flex flex-col gap-1" role="status" data-chat-files-progress>
                  <p className="text-sm">
                    {gt("Preparing {done} of {total} files…", {
                      done: files.progress.done,
                      total: files.progress.total,
                    })}
                  </p>
                  <div className="h-1 overflow-hidden rounded-full bg-muted">
                    <div
                      className="h-full bg-primary"
                      style={{
                        width: `${Math.round((files.progress.done / Math.max(1, files.progress.total)) * 100)}%`,
                      }}
                    />
                  </div>
                </div>
              ) : null}
              {files === null || (files.empty && pending.length === 0) ? (
                pending.length === 0 ? (
                  <p className="text-muted-foreground text-sm" data-chat-files-empty>
                    {gt("Your AI has no files in this chat yet.")}
                  </p>
                ) : null
              ) : (
                <ul className="-mx-1 flex max-h-64 flex-col overflow-y-auto" data-chat-files-list>
                  {files.rows.map((row) => (
                    <FileRow
                      key={row.path}
                      row={row}
                      folderName={folderName}
                      busy={busy}
                      onRemove={canChange ? () => onRemove(row.path) : null}
                      onReview={
                        onReview !== undefined &&
                        projectId !== null &&
                        row.kind === "file" &&
                        row.state !== "missing" &&
                        row.state !== "preparing" &&
                        canDeidentify(row.path)
                          ? () => onReview({ kind: "workspace", projectId, path: row.path })
                          : null
                      }
                    />
                  ))}
                  {files.attachedFiles.map((file) => (
                    <AttachedFileRow
                      key={file.id}
                      file={file}
                      onReview={
                        onReview !== undefined && canDeidentify(file.name)
                          ? () =>
                              onReview({
                                kind: "attachment",
                                attachmentId: file.id,
                                name: file.name,
                              })
                          : null
                      }
                    />
                  ))}
                  {/* A computer on an older version sends the count without the names. */}
                  {files.attachedFiles.length === 0 && files.attached > 0 ? (
                    <li className={ROW_CLASS}>
                      <FileIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                      <span className="text-sm">
                        {gt(
                          "{count, plural, one {{count} file you attached to a message} other {{count} files you attached to messages}}",
                          { count: files.attached },
                        )}
                      </span>
                    </li>
                  ) : null}
                </ul>
              )}
              {pending.length > 0 ? (
                <div className="flex flex-col gap-1" data-chat-files-pending>
                  <p className="text-muted-foreground text-xs">
                    {gt("Goes with your next message")}
                  </p>
                  <ul className="-mx-1 flex max-h-40 flex-col overflow-y-auto">
                    {pending.map((file) => (
                      <li key={file.key} className={ROW_CLASS}>
                        {file.folder ? (
                          <FolderIcon
                            aria-hidden
                            className="size-4 shrink-0 text-muted-foreground"
                          />
                        ) : (
                          <FileIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                        )}
                        <span className="file-name min-w-0 truncate text-sm">
                          <FileName name={file.name} />
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {files !== null && files.leftOut.length > 0 ? (
                <div className="flex flex-col gap-1" data-chat-files-left-out>
                  <p className="text-sm">{gt("Not given to your AI")}</p>
                  <ul className="flex max-h-32 flex-col gap-0.5 overflow-y-auto text-muted-foreground text-sm">
                    {files.leftOut.map((file) => (
                      <li key={file.path}>
                        <span className="file-name">
                          <FileName name={fileBasename(file.path)} />
                        </span>
                        {": "}
                        {resolve(LEFT_OUT_REASONS[file.reason])}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {settled.length > 0 ? (
                <div className="flex flex-col gap-1" data-chat-files-settled>
                  <p className="text-sm">{gt("What was done with your AI's changes")}</p>
                  <ul className="flex max-h-32 flex-col gap-0.5 overflow-y-auto text-muted-foreground text-sm">
                    {settled.map((entry) => (
                      <li key={entry.id} className="flex flex-wrap gap-x-2">
                        <span>{entry.text}</span>
                        <time dateTime={entry.at} className="text-xs tabular-nums">
                          {formatRecordTimestamp(entry.at, timestampFormat, resolve)}
                        </time>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {problem === null ? null : (
                <p role="alert" className="text-destructive-foreground text-sm">
                  {problem}
                </p>
              )}
              {cwd === null || !canChange ? null : (
                <div className="flex flex-col gap-2 border-border/60 border-t pt-3">
                  {wholeFolderGiven ? null : (
                    <p className="font-medium text-muted-foreground text-xs">
                      {gt("Add from this folder")}
                    </p>
                  )}
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="min-w-40 flex-1">
                      <Input
                        size="sm"
                        type="search"
                        value={query}
                        onChange={(event) => setQuery(event.target.value)}
                        placeholder={gt("Find a file or folder to add")}
                        aria-label={gt("Find a file or folder to add")}
                      />
                    </div>
                    {/* Once the whole folder is the choice there is nothing more to add this way. */}
                    {wholeFolderGiven ? null : (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={onAddWholeFolder}
                        data-chat-files-add-folder
                      >
                        <FolderOpenIcon />
                        {gt("Add the whole folder")}
                      </Button>
                    )}
                  </div>
                  <ul
                    className="-mx-1 flex max-h-48 flex-col overflow-y-auto"
                    data-chat-files-found
                  >
                    {found.map((entry) => {
                      const name = fileBasename(entry.path);
                      const added = given.has(entry.path) || wholeFolderGiven;
                      return (
                        <li key={entry.path} className={ROW_CLASS}>
                          {entry.kind === "directory" ? (
                            <FolderIcon
                              aria-hidden
                              className="size-4 shrink-0 text-muted-foreground"
                            />
                          ) : (
                            <FileIcon
                              aria-hidden
                              className="size-4 shrink-0 text-muted-foreground"
                            />
                          )}
                          <span className="flex min-w-0 flex-1 flex-col">
                            <span className="file-name truncate text-sm">
                              <FileName name={name} />
                            </span>
                            {entry.path === name ? null : (
                              <bdi
                                dir="ltr"
                                className="file-name truncate text-muted-foreground text-xs"
                              >
                                {entry.path.slice(0, -name.length - 1)}
                              </bdi>
                            )}
                          </span>
                          <Button
                            size="xs"
                            variant="ghost"
                            disabled={busy || added}
                            aria-label={gt("Add {name} to this chat", { name })}
                            onClick={() => onAdd([entry.path])}
                          >
                            {added ? null : <PlusIcon />}
                            {added
                              ? gt("Added", {
                                  $context: "state of a file: already given to the AI",
                                })
                              : gt("Add", { $context: "verb, gives a file to the AI" })}
                          </Button>
                        </li>
                      );
                    })}
                  </ul>
                  {search.isPending ? null : found.length === 0 ? (
                    <p className="text-muted-foreground text-sm">
                      {query.trim() === ""
                        ? gt("This folder has no files yet.")
                        : gt("No file or folder by that name.")}
                    </p>
                  ) : null}
                </div>
              )}
            </div>
          </DialogPanel>
        )}
      </DialogPopup>
    </Dialog>
  );
}

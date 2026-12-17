import { useEffect, useState } from "react";
import {
  checkSentence,
  KEEP_WAITING,
  TRY_LATER,
  reviewedOfSentence,
} from "@t3tools/client-runtime/state/chat-copy";
import type { DeidentifyMode } from "@t3tools/contracts";
import { T, useGT, useMessages, plural, part } from "gt-react";
import { CheckIcon, FolderIcon, TriangleAlertIcon } from "lucide-react";

import { FileName } from "~/components/FileName";
import {
  Dialog,
  DialogAction,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Spinner } from "~/components/ui/spinner";

import { FoundCount, ListKeptCount } from "./DeidentifyControls";
import { DeidentifyStudioDialog } from "./DeidentifyStudioDialog";
import type {
  PreSendController,
  PreSendEntry,
  PreSendFolderRow,
} from "./usePreSendDeidentification";
import { WorkspaceDeidentifyDrawer } from "./WorkspaceDeidentifyDrawer";

function WaitingRow({ entry }: { entry: PreSendEntry }) {
  return (
    <li className="flex items-center gap-2 py-1.5" data-status={entry.status}>
      <span className="file-name min-w-0 flex-1 truncate text-sm">
        <FileName name={entry.name} />
      </span>
      {entry.status === "scanning" ? <Spinner /> : null}
      {entry.status === "failed" ? (
        <TriangleAlertIcon className="size-4 text-warning-foreground" />
      ) : null}
      {entry.status === "reviewed" ? <CheckIcon className="size-4 text-success" /> : null}
      {entry.listKept > 0 ? <ListKeptCount count={entry.listKept} /> : null}
      {entry.itemCount > 0 && entry.status !== "reviewed" ? (
        <FoundCount count={entry.itemCount} />
      ) : null}
    </li>
  );
}

/** A folder given whole, or many files, in one line: how many, and how many already reviewed. */
function FolderRow({ folder, counted }: { folder: PreSendFolderRow; counted: boolean }) {
  const gt = useGT();
  const resolve = useMessages();
  return (
    <li className="flex items-center gap-2 py-1.5" data-folder={folder.kind}>
      <FolderIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="file-name truncate text-sm">
          {folder.kind === "wholeFolder" ? (
            gt`The whole folder`
          ) : folder.kind === "files" ? (
            gt`${plural({ count: folder.files ?? 0 }, { one: part`${{ count: folder.files ?? 0 }} file`, other: part`${{ count: folder.files ?? 0 }} files` })}`
          ) : (
            <FileName name={folder.name ?? ""} />
          )}
        </span>
        {folder.files === null || folder.reviewed === null ? null : (
          <span className="text-muted-foreground text-xs" data-folder-reviewed={folder.reviewed}>
            {reviewedOfSentence(folder.reviewed, folder.files, resolve)}
          </span>
        )}
      </span>
      {counted && folder.files === null ? <Spinner /> : null}
    </li>
  );
}

/**
 * The stop before a message gives the AI files it has not been given before: what will be
 * given, one button to go through it, one to send, and the studio the files are reviewed in.
 */
export function PreSendDeidentificationHost({
  controller,
  chatMode,
}: {
  controller: PreSendController;
  /** The chat's mode: its files open in the studio set to it. */
  chatMode: DeidentifyMode;
}) {
  const gt = useGT();
  const stop = controller.stop;
  const resolve = useMessages();
  const [phase, setPhase] = useState<"checking" | "longer" | "choice" | null>(null);
  const checking = stop?.checking === true;
  if (!checking && phase !== null) setPhase(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- only announce the thresholds while the review is waiting on a file
  useEffect(() => {
    if (!checking) return;
    const timers = [
      setTimeout(() => setPhase("checking"), 3000),
      setTimeout(() => setPhase("longer"), 10000),
      setTimeout(() => setPhase("choice"), 90000),
    ];
    return () => timers.forEach(clearTimeout);
  }, [checking]);
  const allReviewed = stop !== null && stop.allReviewed;
  const listed = stop !== null && stop.files.length + stop.folders.length > 0;
  return (
    <>
      <Dialog
        onOpenChange={(open) => {
          if (!open) controller.releaseHeld();
        }}
        open={stop !== null && controller.studio === null && controller.folderReview === null}
      >
        <DialogPopup className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>
              {allReviewed ? <T>Ready to send?</T> : <T>Review before sending</T>}
            </DialogTitle>
          </DialogHeader>
          {stop === null || !listed ? null : (
            <DialogPanel>
              <div className="flex flex-col gap-2 text-start" data-review-stop={stop.kind}>
                <ul aria-label={gt`Files to review`} className="divide-y">
                  {stop.files.map((entry) => (
                    <WaitingRow entry={entry} key={entry.id} />
                  ))}
                  {stop.folders.map((folder) => (
                    <FolderRow counted={!stop.elsewhere} folder={folder} key={folder.id} />
                  ))}
                </ul>
                {checking && phase ? (
                  <p role="status" className="text-muted-foreground text-xs">
                    {checkSentence(
                      { phase: phase === "choice" ? "longer" : phase, busy: false },
                      resolve,
                    )}
                  </p>
                ) : null}
                {allReviewed ? null : (
                  <p className="text-muted-foreground text-xs" data-review-stop-note>
                    {stop.elsewhere
                      ? gt`This chat runs on another computer, so its files cannot be opened for review from here. They are checked automatically on that computer. To review them first, open DoeDesk there.`
                      : stop.kind === "strict"
                        ? gt`This folder requires your review before anything in it is sent.`
                        : gt`Files you have not opened are checked automatically.`}
                  </p>
                )}
              </div>
            </DialogPanel>
          )}
          <DialogFooter>
            <DialogAction onClick={controller.releaseHeld} variant="ghost">
              {checking && phase === "choice" ? resolve(TRY_LATER) : <T>Cancel</T>}
            </DialogAction>
            {checking && phase === "choice" ? (
              <DialogAction onClick={() => setPhase("longer")}>
                {resolve(KEEP_WAITING)}
              </DialogAction>
            ) : stop === null || allReviewed ? (
              <DialogAction onClick={controller.sendHeld}>
                <T>Send</T>
              </DialogAction>
            ) : (
              <>
                {stop.kind === "ask" ? (
                  <DialogAction
                    onClick={controller.sendHeld}
                    variant={stop.elsewhere ? "default" : "outline"}
                    data-review-stop-send
                  >
                    <T>Send</T>
                  </DialogAction>
                ) : null}
                {/* Review is offered only where the files can be opened. */}
                {stop.elsewhere ? null : (
                  <DialogAction
                    disabled={stop.checking}
                    onClick={controller.reviewWaiting}
                    data-review-stop-review
                  >
                    <T>Review</T>
                  </DialogAction>
                )}
              </>
            )}
          </DialogFooter>
        </DialogPopup>
      </Dialog>
      <DeidentifyStudioDialog
        client={controller.deidentify}
        file={controller.studio?.file ?? null}
        onOpenChange={(open) => {
          if (!open) controller.studio?.onClose();
        }}
        open={controller.studio !== null}
        {...(controller.studio === null
          ? {}
          : {
              chatMode,
              onReviewed: controller.studio.onReviewed,
              ...(controller.studio.queue === undefined ? {} : { queue: controller.studio.queue }),
            })}
      />
      <WorkspaceDeidentifyDrawer
        client={controller.deidentify}
        onOpenChange={(open) => {
          if (!open) controller.folderReview?.onClose();
        }}
        // Having looked at a file, the person is back at the question they came from; the list
        // stays one press away, behind Review.
        onStudioClosed={() => controller.folderReview?.onClose()}
        open={controller.folderReview !== null}
        projectId={controller.folderReview?.projectId ?? null}
      />
    </>
  );
}

import { chatFilesOf } from "@t3tools/client-runtime/state/chat-copy";
import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { ShieldCheckIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "~/components/ui/button";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { useStableCallback } from "~/hooks/useStableCallback";
import { clearOpenReviewFiles, setOpenReviewFiles, useChatCopyStatus } from "~/privacy/chatCopy";

import { useChatDeidentifyMode } from "./useChatFileStudio";
import { useDeidentificationOffered } from "./useDeidentificationOffered";
import { WorkspaceDeidentifyDrawer } from "./WorkspaceDeidentifyDrawer";

/**
 * The way into the review of a folder's files, and of the files of the chat on screen. Shown
 * where the folder can be de-identified from here, and in a chat with no folder once a file was
 * attached to it.
 */
export function WorkspaceDeidentifyButton({
  environmentId,
  projectId,
  threadRef = null,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly projectId: string | null;
  /** The chat on screen, once it has been sent. Its files are listed first. */
  readonly threadRef?: ScopedThreadRef | null;
}) {
  const gt = useGT();
  const offered = useDeidentificationOffered(environmentId, projectId);
  const chatMode = useChatDeidentifyMode(threadRef);
  const status = useChatCopyStatus(chatMode === null ? null : threadRef);
  const chat =
    chatMode === null || status === null || !status.active
      ? null
      : { files: chatFilesOf(status), mode: chatMode };
  const [open, setOpen] = useState(false);
  const shown = offered || (chat !== null && chat.files.attachedFiles.length > 0);
  const openDrawer = useStableCallback(() => setOpen(true));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the command palette, outside this tree, how to open the review of the chat on screen
  useEffect(() => {
    if (!shown) return undefined;
    setOpenReviewFiles({ open: openDrawer });
    return () => clearOpenReviewFiles(openDrawer);
  }, [shown, openDrawer]);
  if (!shown) return null;
  const label = gt("Review files");
  return (
    <span className="shrink-0 [-webkit-app-region:no-drag]">
      <SharedTooltipTrigger
        label={label}
        render={
          <Button aria-label={label} onClick={() => setOpen(true)} size="icon-sm" variant="ghost" />
        }
        side="bottom"
      >
        <ShieldCheckIcon />
      </SharedTooltipTrigger>
      <WorkspaceDeidentifyDrawer
        chat={chat}
        onOpenChange={setOpen}
        open={open}
        projectId={offered ? projectId : null}
      />
    </span>
  );
}

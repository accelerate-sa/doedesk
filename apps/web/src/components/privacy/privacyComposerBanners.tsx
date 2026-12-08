import type { EnvironmentId } from "@t3tools/contracts";
import { useGT, plural, part } from "gt-react";
import { FileLock2Icon } from "lucide-react";
import { useEffect } from "react";

import { reloadPrivacyStatus, usePrivacyStatus } from "~/privacy/privacyClient";
import { usePrimaryEnvironmentId } from "~/state/environments";
import type { ComposerBannerStackItem } from "../chat/ComposerBannerStack";
import { useFolderSealing } from "./useFolderSealing";

const EMPTY: ReadonlyArray<ComposerBannerStackItem> = [];

/**
 * What privacy has to say beside the composer. Privacy settings are the primary environment's,
 * so a chat on another machine gets nothing from here.
 */
export function usePrivacyComposerBanners(
  environmentId: EnvironmentId | null,
  projectId: string | null,
  /** The chat's turn has been sent and its AI has not started yet. */
  turnStarting = false,
): ReadonlyArray<ComposerBannerStackItem> {
  const gt = useGT();
  const primary = usePrimaryEnvironmentId();
  const privacy = usePrivacyStatus();
  const sealing = useFolderSealing(environmentId, projectId);
  // A turn that waits for a file still arriving in a sealed folder says so only in the status.
  const awaitsSealedFolder = turnStarting && (sealing.listing?.folders?.length ?? 0) > 0;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the server holds a turn while a file settles and pushes nothing, so its status is read again while the turn has not started
  useEffect(() => {
    if (!awaitsSealedFolder) return;
    const timer = setInterval(() => void reloadPrivacyStatus().catch(() => undefined), 1_500);
    return () => clearInterval(timer);
  }, [awaitsSealedFolder]);
  if (environmentId === null || environmentId !== primary || privacy.kind !== "ready") return EMPTY;
  const hold = turnStarting
    ? privacy.status.sealingBeforeTurn?.find((entry) => entry.project === projectId)
    : undefined;
  const holdNote: ReadonlyArray<ComposerBannerStackItem> =
    hold === undefined
      ? EMPTY
      : [
          {
            id: "privacy-sealing-before-turn",
            variant: "info",
            icon: <FileLock2Icon />,
            title: gt`${plural({ count: hold.files }, { one: part`Sealing ${{ count: hold.files }} new file in ${{ folder: hold.folder }}…`, other: part`Sealing ${{ count: hold.files }} new files in ${{ folder: hold.folder }}…` })}`,
          },
        ];
  return holdNote;
}

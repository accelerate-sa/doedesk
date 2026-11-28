import type { EnvironmentId } from "@t3tools/contracts";

import { usePrivacyStatus } from "~/privacy/privacyClient";
import { usePrimaryEnvironmentId } from "~/state/environments";

/**
 * Where a chat's files are, seen from this window. `here`: on the computer this window is served
 * by, with detection set up, so they can be opened and checked from here. `elsewhere`: on
 * another connected computer, whose review routes this window does not reach. `none`: on this
 * computer, where detection is not set up.
 */
export type DeidentificationPlace = "here" | "elsewhere" | "none";

export function useDeidentificationPlace(
  environmentId: EnvironmentId | null,
): DeidentificationPlace {
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const privacy = usePrivacyStatus();
  if (environmentId === null) return "none";
  if (environmentId !== primaryEnvironmentId) return "elsewhere";
  return privacy.kind === "ready" &&
    (privacy.status.mode === "cloud" || privacy.status.mode === "selfHosted")
    ? "here"
    : "none";
}

/**
 * Whether files of this folder can be de-identified from here. Files are checked on this
 * computer with the detection the person set up, so a folder on another machine is not offered,
 * and neither is one while detection is off.
 */
export function useDeidentificationOffered(
  environmentId: EnvironmentId | null,
  projectId: string | null | undefined,
): boolean {
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const privacy = usePrivacyStatus();
  return (
    projectId !== null &&
    projectId !== undefined &&
    environmentId !== null &&
    environmentId === primaryEnvironmentId &&
    privacy.kind === "ready" &&
    (privacy.status.mode === "cloud" || privacy.status.mode === "selfHosted")
  );
}

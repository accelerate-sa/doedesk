import type { ScopedThreadRef } from "@t3tools/contracts";

import { useSealedDocuments } from "~/privacy/privacyClient";
import { useQuietThreadShell } from "~/state/entities";
import { usePrimaryEnvironmentId } from "~/state/environments";

import { sealedFileNamesOf, sealedHandlesIn } from "./sealedFiles.logic";

/**
 * The names of a project's sealed files by handle, read only once `text` mentions a handle:
 * most messages mention none, and then nothing is asked of the server.
 */
export function useSealedFileNames(
  projectId: string | null,
  text: string,
): ReadonlyMap<string, string> {
  const wanted = projectId !== null && sealedHandlesIn(text).length > 0;
  return sealedFileNamesOf(useSealedDocuments(wanted ? projectId : null));
}

/**
 * The name of the sealed file a chat's text calls by `handle`. Undefined where the name is not
 * known: on another computer than the one that holds the file, or once it is no longer sealed.
 */
export function useSealedFileName(
  threadRef: ScopedThreadRef | undefined,
  handle: string,
): string | undefined {
  const primary = usePrimaryEnvironmentId();
  const shell = useQuietThreadShell(threadRef ?? null);
  const local = threadRef !== undefined && primary === threadRef.environmentId;
  const listing = useSealedDocuments(local ? (shell?.projectId ?? null) : null);
  return sealedFileNamesOf(listing).get(handle);
}

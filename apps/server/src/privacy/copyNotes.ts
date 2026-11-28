import { copyNote } from "@t3tools/privacy-gateway";
import { workingCopyAt } from "@t3tools/provider-core/server/workingCopy";

/**
 * What an agent is told about its working folder when that folder is a de-identified copy, or
 * undefined when it is the person's own. Model-facing: see evals/mcp-tool-use, `working-copy`.
 */
export const workingCopyNoteFor = (cwd: string | null | undefined): string | undefined => {
  const copy = workingCopyAt(cwd);
  return copy === undefined ? undefined : copyNote(copy.mode);
};

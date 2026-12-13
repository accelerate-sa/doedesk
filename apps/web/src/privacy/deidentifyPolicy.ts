import type { DeidentifyPolicy } from "@t3tools/contracts";
import { create } from "zustand";

/**
 * Each folder's review policy as this window last heard it, so the message box follows a
 * change made in the folder's review list without asking the server before every message.
 */
const usePolicies = create<{
  readonly byProject: Readonly<Record<string, DeidentifyPolicy>>;
}>(() => ({ byProject: {} }));

export const rememberDeidentifyPolicy = (projectId: string, policy: DeidentifyPolicy): void =>
  usePolicies.setState((state) => ({
    byProject: {
      ...state.byProject,
      [projectId]: {
        defaultMode: policy.defaultMode,
        requireReviewBeforeAi: policy.requireReviewBeforeAi,
        alwaysReviewBeforeSend: policy.alwaysReviewBeforeSend,
      },
    },
  }));

/** Null until the server has answered for this folder. */
export const useKnownDeidentifyPolicy = (
  projectId: string | null | undefined,
): DeidentifyPolicy | null =>
  usePolicies((state) =>
    projectId === null || projectId === undefined ? null : (state.byProject[projectId] ?? null),
  );

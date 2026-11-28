/**
 * The de-identified copy a chat's agent works in, for the code that starts a provider's program.
 * A provider asks by the working folder it is about to start in and, given an answer, starts its
 * program confined to that folder. The privacy service sets the lookup; this module holds no
 * rule of any one program, so another provider is confined without touching the others.
 */
export interface WorkingCopy {
  /** The copy: the only folder the agent works in. */
  readonly work: string;
  /** A temp folder of the chat's own, beside the copy. */
  readonly temp: string;
  /** The person's folder. Never written into a setting a program sends on. */
  readonly real: string;
  /** `masked`: the copy holds stand-ins that are put back. `redacted`: labels, and nothing to put back. */
  readonly mode: "masked" | "redacted";
  readonly threadId: string;
}

interface Lookup {
  readonly byFolder: (cwd: string) => WorkingCopy | undefined;
  readonly byThread: (threadId: string) => WorkingCopy | undefined;
}

let lookup: Lookup = { byFolder: () => undefined, byThread: () => undefined };

/** Set by the privacy service once it has started. Until then no folder is a copy. */
export const setWorkingCopyLookup = (source: Lookup): void => {
  lookup = source;
};

/** The copy this working folder is, or undefined for a person's own folder. */
export const workingCopyAt = (cwd: string | null | undefined): WorkingCopy | undefined =>
  cwd == null ? undefined : lookup.byFolder(cwd);

/**
 * The copy a chat works in now. For a provider that takes a conversation up again without being
 * told its folder: the confinement has to be given again all the same.
 */
export const workingCopyOfThread = (threadId: string | null | undefined): WorkingCopy | undefined =>
  threadId == null ? undefined : lookup.byThread(threadId);

// The phone app still signs in with Clerk until it moves to `@t3tools/shared/cloudAccount`.
// Nothing else may use this; it goes with that change.
export function relayClerkTokenOptions(template: string) {
  return {
    template,
    skipCache: true,
  } as const;
}

/**
 * Providers whose own program DoeDesk keeps inside a de-identified copy with that program's
 * documented settings: Claude Code's sandbox and permission keys, Codex's permission profile.
 * See `Adapters/claudeCopyQuery.ts` and `Adapters/codexCopyThread.ts`.
 */
const SELF_CONFINED: ReadonlySet<string> = new Set(["claudeAgent", "codex"]);

/**
 * Whether DoeDesk can keep this provider's program inside a de-identified copy on this
 * computer. A Masked or Redacted turn of any other provider is not sent. The seam for other
 * tools: one DoeDesk starts in its own sandbox answers true here once that sandbox carries it.
 */
export const canConfineProvider = (driver: string, platform: string): boolean =>
  SELF_CONFINED.has(driver) && (platform === "darwin" || platform === "linux");

/** Every provider `canConfineProvider` answers true for on this platform, for the clients. */
export const confinableProviders = (platform: string): ReadonlyArray<string> =>
  [...SELF_CONFINED].filter((driver) => canConfineProvider(driver, platform));

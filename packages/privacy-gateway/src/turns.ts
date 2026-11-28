import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { type EntityKind, kindOfPlaceholder } from "./placeholders.ts";

/**
 * What the app did for one turn of a chat that runs in a de-identified copy. Every number counts
 * something that was done; none says anything about what was not found.
 */
export interface TurnTally {
  /** Messages not handed to the agent, because they could not be checked. */
  readonly refused: number;
  /** The distinct stand-ins in what the agent was given: its message and the copy's files. */
  readonly replaced: ReadonlyArray<string>;
  /** Files the person added that could not be put in the copy. */
  readonly withheld: number;
  /** The chat was redacted: values were written as redaction labels, with nothing to put back. */
  readonly removed: boolean;
}

interface OpenTally {
  refused: number;
  readonly replaced: Set<string>;
  withheld: number;
  removed: boolean;
}

export const kindOfStandIn = kindOfPlaceholder;

/** How many of the stand-ins are of each kind, most first. */
export const standInsByKind = (
  tokens: ReadonlyArray<string>,
): ReadonlyArray<{ readonly kind: EntityKind; readonly count: number }> => {
  const counts = new Map<EntityKind, number>();
  for (const token of tokens) {
    const kind = kindOfStandIn(token);
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
  }
  return [...counts]
    .map(([kind, count]) => ({ kind, count }))
    .toSorted((left, right) => right.count - left.count || left.kind.localeCompare(right.kind));
};

/**
 * Adds up what the app did, chat by chat, until the server asks for a turn's share, and keeps
 * the stand-ins of recent turns so they can be shown beside their values later. It holds
 * stand-ins and counts only: the values stay in the vault.
 */
export class TurnLedger {
  readonly #open = new Map<string, OpenTally>();
  readonly #kept = new Map<string, ReadonlyArray<string>>();
  readonly #filePath: string | undefined;
  readonly #maxOpen: number;
  readonly #maxKept: number;
  #saveTimer: NodeJS.Timeout | undefined;

  constructor(filePath?: string, limits: { readonly open?: number; readonly kept?: number } = {}) {
    this.#filePath = filePath;
    this.#maxOpen = limits.open ?? 64;
    this.#maxKept = limits.kept ?? 500;
    if (filePath === undefined) return;
    try {
      const stored = JSON.parse(NodeFS.readFileSync(filePath, "utf8")) as Record<string, unknown>;
      for (const [id, tokens] of Object.entries(stored)) {
        if (Array.isArray(tokens)) {
          this.#kept.set(
            id,
            tokens.filter((token): token is string => typeof token === "string"),
          );
        }
      }
    } catch {
      // Nothing kept yet, or unreadable: earlier turns show their counts without the list.
    }
  }

  /** Counts what was done for a chat, by the name the server gives it. */
  add(
    chat: string,
    part: {
      readonly replaced?: ReadonlyArray<string> | undefined;
      readonly refused?: number | undefined;
      readonly withheld?: number | undefined;
      readonly removed?: boolean | undefined;
    },
  ): void {
    let tally = this.#open.get(chat);
    if (tally === undefined) {
      tally = { refused: 0, replaced: new Set(), withheld: 0, removed: false };
      this.#open.set(chat, tally);
      // A chat nobody asks about is dropped, oldest first.
      const oldest = this.#open.keys().next().value;
      if (this.#open.size > this.#maxOpen && oldest !== undefined) this.#open.delete(oldest);
    }
    for (const token of part.replaced ?? []) tally.replaced.add(token);
    tally.refused += part.refused ?? 0;
    tally.withheld = Math.max(tally.withheld, part.withheld ?? 0);
    if (part.removed === true) tally.removed = true;
  }

  /** What was counted for a chat since the last call, and nothing left behind. */
  take(chat: string): TurnTally | undefined {
    const tally = this.#open.get(chat);
    if (tally === undefined) return undefined;
    this.#open.delete(chat);
    return {
      refused: tally.refused,
      replaced: [...tally.replaced],
      withheld: tally.withheld,
      removed: tally.removed,
    };
  }

  /** Keeps a turn's stand-ins under the name the server gives the turn. */
  keep(id: string, tokens: ReadonlyArray<string>): void {
    if (tokens.length === 0) return;
    this.#kept.delete(id);
    this.#kept.set(id, tokens);
    while (this.#kept.size > this.#maxKept) {
      const oldest = this.#kept.keys().next().value;
      if (oldest === undefined) break;
      this.#kept.delete(oldest);
    }
    if (this.#filePath === undefined || this.#saveTimer !== undefined) return;
    this.#saveTimer = setTimeout(() => {
      this.#saveTimer = undefined;
      this.flush();
    }, 250);
    this.#saveTimer.unref();
  }

  /** The stand-ins of a turn, or undefined when the turn is no longer kept. */
  kept(id: string): ReadonlyArray<string> | undefined {
    return this.#kept.get(id);
  }

  flush(): void {
    if (this.#saveTimer !== undefined) {
      clearTimeout(this.#saveTimer);
      this.#saveTimer = undefined;
    }
    if (this.#filePath === undefined) return;
    NodeFS.mkdirSync(NodePath.dirname(this.#filePath), { recursive: true, mode: 0o700 });
    const temporary = `${this.#filePath}.${process.pid}.tmp`;
    NodeFS.writeFileSync(temporary, JSON.stringify(Object.fromEntries(this.#kept)), {
      mode: 0o600,
    });
    NodeFS.renameSync(temporary, this.#filePath);
  }
}

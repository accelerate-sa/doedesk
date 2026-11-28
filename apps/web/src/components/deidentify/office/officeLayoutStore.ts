import type {
  DeidentifyFileRef,
  DeidentifyOfficeLayoutPiece,
  DeidentifyOfficeLayoutWant,
} from "@t3tools/contracts";
import { useEffect, useSyncExternalStore } from "react";

import type { DeidentifyClient } from "~/privacy/deidentifyClient";

const keyOf = (want: DeidentifyOfficeLayoutWant): string =>
  want.type === "pages" ? `pages:${want.from}:${want.count}` : `part:${want.part}`;

/**
 * The pieces of one file's layout that have been asked for: a few pages, a header, a slide.
 * Each is fetched once, when something that shows it comes near the screen, and kept while the
 * file is open. `null` is a piece the server could not give.
 */
export class OfficeLayoutStore {
  readonly #server: DeidentifyClient;
  readonly #file: DeidentifyFileRef;
  readonly #pieces = new Map<string, DeidentifyOfficeLayoutPiece | null>();
  readonly #asked = new Set<string>();
  readonly #listeners = new Set<() => void>();

  constructor(client: DeidentifyClient, file: DeidentifyFileRef) {
    this.#server = client;
    this.#file = file;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  get(want: DeidentifyOfficeLayoutWant | null): DeidentifyOfficeLayoutPiece | null | undefined {
    return want === null ? undefined : this.#pieces.get(keyOf(want));
  }

  ask(want: DeidentifyOfficeLayoutWant): void {
    const key = keyOf(want);
    if (this.#asked.has(key)) return;
    this.#asked.add(key);
    void this.#server.layout(this.#file, want).then((result) => {
      this.#pieces.set(key, result.ok ? result : null);
      for (const listener of this.#listeners) listener();
    });
  }
}

/** A piece of the layout, fetched when it is first wanted. Undefined while it is on its way. */
export function useOfficePiece(
  store: OfficeLayoutStore,
  want: DeidentifyOfficeLayoutWant | null,
): DeidentifyOfficeLayoutPiece | null | undefined {
  const piece = useSyncExternalStore(store.subscribe, () => store.get(want));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the server for a piece of the layout when what shows it comes near the screen; asking twice is free
  useEffect(() => {
    if (want !== null) store.ask(want);
  }, [store, want]);
  return piece;
}

import type {
  DeidentifyFailureReason,
  DeidentifyFileRef,
  DeidentifyInspection,
  DeidentifyInspectResult,
  DeidentifyLayer,
  DeidentifyLayerChange,
  DeidentifyMode,
} from "@t3tools/contracts";
import { useEffect, useRef, useState } from "react";

import type { DeidentifyClient } from "~/privacy/deidentifyClient";

import { applyChangeLocally, LOCAL_ITEM_PREFIX } from "./deidentifyModel";

export type StudioState =
  | { readonly phase: "loading" }
  | { readonly phase: "failed"; readonly reason: DeidentifyFailureReason }
  | { readonly phase: "ready"; readonly inspection: DeidentifyInspection };

const stateOf = (result: DeidentifyInspectResult): StudioState =>
  result.ok ? { phase: "ready", inspection: result } : { phase: "failed", reason: result.reason };

const withLayer = (
  state: StudioState,
  next: (layer: DeidentifyLayer) => DeidentifyLayer,
): StudioState =>
  state.phase === "ready"
    ? { ...state, inspection: { ...state.inspection, layer: next(state.inspection.layer) } }
    : state;

const namesLocalItem = (change: DeidentifyLayerChange): boolean =>
  "id" in change && change.id.startsWith(LOCAL_ITEM_PREFIX);

/**
 * One file open in the studio: its layer as the server has it, shown ahead of the server's
 * answer for the changes whose outcome is known. Mount it once for each file (give the
 * component the file as its `key`).
 */
export function useDeidentifyStudio(
  client: DeidentifyClient,
  file: DeidentifyFileRef,
  /** The mode of the chat the file is sent in: the file's default is brought to it on opening. */
  chatMode?: DeidentifyMode,
) {
  const [opened] = useState(file);
  const [openedIn] = useState(chatMode);
  const [state, setState] = useState<StudioState>({ phase: "loading" });
  const [scanning, setScanning] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const exporting = useRef(false);
  const unanswered = useRef(0);
  const inOrder = useRef<Promise<unknown>>(Promise.resolve());

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the file's layer from the server when the studio opens it
  useEffect(() => {
    let live = true;
    void client.inspect(opened).then(async (result) => {
      // A chat sends everything one way, so a file reviewed for it starts that way too. What
      // the person chose for single values stays.
      const agrees =
        openedIn === undefined || !result.ok || result.layer.defaultMode === openedIn
          ? null
          : await client.update(opened, [{ type: "setDefaultMode", mode: openedIn }]);
      const shown = agrees?.ok === true && result.ok ? { ...result, layer: agrees.layer } : result;
      if (live) setState(stateOf(shown));
    });
    return () => {
      live = false;
    };
  }, [client, opened, openedIn]);

  /** Makes changes. Answers with the layer once the server has made them, or null if it refused. */
  const change = (
    requested: ReadonlyArray<DeidentifyLayerChange>,
  ): Promise<DeidentifyLayer | null> => {
    const changes = requested.filter((entry) => !namesLocalItem(entry));
    if (changes.length === 0) return Promise.resolve(null);
    setState((current) => withLayer(current, (layer) => changes.reduce(applyChangeLocally, layer)));
    unanswered.current += 1;
    const answered = inOrder.current
      .then(() => client.update(opened, changes))
      .then(async (result) => {
        unanswered.current -= 1;
        if (!result.ok) {
          // What is shown may be ahead of the server: read what it really holds.
          setState(stateOf(await client.inspect(opened)));
          return null;
        }
        // An answer to an earlier change would undo what later ones already show.
        if (unanswered.current === 0) setState((current) => withLayer(current, () => result.layer));
        return result.layer;
      });
    inOrder.current = answered.catch(() => undefined);
    return answered;
  };

  const rescan = async (): Promise<void> => {
    setScanning(true);
    setState(stateOf(await client.inspect(opened, { rescan: true })));
    setScanning(false);
  };

  /** Reads the layer again without searching the file: after one of the person's lists changed. */
  const reload = (): Promise<void> => {
    // After the changes already on their way: an answer to one of them is not undone by this.
    const read = inOrder.current.then(async () => {
      const result = await client.inspect(opened);
      if (unanswered.current === 0) setState(stateOf(result));
    });
    inOrder.current = read.catch(() => undefined);
    return read;
  };

  /**
   * Saves the copy once every change already made has reached the server, so it holds them.
   * False when it could not be made; a second press while one is being made does nothing.
   */
  const download = async (): Promise<boolean | null> => {
    if (exporting.current) return null;
    exporting.current = true;
    setDownloading(true);
    let saved = false;
    try {
      await inOrder.current;
      saved = await client.download(opened);
    } catch {
      saved = false;
    }
    exporting.current = false;
    setDownloading(false);
    return saved;
  };

  return { state, scanning, downloading, change, rescan, reload, download };
}

import type {
  PrivacySealedListing,
  PrivacyTurnRecord,
  PrivacyTurnValues,
} from "@t3tools/contracts";

export { standInKindLabel } from "@t3tools/client-runtime/state/chat-copy";

type TurnValue = NonNullable<PrivacyTurnValues["values"]>[number];

/** A turn's values under their kinds, in the order the turn's counts list the kinds. */
export const valuesByKind = (
  kinds: ReadonlyArray<{ readonly kind: string }>,
  values: ReadonlyArray<TurnValue>,
): ReadonlyArray<{ readonly kind: string; readonly values: ReadonlyArray<TurnValue> }> => {
  const known = new Set(kinds.map((entry) => entry.kind));
  // A value whose kind the counts do not list still belongs somewhere the person can see it.
  const order = [...known, ...new Set(values.map((value) => value.kind))];
  return [...new Set(order)]
    .map((kind) => ({ kind, values: values.filter((value) => value.kind === kind) }))
    .filter((group) => group.values.length > 0);
};

type TurnSealedFiles = NonNullable<PrivacyTurnRecord["sealedFiles"]>;

/** As many of a turn's sealed files as its one line names. The rest are counted. */
const NAMED_ON_THE_LINE = 2;

/**
 * The sealed files a turn asked about, as its line names them: by file name where this computer
 * holds the files, by handle anywhere else or once a file is no longer sealed.
 */
export const sealedFilesAsked = (
  sealedFiles: TurnSealedFiles,
  listing: PrivacySealedListing | null,
): { readonly count: number; readonly names: ReadonlyArray<string>; readonly more: number } => {
  const names = new Map(listing?.documents.map((document) => [document.handle, document.name]));
  const shown = sealedFiles.asked
    .slice(0, NAMED_ON_THE_LINE)
    .map((handle) => names.get(handle) ?? handle);
  return {
    count: sealedFiles.askedCount,
    names: shown,
    more: Math.max(0, sealedFiles.askedCount - shown.length),
  };
};

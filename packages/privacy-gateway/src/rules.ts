import { patternDetector } from "./detect.ts";
import type { EntityKind } from "./placeholders.ts";
import { MIN_SURFACE_LENGTH } from "./valueMatch.ts";
import type { Vault } from "./vault.ts";

/** Kinds that are a person's or a record's own number or address, whatever they look like. */
const ALWAYS_HIDDEN: ReadonlySet<EntityKind> = new Set([
  "PHONE",
  "EMAIL",
  "ID",
  "IBAN",
  "ACCOUNT",
  "PARCEL",
  "DEED",
  "CASE",
]);
/** More digits than a year has: a number of a passport, a case, a deed, an account. */
const MANY_DIGITS = /(?:\p{Nd}[^\p{Nd}]*){5}/u;

/** Why words cannot be put on a list of what is never hidden. */
export type NeverHideRefusal = "tooShort" | "fixedFormat" | "sealed";

/**
 * Whether the person may say that these words are never hidden. A list of what is sent as
 * written is the one convenience here that can send personal data, so it takes words only: not a
 * detail of a fixed form (an ID, an IBAN, a phone number, an email), which is personal whoever
 * says otherwise, not a value of a sealed file, and nothing too short to mean one thing.
 */
export const neverHideRefusal = async (
  vault: Vault,
  phrase: string,
): Promise<NeverHideRefusal | undefined> => {
  const words = phrase.trim();
  if (words.length < MIN_SURFACE_LENGTH || /[\r\n]/u.test(words) || !/\p{L}/u.test(words)) {
    return "tooShort";
  }
  if (vault.isSealedValue(words)) return "sealed";
  // What a detector or a form's label already took for such a detail stays one, and so does
  // anything with a number's worth of digits: the local patterns do not know every form.
  const kind = vault.kindOf(words);
  if ((kind !== undefined && ALWAYS_HIDDEN.has(kind)) || MANY_DIGITS.test(words)) {
    return "fixedFormat";
  }
  const [found = []] = await patternDetector.detect([words]);
  return found.length > 0 ? "fixedFormat" : undefined;
};

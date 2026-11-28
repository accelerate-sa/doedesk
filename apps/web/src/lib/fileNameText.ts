import { LETTER, RTL_LETTER } from "~/textDirection";

const TYPE = /\.[A-Za-z0-9]{1,10}$/u;

/**
 * A name that starts in a right-to-left script, as its words and its type (`.docx`); for any
 * other name `type` is null, since the whole of it reads left to right. Drawn as one
 * right-to-left unit such a name has its type on the far left, where a left-to-right row
 * begins, so it reads as if the type came first.
 */
export const fileNameParts = (
  name: string,
): { readonly stem: string; readonly type: string | null } => {
  const first = LETTER.exec(name)?.[0];
  if (first === undefined || !RTL_LETTER.test(first)) return { stem: name, type: null };
  const type = TYPE.exec(name)?.[0] ?? "";
  return { stem: name.slice(0, name.length - type.length), type };
};

/**
 * A file's name put into a sentence, kept apart from it. A Latin, dotted or numbered name stays
 * left to right inside Arabic (`.env` does not read `env.`). A name that starts in Arabic runs
 * right to left, and its type follows on the side the sentence ends. Elements use `FileName`.
 */
export const fileNameInText = (name: string): string => {
  const { stem, type } = fileNameParts(name);
  if (type === null) return `\u2066${name}\u2069`;
  // The dot stands outside both, so it lies between them whichever way the sentence runs.
  return type === "" ? `\u2067${stem}\u2069` : `\u2067${stem}\u2069.\u2066${type.slice(1)}\u2069`;
};

/** A path, or a handle such as `DOC_1.pdf`, put into a sentence: always left to right. */
export const pathInText = (path: string): string => `\u2066${path}\u2069`;

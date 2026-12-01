import { mayHoldPlaceholder, placeholderPattern } from "../placeholders.ts";
import { REDACTED_LABEL } from "../pseudonymizer.ts";
import type { Vault } from "../vault.ts";
import type { CopyManifest } from "./copy.ts";

/**
 * What the person reads of a chat that ran in a copy: the agent wrote stand-ins and the copy's
 * paths, and the person is shown the values and the paths of their own folder. Nothing here is
 * sent anywhere: it runs on what the vendor's program reported back to the app.
 */
export interface CopyDisplay {
  /** A text as the person reads it. */
  readonly text: (written: string) => string;
  /** Every string of a value, in place of the value's own. Keys are left as they are. */
  readonly deep: <T>(value: T) => T;
  /** The stand-ins a text holds that `text` turns back, each once. None in a redacted chat. */
  readonly standIns: (written: string) => ReadonlyArray<string>;
}

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Paths this short are words more often than paths: they are not looked for by themselves. */
const MIN_RELATIVE_PATH = 6;

export const makeCopyDisplay = (input: {
  readonly vault: Vault;
  /** The copy's folder, and the person's folder it stands for. */
  readonly work: string;
  readonly real: string;
  readonly manifest: CopyManifest | undefined;
  /** False in a redacted chat: a stand-in there is one the agent made up, and stays as written. */
  readonly restoreStandIns: boolean;
  /**
   * True for the stand-in of a value the person redacted in this chat. It is never turned back:
   * the label stands where it was written, as it does in the copy.
   */
  readonly redacted?: ((token: string) => boolean) | undefined;
}): CopyDisplay => {
  const { vault, work, real } = input;
  // Only a path the copy renamed needs a table: the rest differ by the folder alone.
  const renamed = (input.manifest?.entries ?? [])
    .filter((entry) => entry.copy !== entry.real && !entry.real.startsWith(":"))
    .toSorted((left, right) => right.copy.length - left.copy.length);
  const realOf = new Map(renamed.map((entry) => [entry.copy, entry.real]));
  const looked = renamed.filter((entry) => entry.copy.length >= MIN_RELATIVE_PATH);
  const relative =
    looked.length === 0
      ? undefined
      : new RegExp(
          `(?<![\\p{L}\\p{N}_/])(?:${looked
            .map((entry) => escapeRegExp(entry.copy))
            .join("|")})(?![\\p{L}\\p{N}_])`,
          "gu",
        );
  const absolute = new RegExp(`${escapeRegExp(work)}(/[^\\s"'\`<>|]*)?`, "gu");
  // A Windows path is written three ways: `C:\a\b`, `C:/a/b` (in a link, `/C:/a/b`), and with
  // each backslash doubled inside JSON. The real path is given back the way the copy's was.
  const windows = work.includes("\\");
  const windowsAbsolute = new RegExp(
    `${work.split("\\").map(escapeRegExp).join("(?:\\\\\\\\|[\\\\/])")}((?:\\\\\\\\|[\\\\/])[^\\s"'\`<>|]*)?`,
    "giu",
  );
  const windowsPaths = (written: string): string =>
    written.replace(windowsAbsolute, (match: string, rest: string | undefined) => {
      const styled = (path: string): string =>
        match.includes("\\\\")
          ? path.replaceAll("\\", "\\\\")
          : match.includes("\\")
            ? path
            : path.replaceAll("\\", "/");
      if (rest === undefined) return styled(real);
      const inside = rest.replaceAll("\\", "/").replace(/^\/+/u, "").replaceAll("//", "/");
      for (const entry of renamed) {
        if (inside === entry.copy || inside.startsWith(`${entry.copy}/`)) {
          const tail = `${entry.real}${inside.slice(entry.copy.length)}`;
          return styled(`${real}\\${tail.replaceAll("/", "\\")}`);
        }
      }
      return styled(`${real}\\${inside.replaceAll("/", "\\")}`);
    });

  const paths = (written: string): string => {
    let text = written;
    if (windows) {
      text = windowsPaths(text);
    } else if (text.includes(work)) {
      text = text.replace(absolute, (_match, rest: string | undefined) => {
        if (rest === undefined) return real;
        // The longest part of the path the copy renamed is turned back; the rest follows it.
        const inside = rest.slice(1);
        for (const entry of renamed) {
          if (inside === entry.copy || inside.startsWith(`${entry.copy}/`)) {
            return `${real}/${entry.real}${inside.slice(entry.copy.length)}`;
          }
        }
        return `${real}${rest}`;
      });
    }
    if (relative !== undefined) {
      text = text.replace(relative, (match) => realOf.get(match) ?? match);
    }
    return text;
  };

  const withoutRedacted = (written: string): string =>
    input.redacted === undefined || !mayHoldPlaceholder(written)
      ? written
      : written.replace(placeholderPattern(), (token) =>
          input.redacted?.(token) === true ? REDACTED_LABEL : token,
        );

  const text = (written: string): string => {
    const withPaths = withoutRedacted(paths(written));
    return input.restoreStandIns ? vault.unmask(withPaths, false, true) : withPaths;
  };

  const deep = <T>(value: T): T => {
    if (typeof value === "string") return text(value) as T;
    if (Array.isArray(value)) return value.map((child) => deep(child)) as T;
    if (
      typeof value === "object" &&
      value !== null &&
      Object.getPrototypeOf(value) === Object.prototype
    ) {
      return Object.fromEntries(
        Object.entries(value).map(([key, child]) => [key, deep(child)]),
      ) as T;
    }
    return value;
  };

  return {
    text,
    deep,
    standIns: (written) =>
      input.restoreStandIns && mayHoldPlaceholder(written)
        ? [...new Set(written.match(placeholderPattern()) ?? [])].filter(
            (token) => vault.resolve(token) !== undefined && input.redacted?.(token) !== true,
          )
        : [],
  };
};

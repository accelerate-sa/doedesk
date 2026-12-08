import { mFallback, msg } from "gt-i18n";
import type { M } from "gt-i18n";

/** "A, B, and C" in `locale`. Hermes ships without Intl.ListFormat, so it joins with `resolve`. */
export function formatConjunctionList(
  items: ReadonlyArray<string>,
  locale: string,
  resolve: M = mFallback,
): string {
  if (typeof Intl.ListFormat === "function") {
    return new Intl.ListFormat(locale, { type: "conjunction" }).format(items);
  }
  if (items.length <= 1) return items[0] ?? "";
  if (items.length === 2) {
    return resolve(
      msg({ context: "list of two" })`${{ first: items[0]! }} and ${{ second: items[1]! }}`,
    );
  }
  let list = resolve(
    msg({
      context: "last two items of a list of three or more",
    })`${{ first: items.at(-2)! }}, and ${{ last: items.at(-1)! }}`,
  );
  for (let index = items.length - 3; index >= 0; index -= 1) {
    list = withRest(items[index]!, list, resolve);
  }
  return list;
}

const withRest = (first: string, rest: string, resolve: M): string =>
  resolve(msg({ context: "an item followed by the rest of a list" })`${{ first }}, ${{ rest }}`);

/** "A, B, C" with the language's own comma and no "and": for a list that may be cut short. */
export function formatCommaList(items: ReadonlyArray<string>, resolve: M = mFallback): string {
  let list = items.at(-1) ?? "";
  for (let index = items.length - 2; index >= 0; index -= 1) {
    list = withRest(items[index]!, list, resolve);
  }
  return list;
}

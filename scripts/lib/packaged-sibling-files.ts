// @effect-diagnostics nodeBuiltinImport:off
import * as NodeModule from "node:module";

/**
 * Files the packaged server names beside itself (`new URL("./x", import.meta.url)`) that the
 * archive does not hold. A sibling exists in a checkout and in the bundler's output only when
 * something puts it there, so a module that starts or reads one works from source and fails in
 * the installed app.
 */
export function missingSiblingFiles(archive: string): ReadonlyArray<string> {
  // Loaded on call so a script that imports this runs from a bare checkout too.
  const { extractFile, listPackage } = NodeModule.createRequire(import.meta.url)(
    "@electron/asar",
  ) as typeof import("@electron/asar");
  const entries = listPackage(archive, { isPack: false }).map((entry) =>
    entry.replaceAll("\\", "/"),
  );
  const held = new Set(entries);
  const missing = new Set<string>();
  for (const entry of entries) {
    if (!/\/dist\/[^/]+\.mjs$/u.test(entry) || entry.includes("/node_modules/")) continue;
    const text = extractFile(archive, entry.slice(1)).toString("utf8");
    for (const url of text.matchAll(/new URL\(([^;]{0,300}?),\s*import\.meta\.url\s*\)/gu)) {
      for (const quoted of (url[1] ?? "").matchAll(/["'`](\.\.?\/[^"'`]+)["'`]/gu)) {
        const named = quoted[1] ?? "";
        // The other arm of "from source or from the bundle": a checkout's file.
        if (named.endsWith(".ts")) continue;
        const target = new URL(named, `file://${entry}`).pathname;
        if (!held.has(target)) missing.add(`${entry} names ${named}`);
      }
    }
  }
  return [...missing];
}

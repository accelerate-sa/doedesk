import type JSZip from "jszip";

import { extensionOf } from "../deidentify/formats/shared.ts";
import type { Vault } from "../vault.ts";
import { holdsStandIn } from "./merge.ts";

/**
 * A new Word, Excel or PowerPoint file the agent made, with the stand-ins in it turned back. Only
 * for a file that is new: an edited one has pictures that were painted over and values that
 * were redacted, and neither can be put back from the agent's version.
 */

const OFFICE: ReadonlySet<string> = new Set([".docx", ".xlsx", ".pptx"]);

export const isOfficePackage = (path: string): boolean => OFFICE.has(extensionOf(path));

let library: Promise<typeof JSZip> | undefined;
const loadZipLibrary = (): Promise<typeof JSZip> => {
  library ??= import("jszip").then((module) => module.default);
  return library;
};

const XML_PART = /\.(?:xml|rels)$/iu;

const escapeXml = (value: string): string =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

/** The text of a part as it reads, with its markup taken out: where a split stand-in shows. */
const readText = (xml: string): string => xml.replace(/<[^>]*>/gu, "");

/**
 * The package with every stand-in in its XML parts turned back. Undefined when it cannot be
 * opened, or when a stand-in is left that the vault does not know or that the markup splits in
 * two: such a file is held, not written half restored.
 */
export const restoreOfficePackage = async (
  bytes: Buffer,
  vault: Vault,
): Promise<Buffer | undefined> => {
  try {
    const zip = await (await loadZipLibrary()).loadAsync(bytes);
    for (const [name, part] of Object.entries(zip.files)) {
      if (part.dir || !XML_PART.test(name)) continue;
      const xml = await part.async("string");
      const restored = vault.unmask(xml, false, false, undefined, (_token, value) =>
        escapeXml(value),
      );
      if (holdsStandIn(readText(restored))) return undefined;
      if (restored !== xml) zip.file(name, restored);
    }
    return await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
  } catch {
    return undefined;
  }
};

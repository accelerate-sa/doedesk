import type JSZip from "jszip";

import { decodeXml, readPart, readTextPart, type TextGrammar } from "./ooxml.ts";

/**
 * An Office part as a tree, for reading how it is laid out. It is only read: a copy is written
 * by `rewriteTextPart`, from the part's own characters, and never from this tree.
 */

export interface XmlNode {
  readonly tag: string;
  /** The opening tag's attributes, as written. */
  readonly raw: string;
  readonly children: Array<XmlNode>;
  /** Where the element's content starts in the XML: just after its opening tag. */
  readonly contentStart: number;
  /** Where its content ends: at its closing tag. */
  contentEnd: number;
}

const TAG =
  /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<(\/?)([A-Za-z_][\w:.-]*)((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)>/gu;

export const parseXml = (xml: string): XmlNode => {
  const root: XmlNode = { tag: "", raw: "", children: [], contentStart: 0, contentEnd: xml.length };
  const open: Array<XmlNode> = [root];
  const pattern = new RegExp(TAG.source, TAG.flags);
  for (let match = pattern.exec(xml); match !== null; match = pattern.exec(xml)) {
    const [whole, closing, tag = "", raw = "", selfClosing] = match;
    if (tag === "") continue;
    const parent = open.at(-1) as XmlNode;
    if (closing === "/") {
      // A closing tag that matches nothing open is passed over: the file still opens in Word.
      const at = open.findLastIndex((node) => node.tag === tag);
      if (at <= 0) continue;
      for (const node of open.splice(at)) node.contentEnd = match.index;
      continue;
    }
    const end = match.index + whole.length;
    const node: XmlNode = { tag, raw, children: [], contentStart: end, contentEnd: end };
    parent.children.push(node);
    if (selfClosing !== "/") open.push(node);
  }
  return root;
};

const attributes = new WeakMap<XmlNode, ReadonlyMap<string, string>>();
const ATTRIBUTE = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/gu;

export const attr = (node: XmlNode | undefined, name: string): string | undefined => {
  if (node === undefined) return undefined;
  let read = attributes.get(node);
  if (read === undefined) {
    read = new Map(
      [...node.raw.matchAll(ATTRIBUTE)].map((match) => [
        match[1] as string,
        decodeXml(match[2] ?? match[3] ?? ""),
      ]),
    );
    attributes.set(node, read);
  }
  return read.get(name);
};

export const numberAttr = (node: XmlNode | undefined, name: string): number | undefined => {
  const value = attr(node, name);
  if (value === undefined || value.trim() === "") return undefined;
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
};

export const child = (node: XmlNode | undefined, tag: string): XmlNode | undefined =>
  node?.children.find((candidate) => candidate.tag === tag);

export const childrenOf = (node: XmlNode | undefined, tag: string): ReadonlyArray<XmlNode> =>
  node?.children.filter((candidate) => candidate.tag === tag) ?? [];

/** The element reached by going down one named child at a time. */
export const descend = (
  node: XmlNode | undefined,
  ...tags: ReadonlyArray<string>
): XmlNode | undefined => tags.reduce<XmlNode | undefined>(child, node);

/** Every element of the given names under a node, in the order they are written. */
export const findAll = (
  node: XmlNode | undefined,
  tags: ReadonlySet<string>,
  /** Elements that are found but not looked into: a text box inside a text box is its own. */
  opaque: ReadonlySet<string> = new Set(),
): ReadonlyArray<XmlNode> => {
  const found: Array<XmlNode> = [];
  const visit = (current: XmlNode) => {
    for (const next of current.children) {
      if (tags.has(next.tag)) found.push(next);
      if (!opaque.has(next.tag)) visit(next);
    }
  };
  if (node !== undefined) visit(node);
  return found;
};

export const findFirst = (node: XmlNode | undefined, tag: string): XmlNode | undefined => {
  if (node === undefined) return undefined;
  for (const next of node.children) {
    if (next.tag === tag) return next;
    const deeper = findFirst(next, tag);
    if (deeper !== undefined) return deeper;
  }
  return undefined;
};

/** The text an element holds, for one that holds only text. */
export const textOf = (xml: string, node: XmlNode): string =>
  decodeXml(xml.slice(node.contentStart, node.contentEnd));

export interface Relation {
  /** The part it leads to, by its name in the package. Empty for a link out of the file. */
  readonly target: string;
  readonly type: string;
  readonly external: boolean;
}

const partDirectory = (part: string): string => part.slice(0, part.lastIndexOf("/") + 1);

export const resolvePartName = (from: string, target: string): string => {
  if (target.startsWith("/")) return target.slice(1);
  const steps = `${partDirectory(from)}${target}`.split("/");
  const resolved: Array<string> = [];
  for (const step of steps) {
    if (step === "..") resolved.pop();
    else if (step !== "." && step !== "") resolved.push(step);
  }
  return resolved.join("/");
};

/** What a part refers to, by the id it uses for each: its pictures, its layout, its notes. */
export const readRelations = async (
  zip: JSZip,
  part: string,
): Promise<ReadonlyMap<string, Relation>> => {
  const name = `${partDirectory(part)}_rels/${part.slice(part.lastIndexOf("/") + 1)}.rels`;
  const xml = await readPart(zip, name);
  const relations = new Map<string, Relation>();
  if (xml === undefined) return relations;
  for (const node of findAll(parseXml(xml), new Set(["Relationship"]))) {
    const id = attr(node, "Id");
    const target = attr(node, "Target");
    if (id === undefined || target === undefined) continue;
    const external = attr(node, "TargetMode") === "External";
    relations.set(id, {
      target: external ? "" : resolvePartName(part, target),
      type: (attr(node, "Type") ?? "").replace(/^.*\//u, ""),
      external,
    });
  }
  return relations;
};

/** One part read both ways: as the text items count into, and as a tree that says how it looks. */
export interface ReadPart {
  readonly name: string;
  readonly xml: string;
  /** The part's text as `readTextPart` reads it: what an item's `start` and `end` count into. */
  readonly text: string;
  readonly root: XmlNode;
  /** Where the text of each text element starts in the part's text, by where it is in the XML. */
  readonly textAt: ReadonlyMap<number, { readonly at: number; readonly length: number }>;
  readonly relations: ReadonlyMap<string, Relation>;
}

export const openPart = async (
  zip: JSZip,
  name: string,
  grammar: TextGrammar,
): Promise<ReadPart | undefined> => {
  const xml = await readPart(zip, name);
  if (xml === undefined) return undefined;
  const read = readTextPart(name, xml, grammar);
  return {
    name,
    xml,
    text: read.text,
    root: parseXml(xml),
    textAt: new Map(
      read.runs.map((run) => [run.contentStart, { at: run.at, length: run.text.length }]),
    ),
    relations: await readRelations(zip, name),
  };
};

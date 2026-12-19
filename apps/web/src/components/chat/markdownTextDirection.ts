import { LTR_RUN_NOWRAP_LENGTH, ltrRunsIn } from "~/lib/ltrRuns";
import { LETTER, RTL_LETTER, textDirection } from "~/textDirection";

type HastNode = {
  type?: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
};

// Raw HTML such as `<li>a</li><li>b</li>` has no whitespace between its
// blocks, so they add their own to keep the words apart.
const BLOCK_TAGS = new Set([
  "blockquote",
  "br",
  "dd",
  "details",
  "div",
  "dt",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "hr",
  "li",
  "ol",
  "p",
  "summary",
  "table",
  "td",
  "th",
  "tr",
  "ul",
]);

function isLeftOut(node: HastNode, skipMath: boolean): boolean {
  return node.tagName === "code" || (skipMath && node.properties?.dataMarkdownMath === "inline");
}

function proseText(node: HastNode, skipMath: boolean): string {
  if (node.type === "text") return node.value ?? "";
  if (isLeftOut(node, skipMath)) return " ";
  const text = (node.children ?? []).map((child) => proseText(child, skipMath)).join("");
  return node.tagName && BLOCK_TAGS.has(node.tagName) ? ` ${text} ` : text;
}

function isolateInlineCode(node: HastNode): void {
  if (node.tagName === "pre") return;
  if (node.tagName === "code") {
    node.properties = { ...node.properties, dir: "ltr" };
    return;
  }
  node.children?.forEach(isolateInlineCode);
}

/**
 * Wraps the left-to-right values of a right-to-left block (a phone number, an IBAN, a date)
 * so each keeps its order and stays on one line. Code is already apart, and a link keeps its
 * own text whole for what reads it.
 */
function isolateLtrValues(node: HastNode): void {
  if (!node.children || node.tagName === "code" || node.tagName === "pre" || node.tagName === "a") {
    return;
  }
  node.children = node.children.flatMap((child) => {
    if (child.type !== "text") {
      isolateLtrValues(child);
      return [child];
    }
    const value = child.value ?? "";
    const runs = ltrRunsIn(value, true);
    if (runs.length === 0) return [child];
    const pieces: HastNode[] = [];
    let cursor = 0;
    for (const run of runs) {
      if (run.start > cursor) pieces.push({ type: "text", value: value.slice(cursor, run.start) });
      pieces.push({
        type: "element",
        tagName: "bdi",
        properties: {
          dir: "ltr",
          dataLtrRun: "",
          ...(run.end - run.start <= LTR_RUN_NOWRAP_LENGTH
            ? { className: ["whitespace-nowrap"] }
            : {}),
        },
        children: [{ type: "text", value: value.slice(run.start, run.end) }],
      });
      cursor = run.end;
    }
    if (cursor < value.length) pieces.push({ type: "text", value: value.slice(cursor) });
    return pieces;
  });
}

/**
 * Gives each top-level block the direction of its own words, so an Arabic or Hebrew reply
 * reads right to left beside English ones; lines inside a list or quote follow it. Inline code
 * is left out of the count and isolated left to right, and so is each left-to-right value in a
 * right-to-left block.
 */
export function rehypeTextDirection() {
  return (tree: HastNode) => {
    blockTextDirections(tree);
    isolateInlineCode(tree);
  };
}

/** Each top-level block's direction: an authored ltr or rtl dir, else what its prose says. */
function blockTextDirections(tree: HastNode) {
  for (const block of tree.children ?? []) {
    if (block.type !== "element" || block.tagName === "pre") continue;
    const authored = block.properties?.dir;
    if (typeof authored === "string" && /^(?:ltr|rtl)$/i.test(authored)) continue;
    // A block whose letters are all inside inline math, like `$x$`, takes the formula's direction.
    const dir = directionOf(block, true) ?? directionOf(block, false);
    if (dir) block.properties = { ...block.properties, dir };
    if (dir === "rtl") isolateLtrValues(block);
  }
}

/** "rtl" when any prose letter is right-to-left; otherwise what textDirection would say. */
function scriptOf(node: HastNode, skipMath: boolean): "rtl" | "ltr" | undefined {
  let found: "ltr" | undefined;
  const visit = (current: HastNode): boolean => {
    if (current.type === "text") {
      const value = current.value ?? "";
      if (RTL_LETTER.test(value)) return true;
      if (!found && LETTER.test(value)) found = "ltr";
      return false;
    }
    if (isLeftOut(current, skipMath)) return false;
    return (current.children ?? []).some(visit);
  };
  return visit(node) ? "rtl" : found;
}

function directionOf(block: HastNode, skipMath: boolean): "rtl" | "ltr" | undefined {
  const script = scriptOf(block, skipMath);
  return script === "rtl" ? textDirection(proseText(block, skipMath)) : script;
}

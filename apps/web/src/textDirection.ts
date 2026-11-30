import { textDirection, type TextDirection } from "@t3tools/shared/textDirection";

export * from "@t3tools/shared/textDirection";

/**
 * `dir` for text whose language is not known in advance (a server's or an AI tool's own
 * message, often English inside Arabic): its own direction, so its full stop and its cut stay at
 * its end. By word majority, so an Arabic sentence that opens with a Latin name stays Arabic.
 */
export function ownTextDirection(content: unknown): TextDirection | undefined {
  return typeof content === "string" ? textDirection(content) : undefined;
}

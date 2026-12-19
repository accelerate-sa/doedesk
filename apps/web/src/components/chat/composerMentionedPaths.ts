import { splitPromptIntoComposerSegments } from "@t3tools/client-runtime/composer-editor/mentions";

/** A mention of `path` as the message writes it, so it can be written back. Null: not mentioned. */
export const mentionedPathSource = (prompt: string, path: string): string | null =>
  splitPromptIntoComposerSegments(prompt).flatMap((segment) =>
    segment.type === "mention" && segment.path === path ? [segment.source] : [],
  )[0] ?? null;

/** The message with every mention of `path` replaced by `replacement`, and nothing else changed. */
export const replaceMentionedPath = (prompt: string, path: string, replacement: string): string =>
  splitPromptIntoComposerSegments(prompt)
    .map((segment) =>
      segment.type === "text"
        ? segment.text
        : segment.type === "mention" && segment.path === path
          ? replacement
          : segment.source,
    )
    .join("");

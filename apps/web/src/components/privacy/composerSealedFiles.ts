import { Extension } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

import { fileNameParts } from "~/lib/fileNameText";

import { sealedHandlesIn } from "./sealedFiles.logic";

interface SealedFilesState {
  readonly names: ReadonlyMap<string, string>;
  readonly decorations: DecorationSet;
}

const NO_NAMES: ReadonlyMap<string, string> = new Map();

/** Set as a transaction's meta to tell the editor the names of the project's sealed files. */
export const composerSealedFilesKey = new PluginKey<SealedFilesState>("composer-sealed-files");

// lucide's file-lock-2, drawn here because a decoration is built outside React.
const LOCK_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 22h14a2 2 0 0 0 2-2V7l-5-5H6a2 2 0 0 0-2 2v1"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><rect width="8" height="5" x="2" y="13" rx="1"/><path d="M8 13v-2a2 2 0 1 0-4 0v2"/></svg>`;

const isolated = (text: string, dir: "ltr" | "rtl"): HTMLElement => {
  const element = document.createElement("bdi");
  element.dir = dir;
  element.textContent = text;
  return element;
};

/** The lock and the file's own name, put in front of the handle the message holds. */
const nameBefore = (handle: string, name: string) => (): HTMLElement => {
  const label = document.createElement("span");
  label.className =
    "me-[0.3em] inline-flex max-w-64 select-none items-baseline gap-[0.3em] align-baseline font-medium";
  label.contentEditable = "false";
  label.dataset.sealedFile = handle;
  const icon = document.createElement("span");
  icon.className = "inline-flex size-[0.95em] shrink-0 self-center";
  icon.innerHTML = LOCK_ICON;
  const words = document.createElement("span");
  words.className = "file-name min-w-0 truncate";
  // As `FileName` draws it: an Arabic name reads from the right, with its type after it.
  const { stem, type } = fileNameParts(name);
  if (type === null) words.append(isolated(name, "ltr"));
  else if (type === "") words.append(isolated(stem, "rtl"));
  else words.append(isolated(stem, "rtl"), ".", isolated(type.slice(1), "ltr"));
  label.append(icon, words);
  return label;
};

// The margin keeps the handle apart from the word after it: a space alone is the gap inside.
const HANDLE_CLASS = "me-[0.3em] font-mono text-[0.8em] opacity-65";

const decorate = (doc: ProseMirrorNode, names: ReadonlyMap<string, string>): DecorationSet => {
  if (names.size === 0) return DecorationSet.empty;
  const decorations: Array<Decoration> = [];
  doc.descendants((node, position, parent) => {
    if (!node.isText || node.text === undefined) return;
    // Code is shown as it is written.
    if (
      parent?.type.spec.code === true ||
      node.marks.some((mark) => mark.type.spec.code === true)
    ) {
      return;
    }
    for (const mention of sealedHandlesIn(node.text)) {
      const name = names.get(mention.handle);
      if (name === undefined) continue;
      const from = position + mention.start;
      decorations.push(
        Decoration.widget(from, nameBefore(mention.handle, name), {
          side: -1,
          key: `sealed:${mention.handle}:${name}`,
        }),
        Decoration.inline(from, position + mention.end, { class: HANDLE_CLASS, dir: "ltr" }),
      );
    }
  });
  return DecorationSet.create(doc, decorations);
};

/**
 * Shows a sealed file's name, with a lock, in front of its handle wherever the message says
 * the handle. Only how the message is drawn changes: its text, which is what the AI is sent,
 * still says the handle and nothing else.
 */
export const ComposerSealedFilesExtension = Extension.create({
  name: "composer-sealed-files",
  addProseMirrorPlugins() {
    return [
      new Plugin<SealedFilesState>({
        key: composerSealedFilesKey,
        state: {
          init: () => ({ names: NO_NAMES, decorations: DecorationSet.empty }),
          apply: (transaction, value, _before, state) => {
            const told = transaction.getMeta(composerSealedFilesKey) as
              | ReadonlyMap<string, string>
              | undefined;
            const names = told ?? value.names;
            if (names === value.names && !transaction.docChanged) return value;
            return { names, decorations: decorate(state.doc, names) };
          },
        },
        props: {
          decorations: (state) => composerSealedFilesKey.getState(state)?.decorations,
          handleDOMEvents: {
            // The name is not text of the message, so a click on it has no place of its own:
            // the caret goes in front of the name or after the handle, whichever side is nearer.
            mousedown: (view, event) => {
              const label =
                event.target instanceof Element
                  ? event.target.closest<HTMLElement>("[data-sealed-file]")
                  : null;
              if (label === null || event.button !== 0) return false;
              const start = view.posAtDOM(label, 0);
              const bounds = label.getBoundingClientRect();
              const nearEnd =
                (getComputedStyle(label).direction === "rtl") ===
                event.clientX < bounds.left + bounds.width / 2;
              const size = view.state.doc.content.size;
              const end = Math.min(start + (label.dataset.sealedFile?.length ?? 0), size);
              // Past the space after the handle: letters typed against it would end its name.
              const spaced = view.state.doc.textBetween(end, Math.min(end + 1, size)) === " ";
              const position = nearEnd ? end + (spaced ? 1 : 0) : start;
              view.dispatch(
                view.state.tr.setSelection(TextSelection.create(view.state.doc, position)),
              );
              view.focus();
              event.preventDefault();
              return true;
            },
          },
        },
      }),
    ];
  },
});

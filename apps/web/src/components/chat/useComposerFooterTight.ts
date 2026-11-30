import { useLayoutEffect, useState } from "react";

import { observeResize } from "~/lib/observeResize";

const SLACK_PX = 4;

/** On the footer: while tight, the privacy chip and the model picker keep only their icons. */
export const COMPOSER_FOOTER_TIGHT_CLASS =
  "data-chat-composer-footer-tight:[&_[data-chat-privacy-status]_[data-composer-control-label]]:hidden data-chat-composer-footer-tight:[&_[data-chat-provider-model-picker-label]]:hidden";

/**
 * How far the footer's controls run into each other, in pixels: 0 when none do. The model
 * picker keeps a minimum width and overflows its shrunken slot toward the start, over the
 * privacy and files controls, so overlap is measured rather than predicted from a breakpoint:
 * the words that collide differ by language.
 */
export function measureFooterOverlap(footer: HTMLElement): number {
  // The resting controls keep an invisible overflow button laid over the picker to measure it.
  const controls = Array.from(footer.querySelectorAll<HTMLElement>("button")).filter((control) =>
    control.checkVisibility({ visibilityProperty: true }),
  );
  let overlap = 0;
  for (const [index, a] of controls.entries()) {
    const ra = a.getBoundingClientRect();
    for (const b of controls.slice(index + 1)) {
      if (a.contains(b) || b.contains(a)) continue;
      const rb = b.getBoundingClientRect();
      const across = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left);
      const down = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
      if (down > 1) overlap = Math.max(overlap, across);
    }
  }
  return overlap > 0.5 ? overlap : 0;
}

/**
 * True while the composer is too narrow for its footer's words: the footer then shows the
 * privacy chip and the model picker as icons. They get their words back once the footer is
 * wider than the width those words needed, so they cannot flicker while it resizes.
 */
export function useComposerFooterTight(footer: HTMLElement | null): boolean {
  const [neededWidth, setNeededWidth] = useState<number | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the footer's controls in the DOM, as they resize and fonts load, to see whether they collide
  useLayoutEffect(() => {
    if (!footer) return;
    let needed: number | null = null;
    const measure = () => {
      const width = footer.clientWidth;
      if (needed !== null) {
        if (width < needed) return;
        needed = null;
        setNeededWidth(null);
        // The words are back: check them once drawn, in case a label changed meanwhile.
        requestAnimationFrame(measure);
        return;
      }
      const overlap = measureFooterOverlap(footer);
      if (overlap === 0) return;
      needed = width + overlap + SLACK_PX;
      setNeededWidth(needed);
    };
    measure();
    const stopObserving = observeResize(footer, measure);
    // A new label (another model, another language) needs its own width: measure afresh.
    let content = footer.textContent;
    const mutations = new MutationObserver(() => {
      if (footer.textContent === content) return;
      content = footer.textContent;
      needed = null;
      setNeededWidth(null);
      requestAnimationFrame(measure);
    });
    mutations.observe(footer, { childList: true, subtree: true, characterData: true });
    document.fonts.addEventListener("loadingdone", measure);
    return () => {
      stopObserving();
      mutations.disconnect();
      document.fonts.removeEventListener("loadingdone", measure);
    };
  }, [footer]);

  return neededWidth !== null;
}

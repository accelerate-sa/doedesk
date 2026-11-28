import type { ComponentProps } from "react";

import { LTR_RUN_NOWRAP_LENGTH, type TextRange } from "~/lib/ltrRuns";

/**
 * A left-to-right value inside text that may run right to left: drawn in its own order, apart
 * from the words around it, and on one line unless it is too long for one.
 */
export function LtrRun({
  run,
  ...props
}: { readonly run: TextRange } & Omit<ComponentProps<"bdi">, "dir" | "className">) {
  return (
    <bdi
      {...props}
      className={run.end - run.start <= LTR_RUN_NOWRAP_LENGTH ? "whitespace-nowrap" : undefined}
      data-ltr-run=""
      dir="ltr"
    />
  );
}

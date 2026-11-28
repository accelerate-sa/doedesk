import type { ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { FileLock2Icon } from "lucide-react";

import { cn } from "~/lib/utils";

import { FileName } from "../FileName";
import { useSealedFileName } from "./sealedFileNames";

/**
 * A sealed file as the person knows it: a lock, its own name, and after them the handle the AI
 * is told in its place. The margin after it keeps the handle apart from the next word.
 */
export function SealedFileName({
  name,
  handle,
  className,
}: {
  readonly name: string;
  readonly handle: string;
  readonly className?: string;
}) {
  const gt = useGT();
  return (
    <span
      className={cn("me-1 inline-flex max-w-full items-baseline gap-1", className)}
      data-sealed-file={handle}
    >
      <FileLock2Icon aria-hidden className="size-[0.95em] shrink-0 self-center" />
      <span className="sr-only">{gt("Sealed file")}</span>
      <span className="file-name min-w-0 truncate font-medium">
        <FileName name={name} />
      </span>
      <span className="shrink-0 font-mono text-xs opacity-65" dir="ltr">
        {handle}
      </span>
    </span>
  );
}

/** A handle written in a chat's text, shown by the file's name where this computer knows it. */
export function SealedHandleInText({
  handle,
  threadRef,
}: {
  readonly handle: string;
  readonly threadRef: ScopedThreadRef | undefined;
}) {
  const name = useSealedFileName(threadRef, handle);
  return name === undefined ? handle : <SealedFileName handle={handle} name={name} />;
}

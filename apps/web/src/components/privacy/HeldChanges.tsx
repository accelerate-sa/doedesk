import {
  type HeldAction,
  type HeldChange,
  HELD_KIND_LABELS,
  heldActionLabel,
  heldPreviewLines,
  heldReasonSentence,
  type HeldPreviewLine,
} from "@t3tools/client-runtime/state/chat-copy";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { fileBasename } from "@t3tools/shared/path";
import { useGT, useMessages } from "gt-react";
import { ArrowRightIcon, ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { useHeldPreview } from "~/privacy/chatCopy";
import { fileNameInText } from "~/lib/fileNameText";
import { FileName } from "../FileName";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";

const LINE_CLASS: Readonly<Record<HeldPreviewLine["kind"], string>> = {
  same: "text-muted-foreground",
  added: "bg-success/12 text-foreground",
  removed: "bg-destructive/10 text-foreground line-through decoration-destructive/50",
  gap: "text-muted-foreground",
};

const LINE_MARK: Readonly<Record<HeldPreviewLine["kind"], string>> = {
  same: " ",
  added: "+",
  removed: "−",
  gap: "⋯",
};

/** The lines of a change, each reading its own way: a contract in Arabic runs right to left. */
function PreviewLines({ lines }: { readonly lines: ReadonlyArray<HeldPreviewLine> }) {
  return (
    <div
      className="max-h-56 overflow-auto rounded-md border border-border/60 bg-background/60 py-1 font-mono text-xs"
      data-held-preview
    >
      {lines.map((line, index) => (
        <div
          // oxlint-disable-next-line react/no-array-index-key -- the lines of one preview never reorder, and two may read alike
          key={index}
          className={cn("flex gap-2 px-2", LINE_CLASS[line.kind])}
          data-held-line={line.kind}
        >
          <span aria-hidden className="w-3 shrink-0 select-none text-center no-underline">
            {LINE_MARK[line.kind]}
          </span>
          <span dir="auto" className="min-w-0 flex-1 whitespace-pre-wrap wrap-anywhere">
            {line.text}
          </span>
        </div>
      ))}
    </div>
  );
}

/**
 * What a waiting change does to the file's text, with the person's real values. Asked of the
 * computer the chat runs on when the person opens it, so a list of many changes costs nothing.
 */
function ChangePreview({
  threadRef,
  id,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly id: string;
}) {
  const gt = useGT();
  const state = useHeldPreview(threadRef, id);
  if (state.kind === "loading") {
    return <p className="text-muted-foreground text-xs">{gt("Loading…")}</p>;
  }
  const lines = state.kind === "shown" ? heldPreviewLines(state.preview) : null;
  if (lines === null) {
    return (
      <p className="text-muted-foreground text-xs" data-held-preview-none>
        {state.kind === "failed"
          ? gt("This change could not be shown.")
          : gt("This change cannot be shown as text. Open the file to see it.")}
      </p>
    );
  }
  return (
    <>
      <PreviewLines lines={lines} />
      {state.kind === "shown" && state.preview.truncated ? (
        <p className="text-muted-foreground text-xs">
          {gt("The file is long: only its beginning is shown.")}
        </p>
      ) : null}
    </>
  );
}

function HeldRow({
  change,
  threadRef,
  busy,
  canSettle,
  onSettle,
}: {
  readonly change: HeldChange;
  readonly threadRef: ScopedThreadRef;
  readonly busy: boolean;
  readonly canSettle: boolean;
  readonly onSettle: (action: HeldAction) => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const [shown, setShown] = useState(false);
  const name = change.path === null ? null : fileBasename(change.path);
  const oldName =
    change.kind === "renamed" && change.from !== null ? fileBasename(change.from) : null;
  return (
    <li className="flex flex-col gap-1.5 py-2" data-held-change={change.reason}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <Badge variant="outline" size="sm">
          {resolve(HELD_KIND_LABELS[change.kind])}
        </Badge>
        {oldName === null ? null : (
          <>
            <span className="file-name min-w-0 text-muted-foreground text-sm wrap-anywhere">
              <FileName name={oldName} />
            </span>
            <ArrowRightIcon aria-hidden className="size-3 shrink-0 rtl:rotate-180" />
          </>
        )}
        {name === null ? null : (
          <span className="file-name min-w-0 font-medium text-sm wrap-anywhere">
            <FileName name={name} />
          </span>
        )}
      </div>
      {/* What can be done comes right under the name, so a long reason never pushes it down. */}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {canSettle
          ? change.actions.map((action) => (
              <Button
                key={action}
                size="xs"
                variant={action === "apply" ? "outline" : "ghost"}
                disabled={busy}
                data-held-action={action}
                onClick={() => onSettle(action)}
              >
                {heldActionLabel(action, change, resolve)}
              </Button>
            ))
          : null}
        {change.kind === "link" ? null : (
          <Button
            size="xs"
            variant="ghost"
            aria-expanded={shown}
            data-held-show
            onClick={() => setShown(!shown)}
          >
            {shown ? <ChevronDownIcon /> : <ChevronRightIcon className="rtl:rotate-180" />}
            {shown ? gt("Hide the change") : gt("Show the change")}
          </Button>
        )}
      </div>
      <p className="text-muted-foreground text-xs leading-relaxed" data-held-reason>
        {heldReasonSentence(change, resolve)}
      </p>
      {change.where === null ? null : (
        // The person's own words at the place the reason is about, in their own direction.
        <p
          className="border-border border-s-2 ps-2 text-xs leading-relaxed whitespace-pre-wrap wrap-anywhere"
          data-held-where
          dir="auto"
        >
          {change.where}
        </p>
      )}
      {shown && change.kind !== "link" ? (
        <ChangePreview threadRef={threadRef} id={change.id} />
      ) : null}
    </li>
  );
}

/**
 * The changes that wait for the person, each with what it is, why it waits, what it would
 * change, and what they can do. Throwing the AI's version away cannot be undone, so it is
 * asked about first.
 */
export function HeldChangesList({
  held,
  threadRef,
  canSettle,
  onSettle,
}: {
  readonly held: ReadonlyArray<HeldChange>;
  readonly threadRef: ScopedThreadRef;
  /** False where this connection may only read the chat. */
  readonly canSettle: boolean;
  /** Settles changes one way. Resolves once the server has answered. */
  readonly onSettle: (changes: ReadonlyArray<HeldChange>, action: HeldAction) => Promise<unknown>;
}) {
  const gt = useGT();
  const [busy, setBusy] = useState(false);
  const [discarding, setDiscarding] = useState<HeldChange | null>(null);
  const settle = (changes: ReadonlyArray<HeldChange>, action: HeldAction) => {
    setBusy(true);
    void onSettle(changes, action).finally(() => setBusy(false));
  };
  const discardingName =
    discarding?.path == null ? null : fileNameInText(fileBasename(discarding.path));
  return (
    <>
      <ul className="max-h-[min(22rem,45vh)] divide-y divide-border/60 overflow-y-auto text-start">
        {held.map((change) => (
          <HeldRow
            key={change.id}
            change={change}
            threadRef={threadRef}
            busy={busy}
            canSettle={canSettle}
            onSettle={(action) =>
              action === "discard" ? setDiscarding(change) : settle([change], action)
            }
          />
        ))}
      </ul>
      <AlertDialog
        open={discarding !== null}
        onOpenChange={(next) => (next ? undefined : setDiscarding(null))}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {discardingName === null
                ? gt("Discard your AI's change?")
                : gt("Discard your AI's version of {name}?", { name: discardingName })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {gt(
                "Your own file stays as it is. Your AI's version is thrown away and cannot be brought back.",
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              {gt("Keep it waiting")}
            </AlertDialogClose>
            <Button
              variant="destructive"
              data-held-confirm-discard
              onClick={() => {
                if (discarding !== null) settle([discarding], "discard");
                setDiscarding(null);
              }}
            >
              {gt("Discard it")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}

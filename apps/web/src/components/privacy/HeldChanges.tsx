import {
  type HeldAction,
  type HeldChange,
  HELD_KIND_LABELS,
  heldActionLabel,
  heldReasonSentence,
  type HeldPreviewLine,
} from "@t3tools/client-runtime/state/chat-copy";
import { fileBasename } from "@t3tools/shared/path";
import { useGT, useMessages } from "gt-react";
import { ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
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

/** What a waiting change does to the file's text, with the person's real values. */
function ChangePreview({ lines }: { readonly lines: ReadonlyArray<HeldPreviewLine> }) {
  return (
    // The file's own text decides each line's direction: a contract in Arabic reads right to left.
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

function HeldRow({
  change,
  busy,
  canSettle,
  onSettle,
}: {
  readonly change: HeldChange;
  readonly busy: boolean;
  readonly canSettle: boolean;
  readonly onSettle: (action: HeldAction) => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const [shown, setShown] = useState(false);
  const name = change.path === null ? null : fileBasename(change.path);
  return (
    <li className="flex flex-col gap-1.5 py-2" data-held-change={change.reason}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <Badge variant="outline" size="sm">
          {resolve(HELD_KIND_LABELS[change.kind])}
        </Badge>
        {name === null ? null : (
          <span className="file-name min-w-0 font-medium text-sm wrap-anywhere">
            <FileName name={name} />
          </span>
        )}
      </div>
      <p className="text-muted-foreground text-sm">{heldReasonSentence(change, resolve)}</p>
      {change.preview === null ? null : (
        <div className="flex flex-col gap-1.5">
          <div className="-ms-2">
            <Button
              size="xs"
              variant="ghost"
              aria-expanded={shown}
              onClick={() => setShown(!shown)}
            >
              {shown ? <ChevronDownIcon /> : <ChevronRightIcon className="rtl:rotate-180" />}
              {shown ? gt("Hide the change") : gt("Show the change")}
            </Button>
          </div>
          {shown ? <ChangePreview lines={change.preview} /> : null}
        </div>
      )}
      {canSettle ? (
        <div className="flex flex-wrap gap-2">
          {change.actions.map((action) => (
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
          ))}
        </div>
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
  canSettle,
  onSettle,
}: {
  readonly held: ReadonlyArray<HeldChange>;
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

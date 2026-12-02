import { T, useGT } from "gt-react";
import { useState } from "react";

import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import { Button } from "~/components/ui/button";
import type { DeidentifyClient } from "~/privacy/deidentifyClient";

/** Why words were not put on a list, as the two lists' answers say it. */
type Refusal =
  | "tooShort"
  | "fixedFormat"
  | "sealed"
  | "unavailable"
  | "missing"
  | "forbidden"
  | undefined;

/**
 * Asks before words are sent as written from now on, and where: in the files and messages of
 * one folder, or everywhere on this computer. It is the one choice here that sends more, so it
 * is never a single click.
 */
export function NeverHideDialog({
  client,
  words,
  projectId,
  onClose,
  onChanged,
}: {
  readonly client: DeidentifyClient;
  /** The words asked about. Null while nothing is asked. */
  readonly words: string | null;
  /** The folder the open file belongs to, where it has one. */
  readonly projectId: string | null;
  readonly onClose: () => void;
  /** Told once a list holds the words. */
  readonly onChanged: () => void;
}) {
  const gt = useGT();
  const [asked, setAsked] = useState<{ readonly words: string; readonly refusal: Refusal } | null>(
    null,
  );
  const [busy, setBusy] = useState(false);
  const refusal = asked !== null && asked.words === words ? asked.refusal : undefined;

  const add = async (scope: "folder" | "computer") => {
    if (words === null) return;
    setBusy(true);
    const answer =
      scope === "folder" && projectId !== null
        ? await client.rules({ projectId, change: { type: "neverHide", phrase: words } })
        : await client.everywhere("neverHide", words);
    setBusy(false);
    if (answer.ok) {
      onChanged();
      onClose();
      return;
    }
    setAsked({ words, refusal: ("reason" in answer ? answer.reason : undefined) ?? "unavailable" });
  };

  const said =
    refusal === undefined
      ? null
      : refusal === "fixedFormat"
        ? gt(
            "A detail like this is always hidden: an ID or account number, a phone number or an email address.",
          )
        : refusal === "tooShort"
          ? gt("These words are too short to be sent as written wherever they stand.")
          : refusal === "sealed"
            ? gt("This is a value of a sealed file, which is never sent as written.")
            : refusal === "forbidden"
              ? gt(
                  "This device may not change what is hidden on the whole computer. Choose this folder, or do it on the computer that runs DoeDesk.",
                )
              : gt("The list could not be changed. Try again in a moment.");

  return (
    <AlertDialog
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      open={words !== null}
    >
      <AlertDialogPopup data-testid="deidentify-never-hide">
        <AlertDialogHeader>
          <AlertDialogTitle>
            <T>Never hide these words?</T>
          </AlertDialogTitle>
          <AlertDialogDescription>
            <span className="mb-2 block font-medium text-foreground" dir="auto">
              {words}
            </span>
            {gt(
              "They will be sent to your AI as written, in files and in messages, from now on. Do this only for words that identify no one, such as a city, a ministry or a term your documents define.",
            )}
          </AlertDialogDescription>
          {said === null ? null : (
            <p className="text-destructive text-sm" role="alert">
              {said}
            </p>
          )}
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" />}>
            <T>Cancel</T>
          </AlertDialogClose>
          {projectId === null ? null : (
            <Button disabled={busy} onClick={() => void add("folder")}>
              <T>In this folder</T>
            </Button>
          )}
          <Button
            disabled={busy}
            onClick={() => void add("computer")}
            variant={projectId === null ? "default" : "outline"}
          >
            <T>Everywhere on this computer</T>
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}

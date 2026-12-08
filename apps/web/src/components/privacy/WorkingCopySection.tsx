import { chatFilesOf, LEFT_OUT_REASONS } from "@t3tools/client-runtime/state/chat-copy";
import type { PrivacyTurnRecord, ScopedThreadRef } from "@t3tools/contracts";
import { fileBasename } from "@t3tools/shared/path";
import { useGT, useMessages, plural, part } from "gt-react";
import { ShieldCheckIcon } from "lucide-react";

import { useChatCopyStatus } from "~/privacy/chatCopy";
import { FileName } from "../FileName";
import { Button } from "../ui/button";

type CopyTurn = NonNullable<Extract<PrivacyTurnRecord, { state: "masked" }>["copy"]>;

/**
 * What a turn that ran in a de-identified copy came to: what the AI could reach and what became
 * of its work. The changes that still wait are settled above the message box, not here.
 */
export function WorkingCopySection({
  copy,
  threadRef,
  onReviewFiles,
}: {
  readonly copy: CopyTurn;
  readonly threadRef: ScopedThreadRef;
  /** Opens the chat's list of files, where each is reviewed. Unset where there is no list. */
  readonly onReviewFiles?: (() => void) | undefined;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const status = useChatCopyStatus(threadRef);
  const leftOut = status === null ? [] : chatFilesOf(status).leftOut;
  const waiting = status?.held.length ?? 0;
  return (
    <section className="space-y-2" data-working-copy>
      <h3 className="font-medium text-sm">{gt`Your AI worked on a de-identified copy`}</h3>
      <p className="text-muted-foreground text-sm">
        {gt`It could read only the files you added to this chat, with personal details already replaced. Its commands could reach the public internet but no program on your computer, programs installed in your home folder could not run for it, and your own MCP servers were off. Nothing was changed on the way to the AI company.`}
      </p>
      <ul className="list-disc space-y-0.5 ps-5 text-muted-foreground text-sm">
        <li>
          {gt`${plural({ count: copy.files }, { one: part`${{ count: copy.files }} file in the copy`, other: part`${{ count: copy.files }} files in the copy` })}`}
        </li>
        <li>
          {gt`${plural({ count: copy.carried }, { one: part`${{ count: copy.carried }} change carried to your folder, with your real values`, other: part`${{ count: copy.carried }} changes carried to your folder, with your real values` })}`}
        </li>
        {copy.held > 0 ? (
          <li>
            {gt`${plural({ count: copy.held }, { one: part`${{ count: copy.held }} change held back`, other: part`${{ count: copy.held }} changes held back` })}`}
          </li>
        ) : null}
      </ul>
      {waiting > 0 ? (
        <p className="text-sm" data-working-copy-waiting>
          {gt`${plural({ count: waiting }, { one: part`${{ count: waiting }} change is waiting for you above the message box.`, other: part`${{ count: waiting }} changes are waiting for you above the message box.` })}`}
        </p>
      ) : null}
      {leftOut.length > 0 ? (
        <div className="space-y-1">
          <p className="text-sm">{gt`Not given to your AI`}</p>
          <ul className="space-y-0.5 text-muted-foreground text-sm">
            {leftOut.map((file) => (
              <li key={file.path}>
                <span className="file-name">
                  <FileName name={fileBasename(file.path)} />
                </span>
                {": "}
                {resolve(LEFT_OUT_REASONS[file.reason])}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {status !== null && onReviewFiles !== undefined ? (
        <Button size="sm" variant="outline" onClick={onReviewFiles} data-working-copy-review>
          <ShieldCheckIcon />
          {gt`Review chat files`}
        </Button>
      ) : null}
    </section>
  );
}

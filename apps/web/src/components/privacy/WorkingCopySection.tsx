import type {
  EnvironmentId,
  PrivacyTurnRecord,
  ThreadId,
  WorkingCopyHeldReason,
  WorkingCopyWithheldReason,
} from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { msg, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { fileNameInText } from "~/lib/fileNameText";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";

type CopyTurn = NonNullable<Extract<PrivacyTurnRecord, { state: "masked" }>["copy"]>;

/** Why a change was not carried to the person's folder, in a sentence. */
const HELD_REASONS: Readonly<Record<WorkingCopyHeldReason, string>> = {
  changedUnderneath: msg(
    "You changed this file after your AI got its copy. Both versions are kept: yours is in your folder.",
  ),
  document: msg(
    "Your AI edited a Word, Excel, PowerPoint, PDF or picture file. An edit inside such a file cannot be carried to your folder yet, so your file is unchanged.",
  ),
  newDocument: msg(
    "Your AI made a file that is not text and holds stand-ins that could not be turned back, so it was not put in your folder.",
  ),
  name: msg(
    "The file's name holds a stand-in or a removed value that cannot be turned back, so it was not put in your folder.",
  ),
  notFollowed: msg(
    "Your AI's copy of this file could not be lined up with your file, so its edit was not carried over.",
  ),
  movedRedaction: msg(
    "The edit writes a removed value in a new place. A removed value is kept nowhere, so it cannot be put there.",
  ),
  linkOut: msg(
    "Your AI made a link that leads outside its working folder. It was not carried over.",
  ),
  manyDeleted: msg(
    "Your AI removed most of the files it was given. They were not deleted from your folder.",
  ),
  attached: msg(
    "Your AI edited its copy of a file you attached. The attachment is not a file in your folder, so nothing was changed.",
  ),
};

/** Why a file the person added is not in the copy, in a few words. */
const WITHHELD_REASONS: Readonly<Record<WorkingCopyWithheldReason, string>> = {
  unsupported: msg("this kind of file cannot be de-identified"),
  tooLarge: msg("too large to de-identify"),
  unchecked: msg("a part of it could not be checked"),
  unavailable: msg("the check for personal details was not available"),
  unreadable: msg("it could not be opened"),
  linkOutside: msg("it is a link to a place outside the folder"),
  neverMirrored: msg("version history and dependency folders are not copied"),
  beyondLimits: msg("the folder is larger than what is copied"),
};

/**
 * What a turn that ran in a de-identified copy came to: what the AI could reach, what became of
 * its work, and the changes the person still has to settle.
 */
export function WorkingCopySection({
  copy,
  threadId,
  environmentId,
  local,
}: {
  readonly copy: CopyTurn;
  readonly threadId: ThreadId;
  readonly environmentId: EnvironmentId;
  /** The copy is on this computer: its files are named, and held changes can be settled. */
  readonly local: boolean;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const update = useAtomCommand(serverEnvironment.updatePrivacyWorkingCopy);
  const allowed = useAtomValue(
    serverEnvironment.updatePrivacyWorkingCopy.permissionAtom(environmentId),
  );
  const query = useAtomValue(
    serverEnvironment.privacyWorkingCopy({ environmentId, input: { threadId } }),
  );
  const [settled, setSettled] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState<string | null>(null);
  const status = query._tag === "Success" ? query.value : null;
  const held = (status?.held ?? []).filter((change) => !settled.has(change.id));
  const settle = (id: string, resolution: "apply" | "discard") => {
    setBusy(id);
    void update({
      environmentId,
      input: { threadId, action: "resolve", ids: [id], resolution },
    }).then((result) => {
      setBusy(null);
      if (result._tag === "Success") setSettled((before) => new Set([...before, id]));
    });
  };
  return (
    <section className="space-y-2" data-working-copy>
      <h3 className="font-medium text-sm">{gt("Your AI worked on a de-identified copy")}</h3>
      <p className="text-muted-foreground text-sm">
        {gt(
          "It could read only the files you added to this chat, with personal details already replaced. Its commands had no internet access, programs installed in your home folder could not run for it, and your own MCP servers were off. Nothing was changed on the way to the AI company.",
        )}
      </p>
      <ul className="list-disc space-y-0.5 ps-5 text-muted-foreground text-sm">
        <li>
          {gt("{count, plural, one {{count} file in the copy} other {{count} files in the copy}}", {
            count: copy.files,
          })}
        </li>
        <li>
          {gt(
            "{count, plural, one {{count} change carried to your folder, with your real values} other {{count} changes carried to your folder, with your real values}}",
            { count: copy.carried },
          )}
        </li>
        {copy.held > 0 ? (
          <li>
            {gt(
              "{count, plural, one {{count} change held back} other {{count} changes held back}}",
              { count: copy.held },
            )}
          </li>
        ) : null}
      </ul>
      {local && status !== null && status.withheld.length > 0 ? (
        <div className="space-y-1">
          <p className="text-sm">{gt("Not given to your AI")}</p>
          <ul className="space-y-0.5 text-muted-foreground text-sm">
            {status.withheld.map((file) => (
              <li key={file.path}>
                <bdi>{fileNameInText(file.path)}</bdi>
                {": "}
                {resolve(WITHHELD_REASONS[file.reason])}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {local && held.length > 0 ? (
        <div className="space-y-2">
          <p className="text-sm">{gt("Changes waiting for you")}</p>
          <ul className="space-y-2">
            {held.map((change) => (
              <li key={change.id} className="space-y-1 text-sm" data-held-change={change.reason}>
                {change.path === null ? null : <bdi>{fileNameInText(change.path)}</bdi>}
                <p className="text-muted-foreground">{resolve(HELD_REASONS[change.reason])}</p>
                {allowed ? (
                  <div className="flex gap-2">
                    {change.appliable ? (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy !== null}
                        onClick={() => settle(change.id, "apply")}
                      >
                        {gt("Use the AI's version")}
                      </Button>
                    ) : null}
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy !== null}
                      onClick={() => settle(change.id, "discard")}
                    >
                      {gt("Discard the AI's version")}
                    </Button>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}

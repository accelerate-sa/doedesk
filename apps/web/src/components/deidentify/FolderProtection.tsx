import {
  AGE_CHOICES,
  DATE_CHOICES,
  PROTECTION_DETAILS,
  PROTECTION_FIELDS,
  PROTECTION_NAMES,
  protectionTerms,
} from "@t3tools/client-runtime/state/chat-copy";
import {
  type DeidentifyProtection,
  EXTRA_PROTECTION,
  GENERAL_PROTECTION,
  protectionPreset,
} from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { useId, useState } from "react";

import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Radio, RadioGroup } from "~/components/ui/radio-group";
import { Switch } from "~/components/ui/switch";
import { Textarea } from "~/components/ui/textarea";

type Preset = keyof typeof PROTECTION_NAMES;
const PRESETS: ReadonlyArray<Preset> = ["general", "extra", "custom"];

export function ProtectionEditor({
  current,
  close,
  save,
}: {
  current: DeidentifyProtection;
  close: () => void;
  save: (choice: DeidentifyProtection) => Promise<boolean>;
}) {
  const m = useMessages();
  const gt = useGT();
  const [preset, setPreset] = useState<Preset>(() => protectionPreset(current));
  const [custom, setCustom] = useState(current);
  const [words, setWords] = useState(() => current.terms.join("\n"));
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const terms = protectionTerms(words);
  const choice =
    preset === "custom" ? custom : preset === "extra" ? EXTRA_PROTECTION : GENERAL_PROTECTION;
  const datesLabel = useId();
  const agesLabel = useId();
  const submit = async () => {
    if (terms === null || pending) return;
    setPending(true);
    setFailed(false);
    const ok = await save({ ...choice, terms });
    if (ok) close();
    else {
      setFailed(true);
      setPending(false);
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) close();
      }}
    >
      <DialogPopup data-folder-protection-editor showCloseButton={!pending}>
        <DialogHeader>
          <DialogTitle>
            <T>Folder protection</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              Applies to files, messages and tool results in masked and redacted chats. It cannot
              take back information already shared.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <fieldset className="flex flex-col gap-4 text-sm" disabled={pending}>
            <RadioGroup
              aria-label={gt`Folder protection`}
              value={preset}
              onValueChange={(value) => {
                if (value === "general" || value === "extra" || value === "custom")
                  setPreset(value);
              }}
            >
              {PRESETS.map((value) => (
                <label className="flex items-start gap-2 py-1" key={value}>
                  <Radio value={value} />
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="font-medium">{m(PROTECTION_NAMES[value])}</span>
                    <span className="text-xs text-muted-foreground">
                      {m(PROTECTION_DETAILS[value])}
                    </span>
                  </span>
                </label>
              ))}
            </RadioGroup>
            {preset === "custom" ? (
              <div className="space-y-3 rounded-xl border p-3 text-xs">
                <p id={datesLabel} className="font-medium">
                  <T>Event dates</T>
                </p>
                <RadioGroup
                  aria-labelledby={datesLabel}
                  value={choice.dates}
                  onValueChange={(value) => {
                    if (value === "keep" || value === "hide" || value === "relative")
                      setCustom({ ...custom, dates: value });
                  }}
                >
                  {DATE_CHOICES.map(({ value, label }) => (
                    <label key={value} className="flex items-center gap-2">
                      <Radio value={value} />
                      {m(label)}
                    </label>
                  ))}
                </RadioGroup>
                {choice.dates === "relative" ? (
                  <p className="text-muted-foreground">
                    <T>
                      In masked chats, clear Gregorian dates such as 2026-02-01 and 2026-02-04 can
                      show a three-day gap. Birth dates, Hijri dates and ambiguous dates get no day
                      count.
                    </T>
                  </p>
                ) : null}
                <p id={agesLabel} className="font-medium">
                  <T>Ages</T>
                </p>
                <RadioGroup
                  aria-labelledby={agesLabel}
                  value={choice.ages}
                  onValueChange={(value) => {
                    if (value === "keep" || value === "hide" || value === "bands")
                      setCustom({ ...custom, ages: value });
                  }}
                >
                  {AGE_CHOICES.map(({ value, label }) => (
                    <label key={value} className="flex items-center gap-2">
                      <Radio value={value} />
                      {m(label)}
                    </label>
                  ))}
                </RadioGroup>
                {choice.ages === "bands" ? (
                  <p className="text-muted-foreground">
                    <T>In masked chats, 37 becomes 30–39. Ages under 20 are hidden in full.</T>
                  </p>
                ) : null}
                {PROTECTION_FIELDS.map(({ key, label }) => (
                  <label className="flex items-center justify-between gap-3" key={key}>
                    <span>{m(label)}</span>
                    <Switch
                      disabled={key === "salaries" && choice.amounts}
                      checked={choice[key] || (key === "salaries" && choice.amounts)}
                      onCheckedChange={(checked) => setCustom({ ...custom, [key]: checked })}
                      size="sm"
                    />
                  </label>
                ))}
                {choice.amounts ? (
                  <p className="text-muted-foreground">
                    <T>Your AI cannot calculate with hidden amounts.</T>
                  </p>
                ) : null}
              </div>
            ) : null}
            <label className="flex flex-col gap-1.5">
              <span className="font-medium">
                <T>Always hide in this folder</T>
              </span>
              <span className="text-xs text-muted-foreground">
                <T>
                  One word or phrase per line, such as a deal name. These apply with every preset.
                </T>
              </span>
              <Textarea
                size="sm"
                rows={2}
                dir="auto"
                value={words}
                aria-invalid={terms === null}
                onChange={(event) => setWords(event.currentTarget.value)}
                spellCheck={false}
                autoComplete="off"
              />
            </label>
            {terms === null ? (
              <p role="alert" className="text-xs text-destructive">
                <T>Use up to 100 phrases of 3 to 200 characters each.</T>
              </p>
            ) : null}
            <p className="text-xs text-muted-foreground">
              <T>
                Detection can miss details. Review the copy before sharing, or seal the file if the
                contents themselves must stay private.
              </T>
            </p>
            {failed ? (
              <p role="alert" className="text-xs text-destructive">
                <T>
                  The computer did not confirm this change. Check your connection and DoeDesk
                  version, then try again.
                </T>
              </p>
            ) : null}
          </fieldset>
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" disabled={pending} onClick={close}>
            <T>Cancel</T>
          </Button>
          <Button disabled={pending || terms === null} onClick={() => void submit()}>
            <T>Save protection</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function FolderProtection({
  current = GENERAL_PROTECTION,
  disabled,
  save,
}: {
  current?: DeidentifyProtection | undefined;
  disabled: boolean;
  save: (choice: DeidentifyProtection) => Promise<boolean>;
}) {
  const [editing, setEditing] = useState(false);
  const m = useMessages();
  return (
    <div
      className="flex shrink-0 items-center justify-between gap-3 border-t px-4 py-2 text-xs"
      data-folder-protection={protectionPreset(current)}
    >
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="font-medium">
          <T>Folder protection</T>
        </span>
        <span className="text-muted-foreground">
          {m(PROTECTION_NAMES[protectionPreset(current)])}
          {current.terms.length ? <T> · Private terms included</T> : null}
        </span>
      </div>
      <Button size="sm" variant="outline" disabled={disabled} onClick={() => setEditing(true)}>
        <T>Change protection</T>
      </Button>
      {editing ? (
        <ProtectionEditor current={current} close={() => setEditing(false)} save={save} />
      ) : null}
    </div>
  );
}

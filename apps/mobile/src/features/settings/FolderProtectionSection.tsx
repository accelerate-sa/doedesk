import { useAtomValue } from "@effect/atom-react";
import {
  AGE_CHOICES,
  DATE_CHOICES,
  PROTECTION_DETAILS,
  PROTECTION_FIELDS,
  PROTECTION_NAMES,
  protectionTerms,
  sameProtection,
} from "@t3tools/client-runtime/state/chat-copy";
import {
  type EnvironmentId,
  type ProjectId,
  EXTRA_PROTECTION,
  GENERAL_PROTECTION,
  protectionPreset,
} from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListSection } from "../../components/ui/ListSection";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";

type Preset = keyof typeof PROTECTION_NAMES;
const PRESETS: ReadonlyArray<Preset> = ["general", "extra", "custom"];

export function FolderProtectionSection({
  environmentId,
  projectId,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
}) {
  const gt = useGT();
  const m = useMessages();
  const allowed = useAtomValue(serverEnvironment.deidentifyPolicy.permissionAtom(environmentId));
  const ask = useAtomCommand(serverEnvironment.deidentifyPolicy, { reportFailure: false });
  const [saved, setSaved] = useState<Preset | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [preset, setPreset] = useState<Preset | null>(null);
  const [words, setWords] = useState("");
  const [custom, setCustom] = useState(GENERAL_PROTECTION);
  const terms = protectionTerms(words);
  const choice =
    preset === "custom" ? custom : preset === "extra" ? EXTRA_PROTECTION : GENERAL_PROTECTION;
  const close = () => {
    setPreset(null);
    setWords("");
    setCustom(GENERAL_PROTECTION);
    setError(false);
  };
  const edit = async () => {
    setBusy(true);
    setError(false);
    const result = await ask({ environmentId, input: { projectId } });
    setBusy(false);
    if (result._tag !== "Success") {
      setError(true);
      return;
    }
    const value = result.value.protection ?? GENERAL_PROTECTION;
    setWords(value.terms.join("\n"));
    setCustom(value);
    setPreset(protectionPreset(value));
  };
  const save = async () => {
    if (busy || !terms || !allowed) return;
    const protection = { ...choice, terms };
    setBusy(true);
    setError(false);
    const result = await ask({ environmentId, input: { projectId, policy: { protection } } });
    setBusy(false);
    if (result._tag !== "Success" || !sameProtection(result.value.protection, protection)) {
      setError(true);
      return;
    }
    setSaved(protectionPreset(protection));
    close();
  };
  if (!allowed) return null;
  const problem = error
    ? gt`The computer did not confirm this change. Check your connection and DoeDesk version, then try again.`
    : null;
  if (preset === null) {
    return (
      <ListSection
        title={gt`Folder protection`}
        footer={
          problem ??
          gt`Applies to files, messages and tool results in masked and redacted chats. It cannot take back information already shared.`
        }
      >
        <ListActionRow
          label={gt`Change protection`}
          loading={busy}
          description={saved ? m(PROTECTION_NAMES[saved]) : undefined}
          onPress={() => void edit()}
        />
      </ListSection>
    );
  }
  return (
    <>
      <ListSection
        title={gt`Folder protection`}
        footer={gt`Applies to files, messages and tool results in masked and redacted chats. It cannot take back information already shared.`}
      >
        {PRESETS.map((value) => (
          <ListChoiceRow
            key={value}
            label={m(PROTECTION_NAMES[value])}
            description={m(PROTECTION_DETAILS[value])}
            selected={value === preset}
            onPress={() => setPreset(value)}
            disabled={busy}
          />
        ))}
      </ListSection>
      {preset === "custom" ? (
        <>
          <ListSection
            title={gt`Event dates`}
            footer={
              choice.dates === "relative"
                ? gt`In masked chats, clear Gregorian dates such as 2026-02-01 and 2026-02-04 can show a three-day gap. Birth dates, Hijri dates and ambiguous dates get no day count.`
                : undefined
            }
          >
            {DATE_CHOICES.map(({ value, label }) => (
              <ListChoiceRow
                key={value}
                label={m(label)}
                selected={value === choice.dates}
                disabled={busy}
                onPress={() => setCustom({ ...custom, dates: value })}
              />
            ))}
          </ListSection>
          <ListSection
            title={gt`Ages`}
            footer={
              choice.ages === "bands"
                ? gt`In masked chats, 37 becomes 30–39. Ages under 20 are hidden in full.`
                : undefined
            }
          >
            {AGE_CHOICES.map(({ value, label }) => (
              <ListChoiceRow
                key={value}
                label={m(label)}
                selected={value === choice.ages}
                disabled={busy}
                onPress={() => setCustom({ ...custom, ages: value })}
              />
            ))}
          </ListSection>
          <ListSection
            title={gt`Also hide`}
            footer={choice.amounts ? gt`Your AI cannot calculate with hidden amounts.` : undefined}
          >
            {PROTECTION_FIELDS.map(({ key, label }) => (
              <SettingsSwitchRow
                key={key}
                label={m(label)}
                value={choice[key] || (key === "salaries" && choice.amounts)}
                disabled={busy || (key === "salaries" && choice.amounts)}
                onValueChange={(value) => setCustom({ ...custom, [key]: value })}
              />
            ))}
          </ListSection>
        </>
      ) : null}
      <ListSection
        title={gt`Always hide in this folder`}
        footer={
          terms === null
            ? gt`Use up to 100 phrases of 3 to 200 characters each.`
            : gt`One word or phrase per line, such as a deal name. These apply with every preset.`
        }
      >
        <View className="p-3">
          <TextInput
            multiline
            accessibilityLabel={gt`Always hide in this folder`}
            value={words}
            onChangeText={setWords}
            editable={!busy}
            autoCapitalize="none"
            autoCorrect={false}
            spellCheck={false}
            autoComplete="off"
          />
        </View>
      </ListSection>
      <View className="gap-2">
        <Text className="text-sm text-foreground-muted">{gt`Detection can miss details. Review the copy before sharing, or seal the file if the contents themselves must stay private.`}</Text>
        {problem ? (
          <Text accessibilityRole="alert" className="text-sm text-foreground">
            {problem}
          </Text>
        ) : null}
        <Button
          fullWidth
          tone="primary"
          label={gt`Save protection`}
          loading={busy}
          disabled={terms === null}
          onPress={() => void save()}
        />
        <Button fullWidth tone="text" label={gt`Cancel`} disabled={busy} onPress={close} />
      </View>
    </>
  );
}

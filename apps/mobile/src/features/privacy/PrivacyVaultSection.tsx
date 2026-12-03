import type { EnvironmentId, PrivacyStatus, PrivacyVaultEntry } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { ListSection } from "../../components/ui/ListSection";
import { usePrivacyActions, usePrivacyVault } from "../../state/privacy";
import { neverHideRefusalSentence, standInKindLabel, vaultLists } from "./privacy.logic";

/** As many hidden values as a phone lists. The rest are managed on the computer. */
const MAX_LISTED_VALUES = 60;

function ValueRow(props: {
  readonly entry: PrivacyVaultEntry;
  readonly actionLabel: string | null;
  readonly busy: boolean;
  readonly onAction: () => void;
}) {
  const m = useMessages();
  return (
    <View className="flex-row items-center gap-3 border-t border-border-subtle px-4 py-3">
      <View className="min-w-0 flex-1">
        {/* The value itself, read from the computer and shown on the person's devices only. */}
        <Text selectable className="text-sm text-foreground">
          {props.entry.value}
        </Text>
        <Text className="text-xs text-foreground-muted">
          {`${m(standInKindLabel(props.entry.kind))} · \u2066${props.entry.token}\u2069`}
        </Text>
      </View>
      {props.actionLabel === null ? null : (
        <Button
          size="compact"
          tone="text"
          disabled={props.busy}
          label={props.actionLabel}
          onPress={props.onAction}
        />
      )}
    </View>
  );
}

/**
 * The computer's lists of what is always hidden and what is never hidden, and the values it
 * hides. The real values are read only when the person asks to see them. Taking a value off
 * hiding sends it to the AI company from the next message on, so it is asked about first.
 */
export function PrivacyVaultSection(props: {
  readonly environmentId: EnvironmentId;
  readonly status: PrivacyStatus;
  readonly allowed: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const [shown, setShown] = useState(false);
  const { vault, loading, failed } = usePrivacyVault(props.environmentId, shown);
  const actions = usePrivacyActions(props.environmentId);
  const [words, setWords] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const lists = vault === null ? null : vaultLists(vault);

  const change = async (payload: Parameters<typeof actions.changeVault>[0]) => {
    setBusy(true);
    setProblem(null);
    const result = await actions.changeVault(payload);
    setBusy(false);
    if (result === null) {
      setProblem(neverHideRefusalSentence(props.allowed ? "unavailable" : "forbidden", m));
      return false;
    }
    if (!result.ok) {
      setProblem(neverHideRefusalSentence(result.reason ?? "unavailable", m));
      return false;
    }
    return true;
  };

  const stopHiding = (value: string, payload: Parameters<typeof actions.changeVault>[0]) =>
    Dialog.confirm({
      title: gt("Never hide “{value}”?", { value }),
      message: gt(
        "From the next message on, these words reach your AI company as written, in every chat on this computer.",
      ),
      confirmText: gt("Never hide"),
      destructive: true,
      onConfirm: () => void change(payload),
    });

  const addNeverHide = () => {
    const value = words.trim();
    if (value.length === 0) return;
    Dialog.confirm({
      title: gt("Never hide “{value}”?", { value }),
      message: gt(
        "From the next message on, these words reach your AI company as written, in every chat on this computer.",
      ),
      confirmText: gt("Never hide"),
      destructive: true,
      onConfirm: () =>
        void change({ action: "stopMaskingValue", value }).then((changed) => {
          if (changed) setWords("");
        }),
    });
  };

  return (
    <>
      <ListSection
        title={gt("Hidden values")}
        footer={gt(
          "The real values stay on the computer. They are read and shown here only while this list is open.",
        )}
      >
        <View className="gap-3 px-4 py-3">
          <Text className="text-sm text-foreground">
            {gt(
              "{count, plural, one {This computer hides {count} value.} other {This computer hides {count} values.}}",
              { count: props.status.vaultSize },
            )}
          </Text>
          {props.allowed ? (
            <Button
              size="compact"
              label={shown ? gt("Hide real values") : gt("Show real values")}
              onPress={() => {
                setProblem(null);
                setShown(!shown);
              }}
            />
          ) : (
            <Text className="text-xs text-foreground-muted">
              {gt("This device may not read this computer's real values.")}
            </Text>
          )}
          {shown && loading ? (
            <Text className="text-xs text-foreground-muted">{gt("Loading…")}</Text>
          ) : null}
          {shown && failed ? (
            <Text className="text-xs text-danger-foreground">
              {gt("The values could not be read from the computer.")}
            </Text>
          ) : null}
        </View>
        {lists === null
          ? null
          : lists.hidden
              .slice(0, MAX_LISTED_VALUES)
              .map((entry) => (
                <ValueRow
                  key={entry.token}
                  entry={entry}
                  busy={busy}
                  actionLabel={entry.removable === false ? null : gt("Never hide")}
                  onAction={() =>
                    stopHiding(entry.value, { action: "stopMasking", token: entry.token })
                  }
                />
              ))}
        {lists !== null && lists.hidden.length > MAX_LISTED_VALUES ? (
          <Text className="border-t border-border-subtle px-4 py-3 text-xs text-foreground-muted">
            {gt(
              "{count, plural, one {And {count} more value. Manage it in DoeDesk on the computer.} other {And {count} more values. Manage them in DoeDesk on the computer.}}",
              { count: lists.hidden.length - MAX_LISTED_VALUES },
            )}
          </Text>
        ) : null}
      </ListSection>
      {lists === null ? null : (
        <>
          <ListSection
            title={gt("Always hidden")}
            footer={gt(
              "Words you asked to be hidden wherever they stand. Add one while reviewing a file before it is sent.",
            )}
          >
            {lists.alwaysHidden.length === 0 ? (
              <Text className="px-4 py-3 text-sm text-foreground-muted">
                {gt("Nothing is on this list.")}
              </Text>
            ) : (
              lists.alwaysHidden.map((entry) => (
                <ValueRow
                  key={entry.token}
                  entry={entry}
                  busy={busy}
                  actionLabel={gt("Stop always hiding")}
                  onAction={() => void change({ action: "unpin", token: entry.token })}
                />
              ))
            )}
          </ListSection>
          <ListSection
            title={gt("Never hidden")}
            footer={gt("Words sent as written in every chat on this computer.")}
          >
            {lists.neverHidden.length === 0 ? (
              <Text className="px-4 py-3 text-sm text-foreground-muted">
                {gt("Nothing is on this list.")}
              </Text>
            ) : (
              lists.neverHidden.map((entry) => (
                <ValueRow
                  key={entry.token}
                  entry={entry}
                  busy={busy}
                  actionLabel={gt("Hide again")}
                  onAction={() => void change({ action: "maskAgain", token: entry.token })}
                />
              ))
            )}
            <View className="gap-2 border-t border-border-subtle px-4 py-3">
              <TextInput
                accessibilityLabel={gt("Words to never hide")}
                placeholder={gt("A word or a few words")}
                autoCapitalize="none"
                autoCorrect={false}
                maxLength={200}
                value={words}
                onChangeText={(value) => {
                  setWords(value);
                  setProblem(null);
                }}
              />
              <Button
                size="compact"
                disabled={busy || words.trim().length === 0}
                label={gt("Never hide these words")}
                onPress={addNeverHide}
              />
            </View>
          </ListSection>
        </>
      )}
      {problem === null ? null : (
        <Text accessibilityLiveRegion="polite" className="px-2 text-sm text-danger-foreground">
          {problem}
        </Text>
      )}
    </>
  );
}

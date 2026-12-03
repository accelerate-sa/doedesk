import { SEAL_SWITCH_TEXT } from "@t3tools/client-runtime/state/thread-privacy";
import { AuthSettingsWriteScope, type EnvironmentId, type ProjectId } from "@t3tools/contracts";
import { File } from "expo-file-system";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { usePrivacyActions } from "../../state/privacy";
import { useEnvironmentScope } from "../../state/session";
import { MAX_SEALED_FROM_PHONE_BYTES, sealedReaderSentence } from "./privacy.logic";
import { NOT_ALLOWED, UNREACHABLE } from "./privacyMessages";
import { LOCK_SYMBOL } from "./privacySymbols";
import type { ChatMode } from "./useChatMode";

interface Picked {
  readonly uri: string;
  readonly name: string;
  readonly size: number | null;
}

const pickOne = async (): Promise<Picked | null> => {
  const { getDocumentAsync } = await import("expo-document-picker");
  const result = await getDocumentAsync({ multiple: false, copyToCacheDirectory: true });
  const asset = result.canceled ? undefined : result.assets[0];
  return asset === undefined
    ? null
    : { uri: asset.uri, name: asset.name, size: asset.size ?? null };
};

/** Reads the picked file and removes the copy the picker left in the app's cache. */
const readAndDiscard = async (uri: string): Promise<string | null> => {
  const copy = new File(uri);
  try {
    return await copy.base64();
  } catch {
    return null;
  } finally {
    if (copy.exists) copy.delete();
  }
};

/**
 * Seals a file that is on the phone for a chat's folder: the file is sent to the computer the
 * chat runs on, which keeps it sealed. Its AI can then ask about the file and never opens it.
 * A chat that is Unmasked is switched to Masked first, since only then can its AI not reach it.
 */
export function SealFromPhone(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly chat: ChatMode;
}) {
  const gt = useGT();
  const m = useMessages();
  const { chat } = props;
  const allowed = useEnvironmentScope(props.environmentId, AuthSettingsWriteScope);
  const actions = usePrivacyActions(props.environmentId);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ readonly text: string; readonly failed: boolean } | null>(
    null,
  );

  const seal = async (file: Picked) => {
    setBusy(true);
    setNote(null);
    const data = await readAndDiscard(file.uri);
    if (data === null) {
      setBusy(false);
      setNote({ text: gt("The file could not be read from this phone."), failed: true });
      return;
    }
    if (chat.mode === "unmasked" && !(await chat.switchTo("masked"))) {
      setBusy(false);
      return;
    }
    const result = await actions.sealed({
      action: "add",
      projectId: props.projectId,
      name: file.name,
      data,
    });
    setBusy(false);
    if (result === null) {
      setNote({ text: m(UNREACHABLE), failed: true });
      return;
    }
    if (!result.ok || result.handle === null) {
      setNote({ text: result.message ?? m(UNREACHABLE), failed: true });
      return;
    }
    const sealed = gt("{name} is sealed. Your AI can ask about it as {handle}.", {
      name: file.name,
      handle: `\u2066${result.handle}\u2069`,
    });
    const readable = result.copy?.readable ?? [];
    setNote({
      text:
        readable.length === 0
          ? sealed
          : `${sealed} ${gt(
              "{count, plural, one {{count} file in the folder with the same content stays readable: {names}.} other {{count} files in the folder with the same content stay readable: {names}.}}",
              { count: readable.length, names: readable.slice(0, 3).join(", ") },
            )}`,
      failed: false,
    });
  };

  const choose = async () => {
    setNote(null);
    const file = await pickOne();
    if (file === null) return;
    if (file.size !== null && file.size > MAX_SEALED_FROM_PHONE_BYTES) {
      void readAndDiscard(file.uri);
      setNote({
        text: gt(
          "This file is too large to seal from a phone. Seal it in DoeDesk on the computer.",
        ),
        failed: true,
      });
      return;
    }
    Dialog.confirm({
      title: gt("Seal {name}?", { name: file.name }),
      message: [
        gt(
          "The file is sent to the computer this chat runs on and kept sealed there. Your AI can ask about it, but never opens it, and its contents never reach your AI company.",
        ),
        sealedReaderSentence(chat.status, m),
        ...(chat.mode === "unmasked" ? [m(SEAL_SWITCH_TEXT)] : []),
      ].join("\n\n"),
      confirmText: gt("Seal", { $context: "verb, seals a file so the AI cannot open it" }),
      onConfirm: () => void seal(file),
      // A file the person decides not to seal leaves no copy behind in the app.
      onCancel: () => void readAndDiscard(file.uri),
    });
  };

  return (
    <View className="gap-2">
      <Text className="font-t3-bold text-base text-foreground">{gt("Sealed files")}</Text>
      <Text className="text-sm leading-normal text-foreground-muted">
        {gt(
          "Seal a file your AI must never open, such as a signed contract. Your AI can ask about it, and its answers are counted.",
        )}
      </Text>
      {allowed ? (
        <Button
          size="compact"
          icon={LOCK_SYMBOL}
          loading={busy}
          label={gt("Seal a file from this phone")}
          onPress={() => void choose()}
        />
      ) : (
        <Text className="text-xs text-foreground-muted">{m(NOT_ALLOWED)}</Text>
      )}
      {note === null ? null : (
        <Text
          accessibilityLiveRegion="polite"
          className={note.failed ? "text-sm text-danger-foreground" : "text-sm text-foreground"}
        >
          {note.text}
        </Text>
      )}
    </View>
  );
}

import { useNavigation } from "@react-navigation/native";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { AuthSettingsWriteScope, type EnvironmentId, type ThreadId } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { useThreadShell } from "../../state/entities";
import { usePrivacyActions } from "../../state/privacy";
import { useEnvironmentScope } from "../../state/session";
import { appendComposerDraftText, getComposerDraftSnapshot } from "../../state/use-composer-drafts";
import { sealedOutputMimeType } from "./privacy.logic";
import { shareTextFile } from "./shareTextFile";

/** Writes the request to revise a finished file in a chat's message box: its name, no value. */
export const reviseSealedOutput = (
  environmentId: EnvironmentId,
  threadId: ThreadId,
  line: string,
): void => {
  const draftKey = scopedThreadKey(environmentId, threadId);
  const existing = getComposerDraftSnapshot(draftKey).text;
  appendComposerDraftText(draftKey, existing.trim().length === 0 ? line : `\n${line}`);
};

/**
 * A file an agent finished with sealed values put in, in the reply where the person can open,
 * share and revise it. Its text is read from the computer that holds it when asked for: it is
 * in no message and no attachment, so no agent can read it back.
 */
export function SealedOutputCard(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly name: string;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const { environmentId, threadId, name } = props;
  const projectId = useThreadShell(scopeThreadRef(environmentId, threadId))?.projectId ?? null;
  // A finished file holds real values: the computer gives it only to a device it trusts with them.
  const allowed = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const actions = usePrivacyActions(environmentId);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const fetchable = allowed && projectId !== null;

  const share = async () => {
    if (projectId === null) return;
    setBusy(true);
    setProblem(null);
    const result = await actions.sealed({ action: "output", projectId, name });
    if (result === null || typeof result.output !== "string") {
      setBusy(false);
      setProblem(
        result === null
          ? gt("This finished file could not be read from the computer.")
          : gt("This finished file is no longer stored."),
      );
      return;
    }
    const shared = await shareTextFile(name, result.output, sealedOutputMimeType(name));
    setBusy(false);
    if (!shared) setProblem(gt("The file could not be shared from this device."));
  };

  return (
    <View className="mb-2 gap-2 rounded-2xl border border-border bg-card p-3.5">
      <View className="flex-row items-center gap-3">
        <SymbolView name="doc.text" size={18} tintColorClassName="accent-icon-muted" />
        <View className="min-w-0 flex-1">
          <Text className="text-2xs text-foreground-muted">{gt("Finished file")}</Text>
          <Text selectable numberOfLines={2} className="font-t3-medium text-sm text-foreground">
            {name}
          </Text>
        </View>
      </View>
      <Text className="text-xs text-foreground-muted">
        {fetchable
          ? gt("This file holds the real values. Your AI cannot read it.")
          : gt(
              "This file holds the real values. Your AI cannot read it. Open it in DoeDesk on the computer.",
            )}
      </Text>
      {fetchable ? (
        <View className="flex-row flex-wrap gap-2">
          <Button
            size="compact"
            tone="primary"
            label={gt("Open", { $context: "verb, opens a file" })}
            onPress={() =>
              navigation.navigate("SealedOutputViewer", {
                environmentId,
                projectId,
                name,
                threadId,
              })
            }
          />
          <Button
            size="compact"
            label={gt("Revise", { $context: "button, asks the AI to change a finished file" })}
            onPress={() =>
              reviseSealedOutput(environmentId, threadId, gt("Revise {name}: ", { name }))
            }
          />
          <Button
            size="compact"
            icon="square.and.arrow.up"
            loading={busy}
            label={gt("Share", { $context: "verb, hands a file to the share sheet" })}
            onPress={() => void share()}
          />
        </View>
      ) : null}
      {problem === null ? null : (
        <Text accessibilityLiveRegion="polite" className="text-xs text-danger-foreground">
          {problem}
        </Text>
      )}
    </View>
  );
}

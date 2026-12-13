import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  AuthSettingsWriteScope,
  type EnvironmentId,
  type PrivacySealedDocument,
  type PrivacySealedRequest,
  type ProjectId,
} from "@t3tools/contracts";
import { fileBasename } from "@t3tools/shared/path";
import { useGT, useMessages, plural, part } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRow } from "../../components/ui/ListRow";
import { ListSection } from "../../components/ui/ListSection";
import { Notice } from "../../components/ui/Notice";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { useProject } from "../../state/entities";
import { usePrivacyActions, useSealedAnswers, useSealedListing } from "../../state/privacy";
import { useEnvironmentScope } from "../../state/session";
import { describeClearAnswer } from "../privacy/privacy.logic";
import { NOT_ALLOWED, UNREACHABLE } from "../privacy/privacyMessages";
import { LOCK_SYMBOL } from "../privacy/privacySymbols";
import { FolderProtectionSection } from "./FolderProtectionSection";
import { SettingsScreen } from "./components/SettingsScreen";

type SealedTarget = { readonly environmentId: EnvironmentId; readonly projectId: ProjectId };

function SealedDocumentRow(props: {
  readonly document: PrivacySealedDocument;
  readonly busy: boolean;
  readonly allowed: boolean;
  readonly onUnseal: () => void;
}) {
  const gt = useGT();
  const { document } = props;
  return (
    <View className="flex-row items-center gap-3 border-t border-border-subtle px-4 py-3">
      <View className="min-w-0 flex-1 gap-0.5">
        <Text selectable className="text-sm text-foreground">
          {document.name}
        </Text>
        <Text className="text-xs text-foreground-muted">
          {document.label === undefined
            ? `\u2066${document.handle}\u2069`
            : gt`Your AI company is told: ${{ label: `\u2066${document.label}\u2069` }}`}
        </Text>
        {document.unread === undefined ? null : (
          <Text className="text-xs text-foreground-muted">
            {`${gt`Sealed, but cannot be asked about yet.`} ${document.unread.message}`}
          </Text>
        )}
      </View>
      {props.allowed ? (
        <Button
          size="compact"
          tone="text"
          disabled={props.busy}
          label={gt`Unseal`}
          onPress={props.onUnseal}
        />
      ) : null}
    </View>
  );
}

/**
 * What is sealed in one folder of a computer: its sealed files and folders, the finished files
 * that hold sealed values, and the record of every answer that reached the AI as it is.
 */
export function SettingsPrivacySealedRouteScreen({ route }: StaticScreenProps<SealedTarget>) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const { environmentId, projectId } = route.params;
  const project = useProject(scopeProjectRef(environmentId, projectId));
  const allowed = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const listing = useSealedListing(allowed ? environmentId : null, projectId);
  const actions = usePrivacyActions(environmentId);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [showAnswers, setShowAnswers] = useState(false);
  const answers = useSealedAnswers(environmentId, projectId, showAnswers && allowed);

  const change = async (payload: PrivacySealedRequest) => {
    setBusy(true);
    setProblem(null);
    const result = await actions.sealed(payload);
    setBusy(false);
    if (result === null) {
      setProblem(m(UNREACHABLE));
      return null;
    }
    if (!result.ok) setProblem(result.message ?? m(UNREACHABLE));
    return result;
  };
  const unseal = (document: PrivacySealedDocument) =>
    Dialog.confirm({
      title: gt`Unseal ${{ name: document.name }}?`,
      message: gt`The file goes back to its folder, where chats on this computer can read it like any other file.`,
      confirmText: gt`Unseal`,
      destructive: true,
      onConfirm: () => void change({ action: "remove", projectId, handle: document.handle }),
    });
  const unsealFolder = (path: string) =>
    Dialog.confirm({
      title: gt`Unseal the folder ${{ name: fileBasename(path) }}?`,
      message: gt`Its files go back as they were, and files that arrive in it are no longer sealed.`,
      confirmText: gt`Unseal folder`,
      destructive: true,
      onConfirm: () => void change({ action: "unsealFolder", projectId, path }),
    });
  const resetLimits = () =>
    Dialog.confirm({
      title: gt`Reset the limits?`,
      message: gt`Each sealed file's count of answers given in clear starts again. The record of them stays.`,
      confirmText: gt`Reset`,
      onConfirm: () => void change({ action: "resetLimits", projectId }),
    });

  return (
    <SettingsScreen title={project?.title ?? gt`Sealed files`}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        <FolderProtectionSection
          key={JSON.stringify([environmentId, projectId])}
          environmentId={environmentId}
          projectId={projectId}
        />
        {!allowed ? (
          <Notice icon={LOCK_SYMBOL} message={m(NOT_ALLOWED)} />
        ) : listing === null ? (
          <Text className="pt-6 text-center text-sm text-foreground-muted">{gt`Loading…`}</Text>
        ) : (
          <>
            {(listing.folders ?? []).length > 0 ? (
              <ListSection
                title={gt`Sealed folders`}
                footer={gt`Every file in a sealed folder is sealed, now and as it arrives.`}
              >
                {(listing.folders ?? []).map((folder) => (
                  <ListActionRow
                    key={folder.path}
                    icon="folder"
                    label={fileBasename(folder.path)}
                    description={
                      folder.left.length === 0
                        ? gt`Unseal folder`
                        : gt`${plural({ count: folder.left.length }, { one: part`${{ count: folder.left.length }} file could not be sealed`, other: part`${{ count: folder.left.length }} files could not be sealed` })}`
                    }
                    disabled={busy}
                    onPress={() => unsealFolder(folder.path)}
                  />
                ))}
              </ListSection>
            ) : null}
            <ListSection
              title={gt`Sealed files`}
              footer={gt`Your AI can ask about a sealed file, but cannot open it.`}
            >
              {listing.documents.length === 0 ? (
                <Text className="px-4 py-3 text-sm text-foreground-muted">
                  {gt`No file is sealed in this folder.`}
                </Text>
              ) : (
                listing.documents.map((document) => (
                  <SealedDocumentRow
                    key={document.handle}
                    document={document}
                    busy={busy}
                    allowed={allowed}
                    onUnseal={() => unseal(document)}
                  />
                ))
              )}
            </ListSection>
            {listing.outputs.length > 0 ? (
              <ListSection
                title={gt`Finished files`}
                footer={gt`These files hold the real values. Your AI cannot read them.`}
              >
                {listing.outputs.map((output) => (
                  <ListRow
                    key={output.name}
                    icon="doc.text"
                    label={output.name}
                    onPress={() =>
                      navigation.navigate("SealedOutputViewer", {
                        environmentId,
                        projectId,
                        name: output.name,
                      })
                    }
                  />
                ))}
              </ListSection>
            ) : null}
            <ListSection
              title={gt`Answers sent as they are`}
              footer={gt`A yes or no, a choice from a list and "Not stated" are sent as they are. Numbers, dates and reference numbers are de-identified.`}
            >
              <View className="gap-3 px-4 py-3">
                <Text className="text-sm text-foreground">
                  {gt`${{ given: listing.clear.mostOnOneDocument }} of ${{ limit: listing.clear.perDocument }} answers given in clear about the most-asked file.`}
                </Text>
                <View className="flex-row flex-wrap gap-2">
                  <Button
                    size="compact"
                    label={showAnswers ? gt`Hide the answers` : gt`Show the answers`}
                    onPress={() => setShowAnswers(!showAnswers)}
                  />
                  <Button
                    size="compact"
                    tone="text"
                    disabled={busy}
                    label={gt`Reset the limits`}
                    onPress={resetLimits}
                  />
                </View>
              </View>
              {!showAnswers ? null : answers === null ? (
                <Text className="border-t border-border-subtle px-4 py-3 text-xs text-foreground-muted">
                  {gt`Loading…`}
                </Text>
              ) : answers.length === 0 ? (
                <Text className="border-t border-border-subtle px-4 py-3 text-sm text-foreground-muted">
                  {gt`None. Every answer was de-identified or not stated.`}
                </Text>
              ) : (
                answers.map((answer) => (
                  <View
                    // One call asks each question of a file once, so these name one answer.
                    key={`${answer.at}|${answer.handle}|${answer.asked}|${answer.kind}|${answer.value}`}
                    className="gap-0.5 border-t border-border-subtle px-4 py-3"
                  >
                    <Text className="text-xs text-foreground-muted">
                      {answer.document === ""
                        ? `\u2066${answer.handle}\u2069`
                        : `${answer.document} · \u2066${answer.handle}\u2069`}
                    </Text>
                    <Text selectable className="text-sm text-foreground">
                      {answer.asked}
                    </Text>
                    <Text selectable className="font-t3-medium text-sm text-foreground">
                      {describeClearAnswer(answer, m)}
                    </Text>
                  </View>
                ))
              )}
            </ListSection>
          </>
        )}
        {problem === null ? null : (
          <Text accessibilityLiveRegion="polite" className="px-2 text-sm text-danger-foreground">
            {problem}
          </Text>
        )}
      </ScrollView>
    </SettingsScreen>
  );
}

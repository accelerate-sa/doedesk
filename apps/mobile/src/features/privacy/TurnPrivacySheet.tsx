import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { replacedValueCount } from "@t3tools/client-runtime/state/thread-privacy";
import {
  AuthSettingsWriteScope,
  type EnvironmentId,
  type PrivacyTurnRecord,
  type PrivacyTurnValues,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react-native";
import { useState, type ReactNode } from "react";
import { ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { useThreadShell } from "../../state/entities";
import { usePrivacyActions, useSealedTurn, useThreadRunPrivacy } from "../../state/privacy";
import { useEnvironmentScope } from "../../state/session";
import { describeClearAnswer, standInKindLabel, valuesByKind } from "./privacy.logic";

type TurnTarget = {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly runId: RunId;
};

type MaskedRecord = Extract<PrivacyTurnRecord, { state: "masked" }>;
type TurnSealedFiles = NonNullable<PrivacyTurnRecord["sealedFiles"]>;
type TurnValues = NonNullable<PrivacyTurnValues["values"]>;
type ValuesState =
  | { readonly kind: "hidden" }
  | { readonly kind: "loading" }
  | { readonly kind: "failed" }
  | { readonly kind: "shown"; readonly values: TurnValues | null };

function Section(props: { readonly title: string; readonly children: ReactNode }) {
  return (
    <View className="gap-2">
      <Text className="font-t3-bold text-base text-foreground">{props.title}</Text>
      {props.children}
    </View>
  );
}

function Note(props: { readonly children: string }) {
  return <Text className="text-sm leading-normal text-foreground-muted">{props.children}</Text>;
}

/** What was de-identified, by kind, with what was sent beside each value once the person asks. */
function ReplacedSection(props: {
  readonly environmentId: EnvironmentId;
  readonly record: MaskedRecord;
  readonly runId: RunId;
  readonly allowed: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const { record } = props;
  const actions = usePrivacyActions(props.environmentId);
  const [values, setValues] = useState<ValuesState>({ kind: "hidden" });
  const count = replacedValueCount(record);
  const show = async () => {
    setValues({ kind: "loading" });
    const result = await actions.turnValues({ runId: props.runId });
    setValues(result === null ? { kind: "failed" } : { kind: "shown", values: result.values });
  };
  const listed = values.kind === "shown" ? values.values : null;
  return (
    <Section title={gt("De-identified values")}>
      {count === 0 ? (
        <Note>{gt("Nothing to de-identify in this turn.")}</Note>
      ) : (
        <>
          {record.removed === true ? (
            <Note>
              {gt("This chat was redacted: each value was removed, not replaced by a stand-in.")}
            </Note>
          ) : null}
          {listed === null ? (
            <View className="flex-row flex-wrap gap-x-4 gap-y-1">
              {record.replaced.map((entry) => (
                <Text key={entry.kind} className="text-sm text-foreground">
                  {`${m(standInKindLabel(entry.kind))} \u2066${entry.count}\u2069`}
                </Text>
              ))}
            </View>
          ) : (
            valuesByKind(record.replaced, listed).map((group) => (
              <View key={group.kind}>
                <Text className="text-xs text-foreground-muted">
                  {`${m(standInKindLabel(group.kind))} \u2066${group.values.length}\u2069`}
                </Text>
                {group.values.map((entry) => (
                  <View
                    key={entry.token}
                    className="flex-row items-baseline gap-3 border-b border-border py-2"
                  >
                    <Text selectable className="min-w-0 flex-1 text-sm text-foreground">
                      {entry.value ?? gt("No longer on the computer")}
                      {entry.sealed ? ` · ${gt("Sealed file")}` : ""}
                    </Text>
                    <Text selectable className="font-mono text-xs text-foreground-muted">
                      {entry.token}
                    </Text>
                  </View>
                ))}
              </View>
            ))
          )}
          {!props.allowed ? (
            <Note>{gt("The real values stay on the computer this chat runs on.")}</Note>
          ) : values.kind === "shown" && values.values === null ? (
            <Note>{gt("This turn's values are no longer kept on the computer.")}</Note>
          ) : values.kind === "failed" ? (
            <Note>{gt("The values could not be read from the computer.")}</Note>
          ) : (
            <View className="gap-2">
              <Button
                size="compact"
                loading={values.kind === "loading"}
                label={listed === null ? gt("Show real values") : gt("Hide real values")}
                onPress={listed === null ? () => void show() : () => setValues({ kind: "hidden" })}
              />
              <Note>
                {gt(
                  "The real values are read from the computer this chat runs on and shown only here.",
                )}
              </Note>
            </View>
          )}
        </>
      )}
    </Section>
  );
}

/** What a turn that ran in a de-identified copy did there, as counted. */
function CopySection(props: { readonly copy: NonNullable<MaskedRecord["copy"]> }) {
  const gt = useGT();
  const { copy } = props;
  return (
    <Section title={gt("Your AI worked on a de-identified copy")}>
      <Note>
        {gt(
          "It could read only the files you added to this chat, with personal details already replaced. Nothing was changed on the way to the AI company.",
        )}
      </Note>
      <Text className="text-sm text-foreground">
        {gt("{count, plural, one {{count} file in the copy} other {{count} files in the copy}}", {
          count: copy.files,
        })}
      </Text>
      <Text className="text-sm text-foreground">
        {gt(
          "{count, plural, one {{count} change carried to your folder, with your real values} other {{count} changes carried to your folder, with your real values}}",
          { count: copy.carried },
        )}
      </Text>
      {copy.held > 0 ? (
        <Text className="text-sm text-foreground">
          {gt("{count, plural, one {{count} change held back} other {{count} changes held back}}", {
            count: copy.held,
          })}
        </Text>
      ) : null}
    </Section>
  );
}

/** For a turn that did not run in a copy: what was held back, as counted. */
function NotSentSection(props: { readonly record: MaskedRecord }) {
  const gt = useGT();
  const { record } = props;
  if (record.withheld === 0 && record.refused === 0) return null;
  return (
    <Section title={gt("Not sent", { $context: "heading: what DoeDesk held back in a turn" })}>
      {record.withheld > 0 ? (
        <Text className="text-sm text-foreground">
          {gt(
            "{count, plural, one {{count} image or file withheld} other {{count} images or files withheld}}",
            { count: record.withheld },
          )}
        </Text>
      ) : null}
      {record.refused > 0 ? (
        <Text className="text-sm text-foreground">
          {gt("{count, plural, one {{count} request not sent} other {{count} requests not sent}}", {
            count: record.refused,
          })}
        </Text>
      ) : null}
    </Section>
  );
}

/**
 * Which sealed files the turn's agent asked about, and every answer that reached the AI as it
 * is. The names and the answers are read from the computer that holds the files; where this
 * device may not read them, the handles and the counts on the turn are what is shown.
 */
function SealedFilesSection(props: {
  readonly environmentId: EnvironmentId;
  readonly sealedFiles: TurnSealedFiles;
  readonly runId: RunId;
  readonly projectId: string | null;
  readonly allowed: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const { sealedFiles } = props;
  const readable = props.allowed && props.projectId !== null;
  const state = useSealedTurn(readable ? props.environmentId : null, props.projectId, props.runId);
  const turn = readable && state.kind === "shown" ? state.turn : null;
  const asked: ReadonlyArray<{
    readonly handle: string;
    readonly name: string;
    readonly label?: string | undefined;
  }> = turn?.asked ?? sealedFiles.asked.map((handle) => ({ handle, name: "" }));
  const unlisted = sealedFiles.askedCount - asked.length;
  return (
    <Section title={gt("Sealed files asked")}>
      {asked.map((document) => (
        <View key={document.handle} className="gap-0.5 border-b border-border py-2">
          <Text selectable className="text-sm text-foreground">
            {document.name === ""
              ? document.handle
              : `${document.name} · \u2066${document.handle}\u2069`}
          </Text>
          {document.label === undefined ? null : (
            <Text className="text-xs text-foreground-muted">
              {gt("Your AI company was told: {label}", { label: `\u2066${document.label}\u2069` })}
            </Text>
          )}
        </View>
      ))}
      {unlisted > 0 ? (
        <Note>
          {gt("{count, plural, one {And {count} more file.} other {And {count} more files.}}", {
            count: unlisted,
          })}
        </Note>
      ) : null}
      <Text className="pt-1 text-xs text-foreground-muted">
        {`${gt("Answers sent as they are")} \u2066${sealedFiles.clear}\u2069`}
      </Text>
      {sealedFiles.clear === 0 ? (
        <Note>{gt("None. Every answer was de-identified or not stated.")}</Note>
      ) : turn !== null ? (
        turn.answers.map((answer) => (
          <View
            // One call asks each question of a file once, so these name one answer.
            key={`${answer.at}|${answer.handle}|${answer.asked}|${answer.kind}|${answer.value}`}
            className="gap-0.5"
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
      ) : null}
      {!readable ? (
        <Note>{gt("File names and answers stay on the computer this chat runs on.")}</Note>
      ) : state.kind === "failed" ? (
        <Note>{gt("The answers could not be read from the computer.")}</Note>
      ) : state.kind === "shown" && state.turn === null ? (
        <Note>{gt("No longer kept. Every answer is listed in Settings, under Privacy.")}</Note>
      ) : (
        <Note>
          {gt(
            'A yes or no, a choice from a list and "Not stated" are sent as they are. Numbers, dates and reference numbers are de-identified.',
          )}
        </Note>
      )}
    </Section>
  );
}

/** What was done for the privacy of one turn, opened from the badge under its answer. */
export function TurnPrivacySheet({ route }: StaticScreenProps<TurnTarget>) {
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const gt = useGT();
  const { environmentId, threadId, runId } = route.params;
  const threadRef = scopeThreadRef(environmentId, threadId);
  const record = useThreadRunPrivacy(threadRef).find((turn) => turn.runId === runId)?.privacy;
  const projectId = useThreadShell(threadRef)?.projectId ?? null;
  // The real values and the sealed answers are given only to a device trusted with settings.
  const allowed = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const sealedFiles = record?.sealedFiles;
  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <SheetHeader title={gt("Privacy in this turn")} onClose={() => navigation.goBack()} />
      <ScreenContent>
        <ScrollView
          nestedScrollEnabled
          className="flex-1"
          contentInsetAdjustmentBehavior="automatic"
          contentContainerClassName="gap-5 px-5"
          contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 16) + 8 }}
        >
          {record === undefined ? (
            <Note>{gt("Nothing is recorded for this turn.")}</Note>
          ) : record.state === "masked" ? (
            <>
              <ReplacedSection
                environmentId={environmentId}
                record={record}
                runId={runId}
                allowed={allowed}
              />
              {record.copy === undefined ? (
                <NotSentSection record={record} />
              ) : (
                <CopySection copy={record.copy} />
              )}
            </>
          ) : (
            <Section title={gt("Sent as written")}>
              <Note>
                {record.reason === "chat"
                  ? gt("This chat was unmasked, so your messages and files were sent as they are.")
                  : gt(
                      "De-identification was off, so your messages and files were sent as they are.",
                    )}
              </Note>
            </Section>
          )}
          {sealedFiles !== undefined && sealedFiles.askedCount > 0 ? (
            <SealedFilesSection
              environmentId={environmentId}
              sealedFiles={sealedFiles}
              runId={runId}
              projectId={projectId}
              allowed={allowed}
            />
          ) : null}
        </ScrollView>
      </ScreenContent>
    </View>
  );
}

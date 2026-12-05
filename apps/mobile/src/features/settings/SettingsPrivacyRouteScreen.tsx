import { useNavigation } from "@react-navigation/native";
import { holdsSealed } from "@t3tools/client-runtime/state/thread-privacy";
import {
  AuthSettingsWriteScope,
  type EnvironmentId,
  type PrivacyLocale,
  type PrivacyStatus,
  resolveEnvironmentMachineKind,
} from "@t3tools/contracts";
import { useGT, useLocale, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { EnvironmentMachineSymbol } from "../../components/EnvironmentMachineSymbol";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { EmptyState } from "../../components/ui/EmptyState";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListRow } from "../../components/ui/ListRow";
import { ListSection } from "../../components/ui/ListSection";
import { Notice } from "../../components/ui/Notice";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { useProjects } from "../../state/entities";
import {
  usePrivacyActions,
  usePrivacyStatus,
  useUsageDataStatus,
  type PrivacyActions,
} from "../../state/privacy";
import { useEnvironmentScope } from "../../state/session";
import { ConsentLanguageSwitch } from "../privacy/ConsentText";
import {
  CONSENT_WORDS,
  consentLocaleOf,
  USAGE_DATA_SETTINGS_WORDING_ID,
} from "../privacy/consentWords";
import { PrivacyAccountSection, PrivacyDocumentsSection } from "../privacy/PrivacyAccountSection";
import { sealedReaderSentence, termsAcceptanceDue } from "../privacy/privacy.logic";
import {
  CLOUD_MESSAGES,
  NOT_ALLOWED,
  NOT_WORKED,
  serviceProblemSentence,
  UNREACHABLE,
} from "../privacy/privacyMessages";
import { PrivacySignIn } from "../privacy/PrivacySignIn";
import { PrivacyVaultSection } from "../privacy/PrivacyVaultSection";
import { useTermsBlockedSheet } from "../privacy/TermsAcceptanceSheet";
import { LOCK_SYMBOL } from "../privacy/privacySymbols";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";
import { useSettingsEnvironmentFilter } from "./settings-environment-filter";

/**
 * Settings, Privacy. Privacy is a computer's: its account, its vault and its sealed files stay
 * there. The phone shows one connected computer's settings at a time and asks that computer to
 * change them.
 */
export function SettingsPrivacyRouteScreen() {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const { availableTargets, selectedTargets } = useSettingsEnvironmentFilter();
  const [chosenId, setChosenId] = useState<EnvironmentId | null>(null);
  const computer =
    availableTargets.find((target) => target.environmentId === chosenId) ??
    selectedTargets[0] ??
    availableTargets[0] ??
    null;

  return (
    <SettingsScreen title={gt("Privacy")}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        {availableTargets.length > 1 ? (
          <ListSection
            title={gt("Computer")}
            footer={gt("Each computer has its own privacy settings, account and sealed files.")}
          >
            {availableTargets.map((target, index) => (
              <ListChoiceRow
                key={target.environmentId}
                label={target.label}
                leading={
                  <EnvironmentMachineSymbol
                    kind={resolveEnvironmentMachineKind(target.serverConfig)}
                    size={20}
                    tintColorClassName="accent-icon"
                  />
                }
                selected={target.environmentId === computer?.environmentId}
                separated={index > 0}
                onPress={() => setChosenId(target.environmentId)}
              />
            ))}
          </ListSection>
        ) : null}
        {computer === null ? (
          <EmptyState
            variant="plain"
            title={gt("No computer is connected")}
            detail={gt("Connect to a computer to see and change its privacy settings.")}
          />
        ) : (
          <ComputerPrivacy
            // Another computer starts from its own answers, not from this one's open forms.
            key={computer.environmentId}
            environmentId={computer.environmentId}
          />
        )}
      </ScrollView>
    </SettingsScreen>
  );
}

function ComputerPrivacy(props: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const { environmentId } = props;
  const { status, loading, error, refresh } = usePrivacyStatus(environmentId);
  const actions = usePrivacyActions(environmentId);
  const allowed = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  useTermsBlockedSheet(environmentId, status);

  if (status === null) {
    return loading ? (
      <Text className="pt-6 text-center text-sm text-foreground-muted">{gt("Loading…")}</Text>
    ) : (
      <EmptyState
        variant="plain"
        title={gt("Privacy settings could not be read")}
        detail={error ?? m(UNREACHABLE)}
        actionLabel={gt("Try again")}
        onAction={refresh}
      />
    );
  }
  return (
    <>
      {allowed ? null : <Notice icon={LOCK_SYMBOL} message={m(NOT_ALLOWED)} />}
      {termsAcceptanceDue(status) ? (
        <ListSection>
          <ListRow
            icon="exclamationmark.shield"
            label={gt("Accept the updated Terms of Use")}
            description={
              status.acceptance?.blocked === true
                ? m(CLOUD_MESSAGES.terms_update_required!)
                : undefined
            }
            onPress={() => navigation.navigate("PrivacyTerms", { environmentId })}
          />
        </ListSection>
      ) : null}
      <MaskingSection
        environmentId={environmentId}
        status={status}
        actions={actions}
        allowed={allowed}
      />
      <WhatLeavesSection status={status} />
      {status.mode === "cloud" || status.mode === "selfHosted" ? (
        <>
          <ImagesSection status={status} actions={actions} allowed={allowed} />
          <PrivacyVaultSection environmentId={environmentId} status={status} allowed={allowed} />
        </>
      ) : null}
      <SealedFoldersSection environmentId={environmentId} status={status} />
      <UsageDataSection environmentId={environmentId} actions={actions} allowed={allowed} />
      <PrivacyAccountSection environmentId={environmentId} status={status} allowed={allowed} />
      <PrivacyDocumentsSection status={status} />
    </>
  );
}

/** Whether de-identification is on, the account or service that does it, and how to set it up. */
function MaskingSection(props: {
  readonly environmentId: EnvironmentId;
  readonly status: PrivacyStatus;
  readonly actions: PrivacyActions;
  readonly allowed: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const { status, actions, allowed } = props;
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [ownService, setOwnService] = useState(false);
  const [endpoint, setEndpoint] = useState("");
  const [token, setToken] = useState("");
  const on = status.mode === "cloud" || status.mode === "selfHosted";

  const configure = async (payload: Parameters<PrivacyActions["configure"]>[0]) => {
    setBusy(true);
    setProblem(null);
    const result = await actions.configure(payload);
    setBusy(false);
    if (result === null) {
      setProblem(m(UNREACHABLE));
      return;
    }
    if (!result.ok) {
      setProblem(
        result.problem === undefined
          ? (result.message ?? m(NOT_WORKED))
          : serviceProblemSentence(result.problem, m),
      );
    }
  };
  const turnOff = () =>
    Dialog.confirm({
      title: gt("Turn off de-identification?"),
      message: gt(
        "Every chat on this computer is then sent as written: names and other personal details in your messages and files reach your AI company.",
      ),
      confirmText: gt("Turn off"),
      destructive: true,
      onConfirm: () => void configure({ mode: "off" }),
    });
  const leave = () =>
    Dialog.confirm({
      title: status.mode === "cloud" ? gt("Sign out of DoeDesk Cloud?") : gt("Disconnect?"),
      message: gt(
        "Nothing is sent to your AI company from this computer until de-identification is set up again.",
      ),
      confirmText: status.mode === "cloud" ? gt("Sign out") : gt("Disconnect"),
      destructive: true,
      onConfirm: () => void configure({ mode: "unconfigured" }),
    });

  return (
    <>
      <ListSection
        title={gt("De-identification")}
        footer={
          status.mode === "unconfigured"
            ? gt(
                "De-identification is not set up on this computer, so nothing is sent to your AI company yet.",
              )
            : status.mode === "off"
              ? gt("Your messages and files reach the AI as written.")
              : status.mode === "cloud"
                ? gt("Personal details are found by DoeDesk Cloud in Saudi Arabia.")
                : gt("Personal details are found by your own detection service.")
        }
      >
        {status.mode === "unconfigured" ? (
          <View className="px-4 py-3">
            <Text className="text-sm text-foreground">{gt("De-identification is not set up")}</Text>
          </View>
        ) : (
          <SettingsSwitchRow
            icon={LOCK_SYMBOL}
            label={gt("Hide personal details")}
            subtitle={on ? gt("De-identification is on") : gt("De-identification is off")}
            disabled={!allowed || busy}
            value={on}
            onValueChange={(next) => {
              if (next) void configure({ mode: "unconfigured" });
              else turnOff();
            }}
          />
        )}
        {status.mode === "cloud" ? (
          <ListActionRow
            icon="person.crop.circle"
            label={status.accountLabel ?? gt("DoeDesk Cloud account")}
            description={gt("Sign out")}
            disabled={!allowed || busy}
            onPress={leave}
          />
        ) : null}
        {status.mode === "selfHosted" ? (
          <ListActionRow
            icon="globe"
            label={status.endpoint ?? gt("Your own detection service")}
            description={gt("Disconnect")}
            disabled={!allowed || busy}
            onPress={leave}
          />
        ) : null}
      </ListSection>
      {status.problem === null ? null : <Notice tone="danger" message={status.problem} />}
      {status.mode === "unconfigured" && allowed ? (
        <ListSection
          title={ownService ? gt("Your own detection service") : gt("Sign in to DoeDesk Cloud")}
        >
          <View className="gap-3 px-4 py-4">
            {ownService ? (
              <>
                <TextInput
                  accessibilityLabel={gt("Service address")}
                  placeholder="https://detect.example.com"
                  keyboardType="url"
                  autoCapitalize="none"
                  autoCorrect={false}
                  value={endpoint}
                  onChangeText={setEndpoint}
                />
                <TextInput
                  accessibilityLabel={gt("Access token")}
                  placeholder={gt("Access token (optional)")}
                  autoCapitalize="none"
                  autoCorrect={false}
                  secureTextEntry
                  value={token}
                  onChangeText={setToken}
                />
                <Button
                  fullWidth
                  tone="primary"
                  loading={busy}
                  disabled={endpoint.trim().length === 0}
                  label={gt("Connect")}
                  onPress={() =>
                    void configure({
                      mode: "selfHosted",
                      endpoint: endpoint.trim(),
                      ...(token.trim().length > 0 ? { token: token.trim() } : {}),
                    })
                  }
                />
              </>
            ) : (
              <PrivacySignIn environmentId={props.environmentId} />
            )}
            <Button
              size="compact"
              tone="text"
              disabled={busy}
              label={
                ownService ? gt("Sign in to DoeDesk instead") : gt("Use my own detection service")
              }
              onPress={() => {
                setProblem(null);
                setOwnService(!ownService);
              }}
            />
            <Button
              size="compact"
              tone="text"
              disabled={busy}
              label={gt("Use DoeDesk without de-identification")}
              onPress={turnOff}
            />
          </View>
        </ListSection>
      ) : null}
      {problem === null ? null : (
        <Text accessibilityLiveRegion="polite" className="px-2 text-sm text-danger-foreground">
          {problem}
        </Text>
      )}
    </>
  );
}

function Lines(props: { readonly title: string; readonly lines: ReadonlyArray<string> }) {
  return (
    <View className="gap-1.5 px-4 py-3">
      <Text className="font-t3-medium text-sm text-foreground">{props.title}</Text>
      {props.lines.map((line) => (
        <Text key={line} className="text-xs leading-normal text-foreground-muted">
          {`• ${line}`}
        </Text>
      ))}
    </View>
  );
}

/**
 * Masking and sealing side by side, so that nobody takes one for the other: masking still sends
 * amounts, dates and wording; sealing sends none of a file's contents.
 */
function WhatLeavesSection(props: { readonly status: PrivacyStatus }) {
  const gt = useGT();
  const m = useMessages();
  const { status } = props;
  const masking = status.mode === "cloud" || status.mode === "selfHosted";
  const cloudDetect =
    status.providers !== undefined
      ? status.providers.detect.provider === "doedeskCloud"
      : status.mode === "cloud";
  const cloudOcr =
    status.providers !== undefined
      ? status.providers.ocr.provider === "doedeskCloud"
      : status.mode === "cloud";
  const maskingLines = masking
    ? [
        gt(
          "Names, ID numbers, emails and phone numbers that DoeDesk finds are swapped for stand-ins before they reach your AI company.",
        ),
        gt(
          "Your AI works on a de-identified copy of the files you give a chat, and sees nothing else in the folder. Its work is brought back to your folder with your real values.",
        ),
        gt(
          "Amounts, dates and the wording of your documents still reach your AI company as written, so your AI works as it normally does.",
        ),
        status.providers?.detect.provider === "localOnly"
          ? gt("Names are not masked.")
          : cloudDetect
            ? gt("Names are found by DoeDesk Cloud in Saudi Arabia.")
            : gt("Names are found by your own detection service."),
      ]
    : [
        status.mode === "off"
          ? gt("Masking is off, so everything in your chats reaches your AI company as written.")
          : gt("Masking is not set up yet, so DoeDesk sends nothing to your AI company."),
      ];
  const sealedLines = [
    gt(
      "A sealed file's contents never reach your AI company. Only a short label, stand-ins, and yes-or-no or multiple-choice answers do, and those answers are counted and kept for you to read.",
    ),
    sealedReaderSentence(status, m),
    cloudOcr
      ? gt(
          "PDFs and images are first read by DoeDesk Cloud in Saudi Arabia, without storing them, to get their text.",
        )
      : gt("PDFs and images are first read by your reading service to get their text."),
  ];
  return (
    <ListSection title={gt("What leaves your computer")}>
      <Lines title={gt("A normal folder: masking")} lines={maskingLines} />
      <View className="border-t border-border-subtle">
        <Lines title={gt("Sealed files")} lines={sealedLines} />
      </View>
    </ListSection>
  );
}

/** The computer's folders, each leading to what is sealed in it. */
function SealedFoldersSection(props: {
  readonly environmentId: EnvironmentId;
  readonly status: PrivacyStatus;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const projects = useProjects().filter((project) => project.environmentId === props.environmentId);
  const sealedFiles = props.status.sealedDocuments ?? 0;
  const sealedFolders = props.status.sealedFolders ?? 0;
  return (
    <ListSection
      title={gt("Sealed files")}
      footer={
        holdsSealed(props.status)
          ? gt(
              "{files, plural, one {{files} sealed file} other {{files} sealed files}} and {folders, plural, one {{folders} sealed folder} other {{folders} sealed folders}} on this computer. Choose a folder to see what is sealed in it.",
              { files: sealedFiles, folders: sealedFolders },
            )
          : gt(
              "Nothing is sealed on this computer. Seal a file from a chat's privacy sheet, or in DoeDesk on the computer.",
            )
      }
    >
      {projects.length === 0 ? (
        <Text className="px-4 py-3 text-sm text-foreground-muted">
          {gt("This computer has no folders yet.")}
        </Text>
      ) : (
        projects.map((project) => (
          <ListRow
            key={project.id}
            icon="folder"
            label={project.title}
            onPress={() =>
              navigation.navigate("SettingsPrivacySealed", {
                environmentId: props.environmentId,
                projectId: project.id,
              })
            }
          />
        ))
      )}
    </ListSection>
  );
}

/** What the computer covers in pictures and scanned pages beyond the details it finds. */
function ImagesSection(props: {
  readonly status: PrivacyStatus;
  readonly actions: PrivacyActions;
  readonly allowed: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const choose = async (on: boolean) => {
    setBusy(true);
    setProblem(null);
    const result = await props.actions.setPreference({ kind: "coverUnreadMarks", on });
    setBusy(false);
    if (result === null) setProblem(m(UNREACHABLE));
  };

  return (
    <>
      <ListSection title={gt("Images and documents")}>
        <SettingsSwitchRow
          icon="photo"
          label={gt("Cover unreadable graphics and images")}
          subtitle={gt(
            "Automatically hide photos, drawings, and non-text marks that the reader could not read as text. Off by default so non-confidential images stay clear; personal details in text and QR codes are always hidden.",
          )}
          disabled={!props.allowed || busy}
          value={props.status.coverUnreadMarks === true}
          onValueChange={(on) => void choose(on)}
        />
      </ListSection>
      {problem === null ? null : (
        <Text accessibilityLiveRegion="polite" className="px-2 text-sm text-danger-foreground">
          {problem}
        </Text>
      )}
    </>
  );
}

/** Whether DoeDesk on that computer sends which features are used. Never names or files. */
function UsageDataSection(props: {
  readonly environmentId: EnvironmentId;
  readonly actions: PrivacyActions;
  readonly allowed: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const usage = useUsageDataStatus(props.environmentId);
  const appLocale = consentLocaleOf(useLocale());
  const [chosenLocale, setChosenLocale] = useState<PrivacyLocale | null>(null);
  const locale = chosenLocale ?? appLocale;
  const words = CONSENT_WORDS[locale];
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  if (usage === null) return null;
  const on = usage.state === "on_consented" || usage.state === "on_by_default_notice_shown";

  const choose = async (next: boolean) => {
    setBusy(true);
    setProblem(null);
    const result = await props.actions.setUsageData({
      action: "choose",
      on: next,
      wordingId: USAGE_DATA_SETTINGS_WORDING_ID,
      locale,
    });
    setBusy(false);
    if (result === null) setProblem(m(UNREACHABLE));
  };

  return (
    <>
      <ListSection title={gt("Usage data")}>
        {usage.blockedBy !== null ? (
          <Text className="px-4 py-3 text-sm leading-normal text-foreground-muted">
            {gt(
              "This computer's settings turn usage data off. DoeDesk sends none, whatever is chosen here.",
            )}
          </Text>
        ) : (
          <SettingsSwitchRow
            icon="chart.bar.xaxis"
            label={words.usageSwitch}
            subtitle={words.usageSettings}
            disabled={!props.allowed || busy}
            value={on}
            onValueChange={(next) => void choose(next)}
          />
        )}
        {usage.installId === null ? null : (
          <View className="gap-1 border-t border-border-subtle px-4 py-3">
            <Text className="text-xs text-foreground-muted">{words.installationIdentifier}</Text>
            <Text selectable className="font-mono text-xs text-foreground">
              {usage.installId}
            </Text>
          </View>
        )}
        {appLocale === "ar" || chosenLocale !== null ? (
          <View className="border-t border-border-subtle px-4 py-3">
            <ConsentLanguageSwitch locale={locale} onChange={setChosenLocale} />
          </View>
        ) : null}
      </ListSection>
      {problem === null ? null : (
        <Text accessibilityLiveRegion="polite" className="px-2 text-sm text-danger-foreground">
          {problem}
        </Text>
      )}
    </>
  );
}

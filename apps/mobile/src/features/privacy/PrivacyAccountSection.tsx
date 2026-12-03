import type {
  EnvironmentId,
  PrivacyAccountDeleted,
  PrivacyAccountRegion,
  PrivacyStatus,
} from "@t3tools/contracts";
import { msg, useGT, useLocale, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListRow } from "../../components/ui/ListRow";
import { ListSection } from "../../components/ui/ListSection";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { usePrivacyActions } from "../../state/privacy";
import { consentLocaleOf, legalDocumentUrl } from "./consentWords";
import { PrivacySignIn } from "./PrivacySignIn";
import { accountExportFileName } from "./privacy.logic";
import { cloudAnswerMessage, UNREACHABLE } from "./privacyMessages";
import { shareTextFile } from "./shareTextFile";

const ACCOUNT_REGION_CHOICES: ReadonlyArray<{
  readonly value: PrivacyAccountRegion;
  readonly label: string;
}> = [
  { value: "sa", label: msg("Saudi Arabia", { $context: "an account region" }) },
  { value: "eu", label: msg("European Union", { $context: "an account region" }) },
  {
    value: "global",
    label: msg("Global", { $context: "an account region with no region restriction" }),
  },
];

const formatDay = (iso: string, locale: string): string => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? iso
    : date.toLocaleDateString(locale, { year: "numeric", month: "long", day: "numeric" });
};

/** The two documents, with the versions in force and when the account accepted them. */
export function PrivacyDocumentsSection(props: { readonly status: PrivacyStatus }) {
  const gt = useGT();
  const appLocale = useLocale();
  const locale = consentLocaleOf(appLocale);
  const { status } = props;
  const legal = status.legal ?? null;
  const acceptance = status.mode === "cloud" ? (status.acceptance ?? null) : null;
  const version = (value: string | undefined) =>
    value === undefined || value === "" ? null : gt("Version {version}", { version: value });
  const accepted =
    acceptance === null
      ? null
      : acceptance.acceptedAt === null || acceptance.termsVersion === null
        ? gt("This account has not accepted them yet.")
        : gt("This account accepted version {version} on {date}.", {
            version: acceptance.termsVersion,
            date: formatDay(acceptance.acceptedAt, appLocale),
          });
  return (
    <ListSection title={gt("Terms and privacy")}>
      <ListRow
        icon="doc.text"
        label={gt("Terms of Use")}
        description={[version(legal?.terms.version), accepted].filter(Boolean).join(" ")}
        onPress={() => void tryOpenExternalUrl(legalDocumentUrl(legal, "terms", locale))}
      />
      <ListRow
        icon="doc.text"
        label={gt("Privacy Policy")}
        description={version(legal?.privacy.version) ?? undefined}
        onPress={() => void tryOpenExternalUrl(legalDocumentUrl(legal, "privacy", locale))}
      />
    </ListSection>
  );
}

type Deletion =
  | { readonly step: "closed" }
  | { readonly step: "signIn" }
  | { readonly step: "done"; readonly deleted: PrivacyAccountDeleted };

/**
 * What a person can do with the DoeDesk Cloud account a computer is signed in with, without
 * writing to anyone: choose its region, take a copy of its data, and delete it.
 */
export function PrivacyAccountSection(props: {
  readonly environmentId: EnvironmentId;
  readonly status: PrivacyStatus;
  readonly allowed: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const appLocale = useLocale();
  const { status } = props;
  const actions = usePrivacyActions(props.environmentId);
  const [busy, setBusy] = useState<"region" | "export" | "delete" | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [deletion, setDeletion] = useState<Deletion>({ step: "closed" });
  const region = status.accountRegion ?? null;

  if (deletion.step === "done") {
    const { deleted } = deletion;
    return (
      <ListSection title={gt("DoeDesk Cloud deleted the account")}>
        <View className="gap-2 px-4 py-3">
          <Text className="text-sm leading-normal text-foreground-muted">
            {gt(
              "This computer is signed out. Keep the identifier below if you may need to refer to the account.",
            )}
          </Text>
          <Text className="text-xs text-foreground-muted">{gt("Account identifier")}</Text>
          <Text selectable className="font-mono text-xs text-foreground">
            {deleted.accountId}
          </Text>
          <Text className="text-xs text-foreground-muted">
            {gt("Deleted on {date}", { date: formatDay(deleted.deletedAt, appLocale) })}
          </Text>
        </View>
      </ListSection>
    );
  }
  if (status.mode !== "cloud") return null;

  const setRegion = async (next: PrivacyAccountRegion) => {
    setBusy("region");
    setProblem(null);
    const result = await actions.account({ action: "setRegion", region: next });
    setBusy(null);
    if (result === null) setProblem(m(UNREACHABLE));
    else if (!result.ok) setProblem(cloudAnswerMessage(result, m));
  };
  const chooseRegion = (next: PrivacyAccountRegion, label: string) => {
    if (next === region) return;
    // Sealed files' next questions go to the new region, so a change is confirmed first.
    if ((status.sealedDocuments ?? 0) === 0) {
      void setRegion(next);
      return;
    }
    Dialog.confirm({
      title: gt("Change region"),
      message: gt(
        "Future questions about your sealed files will use {regionLabel}. Already sealed files stay encrypted on this computer.",
        { regionLabel: label },
      ),
      cancelText: gt("Keep the current region"),
      confirmText: gt("Change region"),
      onConfirm: () => void setRegion(next),
    });
  };

  const download = async () => {
    setBusy("export");
    setProblem(null);
    const result = await actions.account({ action: "export" });
    if (result === null) {
      setBusy(null);
      setProblem(m(UNREACHABLE));
      return;
    }
    if (!result.ok || result.exported === null) {
      setBusy(null);
      setProblem(cloudAnswerMessage(result, m));
      return;
    }
    const shared = await shareTextFile(
      accountExportFileName(new Date()),
      result.exported,
      "application/json",
    );
    setBusy(null);
    if (!shared) setProblem(gt("The file could not be shared from this device."));
  };

  const deleteAccount = async () => {
    setBusy("delete");
    setProblem(null);
    const result = await actions.account({ action: "delete" });
    setBusy(null);
    if (result === null) {
      setProblem(m(UNREACHABLE));
      return;
    }
    if (result.deleted !== null) {
      setDeletion({ step: "done", deleted: result.deleted });
      return;
    }
    // The sign-in is older than DoeDesk Cloud allows for a deletion: prove it again.
    if (result.code === "recent_sign_in_required") {
      setDeletion({ step: "signIn" });
      return;
    }
    setProblem(cloudAnswerMessage(result, m));
  };
  const confirmDelete = () =>
    Dialog.confirm({
      title: gt("Delete my account"),
      message: gt(
        "DoeDesk Cloud deletes this account and what it holds about it: your mobile number or email address, your answers, every sign-in, and the records of how much the account used DoeDesk Cloud. Your files, your chats and the stand-ins on your computer are not touched. Nobody can undo this.",
      ),
      confirmText: gt("Delete my account"),
      destructive: true,
      onConfirm: () => void deleteAccount(),
    });

  return (
    <>
      {status.hostedWorkerEntitled === true ? (
        <ListSection
          title={gt("Region", { $context: "the DoeDesk Cloud account's region" })}
          footer={
            region === null
              ? gt("DoeDesk Cloud has not said yet which region this account is in.")
              : gt(
                  "Controls where DoeDesk Cloud runs the model that reads sealed files. Detection, PDF and image reading and your account still pass through DoeDesk Cloud in Saudi Arabia.",
                )
          }
        >
          {ACCOUNT_REGION_CHOICES.map((choice, index) => (
            <ListChoiceRow
              key={choice.value}
              label={m(choice.label)}
              selected={choice.value === region}
              separated={index > 0}
              disabled={!props.allowed || busy !== null}
              onPress={() => chooseRegion(choice.value, m(choice.label))}
            />
          ))}
        </ListSection>
      ) : null}
      <ListSection title={gt("DoeDesk Cloud account")}>
        <ListActionRow
          icon="square.and.arrow.up"
          label={gt("Download my data")}
          description={gt("A file with everything DoeDesk Cloud holds about this account.")}
          disabled={!props.allowed || (busy !== null && busy !== "export")}
          loading={busy === "export"}
          onPress={() => void download()}
        />
        <ListActionRow
          icon="trash"
          tone="danger"
          label={gt("Delete my account")}
          description={gt("DoeDesk Cloud deletes this account and what it holds about it.")}
          disabled={!props.allowed || (busy !== null && busy !== "delete")}
          loading={busy === "delete"}
          onPress={confirmDelete}
        />
        {deletion.step === "signIn" ? (
          <View className="gap-3 border-t border-border-subtle px-4 py-3">
            <Text className="text-sm leading-normal text-foreground">
              {gt(
                "An account can only be deleted within 10 minutes of signing in. Sign in again to continue.",
              )}
            </Text>
            <PrivacySignIn
              environmentId={props.environmentId}
              purpose="deleteAccount"
              onDeleted={(deleted) => setDeletion({ step: "done", deleted })}
            />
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

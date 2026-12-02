import type { PrivacyStatus, PrivacyVaultEntry } from "@t3tools/contracts";
import { useLocation } from "@tanstack/react-router";
import { T, useGT, Var } from "gt-react";

import { ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import {
  changePrivacyVault,
  refreshPrivacyStatus,
  revealPrivacyVault,
  setPrivacyPreference,
  usePrivacyStatus,
  usePrivacyVault,
  useUsageData,
} from "~/privacy/privacyClient";
import { AccountRightsSection, LegalDocumentsSection } from "../privacy/AccountRights";
import { ReadingToolSection, RedactionsSection } from "../privacy/ImageRedaction";
import { SealedDocumentsSection, WorkerSection } from "../privacy/SealedWorker";
import { useProjects } from "~/state/entities";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { UsageDataSettings } from "../privacy/UsageData";
import { WhatLeavesOverview } from "../privacy/WhatLeavesOverview";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { DeidentificationProvidersSection } from "./DeidentificationProvidersSection";
import { Switch } from "../ui/switch";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

/** How personal data is kept from the model, what was masked, and the real values behind it. */
export function PrivacySettingsPanel() {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const state = usePrivacyStatus();
  const usageData = useUsageData();
  // Privacy settings are the primary environment's, so its projects are the ones that can seal.
  const primary = usePrimaryEnvironmentId();
  const allProjects = useProjects();
  const projects = allProjects.filter((project) => project.environmentId === primary);
  return (
    <SettingsPageContainer>
      {state.kind === "ready" ? (
        <DeidentificationProvidersSection status={state.status} />
      ) : (
        <SettingsSection {...searchableSetting("privacy-masking")}>
          <div className="px-4 py-2">
            {state.kind === "loading" ? (
              <p className="py-2 text-sm text-muted-foreground">{gt("Checking…")}</p>
            ) : (
              <div className="flex items-center gap-3 py-2">
                <p className="text-sm text-destructive">
                  {gt("Could not read the privacy settings.")}
                </p>
                <Button variant="outline" size="sm" onClick={refreshPrivacyStatus}>
                  {gt("Retry")}
                </Button>
              </div>
            )}
          </div>
        </SettingsSection>
      )}
      {state.kind === "ready" ? <WhatLeavesOverview status={state.status} /> : null}
      {state.kind === "ready" ? (
        <SealedDocumentsSection
          projects={projects}
          foldersElsewhere={allProjects.length > projects.length}
          reader={state.status.worker?.kind ?? "off"}
        />
      ) : null}
      <AdvancedSettings>
        {state.kind === "ready" ? <WorkerSection status={state.status} /> : null}
        {state.kind === "ready" ? <UsageReportsSection status={state.status} /> : null}
        {state.kind === "ready" ? <ReadingToolSection status={state.status} /> : null}
        <RedactionsSection />
        <VaultSection />
      </AdvancedSettings>
      {state.kind === "ready" ? <AccountRightsSection status={state.status} /> : null}
      <SettingsSection {...searchableSetting("usage-data")} title={gt("Usage data")}>
        <UsageDataSettings status={usageData} />
      </SettingsSection>
      {state.kind === "ready" ? <LegalDocumentsSection status={state.status} /> : null}
    </SettingsPageContainer>
  );
}

// Sections kept under Advanced. A search result or link that names one opens the group.
const ADVANCED_SECTIONS: ReadonlySet<string> = new Set([
  "privacy-worker",
  "privacy-providers",
  "privacy-images",
  "privacy-redactions",
  "privacy-vault",
]);

/** What few people change: who reads sealed files, and how de-identification is tuned. */
function AdvancedSettings({ children }: { readonly children: ReactNode }) {
  const gt = useGT();
  const target = useLocation({ select: (location) => location.hash.replace(/^#/, "") });
  const [open, setOpen] = useState(false);
  // The page clears the hash once it has scrolled there, so the opening is kept in state.
  if (!open && ADVANCED_SECTIONS.has(target)) setOpen(true);
  return (
    <>
      <div className="flex">
        <Button variant="ghost" size="sm" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? <ChevronDownIcon /> : <ChevronRightIcon className="rtl:rotate-180" />}
          {gt("Advanced", { $context: "group of privacy settings that few people change" })}
        </Button>
      </div>
      {open ? children : null}
    </>
  );
}

/** Whether Claude Code may send its own usage reports to Anthropic. */
function UsageReportsSection({ status }: { readonly status: PrivacyStatus }) {
  const gt = useGT();
  if (status.mode === "off") return null;
  return (
    <SettingsSection id="privacy-providers" title={gt("AI companies")}>
      <SettingsRow
        title={gt("Claude Code usage reports")}
        description={gt(
          "Timings and error counts sent to Anthropic. Never your messages or files.",
        )}
        control={
          <Switch
            checked={status.usageReports !== false}
            aria-label={gt("Let Claude Code send usage reports to Anthropic")}
            onCheckedChange={(checked) =>
              void setPrivacyPreference({ kind: "usageReports", send: Boolean(checked) })
            }
          />
        }
      />
    </SettingsSection>
  );
}

function VaultSection() {
  const gt = useGT();
  const { vault, loading } = usePrivacyVault();
  const [shown, setShown] = useState(false);
  const visible = shown ? vault : null;
  const unmasked = visible?.unmasked ?? [];
  // What the person asked to be hidden wherever it stands, apart from what detection found.
  const pinned = visible?.entries.filter((entry) => entry.pinned === true) ?? [];
  const found = visible?.entries.filter((entry) => entry.pinned !== true) ?? [];
  // The entry whose masking the person asked to stop, until they confirm or cancel.
  const [stopping, setStopping] = useState<PrivacyVaultEntry | null>(null);
  return (
    <SettingsSection
      id="privacy-vault"
      title={gt("Stand-ins on this computer")}
      headerAction={
        <Button
          variant="ghost"
          size="sm"
          disabled={shown && loading}
          onClick={() => {
            // Read again each time it is opened, so the list is current.
            if (!shown) revealPrivacyVault();
            setShown(!shown);
          }}
        >
          {shown ? gt("Hide") : gt("Show")}
        </Button>
      }
    >
      {visible === null ? null : (
        <div className="px-4 py-2">
          {pinned.length === 0 ? null : (
            <>
              <h4 className="pt-2 pb-1 text-xs font-medium text-muted-foreground">
                {gt("Always hidden, added by you")}
              </h4>
              <p className="pb-1 text-xs text-muted-foreground">
                {gt(
                  "Words you asked to hide wherever they stand, in any capital letters. Taken off this list, a word stays hidden like any value found before.",
                )}
              </p>
              <ul className="max-h-48 divide-y divide-border/60 overflow-y-auto" data-vault-pinned>
                {pinned.map((entry) => (
                  <VaultRow key={entry.token} entry={entry} action="unpin" />
                ))}
              </ul>
            </>
          )}
          {visible.entries.length === 0 ? (
            <p className="py-2 text-sm text-muted-foreground">{gt("Nothing masked yet.")}</p>
          ) : found.length === 0 ? null : (
            <>
              <p className="py-2 text-xs text-muted-foreground">
                {gt(
                  "If a word here is not personal, such as a word of code, stop masking it. From the next request it is sent to the AI as written, in every conversation.",
                )}
              </p>
              <ul className="max-h-96 divide-y divide-border/60 overflow-y-auto">
                {found.map((entry) => (
                  <VaultRow
                    key={entry.token}
                    entry={entry}
                    action={entry.removable === false ? null : "stopMasking"}
                    onStopMasking={setStopping}
                  />
                ))}
              </ul>
            </>
          )}
          {unmasked.length === 0 ? null : (
            <>
              <h4 className="pt-4 pb-1 text-xs font-medium text-muted-foreground">
                {gt("No longer masked")}
              </h4>
              <ul className="max-h-48 divide-y divide-border/60 overflow-y-auto">
                {unmasked.map((entry) => (
                  <VaultRow key={entry.token} entry={entry} action="maskAgain" />
                ))}
              </ul>
            </>
          )}
        </div>
      )}
      <StopMaskingDialog entry={stopping} onClose={() => setStopping(null)} />
    </SettingsSection>
  );
}

/**
 * Asks before a value is sent as written: the list puts words of code beside real names, and
 * what has been sent cannot be taken back. Cancel comes first, so it holds the focus.
 */
function StopMaskingDialog({
  entry,
  onClose,
}: {
  readonly entry: PrivacyVaultEntry | null;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  // The dialog keeps the last entry's words while it closes.
  const [last, setLast] = useState(entry);
  if (entry !== null && entry !== last) setLast(entry);
  const shownEntry = entry ?? last;
  return (
    <AlertDialog open={entry !== null} onOpenChange={(next) => (next ? undefined : onClose())}>
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>{gt("Stop masking this value?")}</AlertDialogTitle>
          <AlertDialogDescription render={<div />}>
            {shownEntry === null ? null : (
              <p className="text-start">
                <T>
                  From the next request,{" "}
                  <Var>
                    <bdi dir="auto" className="font-medium text-foreground">
                      {shownEntry.value}
                    </bdi>
                  </Var>{" "}
                  is sent to the AI as written, in every conversation, where{" "}
                  <Var>
                    <code dir="ltr">{shownEntry.token}</code>
                  </Var>{" "}
                  was sent before. What has been sent cannot be taken back.
                </T>
              </p>
            )}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" />}>{gt("Cancel")}</AlertDialogClose>
          <Button
            variant="destructive"
            onClick={() => {
              if (entry !== null)
                void changePrivacyVault({ action: "stopMasking", token: entry.token });
              onClose();
            }}
          >
            {gt("Stop masking")}
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}

function VaultRow({
  entry,
  action,
  onStopMasking,
}: {
  readonly entry: PrivacyVaultEntry;
  /** Null for a value of a sealed document, which stays masked. */
  readonly action: "stopMasking" | "maskAgain" | "unpin" | null;
  /** Stopping asks first; masking again does not. */
  readonly onStopMasking?: (entry: PrivacyVaultEntry) => void;
}) {
  const gt = useGT();
  const [busy, setBusy] = useState(false);
  return (
    <li className="flex items-center justify-between gap-4 py-1.5 text-sm">
      <span className="min-w-0 flex-1 truncate text-foreground" dir="auto">
        {entry.value}
      </span>
      <code dir="ltr" className="shrink-0 text-xs text-muted-foreground">
        {entry.token}
      </code>
      {action === null ? null : (
        <Button
          variant="ghost"
          size="xs"
          disabled={busy}
          onClick={() => {
            if (action === "stopMasking") {
              onStopMasking?.(entry);
              return;
            }
            setBusy(true);
            void changePrivacyVault({ action, token: entry.token }).finally(() => setBusy(false));
          }}
        >
          {action === "stopMasking"
            ? gt("Stop masking")
            : action === "unpin"
              ? gt("Take off my list")
              : gt("Mask again")}
        </Button>
      )}
    </li>
  );
}

import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  cacheDetector,
  combineDetectors,
  type Detector,
  ignoreAppAuthoredBlocks,
  makeRemoteDetector,
  patternDetector,
  withSecondPass,
} from "./detect.ts";
import { Pseudonymizer } from "./pseudonymizer.ts";
import { fetchThrough, readHostNetwork } from "./upstream.ts";
import { Vault } from "./vault.ts";
import { makeWorkspaceFiles } from "./workspaceFiles.ts";

export {
  PROVIDER_NOTICE_VERSION,
  readStoredCloudAccount,
  resolveDoeDeskCloudUrl,
  startPrivacyController,
} from "./controller.ts";
export type {
  PrivacyAskInput,
  PrivacySealedListing,
  PrivacyWorkerInput,
  PrivacyWorkerStatus,
  PrivacyAccountInput,
  PrivacyAccountResult,
  PrivacyConfigureInput,
  PrivacyConfigureOutcome,
  PrivacyController,
  PrivacyControllerOptions,
  PrivacyEvaluationOptions,
  PrivacyControllerStatus,
  PrivacyKnownValues,
  PrivacyPreferenceInput,
  PrivacyProviderInput,
  PrivacyProviderOutcome,
  PrivacyProviders,
  PrivacyReadMaskedResult,
  PrivacyProfileInput,
  PrivacySignInInput,
  PrivacySignInResult,
  PrivacyTurnValue,
  SealLabelChoice,
} from "./controller.ts";
export { openName } from "./sealedLabels.ts";
export { standInsByKind } from "./turns.ts";
export type { TurnTally } from "./turns.ts";
export {
  BROWSER_NOTES,
  BrowserUncheckedError,
  isOwnAddress,
  makeBrowserDeidentifier,
  siteOf,
} from "./browser.ts";
export type {
  BrowserChatMode,
  BrowserDeidentifier,
  BrowserImageOutcome,
  BrowserInputOutcome,
  BrowserTimings,
} from "./browser.ts";
export { describeMaskingFailure, makeMaskingCore, MaskingRefusedError } from "./core.ts";
export {
  assertConfinable,
  claudeCopySession,
  claudeHomeInCopy,
  codexCopyArguments,
  codexEmptyFolderArguments,
  codexCopyConfig,
  codexCopyEnvironment,
  copyNote,
  COPY_UNCOVERED_ROUTES,
  CopyPlaceError,
  maskCopyPrompt,
  maskForCopy,
  maskCopyToolResult,
  readCopyAttachment,
} from "./copy/confinement.ts";
export type { CopyPlace } from "./copy/confinement.ts";
export {
  confinedCommand,
  forwarderStartsInSandbox,
  programFoldersOf,
  SANDBOX_UNCOVERED_ROUTES,
  SandboxUnavailableError,
  toolHome,
} from "./copy/sandbox.ts";
export type { ConfinedCommand, ConfinedTool, Confinement } from "./copy/sandbox.ts";
export { confinableTool, CONFINED_TOOLS } from "./copy/tools.ts";
export type { DescribedTool } from "./copy/tools.ts";
export { CLAUDE_CUSTOMIZATION_ENTRIES, CODEX_CUSTOMIZATION_ENTRIES } from "./copy/tools.ts";
export {
  advanceSnapshot,
  ANTIGRAVITY_SYNCED_ENTRIES,
  applyConfigChanges,
  changedFile,
  codexMacLinuxWritableCustomizations,
  diffCarriedEntries,
  ensureCodexCustomizations,
  restoredBytes,
  restoreInPlace,
  snapshotCarriedEntries,
  sweepCarriedConfig,
  trackCarriedConfig,
  trackedCarriedConfig,
  untrackCarriedConfig,
} from "./copy/configSync.ts";
export type { CarriedSnapshot, ConfigChange, TrackedConfig } from "./copy/configSync.ts";
export { linuxSandbox, startConfined } from "./copy/confined.ts";
export {
  claudeHomeInContainer,
  inheritedByWindowsContainer,
  startWindowsContainer,
  WINDOWS_CONTAINER_TOOLS,
} from "./copy/windowsContainer.ts";
export type { ConfinedHost, ConfinedStart } from "./copy/confined.ts";
export { startTunnel } from "./copy/tunnel.ts";
export type { Tunnel } from "./copy/tunnel.ts";
export { makeCopyDisplay } from "./copy/display.ts";
export type { CopyDisplay } from "./copy/display.ts";
export {
  ATTACHED_FOLDER,
  attachedKey,
  CopyUnavailableError,
  folderBytes,
  neutralCopyRoot,
  newCopyPlace,
  NOTICE_FILE,
  noticeText,
  onDisk,
  readManifest,
  removeCopy,
  removeUnusedCopyRoot,
  sweepCopyPlaces,
  syncCopy,
} from "./copy/copy.ts";
export type {
  AttachedFile,
  CopyEntry,
  CopyManifest,
  CopyMode,
  CopyOptions,
  CopyProgress,
  HeldChange,
  HeldReason,
  SyncReport,
  WithheldReason,
} from "./copy/copy.ts";
export {
  CopyMissingError,
  HELD_SENTENCES,
  heldChanges,
  previewHeld,
  recoverWriteBack,
  resolveHeld,
  writeBack,
} from "./copy/writeBack.ts";
export type {
  AppliedChange,
  HeldPreview,
  HeldResolution,
  WriteBackReport,
} from "./copy/writeBack.ts";
export type { MaskingCore, MaskingRoute } from "./core.ts";
export { DetectorUnavailableError, makeRemoteDetector, patternDetector } from "./detect.ts";
export type { DetectedEntity, Detector } from "./detect.ts";
export { ENTITY_KINDS } from "./placeholders.ts";
export type { EntityKind } from "./placeholders.ts";
export { Pseudonymizer, REDACTED_LABEL } from "./pseudonymizer.ts";
export type {
  DeidentificationAction,
  DeidentificationMode,
  DeidentifiedSpan,
  FoundSpan,
} from "./pseudonymizer.ts";
export * from "./deidentify/index.ts";
export { detectCodes, inspectCodePayload, parseZatcaTlv } from "./redaction/barcodes.ts";
export type {
  CodeFinding,
  CodeInspection,
  DetectedCode,
  ZatcaInvoice,
} from "./redaction/barcodes.ts";
export type { LayoutReader, RedactedRegion } from "./redaction/redactImage.ts";
export { type Protection, protectionStamp } from "./protection.ts";
export { findLabelledValues } from "./labelDetector.ts";
export { Vault } from "./vault.ts";
export { neverHideRefusal } from "./rules.ts";
export type { NeverHideRefusal } from "./rules.ts";
export { valueKey } from "./valueMatch.ts";
export type { VaultEntry } from "./vault.ts";
export { makeRemoteReader } from "./reader.ts";
export type { Reader } from "./reader.ts";
export type { ImageHandling } from "./attachments.ts";
export { COLUMN_TYPES, FIELD_TYPES } from "./worker/fields.ts";
export type { FieldSpec } from "./worker/fields.ts";
export type { AskAnswer } from "./worker/sealedWorker.ts";
export { workerBusyMessage } from "./worker/sealedWorker.ts";
export { NOT_REACHED, WORKER_BUSY, WORKER_NOT_INCLUDED } from "./worker/job.ts";
export { WORKER_DRIVERS } from "./worker/client.ts";
export type { WorkerDriver } from "./worker/client.ts";
export type { RedactionFile, RedactionRecord } from "./redaction/store.ts";
export type { SealFileResult, UnsealFileResult } from "./sealedFiles.ts";
export type {
  SealChange,
  SealedFolderGate,
  SealFolderResult,
  SealTargetsInspection,
  UnsealFolderResult,
} from "./sealedFolders.ts";
export type { SealedOutputSpan, SealedTurnActivity } from "./worker/store.ts";

export interface MaskingEngineConfig {
  /** Where the vault is kept. */
  readonly dataDirectory: string;
  /**
   * The service that finds names and other free-text personal data: DoeDesk Cloud, or one the
   * user hosts. Without it only fixed-format identifiers (phones, IDs, IBANs, emails) are found.
   */
  readonly detection?:
    | { readonly endpoint: string; readonly token?: string | undefined }
    | undefined;
  /** Replaces the detection service. Used by tests. */
  readonly detector?: Detector | undefined;
  /** A second detector, while one is switched on. Looked up on every check. */
  readonly secondPass?: (() => Detector | undefined) | undefined;
  /**
   * The folders agents work in. A file of one of them that a detector takes for a web address
   * (`summary.md`) is left alone. Without it no file name is.
   */
  readonly workspaceRoots?: (() => ReadonlyArray<string>) | undefined;
  /**
   * The environment DoeDesk was started with, for the person's own proxy and certificate bundle:
   * DoeDesk's own calls to the detection service go through them. Defaults to `process.env`.
   */
  readonly hostEnvironment?: NodeJS.ProcessEnv | undefined;
}

/**
 * The one detector and vault of a DoeDesk server. It masks and restores where the app asks it
 * to: nothing listens on the network, and no AI tool's traffic passes through it.
 */
export interface MaskingEngine {
  readonly vault: Vault;
  readonly pseudonymizer: Pseudonymizer;
  readonly close: () => void;
}

/** Values that identify the person at this machine and appear in paths and prompts. */
const seedVault = (vault: Vault): void => {
  const user = NodeOS.userInfo();
  if (user.username.length >= 3 && !vault.isReleased(user.username)) {
    vault.tokenFor("PERSON", user.username);
  }
  const host = NodeOS.hostname();
  if (host.length >= 3 && !vault.isReleased(host)) vault.tokenFor("OTHER", host);
};

export const startMaskingEngine = (config: MaskingEngineConfig): MaskingEngine => {
  const vault = new Vault(NodePath.join(config.dataDirectory, "vault.json"));
  seedVault(vault);
  const network = readHostNetwork(config.hostEnvironment ?? process.env);
  const remote =
    config.detector ??
    (config.detection === undefined
      ? undefined
      : makeRemoteDetector({ ...config.detection, fetch: fetchThrough(network) }));
  const first = cacheDetector(
    combineDetectors(
      remote === undefined ? [patternDetector] : [patternDetector, ignoreAppAuthoredBlocks(remote)],
    ),
  );
  // The second pass keeps its own cache on disk, so it sits outside the one in memory.
  const detector =
    config.secondPass === undefined ? first : withSecondPass(first, config.secondPass);
  const pseudonymizer = new Pseudonymizer(
    vault,
    detector,
    [],
    config.workspaceRoots === undefined ? undefined : makeWorkspaceFiles(config.workspaceRoots),
  );
  return { vault, pseudonymizer, close: () => vault.flush() };
};
export { partialPlaceholderStart } from "./placeholders.ts";

export { throwIfCheckStopped, withProcessingCheck } from "./processing.ts";

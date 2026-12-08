import type { PrivacyAccountRegion, PrivacyStatus } from "@t3tools/contracts";
import { msg, plural, part, type Msg } from "gt-react";

import { m, type MessageResolver } from "~/i18n/messages";
import { sealReaderHost } from "./sealedFiles.logic";

/**
 * Who reads a sealed file; every screen takes its wording from this file. `hosted`: DoeDesk
 * Cloud's worker for the account's region (null until DoeDesk Cloud has said it). `operator` is
 * set only when DoeDesk Cloud names another operator than these sentences were written for.
 */
export type SealReader =
  | {
      readonly kind: "hosted";
      readonly region: PrivacyAccountRegion | null;
      readonly operator: { readonly host: string; readonly location: string } | null;
    }
  | { readonly kind: "ownServer"; readonly host: string };

/**
 * Who runs each region's worker in the sentences below. Not an address: DoeDesk Cloud holds those.
 * Null: nobody. DoeDesk Cloud offers no worker in the European Union region yet.
 */
const WRITTEN_FOR: Readonly<Record<PrivacyAccountRegion, string | null>> = {
  sa: "deep.sa",
  eu: null,
  global: "OpenRouter",
};

/**
 * The account has DoeDesk Cloud's worker and DoeDesk Cloud offers none in its region yet. DoeDesk
 * never sends a sealed file to another region, so such an account reads sealed files with its
 * own server.
 */
export const hostedWorkerNotInRegion = (status: PrivacyStatus | null): boolean =>
  status?.mode === "cloud" &&
  status.hostedWorkerEntitled === true &&
  status.hostedWorkerOffered === false;

/** Said calmly, once: it is not a fault, and nothing was sent anywhere. */
export const HOSTED_WORKER_NOT_IN_REGION = msg(
  "DoeDesk Cloud's worker is not available in your region yet. Your sealed files stay sealed and encrypted on this computer, and nothing is sent to another region. Connect your own server to ask about them.",
);

/** What DoeDesk Cloud says of the region's worker, when this app has no sentence of its own for it. */
const reportedOperator = (
  status: PrivacyStatus,
  region: PrivacyAccountRegion | null,
): { readonly host: string; readonly location: string } | null => {
  const hosted = status.hostedWorker ?? null;
  if (hosted === null || (region !== null && hosted.host === WRITTEN_FOR[region])) return null;
  return hosted;
};

const hostedReader = (status: PrivacyStatus): Extract<SealReader, { kind: "hosted" }> => {
  const region = status.worker?.region ?? status.accountRegion ?? null;
  return { kind: "hosted", region, operator: reportedOperator(status, region) };
};

/**
 * DoeDesk Cloud's worker is offered to organizations under an agreement. Everyone else is told
 * once, calmly, how sealed files are read and how to ask for it: here in Settings, and in the
 * dialog that precedes sealing. Null for an account that has it.
 */
export const managedWorkerNote = (
  status: PrivacyStatus,
  resolve: MessageResolver = m,
): string | null => {
  if (hostedWorkerNotInRegion(status)) {
    return resolve(
      msg(
        "DoeDesk Cloud's worker is not available in your region yet. Sealed files are read by a separate model you connect here. On your own computer or company server, they are read on hardware you control; under an API key, they go to that service.",
      ),
    );
  }
  if (status.hostedWorkerEntitled === true) return null;
  // Only an account whose entity detection runs through DoeDesk Cloud is told so.
  const cloudDetect =
    status.providers !== undefined
      ? status.providers.detect.provider === "doedeskCloud"
      : status.mode === "cloud";
  return cloudDetect
    ? resolve(
        msg(
          "Masking runs automatically on DoeDesk Cloud. Sealed files are read by a separate model you connect here. On your own computer or company server, they are read on hardware you control; under an API key, they go to that service. Organizations without their own model hardware yet can ask for a managed in-region worker at hello@doedesk.com.",
        ),
      )
    : resolve(
        msg(
          "Sealed files are read by a separate model you connect here. On your own computer or company server, they are read on hardware you control; under an API key, they go to that service. Organizations without their own model hardware yet can ask for a managed in-region worker at hello@doedesk.com.",
        ),
      );
};

export const MANAGED_WORKER_FOOTER = msg(
  "No model hardware of your own yet? Organizations can ask for a managed in-region worker at hello@doedesk.com.",
);

/** DoeDesk Cloud's worker read this account's sealed files and the account does not have it now. */
export const HOSTED_WORKER_NOT_INCLUDED = msg(
  "DoeDesk Cloud's worker is not included in this account. Your sealed files stay sealed and encrypted on this computer, and nothing is sent anywhere else. Connect your own server to ask about them again.",
);

/** Null: nobody is connected to read sealed files, so none can be sealed yet. */
export const sealReader = (status: PrivacyStatus | null): SealReader | null => {
  const worker = status?.worker;
  if (status === null || worker === undefined || worker.kind === "off") return null;
  // A region with no worker reads nothing: nobody is named as the reader, here or in another region.
  if (worker.kind === "cloud") return hostedWorkerNotInRegion(status) ? null : hostedReader(status);
  const host = sealReaderHost(status);
  return host === null ? null : { kind: "ownServer", host };
};

/** What is about to be sealed: one file, several, or a folder with the files it holds now. */
export type SealSubject =
  | { readonly kind: "file" }
  | { readonly kind: "files"; readonly count: number }
  | { readonly kind: "folder"; readonly count: number };

/** Global is not called a country: OpenRouter's global endpoint has no region restriction. */
export const ACCOUNT_REGION_CHOICES: ReadonlyArray<{
  readonly value: PrivacyAccountRegion;
  readonly label: string | Msg;
}> = [
  { value: "sa", label: msg({ context: "an account region" })`Saudi Arabia` },
  { value: "eu", label: msg({ context: "an account region" })`European Union` },
  {
    value: "global",
    label: msg({ context: "an account region with no region restriction" })`Global`,
  },
];

export const accountRegionLabel = (
  region: PrivacyAccountRegion,
  resolve: MessageResolver = m,
): string => {
  const choice = ACCOUNT_REGION_CHOICES.find((candidate) => candidate.value === region);
  return choice === undefined ? region : resolve(choice.label);
};

/** Where a hosted answer came from: DoeDesk Cloud names the region, which is shown by its name. */
export const servedFromLabel = (servedFrom: string, resolve: MessageResolver = m): string => {
  const choice = ACCOUNT_REGION_CHOICES.find((candidate) => candidate.value === servedFrom);
  return choice === undefined ? servedFrom : resolve(choice.label);
};

const DESTINATION: Readonly<Record<PrivacyAccountRegion, string | Msg>> = {
  sa: msg({
    context: "where a sealed file's text is sent; follows 'sends it to' or 'read by'",
  })`the worker model at deep.sa, in Saudi Arabia according to deep.sa`,
  eu: msg({
    context: "where a sealed file's text is sent; follows 'sends it to' or 'read by'",
  })`the worker model for the European Union region`,
  global: msg({
    context: "where a sealed file's text is sent; follows 'sends it to' or 'read by'",
  })`OpenRouter's global endpoint`,
};

/** Where DoeDesk Cloud sends a sealed file's text, as a phrase for the longer sentences. */
const destinationOf = (
  reader: Extract<SealReader, { kind: "hosted" }>,
  resolve: MessageResolver,
): string =>
  reader.operator !== null
    ? resolve(
        msg({
          context: "where a sealed file's text is sent; follows 'sends it to' or 'read by'",
        })`the worker model at ${{ host: reader.operator.host }} (${{ location: reader.operator.location }})`,
      )
    : reader.region === null
      ? resolve(
          msg({
            context: "where a sealed file's text is sent; follows 'sends it to' or 'read by'",
          })`the worker model for your account's region`,
        )
      : resolve(DESTINATION[reader.region]);

/**
 * The reader as the record of a confirmed seal names it: another kind, host, region or operator
 * is another reader, and the person is told about it before sealing again. Raise the leading
 * number when what a confirmation says of a reader changes in meaning.
 */
export const sealReaderKey = (reader: SealReader): string =>
  reader.kind === "ownServer"
    ? `1|own|${reader.host}`
    : `1|hosted|${reader.region ?? ""}|${reader.operator?.host ?? ""}|${reader.operator?.location ?? ""}`;

/** Whether the person already confirmed sealing with the reader this status names. */
export const sealConfirmedWith = (status: PrivacyStatus | null): boolean => {
  const reader = sealReader(status);
  return reader !== null && status?.sealConfirmed?.readers.includes(sealReaderKey(reader)) === true;
};

/**
 * A PDF or an image is read by the reading service before it is sealed. That is DoeDesk Cloud
 * whenever masking is, whoever the worker is. `readFirst`: how many of the files are such.
 */
export const readFirstSentence = (
  status: PrivacyStatus,
  subject: SealSubject,
  readFirst: number,
  resolve: MessageResolver = m,
): string | null => {
  if (readFirst <= 0) return null;
  const cloud =
    status.providers !== undefined
      ? status.providers.ocr.provider === "doedeskCloud"
      : status.mode === "cloud";
  if (subject.kind === "file") {
    return cloud
      ? resolve(
          msg(
            "This is a PDF or an image, so DoeDesk Cloud reads its text first in Saudi Arabia (without storing it), as it does for masking. The worker then reads that text.",
          ),
        )
      : resolve(
          msg(
            "This is a PDF or an image, so your reading service reads its text first, as it does for masking. The model then reads that text.",
          ),
        );
  }
  // The one file the sentence before named: "1 of them" would count a list of one.
  if (subject.count === 1) {
    return cloud
      ? resolve(
          msg(
            "That one file is a PDF or an image, so DoeDesk Cloud reads its text first in Saudi Arabia (without storing it), as it does for masking. The worker then reads that text.",
          ),
        )
      : resolve(
          msg(
            "That one file is a PDF or an image, so your reading service reads its text first, as it does for masking. The model then reads that text.",
          ),
        );
  }
  return cloud
    ? resolve(
        msg`${plural({ count: readFirst }, { one: "One of them is a PDF or an image, so DoeDesk Cloud reads its text first in Saudi Arabia (without storing it), as it does for masking. The worker then reads that text.", other: part`${{ count: readFirst }} of them are PDFs or images, so DoeDesk Cloud reads their text first in Saudi Arabia (without storing them), as it does for masking. The worker then reads that text.` })}`,
      )
    : resolve(
        msg`${plural({ count: readFirst }, { one: "One of them is a PDF or an image, so your reading service reads its text first, as it does for masking. The model then reads that text.", other: part`${{ count: readFirst }} of them are PDFs or images, so your reading service reads their text first, as it does for masking. The model then reads that text.` })}`,
      );
};

/**
 * The worker that gave an answer, as the record of clear answers names it: a hosted region
 * (`sa`, `eu`, `global`) or `custom:<host>`.
 */
export const answerRouteLabel = (route: string, resolve: MessageResolver = m): string => {
  const region = ACCOUNT_REGION_CHOICES.find((candidate) => candidate.value === route);
  if (region !== undefined) {
    return resolve(
      msg`Answered by DoeDesk Cloud's worker, ${{ regionLabel: resolve(region.label) }}`,
    );
  }
  return route.startsWith("custom:")
    ? resolve(msg`Answered by your own server at ${{ host: route.slice("custom:".length) }}`)
    : route;
};

const READ_BY_HOSTED: Readonly<Record<PrivacyAccountRegion, string>> = {
  sa: msg(
    "Sealed files are read through DoeDesk Cloud in Saudi Arabia by deep.sa, in Saudi Arabia according to deep.sa.",
  ),
  eu: msg(
    "Sealed files are read through DoeDesk Cloud in Saudi Arabia by the worker model for the European Union region.",
  ),
  global: msg(
    "Sealed files are read through DoeDesk Cloud in Saudi Arabia by OpenRouter's global endpoint.",
  ),
};

/** Where sealed files are read, in one line: the disclosure every seal confirmation keeps. */
export const whereSealedFilesAreRead = (reader: SealReader, resolve: MessageResolver = m): string =>
  reader.kind === "ownServer"
    ? resolve(msg`Sealed files are read by your own server at ${{ host: reader.host }}.`)
    : reader.operator === null && reader.region !== null
      ? resolve(READ_BY_HOSTED[reader.region])
      : resolve(
          msg`Sealed files are read through DoeDesk Cloud in Saudi Arabia by ${{ destination: destinationOf(reader, resolve) }}.`,
        );

/** Beside a chat with sealed files: who reads them now, and whether that worker is answering. */
export const sealedReaderSentences = (
  status: PrivacyStatus,
  resolve: MessageResolver = m,
): ReadonlyArray<string> => {
  const reader = sealReader(status);
  if (reader === null) {
    return [
      status.worker?.notIncluded === true
        ? resolve(HOSTED_WORKER_NOT_INCLUDED)
        : hostedWorkerNotInRegion(status)
          ? resolve(HOSTED_WORKER_NOT_IN_REGION)
          : resolve(msg("No worker is connected, so your AI cannot ask about sealed files.")),
    ];
  }
  if (reader.kind === "ownServer") return [whereSealedFilesAreRead(reader, resolve)];
  return [
    whereSealedFilesAreRead(reader, resolve),
    ...(status.worker?.available === false
      ? [
          resolve(
            msg(
              "The worker in this region is not answering. DoeDesk does not route sealed files to another region.",
            ),
          ),
        ]
      : status.worker?.busy != null
        ? [
            // Busy is a state, not a failure: the worker is answering other people first.
            resolve(
              msg`${plural({ count: status.worker.busy.waiting }, { one: part`The worker in this region is busy, with ${{ count: status.worker.busy.waiting }} waiting.`, other: part`The worker in this region is busy, with ${{ count: status.worker.busy.waiting }} waiting.` })} DoeDesk does not route sealed files to another region.`,
            ),
          ]
        : []),
  ];
};

const HOSTED_DISCLOSURE: Readonly<Record<PrivacyAccountRegion, string>> = {
  sa: msg(
    "Sealed files are sent whole, with nothing masked, through DoeDesk Cloud in Saudi Arabia to deep.sa, in Saudi Arabia according to deep.sa. DoeDesk Cloud does not store them.",
  ),
  eu: msg(
    "Sealed files are sent whole, with nothing masked, through DoeDesk Cloud in Saudi Arabia to the worker model for the European Union region. DoeDesk Cloud does not store them.",
  ),
  global: msg(
    "Sealed files are sent whole, with nothing masked, through DoeDesk Cloud in Saudi Arabia to OpenRouter's global endpoint. DoeDesk Cloud does not store them.",
  ),
};

/** Settings, under who reads sealed files: where DoeDesk Cloud's worker sends them. */
export const hostedWorkerDisclosure = (
  status: PrivacyStatus,
  resolve: MessageResolver = m,
): string => {
  const reader = hostedReader(status);
  return reader.operator === null && reader.region !== null
    ? resolve(HOSTED_DISCLOSURE[reader.region])
    : resolve(
        msg`Sealed files are sent whole, with nothing masked, through DoeDesk Cloud in Saudi Arabia to ${{ destination: destinationOf(reader, resolve) }}. DoeDesk Cloud does not store them.`,
      );
};

const REGION_EXPLAINED: Readonly<Record<PrivacyAccountRegion, string>> = {
  sa: msg(
    "Controls where DoeDesk Cloud runs the worker model for sealed files: deep.sa, in Saudi Arabia according to deep.sa. Detection, PDF and image reading, and your account also run on DoeDesk Cloud in Saudi Arabia.",
  ),
  eu: msg(
    "DoeDesk Cloud's worker for sealed files is not available in the European Union region yet. An account in this region reads sealed files with its own server. Detection, PDF and image reading, and your account run on DoeDesk Cloud in Saudi Arabia.",
  ),
  global: msg(
    "Controls where DoeDesk Cloud runs the worker model for sealed files: OpenRouter's global endpoint, with no region restriction. Detection, PDF and image reading, your account, and worker requests in transit still pass through DoeDesk Cloud in Saudi Arabia.",
  ),
};

/** Settings, under the account: what the region changes, and what it does not. */
export const accountRegionExplained = (
  status: PrivacyStatus,
  region: PrivacyAccountRegion,
  resolve: MessageResolver = m,
): string => {
  const operator = reportedOperator(status, region);
  return operator === null
    ? resolve(REGION_EXPLAINED[region])
    : resolve(
        msg`Controls where DoeDesk Cloud runs the worker model for sealed files: ${{ host: operator.host }} (${{ location: operator.location }}). Detection, PDF and image reading, your account, and worker requests in transit still pass through DoeDesk Cloud in Saudi Arabia.`,
      );
};

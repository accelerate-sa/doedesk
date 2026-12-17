import {
  DEIDENTIFY_ROUTE_PREFIX,
  type DeidentifyFileRef,
  type DeidentifyInspectResult,
  type DeidentifyLayerChange,
  type DeidentifyOfficeLayoutResult,
  type DeidentifyOfficeLayoutWant,
  type DeidentifyPolicy,
  type DeidentifyPolicyRequest,
  type DeidentifyRulesRequest,
  type DeidentifyRulesResult,
  type DeidentifyStageResult,
  type DeidentifyUpdateResult,
  type DeidentifyWorkspace,
  type PrivacyVaultRefusal,
} from "@t3tools/contracts";

import { readDesktopPrimaryBearerToken } from "~/environments/primary/desktopAuth";
import { resolvePrimaryEnvironmentHttpUrl } from "~/environments/primary/target";

import { changeMaskedWords } from "./privacyClient";

/**
 * De-identification, as the app asks the server for it. Every view takes one of these, so a
 * test can hand in a client that answers from memory.
 */
export interface DeidentifyClient {
  readonly inspect: (
    file: DeidentifyFileRef,
    options?: { readonly rescan?: boolean; readonly signal?: AbortSignal },
  ) => Promise<DeidentifyInspectResult>;
  readonly update: (
    file: DeidentifyFileRef,
    changes: ReadonlyArray<DeidentifyLayerChange>,
  ) => Promise<DeidentifyUpdateResult>;
  /** A piece of how a Word or PowerPoint file is laid out: some pages, a header, one slide. */
  readonly layout: (
    file: DeidentifyFileRef,
    want: DeidentifyOfficeLayoutWant,
  ) => Promise<DeidentifyOfficeLayoutResult>;
  /** A page or picture as an address an `<img>` can show. The caller revokes it when done. */
  readonly picture: (url: string, revision: string) => Promise<string | null>;
  /** Saves the de-identified copy to the person's downloads. False when it could not be made. */
  readonly download: (file: DeidentifyFileRef) => Promise<boolean>;
  readonly reveal: (file: DeidentifyFileRef) => Promise<boolean>;
  readonly stage: (file: File) => Promise<DeidentifyStageResult>;
  readonly workspace: (projectId: string) => Promise<DeidentifyWorkspace>;
  readonly scan: (
    projectId: string,
    paths?: ReadonlyArray<string>,
    signal?: AbortSignal,
  ) => Promise<DeidentifyWorkspace>;
  readonly policy: (request: DeidentifyPolicyRequest) => Promise<DeidentifyPolicy | null>;
  /** The words never hidden in a folder: read, added to, or taken from. */
  readonly rules: (request: DeidentifyRulesRequest) => Promise<DeidentifyRulesResult>;
  /**
   * Stops hiding words on this whole computer, or hides them again. `forbidden`: this device
   * may not change settings.
   */
  readonly everywhere: (
    action: "neverHide" | "hideAgain",
    words: string,
  ) => Promise<{ readonly ok: boolean; readonly reason?: PrivacyVaultRefusal | "forbidden" }>;
}

const FAILED = { ok: false, reason: "unavailable" } as const;

/** A request the way every other request to this computer's server is made. */
const send = async (pathWithQuery: string, init: RequestInit = {}): Promise<Response> => {
  const url = new URL(pathWithQuery, resolvePrimaryEnvironmentHttpUrl("/"));
  const token = await readDesktopPrimaryBearerToken();
  return fetch(url, {
    ...init,
    credentials: token === null ? "include" : "omit",
    headers: {
      ...(init.headers as Record<string, string> | undefined),
      ...(token === null ? {} : { authorization: `Bearer ${token}` }),
    },
  });
};

const post = (path: string, body: unknown, signal?: AbortSignal): Promise<Response> =>
  send(`${DEIDENTIFY_ROUTE_PREFIX}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    ...(signal ? { signal } : {}),
  });

const answerOf = async <Answer>(request: Promise<Response>, fallback: Answer): Promise<Answer> => {
  try {
    const response = await request;
    return response.ok ? ((await response.json()) as Answer) : fallback;
  } catch {
    return fallback;
  }
};

/** The name the server would give the copy, for a response a proxy stripped of its header. */
const copyNameOf = (file: DeidentifyFileRef): string => {
  const requested = file.kind === "workspace" ? file.path : (file.name ?? "");
  const base = requested.slice(
    Math.max(requested.lastIndexOf("/"), requested.lastIndexOf("\\")) + 1,
  );
  if (base === "") return "deidentified";
  const dot = base.lastIndexOf(".");
  return dot > 0 ? `${base.slice(0, dot)}.deidentified${base.slice(dot)}` : `${base}.deidentified`;
};

const fileNameOf = (response: Response, file: DeidentifyFileRef): string => {
  const header = response.headers.get("content-disposition") ?? "";
  const extended = /filename\*\s*=\s*UTF-8'[^']*'([^;]+)/iu.exec(header)?.[1]?.trim();
  if (extended !== undefined) {
    try {
      return decodeURIComponent(extended);
    } catch {
      // Falls through to the plain name.
    }
  }
  const plain = /filename\s*=\s*(?:"([^"]+)"|([^;\s]+))/iu.exec(header);
  return plain?.[1] ?? plain?.[2] ?? copyNameOf(file);
};

const saveBlob = (blob: Blob, name: string): void => {
  const address = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = address;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  // The download starts after the click's task: revoking now can cancel a large one.
  window.setTimeout(() => URL.revokeObjectURL(address), 60_000);
};

export const liveDeidentifyClient: DeidentifyClient = {
  inspect: (file, options) => {
    const { signal, ...body } = options ?? {};
    return answerOf<DeidentifyInspectResult>(post("/inspect", { file, ...body }, signal), FAILED);
  },
  update: (file, changes) =>
    answerOf<DeidentifyUpdateResult>(post("/layer/update", { file, changes }), FAILED),
  layout: (file, want) =>
    answerOf<DeidentifyOfficeLayoutResult>(post("/layout", { file, want }), FAILED),
  picture: async (url, revision) => {
    try {
      const response = await send(`${url}&rev=${encodeURIComponent(revision)}`);
      // A refusal comes back as JSON: only a picture is shown.
      if (!response.ok || !(response.headers.get("content-type") ?? "").startsWith("image/")) {
        return null;
      }
      return URL.createObjectURL(await response.blob());
    } catch {
      return null;
    }
  },
  download: async (file) => {
    try {
      const response = await post("/export", { file });
      // A refusal comes back as JSON: only the copy itself is saved.
      const type = response.headers.get("content-type") ?? "";
      if (!response.ok || type.startsWith("application/json")) return false;
      saveBlob(await response.blob(), fileNameOf(response, file));
      return true;
    } catch {
      return false;
    }
  },
  reveal: async (file) => (await answerOf(post("/reveal", { file }), { ok: false })).ok,
  stage: (file) =>
    answerOf<DeidentifyStageResult>(
      send(`${DEIDENTIFY_ROUTE_PREFIX}/stage?name=${encodeURIComponent(file.name)}`, {
        method: "POST",
        headers: { "content-type": "application/octet-stream" },
        body: file,
      }),
      FAILED,
    ),
  workspace: (projectId) =>
    answerOf<DeidentifyWorkspace>(
      send(`${DEIDENTIFY_ROUTE_PREFIX}/workspace?projectId=${encodeURIComponent(projectId)}`),
      FAILED,
    ),
  scan: (projectId, paths, signal) =>
    answerOf<DeidentifyWorkspace>(
      post("/workspace/scan", { projectId, ...(paths === undefined ? {} : { paths }) }, signal),
      FAILED,
    ),
  policy: (request) => answerOf<DeidentifyPolicy | null>(post("/workspace/policy", request), null),
  rules: (request) => answerOf<DeidentifyRulesResult>(post("/workspace/rules", request), FAILED),
  everywhere: (action, words) =>
    changeMaskedWords(action === "neverHide" ? "stopMaskingValue" : "maskAgainValue", words),
};

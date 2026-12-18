import * as NodeCrypto from "node:crypto";
import {
  finishAcceptedRead,
  processingFetch,
  processingScope,
  throwIfCheckStopped,
  waitForRead,
} from "./processing.ts";

import { hostOf, kindOfStatus } from "./providers/http.ts";
import { ProviderError } from "./providers/types.ts";
import { sanitizeIngestedText } from "./worker/sanitize.ts";

/** Turns an image or PDF into the text written in it. */
export interface Reader {
  readonly read: (bytes: Buffer, mediaType: string) => Promise<string>;
  /**
   * The text of an image together with where each word of it is. A reader without this cannot
   * support sending a redacted image; `layout` is checked by the caller (redaction/layout.ts).
   */
  readonly readLayout?: (bytes: Buffer, mediaType: string) => Promise<ReaderLayoutAnswer>;
  /**
   * Whether this reader accepts `application/pdf` directly with per-page word positions.
   * When `false` (image-only providers like Reducto and AWS Textract), PDFs are rendered to
   * page PNGs. Otherwise PDFs are sent natively (chunked when large) without PNG fallback.
   */
  readonly supportsPdfLayout?: boolean | undefined;
}

export interface ReaderLayoutAnswer {
  readonly text: string;
  readonly pages: number;
  /** Absent when the service gave no word positions. */
  readonly layout: unknown;
}

export interface RemoteReaderOptions {
  /** Base URL of a DoeDesk Cloud or self-hosted service. */
  readonly endpoint: string;
  readonly cloudAdmission?: boolean;
  readonly token?: string | undefined;
  readonly fetch?: typeof fetch | undefined;
  readonly sleep?: ((milliseconds: number) => Promise<void>) | undefined;
  /** False disables transient retries (e.g. connection health checks). Defaults to true. */
  readonly retry?: boolean | undefined;
  /** Told about each file the service read: its size, and the page count when the service says. */
  readonly onRead?: ((read: ReaderUsage) => void) | undefined;
}

export interface ReaderUsage {
  readonly mediaType: string;
  readonly bytes: number;
  readonly characters: number;
  readonly pages: number | undefined;
}

const RETRY_WAITS_MS = [500, 1500, 4000];
const TRANSIENT_STATUSES = new Set([408, 425, 429, 500, 502, 503, 504]);
const REQUEST_TIMEOUT_MS = 120_000;
const POLL_REQUEST_TIMEOUT_MS = 30_000;
const MAX_ASYNC_POLL_MS = 10 * 60 * 1000;

const defaultSleep = (milliseconds: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });

const retryDelayMs = (response: Response, fallbackMs: number): number => {
  const header = Number(response.headers.get("retry-after") ?? "");
  return Number.isFinite(header) && header > 0 ? Math.min(header * 1000, 10_000) : fallbackMs;
};

/**
 * Reading by DoeDesk Cloud or a self-hosted `/v1/ocr` service. Sends `Prefer: respond-async`
 * for PDFs and polls same-host `202` operations while staying compatible with synchronous `200`.
 */
export const makeRemoteReader = (options: RemoteReaderOptions): Reader => {
  const fetchImpl = options.fetch ?? fetch;
  const sleep = options.sleep ?? defaultSleep;
  const retryEnabled = options.retry !== false;
  const url = `${options.endpoint.replace(/\/+$/, "")}/v1/ocr`;
  const endpointHost = hostOf(url);
  const authHeaders: Readonly<Record<string, string>> = options.token
    ? { authorization: `Bearer ${options.token}` }
    : {};

  const fetchWithRetry = async (
    targetUrl: string,
    init: () => RequestInit,
    timeoutMs: number,
  ): Promise<Response> => {
    for (let attempt = 1; ; attempt += 1) {
      let response: Response;
      try {
        const request = init();
        response = await processingFetch(
          fetchImpl,
          targetUrl,
          request,
          timeoutMs,
          options.cloudAdmission && request.method === "POST"
            ? { lane: "ocr", characters: 0 }
            : undefined,
        );
      } catch (cause) {
        throwIfCheckStopped();
        const isTimeout = cause instanceof Error && cause.name === "TimeoutError";
        const delay = RETRY_WAITS_MS[attempt - 1];
        const canRetry = retryEnabled && delay !== undefined && (!isTimeout || attempt < 2);
        if (!canRetry) {
          throw new ProviderError(
            isTimeout
              ? "The reading service did not answer in time."
              : "The reading service could not be reached.",
            {
              kind: isTimeout ? "timeout" : "unreachable",
              host: endpointHost,
              transient: true,
              cause,
            },
          );
        }
        await sleep(delay);
        continue;
      }
      if (!TRANSIENT_STATUSES.has(response.status)) return response;
      throwIfCheckStopped();
      const delay = RETRY_WAITS_MS[attempt - 1];
      if (!retryEnabled || delay === undefined) return response;
      // Do not waste 6s retrying a monthly allowance exhaustion (HTTP 429 quota_exceeded).
      if (response.status === 429) {
        const peek = (await response
          .clone()
          .json()
          .catch(() => null)) as {
          readonly error?: { readonly code?: unknown };
        } | null;
        if (peek?.error?.code === "quota_exceeded") return response;
      }
      await response.arrayBuffer().catch(() => undefined);
      await sleep(retryDelayMs(response, delay));
    }
  };

  const parseAnswer = async (
    response: Response,
    byteCount: number,
    mediaType: string,
  ): Promise<ReaderLayoutAnswer> => {
    const body = (await response.json().catch(() => ({}))) as {
      readonly text?: unknown;
      readonly pages?: unknown;
      readonly layout?: unknown;
      readonly error?: { readonly message?: unknown };
    };
    if (!response.ok || typeof body.text !== "string") {
      const message =
        typeof body.error?.message === "string"
          ? body.error.message
          : `The reading service answered ${response.status}.`;
      // The status goes with the message: a caller tells a refused file from a service that is down.
      throw response.ok
        ? new ProviderError(message, { kind: "unreadable", host: endpointHost })
        : new ProviderError(message, {
            kind: kindOfStatus(response.status),
            status: response.status,
            host: endpointHost,
            transient: TRANSIENT_STATUSES.has(response.status),
          });
    }
    const pages = typeof body.pages === "number" ? body.pages : undefined;
    options.onRead?.({ mediaType, bytes: byteCount, characters: body.text.length, pages });
    return { text: body.text, pages: pages ?? 1, layout: body.layout };
  };

  const pollOperation = async (
    operationUrl: string,
    initialRetryMs: number,
    byteCount: number,
    mediaType: string,
  ): Promise<ReaderLayoutAnswer> => {
    const deadline = Date.now() + MAX_ASYNC_POLL_MS;
    let waitMs = initialRetryMs;
    while (Date.now() < deadline) {
      if (waitMs > 0) await sleep(waitMs);
      const response = await fetchWithRetry(
        operationUrl,
        () => ({ method: "GET", headers: authHeaders }),
        POLL_REQUEST_TIMEOUT_MS,
      );
      if (response.status === 202) {
        await response.arrayBuffer().catch(() => undefined);
        waitMs = retryDelayMs(response, 1000);
        continue;
      }
      return parseAnswer(response, byteCount, mediaType);
    }
    throw new ProviderError(
      "The reading service was still reading the document after ten minutes.",
      {
        kind: "timeout",
        host: endpointHost,
        transient: true,
      },
    );
  };

  const call = async (bytes: Buffer, mediaType: string, layout: boolean) => {
    const requestUrl = layout ? `${url}?layout=1` : url;
    const isPdf = mediaType.toLowerCase().includes("pdf");
    const response = await fetchWithRetry(
      requestUrl,
      () => ({
        method: "POST",
        headers: {
          "content-type": mediaType,
          ...(isPdf ? { prefer: "respond-async" } : {}),
          ...authHeaders,
        },
        body: new Uint8Array(bytes),
      }),
      REQUEST_TIMEOUT_MS,
    );
    if (response.status === 202) {
      const location = response.headers.get("operation-location");
      await response.arrayBuffer().catch(() => undefined);
      // Security: never send the account's bearer token to a host other than the configured endpoint.
      if (location === null || hostOf(location) !== endpointHost) {
        throw new ProviderError("The reading service returned no valid operation location.", {
          kind: "unreadable",
          host: endpointHost,
        });
      }
      const byteCount = bytes.length;
      const retryMs = retryDelayMs(response, 1000);
      return finishAcceptedRead(() => pollOperation(location, retryMs, byteCount, mediaType));
    }
    return parseAnswer(response, bytes.length, mediaType);
  };
  return {
    supportsPdfLayout: true,
    // Only plain reading is cleaned: a layout's word positions are offsets into its text as sent.
    read: async (bytes, mediaType) =>
      sanitizeIngestedText((await waitForRead(call(bytes, mediaType, false))).text),
    readLayout: (bytes, mediaType) => waitForRead(call(bytes, mediaType, true)),
  };
};

/** A conversation resends its attachments every turn; read each file once. */
export const cacheReader = (inner: Reader, maxEntries = 200): Reader => {
  const remember = <T>(read: (bytes: Buffer, mediaType: string) => Promise<T>) => {
    const cache = new Map<string, T>();
    // A stopped check cancels its own requests, never a different chat waiting on the same file.
    const pending = new WeakMap<object, Map<string, Promise<T>>>();
    return async (bytes: Buffer, mediaType: string): Promise<T> => {
      throwIfCheckStopped();
      const key = mediaType + ":" + NodeCrypto.createHash("sha256").update(bytes).digest("base64");
      const cached = cache.get(key);
      if (cached !== undefined) return cached;
      const scope = processingScope() ?? cache;
      let active = pending.get(scope);
      if (!active) {
        active = new Map();
        pending.set(scope, active);
      }
      const running = active.get(key);
      if (running) return running;
      const result = read(bytes, mediaType).then((answer) => {
        throwIfCheckStopped();
        cache.set(key, answer);
        if (cache.size > maxEntries) {
          const oldest = cache.keys().next().value;
          if (oldest !== undefined) cache.delete(oldest);
        }
        return answer;
      });
      active.set(key, result);
      try {
        return await result;
      } finally {
        active.delete(key);
      }
    };
  };
  const readLayout = inner.readLayout;
  return {
    read: remember(inner.read),
    ...(readLayout === undefined ? {} : { readLayout: remember(readLayout) }),
    ...(inner.supportsPdfLayout === undefined
      ? {}
      : { supportsPdfLayout: inner.supportsPdfLayout }),
  };
};

import * as NodeCrypto from "node:crypto";
import * as NodeAsyncHooks from "node:async_hooks";
import * as NodeTimersPromises from "node:timers/promises";

interface Check {
  readonly signal: AbortSignal;
  readonly waiting?: (delta: number) => void;
}

// Scope to one check, not the shared reader or detector: several chats can use them together.
const checks = new NodeAsyncHooks.AsyncLocalStorage<Check>();
export const withProcessingCheck = <T>(check: Check, work: () => Promise<T>) =>
  checks.run(check, work);
export const processingScope = () => checks.getStore();
export const throwIfCheckStopped = () => checks.getStore()?.signal.throwIfAborted();

// Stop releases the chat immediately. A PDF already submitted can still return a 202:
// the final poll is what releases its Cloud slot, so only polling outlives the check.
export const finishAcceptedRead = <T>(poll: () => Promise<T>) => checks.exit(poll);

export function waitForRead<T>(result: Promise<T>): Promise<T> {
  const signal = checks.getStore()?.signal;
  if (!signal) return result;
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(signal.reason);
    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) stop();
    void result.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });
}

export async function processingFetch(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
  admission?: { lane: "ocr" | "detection"; characters: number },
): Promise<Response> {
  const check = checks.getStore();
  const send = (ticket?: string) => {
    check?.signal.throwIfAborted();
    const headers = ticket ? new Headers(init.headers) : undefined;
    if (ticket) headers?.set("x-doedesk-ticket", ticket);
    const timeout = AbortSignal.timeout(timeoutMs);
    const submittedPdf = headers?.get("prefer") === "respond-async";
    return fetchImpl(url, {
      ...init,
      ...(headers ? { headers } : {}),
      signal: check && !submittedPdf ? AbortSignal.any([timeout, check.signal]) : timeout,
    });
  };
  if (!check || !admission) return send();

  const signal = check.signal;
  const endpoint = url.replace(/\/v1\/(?:detect|ocr)(?:\?.*)?$/, "/v1/processing");
  const headers = new Headers({ "content-type": "application/json" });
  const auth = new Headers(init.headers).get("authorization");
  if (auth) headers.set("authorization", auth);
  let ticket: string | undefined;
  const reserve = (cancel = false) => {
    const timeout = AbortSignal.timeout(8_000);
    return fetchImpl(endpoint, {
      method: "POST",
      redirect: "error",
      headers,
      body: JSON.stringify({ ...admission, ticket, cancel }),
      signal: cancel ? timeout : AbortSignal.any([signal, timeout]),
    });
  };
  let waiting = false;
  let failures = 0;
  let interval = 300;
  try {
    for (;;) {
      signal.throwIfAborted();
      let reply: Response;
      try {
        reply = await reserve();
      } catch (error) {
        if (!ticket || ++failures > 3) throw error;
        await NodeTimersPromises.setTimeout(1000, undefined, { signal });
        continue;
      }
      if (ticket && [502, 503, 504].includes(reply.status) && ++failures <= 3) {
        await reply.body?.cancel();
        await NodeTimersPromises.setTimeout(1000, undefined, { signal });
        continue;
      }
      failures = 0;
      // Older servers still do the full protected operation under their original limits.
      if (reply.status === 404) {
        await reply.body?.cancel();
        return send();
      }
      if (!reply.ok) return reply;
      const result = (await reply.json()) as { state?: unknown; ticket?: unknown };
      if (result.state === "expired" || result.state === "full") {
        ticket = undefined;
      } else {
        if (
          (result.state !== "waiting" && result.state !== "ready") ||
          typeof result.ticket !== "string" ||
          !/^[a-f0-9-]{36}$/i.test(result.ticket)
        ) {
          throw new Error("Invalid processing reservation.");
        }
        ticket = result.ticket;
        if (result.state === "ready") {
          const granted = ticket;
          ticket = undefined;
          return send(granted);
        }
      }
      if (!waiting) {
        waiting = true;
        check.waiting?.(1);
      }
      await NodeTimersPromises.setTimeout(interval + NodeCrypto.randomInt(150), undefined, {
        signal,
      });
      interval = Math.min(1500, interval * 2);
    }
  } finally {
    if (waiting) check.waiting?.(-1);
    // A dropped connection is also safe: the server expires unclaimed reservations.
    if (ticket) {
      void reserve(true)
        .then((response) => response.body?.cancel())
        .catch(() => {});
    }
  }
}

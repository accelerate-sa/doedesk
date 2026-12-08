import { ORCHESTRATION_PROTOCOL_HEADER } from "@t3tools/contracts";

export const browserApiCorsAllowedMethods = ["GET", "POST", "OPTIONS"] as const;
export const browserApiCorsAllowedHeaders = [
  "authorization",
  "b3",
  "traceparent",
  "content-type",
  "content-encoding",
  "dpop",
  "if-none-match",
  "if-modified-since",
  ORCHESTRATION_PROTOCOL_HEADER,
] as const;
/**
 * Chromium hides response headers outside the CORS safelist from script. The packaged desktop
 * renderer (`doedesk://app`) is always cross-origin to the local server, so a download that reads
 * its file name from Content-Disposition fails there unless the header is exposed.
 */
export const browserApiCorsExposedHeaders = ["etag", "content-disposition"] as const;

export const DESKTOP_RENDERER_ORIGINS = ["doedesk://app", "doedesk-dev://app"] as const;

/** MCP refuses every browser Origin with 403, so the browser CORS layer must not answer for it. */
export const MCP_HTTP_PATH = "/mcp";

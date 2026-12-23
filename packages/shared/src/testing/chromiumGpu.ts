// oxlint-disable effecttsgo/node-builtin-import -- read by a Vite config and by test setup, outside any Effect runtime.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as HostProcess from "../HostProcess.ts";

/**
 * What a test adds to launch Playwright's Chromium. On macOS its separate GPU process may be
 * refused its own files on an external disk, and the first frame then ends the whole browser.
 * Looks at the folder of browsers: `executablePath()` names a build that need not be installed.
 * `T3_TEST_CHROMIUM_IN_PROCESS_GPU=1` forces the workaround.
 */
export function chromiumTestArgs(): string[] {
  if (HostProcess.Platform.defaultValue() !== "darwin" || process.env.CI) return [];
  const browsers =
    process.env.PLAYWRIGHT_BROWSERS_PATH ??
    NodePath.join(NodeOS.homedir(), "Library/Caches/ms-playwright");
  const device = (path: string) => NodeFS.statSync(path, { throwIfNoEntry: false })?.dev;
  const browserDevice = device(browsers);
  const external = browserDevice !== undefined && browserDevice !== device("/");
  return external || process.env.T3_TEST_CHROMIUM_IN_PROCESS_GPU === "1"
    ? ["--in-process-gpu"]
    : [];
}

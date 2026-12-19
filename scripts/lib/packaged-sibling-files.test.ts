// oxlint-disable effecttsgo/node-builtin-import -- The packaging fixture writes a real server bundle and checks native paths.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { createPackage } from "@electron/asar";
import { assert, describe, it } from "vite-plus/test";

import { missingSiblingFiles } from "./packaged-sibling-files.ts";

const archiveOf = async (files: Readonly<Record<string, string>>) => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "siblings-"));
  for (const [name, text] of Object.entries(files)) {
    const file = NodePath.join(root, "app", name);
    NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true });
    NodeFS.writeFileSync(file, text);
  }
  const archive = NodePath.join(root, "app.asar");
  await createPackage(NodePath.join(root, "app"), archive);
  return {
    archive,
    [Symbol.dispose]: () => NodeFS.rmSync(root, { recursive: true, force: true }),
  };
};

describe("files the packaged server names beside itself", () => {
  it("names the one the archive does not hold, and none that it holds", async () => {
    using packaged = await archiveOf({
      "apps/server/dist/bin.mjs": "export {};",
      "apps/server/dist/worker.mjs": "export {};",
      "apps/server/dist/chunk-1.mjs": [
        'const forwarder = fileURLToPath(new URL("./sandboxForwarder.mjs", import.meta.url));',
        'const worker = new URL("./worker.mjs", import.meta.url);',
        // From source or from the bundle: only the bundle's arm is the packaged app's.
        'const entry = new URL(import.meta.url.endsWith(".ts") ? "../bin.ts" : "./bin.mjs", import.meta.url);',
      ].join("\n"),
      // A dependency's own files are its own concern.
      "node_modules/lib/dist/index.mjs": 'new URL("./absent.wasm", import.meta.url);',
    });
    assert.deepStrictEqual(missingSiblingFiles(packaged.archive), [
      "/apps/server/dist/chunk-1.mjs names ./sandboxForwarder.mjs",
    ]);
  });
});

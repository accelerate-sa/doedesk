// oxlint-disable effecttsgo/node-builtin-import -- The rules are exercised against real files in a temporary folder.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import type { DeidentifyFileRef, DeidentifyLayer } from "@t3tools/contracts";
import {
  type DeidentifyContext,
  type Detector,
  patternDetector,
  Pseudonymizer,
  Vault,
} from "@t3tools/privacy-gateway";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as Scope from "effect/Scope";

import * as Deidentification from "./DeidentificationService.ts";

// Every name and number here is made up.
const IBAN = "SA0380000000608010167519";
const PROJECT = "project-1";
const NAMES = ["Sami Alharbi", "Riyadh"];

/** Finds the made-up names where they are written exactly so, as a name service would. */
const names: Detector = {
  detect: async (texts) => {
    const fixed = await patternDetector.detect(texts);
    return texts.map((text, index) => [
      ...(fixed[index] ?? []),
      ...NAMES.flatMap((name) =>
        [...text.matchAll(new RegExp(`\\b${name}\\b`, "gu"))].map((match) => ({
          start: match.index,
          end: match.index + name.length,
          kind: name === "Riyadh" ? ("LOCATION" as const) : ("PERSON" as const),
        })),
      ),
    ]);
  },
};

interface Fixture {
  readonly service: Deidentification.DeidentificationService["Service"];
  readonly vault: Vault;
  readonly write: (path: string, content: string) => void;
  readonly file: (path: string) => DeidentifyFileRef;
}

const withService = <A, E>(use: (fixture: Fixture) => Effect.Effect<A, E, Scope.Scope>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "rules-project-" });
    const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "rules-state-" });
    const vault = new Vault(NodePath.join(stateDir, "vault.json"));
    const context: DeidentifyContext = { pseudonymizer: new Pseudonymizer(vault, names) };
    const sources = Layer.succeed(Deidentification.DeidentificationSources, {
      stateDir,
      attachmentsDir: NodePath.join(stateDir, "attachments"),
      context: Effect.succeed(context),
      projectRoot: (projectId) => Effect.succeed(projectId === PROJECT ? root : undefined),
      reveal: () => Effect.succeed(true),
    });
    const service = yield* Deidentification.DeidentificationService.pipe(
      Effect.provide(Deidentification.layerWithSources.pipe(Layer.provide(sources))),
    );
    return yield* use({
      service,
      vault,
      write: (path, content) => NodeFS.writeFileSync(NodePath.join(root, path), content),
      file: (path) => ({ kind: "workspace", projectId: PROJECT, path }),
    });
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

const said = (layer: DeidentifyLayer): ReadonlyArray<string> =>
  layer.items
    .toSorted((left, right) =>
      left.target.type === "text" && right.target.type === "text"
        ? left.target.start - right.target.start
        : 0,
    )
    .map(
      (item) => `${item.preview}:${item.action}${item.rule === undefined ? "" : `:${item.rule}`}`,
    );

const textOf = (copy: Option.Option<{ readonly bytes: Buffer }>): string =>
  Option.isSome(copy) ? copy.value.bytes.toString("utf8") : "(no copy)";

describe("DeidentificationService: deciding by value", () => {
  it.effect("hides words wherever they stand, in this file and in files checked before", () =>
    withService(({ service, write, file, vault }) =>
      Effect.gen(function* () {
        const brief = "Project Sidr closes in May. Sami Alharbi leads PROJECT SIDR.\n";
        write("brief.txt", brief);
        write("exhibit.txt", `Pay ${IBAN} for project sidr.\n`);
        // The exhibit was reviewed before the words were named.
        const before = yield* service.updateLayer({
          file: file("exhibit.txt"),
          changes: [{ type: "setReviewState", state: "reviewed" }],
        });
        assert.deepStrictEqual(said(before), [`${IBAN}:mask`]);

        const hidden = yield* service.updateLayer({
          file: file("brief.txt"),
          changes: [{ type: "hideValue", phrase: " Project Sidr ", action: "redact" }],
        });
        assert.deepStrictEqual(said(hidden), [
          "Project Sidr:redact:hide",
          "Sami Alharbi:mask",
          "PROJECT SIDR:redact:hide",
        ]);
        // One value, whatever its case here.
        assert.strictEqual(new Set(hidden.items.map((item) => item.value)).size, 2);
        assert.isTrue(vault.isPinned("project sidr"));

        const exhibit = yield* service.found({ file: file("exhibit.txt") });
        assert.deepStrictEqual(said(exhibit.layer), [`${IBAN}:mask`, "project sidr:mask:hide"]);
        assert.strictEqual(exhibit.layer.reviewState, "reviewed");
        const sent = textOf(yield* service.copyForChat(file("exhibit.txt")));
        assert.notInclude(sent.toLowerCase(), "sidr");
        assert.notInclude(sent, IBAN);
      }),
    ),
  );

  it.effect("takes a part of a name for the kind of the name it is part of", () =>
    withService(({ service, write, file, vault }) =>
      Effect.gen(function* () {
        write("brief.txt", "Sami Alharbi wrote. Alharbi signed.\n");
        const hidden = yield* service.updateLayer({
          file: file("brief.txt"),
          changes: [{ type: "hideValue", phrase: "Alharbi", action: "mask" }],
        });
        assert.deepStrictEqual(said(hidden), ["Sami Alharbi:mask", "Alharbi:mask:hide"]);
        assert.strictEqual(hidden.items.find((item) => item.preview === "Alharbi")?.kind, "PERSON");
        assert.match(vault.pin("OTHER", "Alharbi"), /^DOE_PERSON_/u);
      }),
    ),
  );

  it.effect("refuses words too short to name anything", () =>
    withService(({ service, write, file }) =>
      Effect.gen(function* () {
        write("brief.txt", "An example.\n");
        const refused = yield* Effect.flip(
          service.updateLayer({
            file: file("brief.txt"),
            changes: [{ type: "hideValue", phrase: "an", action: "mask" }],
          }),
        );
        assert.strictEqual(refused.reason, "invalid");
      }),
    ),
  );

  it.effect("decides every mention of a value with one choice", () =>
    withService(({ service, write, file }) =>
      Effect.gen(function* () {
        write("note.txt", "Sami Alharbi wrote. SAMI ALHARBI signed. From Riyadh.\n");
        const found = yield* service.found({ file: file("note.txt") });
        const value = found.layer.items.find((item) => item.preview === "Sami Alharbi")?.value;
        const kept = yield* service.updateLayer({
          file: file("note.txt"),
          changes: [{ type: "setValueAction", value: value ?? "", action: "keep" }],
        });
        assert.deepStrictEqual(said(kept), [
          "Sami Alharbi:keep",
          "SAMI ALHARBI:keep",
          "Riyadh:mask",
        ]);
      }),
    ),
  );
});

describe("DeidentificationService: words never hidden in a folder", () => {
  it.effect("takes words only, and never a detail of a fixed form", () =>
    withService(({ service, vault }) =>
      Effect.gen(function* () {
        const add = (phrase: string) =>
          service.rules({ projectId: PROJECT, change: { type: "neverHide", phrase } });
        assert.deepStrictEqual(yield* add(IBAN), { ok: false, reason: "fixedFormat" });
        assert.deepStrictEqual(yield* add("a@b.example"), { ok: false, reason: "fixedFormat" });
        assert.deepStrictEqual(yield* add("ok"), { ok: false, reason: "tooShort" });
        assert.deepStrictEqual(yield* add("2026"), { ok: false, reason: "tooShort" });
        // A number no local pattern knows, such as a passport's or a case's, is still a number.
        assert.deepStrictEqual(yield* add("A12345678"), { ok: false, reason: "fixedFormat" });
        assert.deepStrictEqual(yield* add("Case 4471/2026"), { ok: false, reason: "fixedFormat" });
        // What was already taken for such a detail stays one, whatever it looks like.
        vault.tokenFor("ID", "QX-77-B");
        assert.deepStrictEqual(yield* add("QX-77-B"), { ok: false, reason: "fixedFormat" });
        assert.deepStrictEqual(yield* add("Vision 2030"), { ok: true, neverHide: ["Vision 2030"] });
        yield* service.rules({
          projectId: PROJECT,
          change: { type: "hideAgain", phrase: "vision 2030" },
        });
        assert.deepStrictEqual(
          yield* service.rules({
            projectId: "another",
            change: { type: "neverHide", phrase: "Riyadh" },
          }),
          { ok: false, reason: "missing" },
        );
        assert.deepStrictEqual(yield* service.rules({ projectId: PROJECT }), {
          ok: true,
          neverHide: [],
        });
      }),
    ),
  );

  it.effect("keeps them in the folder's files, shows where, and hides them again on request", () =>
    withService(({ service, write, file }) =>
      Effect.gen(function* () {
        write("note.txt", "Sami Alharbi wrote from Riyadh. RIYADH again.\n");
        write("unopened.txt", "From Riyadh.\n");
        const before = yield* service.updateLayer({
          file: file("note.txt"),
          changes: [{ type: "setReviewState", state: "reviewed" }],
        });
        assert.deepStrictEqual(said(before), ["Sami Alharbi:mask", "Riyadh:mask", "RIYADH:mask"]);
        const decisions = yield* service.decisions(PROJECT);
        const stamp = decisions("note.txt");
        const unopened = decisions("unopened.txt");
        assert.isDefined(unopened);

        assert.deepStrictEqual(
          yield* service.rules({
            projectId: PROJECT,
            change: { type: "neverHide", phrase: "Riyadh" },
          }),
          { ok: true, neverHide: ["Riyadh"] },
        );
        // The same words again are one entry.
        assert.deepStrictEqual(
          yield* service.rules({
            projectId: PROJECT,
            change: { type: "neverHide", phrase: "riyadh" },
          }),
          { ok: true, neverHide: ["riyadh"] },
        );
        assert.deepStrictEqual(yield* service.neverHidden(PROJECT), ["riyadh"]);

        // What a chat was given is made again: for a file opened here, and one never opened.
        const after = yield* service.decisions(PROJECT);
        assert.notStrictEqual(after("note.txt"), stamp);
        assert.notStrictEqual(after("unopened.txt"), unopened);

        const kept = yield* service.found({ file: file("note.txt") });
        assert.deepStrictEqual(said(kept.layer), [
          "Sami Alharbi:mask",
          "Riyadh:keep:keep",
          "RIYADH:keep:keep",
        ]);
        assert.strictEqual(kept.layer.reviewState, "reviewed");
        const sent = textOf(yield* service.copyForChat(file("note.txt")));
        assert.include(sent, "from Riyadh. RIYADH again.");
        assert.notInclude(sent, "Sami");

        yield* service.rules({
          projectId: PROJECT,
          change: { type: "hideAgain", phrase: "Riyadh" },
        });
        assert.deepStrictEqual(yield* service.neverHidden(PROJECT), []);
        const again = yield* service.found({ file: file("note.txt") });
        assert.deepStrictEqual(said(again.layer), said(before));
      }),
    ),
  );

  it.effect("gives way when the person then hides the same words everywhere", () =>
    withService(({ service, write, file }) =>
      Effect.gen(function* () {
        write("note.txt", "Sami Alharbi wrote from Riyadh. RIYADH again.\n");
        yield* service.rules({
          projectId: PROJECT,
          change: { type: "neverHide", phrase: "Riyadh" },
        });
        const kept = yield* service.found({ file: file("note.txt") });
        assert.deepStrictEqual(said(kept.layer), [
          "Sami Alharbi:mask",
          "Riyadh:keep:keep",
          "RIYADH:keep:keep",
        ]);
        // The later decision stands: the words leave the folder's list, and are hidden.
        const hidden = yield* service.updateLayer({
          file: file("note.txt"),
          changes: [{ type: "hideValue", phrase: "riyadh", action: "mask" }],
        });
        assert.deepStrictEqual(said(hidden), [
          "Sami Alharbi:mask",
          "Riyadh:mask:hide",
          "RIYADH:mask:hide",
        ]);
        assert.deepStrictEqual(yield* service.neverHidden(PROJECT), []);
        const sent = textOf(yield* service.copyForChat(file("note.txt")));
        assert.notMatch(sent, /riyadh/iu);
      }),
    ),
  );

  it.effect("keeps the folder's review settings when its words change", () =>
    withService(({ service }) =>
      Effect.gen(function* () {
        yield* service.policy({ projectId: PROJECT, policy: { defaultMode: "redact" } });
        yield* service.rules({
          projectId: PROJECT,
          change: { type: "neverHide", phrase: "Riyadh" },
        });
        yield* service.policy({ projectId: PROJECT, policy: { requireReviewBeforeAi: true } });
        assert.deepStrictEqual(yield* service.neverHidden(PROJECT), ["Riyadh"]);
        const policy = yield* service.policy({ projectId: PROJECT });
        assert.strictEqual(policy.defaultMode, "redact");
        assert.strictEqual(policy.requireReviewBeforeAi, true);
      }),
    ),
  );
});

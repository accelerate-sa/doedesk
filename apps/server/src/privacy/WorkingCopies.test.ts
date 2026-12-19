// oxlint-disable effecttsgo/node-builtin-import -- The working copy and its confinement use native filesystem paths and synchronous checks.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  type ChatAttachment,
  ChatAttachmentId,
  pastedSecretReference,
  GENERAL_PROTECTION,
  EXTRA_PROTECTION,
  ProjectId,
  ThreadId,
  type ChatPrivacyMode,
  type RuntimeMode,
} from "@t3tools/contracts";
import {
  type DeidentifyContext,
  type Detector,
  DetectorUnavailableError,
  NOTICE_FILE,
  Pseudonymizer,
  REDACTED_LABEL,
  trackCarriedConfig,
  trackedCarriedConfig,
  Vault,
} from "@t3tools/privacy-gateway";
import { workingCopyAt } from "@t3tools/provider-core/server/workingCopy";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";

import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import {
  createAttachmentId,
  createPendingAttachmentId,
  resolveAttachmentPath,
} from "../attachmentStore.ts";
import { carryInCopies } from "./copySessions.ts";
import * as Deidentification from "./DeidentificationService.ts";
import { carriedConfigOf } from "./ToolConfinement.ts";
import * as WorkingCopies from "./WorkingCopies.ts";

const NAME = "Marta Kowalczyk";
const THREAD = ThreadId.make("thread-1");
const PROJECT = "project-1";

/** Finds the one made-up name, wherever it stands. */
const detector: Detector = {
  detect: (texts) =>
    Promise.resolve(
      texts.map((text) => {
        const spans = [];
        for (let at = text.indexOf(NAME); at !== -1; at = text.indexOf(NAME, at + 1)) {
          spans.push({ start: at, end: at + NAME.length, kind: "PERSON" as const });
        }
        return spans;
      }),
    ),
};

interface Fixture {
  readonly copies: WorkingCopies.WorkingCopies["Service"];
  readonly real: string;
  readonly vault: Vault;
  readonly noted: Array<{
    readonly replaced?: ReadonlyArray<string>;
    readonly refused?: number;
    readonly withheld?: number;
    readonly removed?: boolean;
  }>;
  readonly put: (path: string, content: string) => void;
  readonly read: (path: string) => string;
  readonly place: (
    mode: ChatPrivacyMode,
    driver?: string,
    runtimeMode?: RuntimeMode,
  ) => ReturnType<WorkingCopies.WorkingCopies["Service"]["placeFor"]>;
  /** The service as a server started again finds it: the same folders, nothing in memory. */
  readonly restarted: Effect.Effect<WorkingCopies.WorkingCopies["Service"], never, Scope.Scope>;
  /** The De-identification Studio's own service over the same folder and vault. */
  readonly studio: Deidentification.DeidentificationService["Service"];
}

const withService = <A, E>(
  use: (fixture: Fixture) => Effect.Effect<A, E, Scope.Scope>,
  options: {
    readonly ready?: boolean;
    readonly beforeReview?: () => Effect.Effect<void>;
    /** The detection service cannot be reached. */
    readonly detectionDown?: boolean;
    /** Where copies are made, when not a folder of the test's own. */
    readonly copyRoot?: (root: string) => string;
    /** Files a person reviewed, by path: the reviewed copy and what they redacted in it. */
    readonly reviewed?: Readonly<
      Record<string, { readonly text: string; readonly redacted: ReadonlyArray<string> }>
    >;
  } = {},
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = NodeFS.realpathSync(yield* fs.makeTempDirectoryScoped({ prefix: "copies-" }));
    const real = NodePath.join(root, "real");
    NodeFS.mkdirSync(real);
    const vault = new Vault();
    const context: DeidentifyContext = {
      pseudonymizer: new Pseudonymizer(
        vault,
        options.detectionDown === true
          ? {
              detect: () =>
                Promise.reject(new DetectorUnavailableError("Detection could not be reached.")),
            }
          : detector,
      ),
    };
    const noted: Fixture["noted"] = [];
    const studio = yield* Deidentification.DeidentificationService.pipe(
      Effect.provide(
        Deidentification.layerWithSources.pipe(
          Layer.provide(
            Layer.succeed(Deidentification.DeidentificationSources, {
              stateDir: NodePath.join(root, "studio"),
              attachmentsDir: NodePath.join(root, "attachments"),
              context: Effect.succeed(context),
              projectRoot: (projectId) => Effect.succeed(projectId === PROJECT ? real : undefined),
              reveal: () => Effect.succeed(true),
            }),
          ),
        ),
      ),
    );
    const sources = Layer.succeed(WorkingCopies.WorkingCopySources, {
      stateDir: NodePath.join(root, "state"),
      copyRoot: options.copyRoot?.(root) ?? NodePath.join(root, "c"),
      attachmentsDir: NodePath.join(root, "attachments"),
      masking: (driver) =>
        Effect.succeed(
          driver === "claudeAgent" || driver === "codex"
            ? { kind: "copy" as const }
            : driver === "direct"
              ? { kind: "off" as const }
              : { kind: "unconfinable" as const, reason: "operatingSystem" as const },
        ),
      context: Effect.succeed(options.ready === false ? undefined : context),
      projectRoot: (projectId) => Effect.succeed(projectId === PROJECT ? real : undefined),
      ...(options.reviewed === undefined
        ? {
            decisions: studio.decisions,
            neverHidden: studio.neverHidden,
            protection: (projectId: string) =>
              studio.policy({ projectId }).pipe(Effect.map((p) => p.protection)),
          }
        : {}),
      reviewed: (file) => {
        if (options.reviewed === undefined) {
          const review = WorkingCopies.reviewedBy(studio)(file);
          return options.beforeReview ? Effect.andThen(options.beforeReview(), review) : review;
        }
        const copy = options.reviewed[file.path];
        return Effect.succeed(
          copy === undefined
            ? undefined
            : { bytes: Buffer.from(copy.text), redacted: copy.redacted },
        );
      },
      noteTurn: (_threadId, part) => Effect.sync(() => void noted.push(part)),
    });
    const started = WorkingCopies.WorkingCopies.pipe(
      Effect.provide(Layer.fresh(WorkingCopies.layer).pipe(Layer.provide(sources))),
    );
    const copies = yield* started;
    return yield* use({
      studio,
      restarted: started,
      copies,
      real,
      vault,
      noted,
      put: (path, content) => {
        NodeFS.mkdirSync(NodePath.dirname(NodePath.join(real, path)), { recursive: true });
        NodeFS.writeFileSync(NodePath.join(real, path), content);
      },
      read: (path) => NodeFS.readFileSync(NodePath.join(real, path), "utf8"),
      place: (mode, driver = "claudeAgent", runtimeMode) =>
        copies.placeFor({ threadId: THREAD, projectId: PROJECT, real, mode, driver, runtimeMode }),
    });
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

describe("WorkingCopies", () => {
  it.effect("gives a masked chat an empty copy and leaves an unmasked one in its folder", () =>
    withService(
      Effect.fn(function* ({ copies, place, real }) {
        assert.isUndefined(yield* place("unmasked"));
        // A provider the person uses without masking works in the real folder whatever the mode.
        assert.isUndefined(yield* place("masked", "direct"));
        assert.isUndefined(copies.ofThread(THREAD));
        // A tool that cannot be kept in a copy here gets no folder at all for a masked or a
        // redacted chat: the turn is not sent. Unmasked is the person's own choice.
        for (const mode of ["masked", "redacted"] as const) {
          const refused = yield* Effect.flip(place(mode, "opencode"));
          assert.strictEqual(refused.reason, "toolNotConfinable");
          // The seam's own reason goes with the refusal, for a client to word.
          assert.strictEqual(refused.confinement, "operatingSystem");
          assert.include(
            refused.message,
            "on this operating system yet, so your message was not sent",
          );
        }
        assert.isUndefined(yield* place("unmasked", "opencode"));
        assert.isUndefined(copies.ofThread(THREAD));

        const copy = yield* place("masked");
        assert.isDefined(copy);
        assert.deepStrictEqual(NodeFS.readdirSync(copy?.work ?? ""), [NOTICE_FILE]);
        assert.notInclude(copy?.work ?? "", "real");
        assert.strictEqual(copy?.real, real);
        // The adapters find the copy by the folder they are about to start in.
        assert.strictEqual(workingCopyAt(copy?.work)?.threadId, THREAD);
        assert.isUndefined(workingCopyAt(real));
        // The same chat, the same mode: the same folder.
        assert.strictEqual((yield* place("masked"))?.work, copy?.work);
      }),
    ),
  );

  it.effect("adds a file whose mention ends a sentence", () =>
    withService(
      Effect.fn(function* ({ copies, place, put }) {
        put("customers.csv", "id,total\n1,4200\n");
        put("notes.md", "Call back on Monday.\n");
        put("v1.2.", "a name that ends in a full stop\n");
        const copy = yield* place("masked");
        const prepared = yield* copies.prepareTurn({
          threadId: THREAD,
          text: "Compare @customers.csv and @notes.md. Then (see @v1.2.) stop, not @missing.md.",
          attachments: [],
        });

        // The full stop stays the sentence's; a name that really ends in one is taken whole.
        assert.strictEqual(
          prepared.text,
          "Compare `customers.csv` and `notes.md`. Then (see `v1.2.`) stop, not @missing.md.",
        );
        for (const name of ["customers.csv", "notes.md", "v1.2."]) {
          assert.isTrue(NodeFS.existsSync(NodePath.join(copy?.work ?? "", name)), name);
        }
        assert.deepStrictEqual(
          (yield* copies.status(THREAD)).items.map((item) => item.path),
          ["customers.csv", "notes.md", "v1.2."],
        );
      }),
    ),
  );

  it.effect("hands the agent a masked message, and only the files the message names", () =>
    withService(
      Effect.fn(function* ({ copies, place, put, vault, noted }) {
        put(`cases/${NAME}/notes.txt`, `Client: ${NAME}\n`);
        put("cases/other/private.txt", "never named\n");
        const copy = yield* place("masked");
        const prepared = yield* copies.prepareTurn({
          threadId: THREAD,
          text: `Summarise @"cases/${NAME}/notes.txt" for ${NAME}.`,
          attachments: [],
        });

        const person = vault.entries().find((entry) => entry.kind === "PERSON")?.token ?? "";
        assert.strictEqual(prepared.inCopy, true);
        assert.strictEqual(prepared.text, `Summarise \`cases/${person}/notes.txt\` for ${person}.`);
        assert.strictEqual(
          NodeFS.readFileSync(
            NodePath.join(copy?.work ?? "", "cases", person, "notes.txt"),
            "utf8",
          ),
          `Client: ${person}\n`,
        );
        assert.isFalse(NodeFS.existsSync(NodePath.join(copy?.work ?? "", "cases", "other")));
        assert.deepStrictEqual(noted.at(-1), {
          replaced: [person, person],
          withheld: 0,
          removed: false,
        });

        // A tool of the app's own runs with the values and answers with stand-ins.
        assert.deepStrictEqual(copies.forTool(THREAD, { prompt: `Call ${person}` }), {
          prompt: `Call ${NAME}`,
        });
        assert.deepStrictEqual(
          yield* copies.maskDeep(THREAD, { rows: [`${NAME} called`], id: "t-1" }),
          { rows: [`${person} called`], id: "t-1" },
        );
        // A chat this one's agent starts is given the same files, and nothing it names itself.
        const helper = ThreadId.make("thread-helper");
        const helperCopy = yield* copies.placeFor({
          threadId: helper,
          projectId: PROJECT,
          real: copy?.real ?? "",
          mode: "masked",
          driver: "codex",
        });
        yield* copies.prepareTurn({
          threadId: helper,
          text: "Read the notes.",
          attachments: [],
          fromThreadId: THREAD,
        });
        assert.isTrue(
          NodeFS.existsSync(NodePath.join(helperCopy?.work ?? "", "cases", person, "notes.txt")),
        );
        assert.isFalse(NodeFS.existsSync(NodePath.join(helperCopy?.work ?? "", "cases", "other")));

        const status = yield* copies.status(THREAD);
        assert.deepStrictEqual(status.items, [
          { path: `cases/${NAME}/notes.txt`, kind: "file", files: 1, withheld: 0, reviewed: 0 },
        ]);
        // What the person reads has their own names and their own folder in it again.
        const shown = copies
          .display(THREAD)
          ?.text(`Read ${copy?.work}/cases/${person}/notes.txt about ${person}`);
        assert.strictEqual(shown, `Read ${copy?.real}/cases/${NAME}/notes.txt about ${NAME}`);
      }),
    ),
  );

  it.effect(
    "redacts everywhere in a chat a value the person redacted in one of its files, and never puts it back",
    () =>
      withService(
        Effect.fn(function* ({ copies, place, put, vault }) {
          // The person reviewed `a.txt` and redacted the name there. `b.txt` holds the same
          // name and nobody reviewed it: by detection alone it would get a stand-in.
          put("a.txt", `Client: ${NAME}\n`);
          put("b.txt", `Invoice for ${NAME}, due Monday.\n`);
          const copy = yield* place("masked");
          const prepared = yield* copies.prepareTurn({
            threadId: THREAD,
            text: `Compare @a.txt and @b.txt for ${NAME}.`,
            attachments: [],
          });
          const read = (name: string) =>
            NodeFS.readFileSync(NodePath.join(copy?.work ?? "", name), "utf8");

          assert.strictEqual(read("a.txt"), "Client: [REDACTED]\n");
          // The second file, the person's own message and a tool's answer: the label, no stand-in.
          assert.strictEqual(read("b.txt"), "Invoice for [REDACTED], due Monday.\n");
          assert.strictEqual(prepared.text, "Compare `a.txt` and `b.txt` for [REDACTED].");
          assert.deepStrictEqual(yield* copies.maskDeep(THREAD, { row: `${NAME} called` }), {
            row: "[REDACTED] called",
          });
          assert.strictEqual(yield* copies.maskText(THREAD, `Call ${NAME}`), "Call [REDACTED]");

          // A stand-in the agent still holds for the value, from before or from elsewhere, is
          // not turned back in what the person reads: the value stays redacted.
          const person = vault.entries().find((entry) => entry.kind === "PERSON")?.token ?? "";
          assert.notStrictEqual(person, "");
          const shown = copies.display(THREAD)?.text(`The client is ${person}.`);
          assert.strictEqual(shown, "The client is [REDACTED].");
          assert.notInclude(shown ?? "", NAME);

          // A later turn, and a file given later: the decision holds for the chat.
          put("c.txt", `${NAME} signed.\n`);
          yield* copies.prepareTurn({ threadId: THREAD, text: "And @c.txt", attachments: [] });
          assert.strictEqual(read("c.txt"), "[REDACTED] signed.\n");
        }),
        { reviewed: { "a.txt": { text: "Client: [REDACTED]\n", redacted: [NAME] } } },
      ),
  );

  it.effect("leaves a value masked in a chat where nobody redacted it", () =>
    withService(
      Effect.fn(function* ({ copies, place, put, vault }) {
        put("b.txt", `Invoice for ${NAME}, due Monday.\n`);
        const copy = yield* place("masked");
        yield* copies.prepareTurn({ threadId: THREAD, text: "Read @b.txt", attachments: [] });
        const person = vault.entries().find((entry) => entry.kind === "PERSON")?.token ?? "";
        assert.strictEqual(
          NodeFS.readFileSync(NodePath.join(copy?.work ?? "", "b.txt"), "utf8"),
          `Invoice for ${person}, due Monday.\n`,
        );
        assert.strictEqual(
          copies.display(THREAD)?.text(`The client is ${person}.`),
          `The client is ${NAME}.`,
        );
      }),
    ),
  );

  it.effect("carries the agent's work back once a run, and keeps what it made in the copy", () =>
    withService(
      Effect.fn(function* ({ copies, place, put, read, vault }) {
        put("notes.txt", `Client: ${NAME}\nStatus: open\n`);
        const copy = yield* place("masked");
        yield* copies.update({ threadId: THREAD, action: "add", paths: ["notes.txt"] });
        const person = vault.entries().find((entry) => entry.kind === "PERSON")?.token ?? "";
        const work = copy?.work ?? "";

        NodeFS.writeFileSync(
          NodePath.join(work, "notes.txt"),
          `Client: ${person}\nStatus: closed\n`,
        );
        NodeFS.writeFileSync(NodePath.join(work, "letter.txt"), `Dear ${person},\n`);
        const turn = yield* copies.finishTurn(THREAD, "run-1");

        assert.deepStrictEqual(turn, { files: 1, carried: 2, held: 0 });
        assert.strictEqual(read("notes.txt"), `Client: ${NAME}\nStatus: closed\n`);
        assert.strictEqual(read("letter.txt"), `Dear ${NAME},\n`);
        // The recorder and the checkpoint both ask: the work is done once.
        assert.deepStrictEqual(yield* copies.finishTurn(THREAD, "run-1"), turn);
        // The new file is the chat's own now: the next turn's sync keeps it.
        yield* copies.prepareTurn({ threadId: THREAD, text: "go on", attachments: [] });
        assert.isTrue(NodeFS.existsSync(NodePath.join(work, "letter.txt")));
        assert.deepStrictEqual(
          (yield* copies.status(THREAD)).items.map((item) => item.path),
          ["notes.txt", "letter.txt"],
        );
      }),
    ),
  );

  it.effect("lists a held change and settles it as the person says", () =>
    withService(
      Effect.fn(function* ({ copies, place, put, read }) {
        put("notes.txt", "one\n");
        const copy = yield* place("masked");
        yield* copies.update({ threadId: THREAD, action: "add", paths: ["notes.txt"] });
        put("notes.txt", "the person's edit\n");
        NodeFS.writeFileSync(NodePath.join(copy?.work ?? "", "notes.txt"), "the agent's edit\n");

        assert.deepStrictEqual(yield* copies.finishTurn(THREAD, "run-1"), {
          files: 1,
          carried: 0,
          held: 1,
        });
        const [held] = (yield* copies.status(THREAD)).held;
        assert.deepInclude(held, {
          kind: "edited",
          path: "notes.txt",
          reason: "changedUnderneath",
          appliable: true,
        });

        const after = yield* copies.update({
          threadId: THREAD,
          action: "resolve",
          ids: [held?.id ?? ""],
          resolution: "discard",
        });
        assert.deepStrictEqual(after.held, []);
        assert.strictEqual(read("notes.txt"), "the person's edit\n");
        assert.strictEqual(
          NodeFS.readFileSync(NodePath.join(copy?.work ?? "", "notes.txt"), "utf8"),
          "the person's edit\n",
        );
      }),
    ),
  );

  it.effect("holds a turn's work for approval, shows it with real values, and applies it", () =>
    withService(
      Effect.fn(function* ({ copies, place, put, read, vault }) {
        put("notes.txt", `Client: ${NAME}\nStatus: open\n`);
        const copy = yield* place("masked", "claudeAgent", "approval-required");
        yield* copies.prepareTurn({ threadId: THREAD, text: "Close @notes.txt", attachments: [] });
        const person = vault.entries().find((entry) => entry.kind === "PERSON")?.token ?? "";
        const work = copy?.work ?? "";
        NodeFS.writeFileSync(
          NodePath.join(work, "notes.txt"),
          `Client: ${person}\nStatus: closed\n`,
        );
        NodeFS.writeFileSync(NodePath.join(work, "letter.txt"), `Dear ${person},\n`);
        assert.deepStrictEqual(yield* copies.finishTurn(THREAD, "run-1"), {
          files: 1,
          carried: 0,
          held: 2,
        });
        assert.strictEqual(read("notes.txt"), `Client: ${NAME}\nStatus: open\n`);
        const status = yield* copies.status(THREAD);
        assert.isTrue(status.approval);
        assert.deepStrictEqual(
          status.held.map(({ id: _id, ...change }) => change),
          [
            {
              kind: "created",
              path: "letter.txt",
              from: null,
              reason: "approval",
              appliable: true,
              savable: true,
            },
            {
              kind: "edited",
              path: "notes.txt",
              from: null,
              reason: "approval",
              appliable: true,
              savable: true,
            },
          ],
        );
        const edit = status.held.find((change) => change.path === "notes.txt");
        assert.deepStrictEqual(
          yield* copies.heldPreview({ threadId: THREAD, id: edit?.id ?? "" }),
          {
            before: `Client: ${NAME}\nStatus: open\n`,
            after: `Client: ${NAME}\nStatus: closed\n`,
            truncated: false,
          },
        );
        // A privacy mode is another copy: what waits here would be lost, so the turn is refused.
        const refused = yield* place("redacted", "claudeAgent", "approval-required").pipe(
          Effect.flip,
        );
        assert.strictEqual(refused.reason, "heldChanges");
        assert.strictEqual(
          (yield* place("masked", "claudeAgent", "approval-required"))?.work,
          work,
        );

        const after = yield* copies.update({
          threadId: THREAD,
          action: "resolve",
          ids: status.held.map((change) => change.id),
          resolution: "apply",
        });
        assert.deepStrictEqual(after.held, []);
        assert.strictEqual(read("notes.txt"), `Client: ${NAME}\nStatus: closed\n`);
        assert.strictEqual(read("letter.txt"), `Dear ${NAME},\n`);
        // The file the agent made is the chat's own, and the checkpoint is asked for again.
        assert.deepStrictEqual(
          after.items.map((item) => item.path),
          ["notes.txt", "letter.txt"],
        );
        assert.strictEqual(yield* copies.nextCarriedLater, THREAD);
        // Settled once, there is nothing to preview.
        const gone = yield* copies
          .heldPreview({ threadId: THREAD, id: edit?.id ?? "" })
          .pipe(Effect.flip);
        assert.strictEqual(gone.reason, "settled");
      }),
    ),
  );

  it.effect(
    "saves the agent's version beside a file the person changed, and takes it into the copy",
    () =>
      withService(
        Effect.fn(function* ({ copies, place, put, read }) {
          put("notes.txt", "one\n");
          const copy = yield* place("masked");
          yield* copies.update({ threadId: THREAD, action: "add", paths: ["notes.txt"] });
          put("notes.txt", "the person's edit\n");
          NodeFS.writeFileSync(NodePath.join(copy?.work ?? "", "notes.txt"), "the agent's edit\n");
          yield* copies.finishTurn(THREAD, "run-1");
          const [held] = (yield* copies.status(THREAD)).held;

          const after = yield* copies.update({
            threadId: THREAD,
            action: "resolve",
            ids: [held?.id ?? ""],
            resolution: "saveAsNew",
          });

          assert.deepStrictEqual(after.held, []);
          assert.strictEqual(read("notes.txt"), "the person's edit\n");
          assert.strictEqual(read("notes (AI version).txt"), "the agent's edit\n");
          assert.deepStrictEqual(NodeFS.readdirSync(copy?.work ?? "").toSorted(), [
            NOTICE_FILE,
            "notes (AI version).txt",
            "notes.txt",
          ]);
          assert.strictEqual(
            NodeFS.readFileSync(NodePath.join(copy?.work ?? "", "notes.txt"), "utf8"),
            "the person's edit\n",
          );
        }),
      ),
  );

  it.effect(
    "after a stop in mid-turn holds the work for the person, and sweeps deleted chats",
    () =>
      withService(
        Effect.fn(function* ({ copies, place, put, read, restarted }) {
          put("notes.txt", "one\n");
          const copy = yield* place("masked");
          yield* copies.prepareTurn({ threadId: THREAD, text: "Edit @notes.txt", attachments: [] });
          NodeFS.writeFileSync(NodePath.join(copy?.work ?? "", "notes.txt"), "two\n");
          const other = ThreadId.make("thread-deleted");
          const second = NodePath.join(NodePath.dirname(copy?.real ?? ""), "real-2");
          NodeFS.mkdirSync(second);
          const otherCopy = yield* copies.placeFor({
            threadId: other,
            projectId: PROJECT,
            real: second,
            mode: "masked",
            driver: "claudeAgent",
          });

          // The server stops here: the turn never ended. Started again, it finds the copy.
          const again = yield* restarted;
          yield* again.settleStopped;
          const status = yield* again.status(THREAD);
          assert.deepInclude(status.held[0], {
            path: "notes.txt",
            reason: "interrupted",
            appliable: true,
          });
          assert.strictEqual(read("notes.txt"), "one\n");

          // One chat was deleted while nothing listened: its copy and what is kept of it go.
          const removed = yield* again.sweep((threadId) => Effect.succeed(threadId === THREAD));
          assert.deepStrictEqual(removed, [other]);
          assert.isFalse(NodeFS.existsSync(otherCopy?.work ?? ""));
          assert.isUndefined(again.ofThread(other));
          assert.isTrue(NodeFS.existsSync(copy?.work ?? ""));

          yield* again.update({
            threadId: THREAD,
            action: "resolve",
            ids: status.held.map((change) => change.id),
            resolution: "apply",
          });
          assert.strictEqual(read("notes.txt"), "two\n");
        }),
      ),
  );

  it.effect("moves the chat to another folder when its mode changes, with what was added", () =>
    withService(
      Effect.fn(function* ({ copies, place, put }) {
        put(`${NAME}.txt`, `Client: ${NAME}\n`);
        const masked = yield* place("masked");
        yield* copies.update({ threadId: THREAD, action: "add", paths: [`${NAME}.txt`] });
        copies.noteConversation(THREAD, "native-1", masked?.work ?? "");
        assert.isFalse(copies.conversationMoved(THREAD, "native-1", masked?.work ?? null));

        const redacted = yield* place("redacted");
        assert.notStrictEqual(redacted?.work, masked?.work);
        assert.isFalse(NodeFS.existsSync(masked?.work ?? ""));
        // The conversation held stand-ins of the masked copy: it is not resumed in this folder.
        assert.isTrue(copies.conversationMoved(THREAD, "native-1", redacted?.work ?? null));
        yield* copies.prepareTurn({ threadId: THREAD, text: `About ${NAME}`, attachments: [] });
        assert.deepStrictEqual(
          NodeFS.readdirSync(redacted?.work ?? "").toSorted(),
          [NOTICE_FILE, "REDACTED.txt"].toSorted(),
        );
        assert.strictEqual(
          NodeFS.readFileSync(NodePath.join(redacted?.work ?? "", "REDACTED.txt"), "utf8"),
          "Client: [REDACTED]\n",
        );

        // Unmasked: the real folder, and no copy left on disk. A conversation of the copy is not
        // resumed there either, and one that was never in a copy is.
        assert.isUndefined(yield* place("unmasked"));
        assert.isFalse(NodeFS.existsSync(redacted?.work ?? ""));
        assert.isTrue(copies.conversationMoved(THREAD, "native-1", "/somewhere/real"));
        assert.isFalse(copies.conversationMoved(THREAD, "native-0", "/somewhere/real"));
        assert.deepStrictEqual(
          (yield* copies.status(THREAD)).items.map((item) => item.path),
          [`${NAME}.txt`],
        );
      }),
    ),
  );

  it.effect("refuses, in words for the person, what it cannot do safely", () =>
    withService(
      Effect.fn(function* ({ copies, place, put }) {
        put("notes.txt", "x\n");
        const inactive = yield* Effect.flip(
          copies.update({ threadId: THREAD, action: "add", paths: ["notes.txt"] }),
        );
        assert.strictEqual(inactive.reason, "inactive");
        const elsewhere = yield* Effect.flip(
          copies.placeFor({
            threadId: THREAD,
            projectId: PROJECT,
            real: "/opt/clients/case",
            mode: "masked",
            driver: "codex",
          }),
        );
        assert.strictEqual(elsewhere.reason, "notConfinable");
        assert.include(elsewhere.message, "outside your home folder");

        yield* place("masked");
        // A path that climbs out of the folder adds nothing.
        const status = yield* copies.update({
          threadId: THREAD,
          action: "add",
          paths: ["../outside.txt", "notes.txt"],
        });
        assert.deepStrictEqual(
          status.items.map((item) => item.path),
          ["notes.txt"],
        );
      }),
    ),
  );

  it.effect(
    "starts no turn while privacy is not set up, and removes a chat's copy with the chat",
    () =>
      withService(
        Effect.fn(function* ({ copies, place }) {
          const copy = yield* place("masked");
          const refused = yield* Effect.flip(
            copies.prepareTurn({ threadId: THREAD, text: "hello", attachments: [] }),
          );
          assert.strictEqual(refused.reason, "notReady");
          yield* copies.discard(THREAD);
          assert.isFalse(NodeFS.existsSync(copy?.work ?? ""));
          assert.isUndefined(copies.ofThread(THREAD));
          assert.isUndefined(workingCopyAt(copy?.work));
        }),
        { ready: false },
      ),
  );
});

describe("what a person hid by hand in the De-identification Studio", () => {
  const WORD = "Falcon";
  const memo = (more = "") => `Client: ${NAME}\nProject ${WORD} is late.\n${more}`;
  const file = (path: string) => ({ kind: "workspace", projectId: PROJECT, path }) as const;
  const hide = (
    studio: Fixture["studio"],
    path: string,
    text: string,
    word: string,
    reviewed: boolean,
    action: "mask" | "redact" = "mask",
  ) =>
    Effect.gen(function* () {
      yield* studio.inspect({ file: file(path) });
      const start = text.indexOf(word);
      yield* studio.updateLayer({
        file: file(path),
        changes: [
          {
            type: "addItem",
            action,
            target: { type: "text", start, end: start + word.length },
          },
          ...(reviewed ? [{ type: "setReviewState" as const, state: "reviewed" as const }] : []),
        ],
      });
    });
  const inCopy = (copy: { readonly work: string } | undefined, path: string) =>
    NodeFS.readFileSync(NodePath.join(copy?.work ?? "", path), "utf8");

  it.effect("stays hidden when the file changes between two turns", () =>
    withService(
      Effect.fn(function* ({ copies, place, put, real, studio }) {
        put("memo.txt", memo());
        yield* hide(studio, "memo.txt", memo(), WORD, true);
        const copy = yield* place("masked");
        yield* copies.prepareTurn({ threadId: THREAD, text: "Read @memo.txt", attachments: [] });
        const first = inCopy(copy, "memo.txt");
        assert.notInclude(first, WORD);
        assert.notInclude(first, NAME);
        assert.include(first, "is late.");

        // The person saves the file again, with a line more. Nobody opens the Studio.
        put("memo.txt", memo("Budget is due in May.\n"));
        NodeFS.utimesSync(NodePath.join(real, "memo.txt"), 2_000_000_000, 2_000_000_000);
        assert.strictEqual(yield* studio.status(file("memo.txt")), "stale");
        yield* copies.prepareTurn({ threadId: THREAD, text: "Go on.", attachments: [] });
        const second = inCopy(copy, "memo.txt");
        assert.include(second, "Budget is due in May.");
        assert.notInclude(second, WORD);
        assert.notInclude(second, NAME);
        // What the agent says with the stand-in reads, to the person, as the word they hid.
        const standIn = /Project (\S+) is late/u.exec(second)?.[1] ?? "";
        assert.strictEqual(copies.display(THREAD)?.text(`About ${standIn}.`), `About ${WORD}.`);
      }),
    ),
  );

  it.effect("stays hidden in a file they marked and did not confirm as reviewed", () =>
    withService(
      Effect.fn(function* ({ copies, place, put, studio }) {
        put("memo.txt", memo());
        yield* hide(studio, "memo.txt", memo(), WORD, false);
        assert.notStrictEqual(yield* studio.status(file("memo.txt")), "reviewed");
        const copy = yield* place("masked");
        yield* copies.prepareTurn({ threadId: THREAD, text: "Read @memo.txt", attachments: [] });
        assert.notInclude(inCopy(copy, "memo.txt"), WORD);
        assert.notInclude(inCopy(copy, "memo.txt"), NAME);
      }),
    ),
  );

  it.effect("is a redaction label, with nothing to put back, in a redacted chat", () =>
    withService(
      Effect.fn(function* ({ copies, place, put, real, studio, vault }) {
        put("memo.txt", memo());
        yield* hide(studio, "memo.txt", memo(), WORD, true);
        const copy = yield* place("redacted");
        const read = Effect.gen(function* () {
          yield* copies.prepareTurn({ threadId: THREAD, text: "Read @memo.txt", attachments: [] });
          const text = inCopy(copy, "memo.txt");
          assert.notInclude(text, WORD);
          assert.notInclude(text, NAME);
          for (const entry of vault.entries()) assert.notInclude(text, entry.token);
          return text;
        });
        assert.include(yield* read, `Project ${REDACTED_LABEL} is late.`);
        put("memo.txt", memo("Budget is due in May.\n"));
        NodeFS.utimesSync(NodePath.join(real, "memo.txt"), 2_000_000_000, 2_000_000_000);
        assert.include(yield* read, "Budget is due in May.");
      }),
    ),
  );

  it.effect("holds the file back when their choices cannot be carried out", () =>
    withService(
      Effect.fn(function* ({ copies, place, put, real, studio }) {
        put("memo.txt", memo());
        yield* hide(studio, "memo.txt", memo(), WORD, true);
        yield* place("masked");
        const failing = WorkingCopies.reviewedBy({
          ...studio,
          copyForChat: () =>
            Effect.fail(new Deidentification.DeidentificationError({ reason: "unreadable" })),
        });
        const refused = yield* Effect.flip(
          failing({ projectId: PROJECT, path: "memo.txt", alsoRedact: () => false }),
        );
        // The copy's maker takes a failure here for a file it cannot give: never detection alone.
        assert.strictEqual(refused.reason, "unreadable");
        assert.isTrue(NodeFS.existsSync(NodePath.join(real, "memo.txt")));
        assert.isUndefined(copies.display("no-such-chat"));
      }),
    ),
  );
});

describe("a word a person redacted by hand in the Studio", () => {
  it.effect("stays redacted in a masked chat when the file changes between two turns", () =>
    withService(
      Effect.fn(function* ({ copies, place, put, real, studio }) {
        const text = `Client: ${NAME}\nProject Falcon is late.\n`;
        const ref = { kind: "workspace", projectId: PROJECT, path: "memo.txt" } as const;
        put("memo.txt", text);
        yield* studio.inspect({ file: ref });
        const start = text.indexOf("Falcon");
        yield* studio.updateLayer({
          file: ref,
          changes: [
            { type: "addItem", action: "redact", target: { type: "text", start, end: start + 6 } },
            { type: "setReviewState", state: "reviewed" },
          ],
        });
        const copy = yield* place("masked");
        const read = Effect.gen(function* () {
          yield* copies.prepareTurn({ threadId: THREAD, text: "Read @memo.txt", attachments: [] });
          return NodeFS.readFileSync(NodePath.join(copy?.work ?? "", "memo.txt"), "utf8");
        });
        assert.include(yield* read, `Project ${REDACTED_LABEL} is late.`);
        // A redacted value is in no vault: nothing but the person's layer knows to hide it.
        put("memo.txt", `${text}Budget is due in May.\n`);
        NodeFS.utimesSync(NodePath.join(real, "memo.txt"), 2_000_000_000, 2_000_000_000);
        const second = yield* read;
        assert.include(second, "Budget is due in May.");
        assert.include(second, `Project ${REDACTED_LABEL} is late.`);
        assert.notInclude(second, "Falcon");
      }),
    ),
  );
});

describe("files chosen before the first message", () => {
  const draft = ThreadId.make("thread-draft");
  const PROJECT_ID = ProjectId.make(PROJECT);
  const names = (folder: string | undefined) => NodeFS.readdirSync(folder ?? "").toSorted();

  it.effect("keeps the whole folder as one choice, reads nothing, and fills the copy at send", () =>
    withService(
      Effect.fn(function* ({ copies, put, real, vault }) {
        put("notes.txt", `Client: ${NAME}\n`);
        put("terms/contract.txt", "Term: one year\n");
        // Version control is never copied, and is not counted as a file that was held back.
        put(".git/HEAD", "ref: refs/heads/main\n");
        // No project is named: the server does not know which folder is meant.
        const unknown = yield* Effect.flip(
          copies.update({ threadId: draft, action: "add", paths: ["."] }),
        );
        assert.strictEqual(unknown.reason, "inactive");

        const chosen = yield* copies.update({
          threadId: draft,
          action: "add",
          paths: ["."],
          projectId: PROJECT_ID,
        });
        assert.isTrue(chosen.draft);
        assert.isFalse(chosen.active);
        assert.deepStrictEqual(
          chosen.items.map((item) => [item.path, item.kind, item.files]),
          [["", "folder", 0]],
        );
        // Choosing sends nothing and checks nothing: no copy, no stand-in.
        assert.isUndefined(copies.ofThread(draft));
        assert.lengthOf(vault.entries(), 0);
        // A choice can be taken back before the chat is sent.
        const none = yield* copies.update({ threadId: draft, action: "remove", paths: ["."] });
        assert.deepStrictEqual(none.items, []);
        yield* copies.update({
          threadId: draft,
          action: "add",
          paths: ["."],
          projectId: PROJECT_ID,
        });

        // The chat is sent. Its message names no file: the folder is there all the same.
        const place = () =>
          copies.placeFor({
            threadId: draft,
            projectId: PROJECT,
            real,
            mode: "masked",
            driver: "claudeAgent",
          });
        const copy = yield* place();
        yield* copies.prepareTurn({ threadId: draft, text: "Summarise it.", attachments: [] });
        assert.deepStrictEqual(names(copy?.work), [NOTICE_FILE, "notes.txt", "terms"]);
        const person = vault.entries().find((entry) => entry.kind === "PERSON")?.token ?? "";
        assert.strictEqual(
          NodeFS.readFileSync(NodePath.join(copy?.work ?? "", "notes.txt"), "utf8"),
          `Client: ${person}\n`,
        );
        const sent = yield* copies.status(draft);
        assert.isFalse(sent.draft);
        assert.deepStrictEqual(
          sent.items.map((item) => [item.path, item.kind, item.files, item.withheld]),
          [["", "folder", 2, 0]],
        );

        // The folder is kept current: a new file joins before the next turn, a removed one leaves.
        yield* copies.finishTurn(draft, "run-1");
        put("later.txt", "new\n");
        NodeFS.rmSync(NodePath.join(real, "terms"), { recursive: true });
        yield* copies.prepareTurn({ threadId: draft, text: "Go on.", attachments: [] });
        assert.deepStrictEqual(names(copy?.work), [NOTICE_FILE, "later.txt", "notes.txt"]);
        assert.strictEqual((yield* copies.status(draft)).items[0]?.files, 2);
      }),
    ),
  );

  it.effect(
    "honours a mention of the folder itself, and holds in the worktree a chat is given",
    () =>
      withService(
        Effect.fn(function* ({ copies, place, put, real }) {
          put("notes.txt", "one\n");
          const copy = yield* place("masked");
          const prepared = yield* copies.prepareTurn({
            threadId: THREAD,
            text: "Summarise @.",
            attachments: [],
          });
          // `@.` is the folder: the dot is its name, not the sentence's end.
          assert.strictEqual(prepared.text, "Summarise `.`");
          assert.deepStrictEqual(names(copy?.work), [NOTICE_FILE, "notes.txt"]);
          assert.deepStrictEqual(
            (yield* copies.status(THREAD)).items.map((item) => item.path),
            [""],
          );
          // Dots that end a sentence are not the folder.
          const other = ThreadId.make("thread-dots");
          const second = yield* copies.placeFor({
            threadId: other,
            projectId: PROJECT,
            real,
            mode: "masked",
            driver: "claudeAgent",
          });
          yield* copies.prepareTurn({ threadId: other, text: "And then @...", attachments: [] });
          assert.deepStrictEqual(names(second?.work), [NOTICE_FILE]);

          // Chosen in the project's folder, sent in a worktree: the choice is by place in the folder.
          const worktree = NodePath.join(NodePath.dirname(real), "worktree");
          NodeFS.mkdirSync(worktree);
          NodeFS.writeFileSync(NodePath.join(worktree, "notes.txt"), "branch\n");
          yield* copies.update({
            threadId: draft,
            action: "add",
            paths: ["notes.txt"],
            projectId: PROJECT_ID,
          });
          const inWorktree = yield* copies.placeFor({
            threadId: draft,
            projectId: PROJECT,
            real: worktree,
            mode: "masked",
            driver: "claudeAgent",
          });
          yield* copies.prepareTurn({ threadId: draft, text: "Read it.", attachments: [] });
          assert.strictEqual(
            NodeFS.readFileSync(NodePath.join(inWorktree?.work ?? "", "notes.txt"), "utf8"),
            "branch\n",
          );
        }),
      ),
  );

  it.effect("leaves nothing behind for a chat that is never sent", () =>
    withService(
      Effect.fn(function* ({ copies, put }) {
        put("notes.txt", "one\n");
        yield* copies.update({
          threadId: draft,
          action: "add",
          paths: ["."],
          projectId: PROJECT_ID,
        });
        const gone = (threadId: ThreadId) => Effect.succeed(threadId !== draft);
        // Still being written, perhaps: a sweep right away keeps it.
        assert.deepStrictEqual(yield* copies.sweep(gone), []);
        assert.lengthOf((yield* copies.status(draft)).items, 1);
        yield* TestClock.adjust("8 days");
        assert.deepStrictEqual(yield* copies.sweep(gone), [draft]);
        assert.deepStrictEqual((yield* copies.status(draft)).items, []);
      }),
    ),
  );
});

describe("a file attached to a message", () => {
  it.effect("is listed by name, and made again once the person reviews it after sending", () =>
    withService(
      Effect.fn(function* ({ copies, place, real, studio }) {
        const attachmentsDir = NodePath.join(NodePath.dirname(real), "attachments");
        NodeFS.mkdirSync(attachmentsDir, { recursive: true });
        const original = `Client: ${NAME}\nProject Falcon is late.\n`;
        // What the chat stores is the copy that was sent: the name was redacted before sending.
        const sent = `Client: ${REDACTED_LABEL}\nProject Falcon is late.\n`;
        const memo: ChatAttachment = {
          type: "file",
          id: ChatAttachmentId.make(createAttachmentId(THREAD, "txt") ?? ""),
          name: "memo.txt",
          mimeType: "text/plain",
          sizeBytes: Buffer.byteLength(sent),
        };
        NodeFS.writeFileSync(
          resolveAttachmentPath({ attachmentsDir, attachment: memo }) ?? "",
          sent,
        );
        const upload = NodePath.join(attachmentsDir, "upload.txt");
        NodeFS.writeFileSync(upload, original);
        yield* studio.retainClaimedOriginal({
          pendingId: createPendingAttachmentId("txt"),
          finalId: memo.id,
          originalPath: upload,
          name: memo.name,
        });

        const copy = yield* place("masked");
        const inCopy = () =>
          NodeFS.readFileSync(NodePath.join(copy?.work ?? "", "attached", "memo.txt"), "utf8");
        yield* copies.prepareTurn({ threadId: THREAD, text: "Read it.", attachments: [memo] });
        // Nobody opened it here since: it is made from what was sent.
        assert.include(inCopy(), REDACTED_LABEL);
        assert.include(inCopy(), "Falcon");
        const first = yield* copies.status(THREAD);
        assert.strictEqual(first.attached, 1);
        assert.deepStrictEqual(first.attachedFiles, [
          { id: memo.id, name: "memo.txt", reviewed: false },
        ]);

        // The person opens the sent file, sees it as it was uploaded, masks the name instead of
        // redacting it, hides the project's name, and confirms.
        const ref = { kind: "attachment", attachmentId: memo.id, name: memo.name } as const;
        const inspected = yield* studio.inspect({ file: ref });
        assert.deepStrictEqual(inspected.preview, { type: "text", text: original });
        const start = original.indexOf("Falcon");
        yield* studio.updateLayer({
          file: ref,
          changes: [
            { type: "addItem", action: "mask", target: { type: "text", start, end: start + 6 } },
            { type: "setReviewState", state: "reviewed" },
          ],
        });
        yield* copies.prepareTurn({ threadId: THREAD, text: "Go on.", attachments: [] });
        assert.notInclude(inCopy(), "Falcon");
        assert.notInclude(inCopy(), NAME);
        assert.notInclude(inCopy(), REDACTED_LABEL);
        assert.deepStrictEqual((yield* copies.status(THREAD)).attachedFiles, [
          { id: memo.id, name: "memo.txt", reviewed: true },
        ]);

        // They show the project's name again: the next turn has it back.
        const hidden = (yield* studio.inspect({ file: ref })).layer.items.find(
          (item) => item.source === "manual",
        );
        yield* studio.updateLayer({
          file: ref,
          changes: [{ type: "setItemAction", id: hidden?.id ?? "", action: "keep" }],
        });
        yield* copies.prepareTurn({ threadId: THREAD, text: "Again.", attachments: [] });
        assert.include(inCopy(), "Falcon");
        assert.notInclude(inCopy(), NAME);

        for (const input of [
          { text: "Listen.", attachments: [{ ...memo, mimeType: "audio/wav" }] },
          { text: "Listen.", attachments: [{ ...memo, name: "note.m4a" }] },
          {
            text: pastedSecretReference("KEY", "/home/secrets/files/" + "a".repeat(32)),
            attachments: [],
          },
        ]) {
          const blocked = yield* Effect.flip(copies.prepareTurn({ threadId: THREAD, ...input }));
          assert.strictEqual(blocked.reason, "fileNotAdded");
        }

        // A file that cannot be de-identified is not sent, and is listed with its reason.
        const blob: ChatAttachment = {
          type: "file",
          id: ChatAttachmentId.make(createAttachmentId(THREAD, "bin") ?? ""),
          name: "blob.bin",
          mimeType: "application/octet-stream",
          sizeBytes: 4,
        };
        NodeFS.writeFileSync(
          resolveAttachmentPath({ attachmentsDir, attachment: blob }) ?? "",
          Buffer.from([0, 255, 254, 0]),
        );
        const refused = yield* Effect.flip(
          copies.prepareTurn({ threadId: THREAD, text: "And this.", attachments: [blob] }),
        );
        assert.strictEqual(refused.reason, "fileNotAdded");
        const last = yield* copies.status(THREAD);
        assert.strictEqual(last.attached, 1);
        assert.deepStrictEqual(last.attachedFiles?.[1], {
          id: blob.id,
          name: "blob.bin",
          reviewed: false,
          withheld: "unsupported",
        });
      }),
    ),
  );
});

describe("what the person decides in the Studio after a file was given", () => {
  it.effect("reaches the copy at the next turn, and the count of reviewed files says so", () =>
    withService(
      Effect.fn(function* ({ copies, place, put, studio }) {
        const text = `Client: ${NAME}\nProject Falcon is late.\n`;
        const ref = { kind: "workspace", projectId: PROJECT, path: "memo.txt" } as const;
        put("memo.txt", text);
        put("other.txt", "nothing personal\n");
        const copy = yield* place("masked");
        const read = Effect.gen(function* () {
          yield* copies.prepareTurn({ threadId: THREAD, text: "Read @.", attachments: [] });
          return NodeFS.readFileSync(NodePath.join(copy?.work ?? "", "memo.txt"), "utf8");
        });
        // Nobody opened the file: detection alone, which does not know the project's name.
        assert.include(yield* read, "Falcon");
        assert.strictEqual((yield* copies.status(THREAD)).items[0]?.reviewed, 0);

        // The person hides the word now. The file itself does not change.
        yield* studio.inspect({ file: ref });
        const start = text.indexOf("Falcon");
        yield* studio.updateLayer({
          file: ref,
          changes: [
            { type: "addItem", action: "mask", target: { type: "text", start, end: start + 6 } },
          ],
        });
        assert.notInclude(yield* read, "Falcon");
        assert.strictEqual((yield* copies.status(THREAD)).items[0]?.reviewed, 0);

        yield* studio.updateLayer({
          file: ref,
          changes: [{ type: "setReviewState", state: "reviewed" }],
        });
        assert.notInclude(yield* read, "Falcon");
        const item = (yield* copies.status(THREAD)).items[0];
        assert.deepStrictEqual([item?.files, item?.reviewed], [2, 1]);
      }),
    ),
  );
});

describe("the person's lists, changed after a file was given", () => {
  const given = (copy: { readonly work: string } | undefined, path: string) =>
    NodeFS.readFileSync(NodePath.join(copy?.work ?? "", path), "utf8");

  it.effect("hide words they named in every file of the chat, opened in the Studio or not", () =>
    withService(
      Effect.fn(function* ({ copies, place, put, studio }) {
        put("memo.txt", `Client: ${NAME}\nProject Falcon is late.\n`);
        put("exhibit.txt", "PROJECT FALCON term sheet. project falcon closes in June.\n");
        const copy = yield* place("masked");
        const turn = copies.prepareTurn({ threadId: THREAD, text: "Read @.", attachments: [] });
        yield* turn;
        // Detection alone does not know the project's name, in either file.
        assert.include(given(copy, "memo.txt"), "Falcon");
        assert.include(given(copy, "exhibit.txt"), "PROJECT FALCON");

        // The person names the words in one file. Neither file changes.
        yield* studio.updateLayer({
          file: { kind: "workspace", projectId: PROJECT, path: "memo.txt" },
          changes: [{ type: "hideValue", phrase: "Project Falcon", action: "mask" }],
        });
        yield* turn;
        assert.notMatch(given(copy, "memo.txt"), /falcon/iu);
        // The file nobody opened is made again too, in whatever case it writes the words.
        const exhibit = given(copy, "exhibit.txt");
        assert.notMatch(exhibit, /falcon/iu);
        assert.include(exhibit, "term sheet.");
        // And so is what the person types from now on.
        assert.notMatch(yield* copies.maskText(THREAD, "Is project falcon late?"), /falcon/iu);
      }),
    ),
  );

  it.effect(
    "applies the current folder policy to unchanged files, messages and tools without changing review preferences",
    () =>
      withService(
        Effect.fn(function* ({ copies, place, put, studio, vault }) {
          const text = "Project Dune. Filed 2025-02-23. Age 41. Total 86 SAR.";
          put("note.txt", text);
          put("checked.txt", text);
          const file = { kind: "workspace" as const, projectId: PROJECT, path: "checked.txt" };
          yield* studio.updateLayer({
            file,
            changes: [{ type: "setReviewState", state: "reviewed" }],
          });
          const copy = yield* place("masked");
          const turn = copies.prepareTurn({ threadId: THREAD, text: "Read @.", attachments: [] });
          yield* turn;
          assert.strictEqual(given(copy, "note.txt"), text);
          const protection = { ...EXTRA_PROTECTION, terms: ["Project Dune"] };
          yield* studio.policy({ projectId: PROJECT, policy: { protection } });
          yield* studio.policy({ projectId: PROJECT, policy: { requireReviewBeforeAi: true } });
          assert.deepStrictEqual(
            (yield* studio.policy({ projectId: PROJECT })).protection,
            protection,
          );
          yield* turn;
          const masked = yield* copies.maskText(THREAD, text);
          assert.notMatch(masked, /Dune|2025|41/);
          assert.include(masked, "86 SAR");
          assert.strictEqual(vault.unmask(masked), text);
          assert.strictEqual(given(copy, "note.txt"), masked);
          assert.strictEqual(given(copy, "checked.txt"), masked);
          assert.deepStrictEqual(yield* copies.maskDeep(THREAD, { body: text }), { body: masked });
          yield* studio.policy({ projectId: PROJECT, policy: { protection: GENERAL_PROTECTION } });
          yield* turn;
          assert.strictEqual(given(copy, "note.txt"), text);
          assert.strictEqual(given(copy, "checked.txt"), text);
          assert.strictEqual(yield* copies.maskText(THREAD, text), text);
          assert.isTrue((yield* studio.policy({ projectId: PROJECT })).requireReviewBeforeAi);
        }),
      ),
  );

  it.effect("keep the words they said are never hidden in this folder, and hide them again", () =>
    withService(
      Effect.fn(function* ({ copies, place, put, studio }) {
        put("memo.txt", `Client: ${NAME}\nThe hearing is in May.\n`);
        const copy = yield* place("masked");
        const turn = copies.prepareTurn({ threadId: THREAD, text: "Read @.", attachments: [] });
        yield* turn;
        assert.notInclude(given(copy, "memo.txt"), NAME);
        assert.notInclude(yield* copies.maskText(THREAD, `Call ${NAME}`), NAME);

        assert.deepStrictEqual(
          yield* studio.rules({ projectId: PROJECT, change: { type: "neverHide", phrase: NAME } }),
          { ok: true, neverHide: [NAME] },
        );
        yield* turn;
        assert.include(given(copy, "memo.txt"), `Client: ${NAME}`);
        // A value masked before is sent as written here too: the folder's list says so.
        assert.strictEqual(yield* copies.maskText(THREAD, `Call ${NAME}`), `Call ${NAME}`);

        yield* studio.rules({ projectId: PROJECT, change: { type: "hideAgain", phrase: NAME } });
        yield* turn;
        assert.notInclude(given(copy, "memo.txt"), NAME);
        assert.notInclude(yield* copies.maskText(THREAD, `Call ${NAME}`), NAME);
      }),
    ),
  );
});

describe("the record of settled changes", () => {
  it.effect("says what became of each change, newest first, and goes with the chat", () =>
    withService(
      Effect.fn(function* ({ copies, place, put, read, restarted }) {
        put("apply.txt", "one\n");
        put("discard.txt", "one\n");
        put("save.txt", "one\n");
        const copy = yield* place("masked", "claudeAgent", "approval-required");
        yield* copies.prepareTurn({ threadId: THREAD, text: "Edit @.", attachments: [] });
        for (const name of ["apply.txt", "discard.txt", "save.txt"]) {
          NodeFS.writeFileSync(NodePath.join(copy?.work ?? "", name), "two\n");
        }
        yield* copies.finishTurn(THREAD, "run-1");
        const held = (yield* copies.status(THREAD)).held;
        assert.deepStrictEqual((yield* copies.status(THREAD)).settled, []);
        const settle = (path: string, resolution: "apply" | "discard" | "saveAsNew") =>
          copies.update({
            threadId: THREAD,
            action: "resolve",
            ids: held.filter((change) => change.path === path).map((change) => change.id),
            resolution,
          });
        yield* settle("apply.txt", "apply");
        yield* settle("discard.txt", "discard");
        const after = yield* settle("save.txt", "saveAsNew");
        assert.deepStrictEqual(after.held, []);
        assert.deepStrictEqual(
          after.settled?.map((change) => [
            change.path,
            change.kind,
            change.reason,
            change.resolution,
            change.savedAs,
          ]),
          [
            ["save.txt", "edited", "approval", "saveAsNew", "save (AI version).txt"],
            ["discard.txt", "edited", "approval", "discard", null],
            ["apply.txt", "edited", "approval", "apply", null],
          ],
        );
        assert.isString(after.settled?.[0]?.at);
        assert.strictEqual(read("save (AI version).txt"), "two\n");
        // Settling one that is not waiting any more records nothing twice.
        assert.lengthOf((yield* settle("apply.txt", "apply")).settled ?? [], 3);

        // Another device asks a server that was started again: the record is on disk.
        const again = yield* restarted;
        assert.lengthOf((yield* again.status(THREAD)).settled ?? [], 3);
        yield* again.discard(THREAD);
        assert.deepStrictEqual((yield* again.status(THREAD)).settled, []);
      }),
    ),
  );

  it.effect("keeps the last fifty and no more", () =>
    withService(
      Effect.fn(function* ({ copies, place }) {
        const copy = yield* place("masked", "claudeAgent", "approval-required");
        yield* copies.prepareTurn({ threadId: THREAD, text: "Write.", attachments: [] });
        for (let index = 0; index < 55; index += 1) {
          NodeFS.writeFileSync(NodePath.join(copy?.work ?? "", `new-${index}.txt`), "x\n");
        }
        yield* copies.finishTurn(THREAD, "run-1");
        const held = (yield* copies.status(THREAD)).held;
        assert.lengthOf(held, 55);
        const after = yield* copies.update({
          threadId: THREAD,
          action: "resolve",
          ids: held.map((change) => change.id),
          resolution: "discard",
        });
        assert.lengthOf(after.settled ?? [], 50);
      }),
    ),
  );
});

describe("the paths around a chat", () => {
  const second = ThreadId.make("thread-2");

  it.effect("a fork works in a copy of its own, with what its source was given and no more", () =>
    withService(
      Effect.fn(function* ({ copies, place, put, real, vault }) {
        put("notes.txt", `Client: ${NAME}\n`);
        put("later.txt", "added to the fork only\n");
        const source = yield* place("masked");
        yield* copies.prepareTurn({ threadId: THREAD, text: "Read @notes.txt", attachments: [] });

        const forkPlace = () =>
          copies.placeFor({
            threadId: second,
            projectId: PROJECT,
            real,
            mode: "masked",
            driver: "claudeAgent",
            forkedFrom: THREAD,
          });
        const fork = yield* forkPlace();
        assert.notStrictEqual(fork?.work, source?.work);
        // The fork's first message names no file: what its source had is there all the same,
        // with the same stand-in, so the conversation handed over still reads true.
        yield* copies.prepareTurn({ threadId: second, text: "Go on.", attachments: [] });
        const person = vault.entries().find((entry) => entry.kind === "PERSON")?.token ?? "";
        assert.strictEqual(
          NodeFS.readFileSync(NodePath.join(fork?.work ?? "", "notes.txt"), "utf8"),
          `Client: ${person}\n`,
        );
        // A conversation its source held is not taken up in the fork's folder.
        copies.noteConversation(THREAD, "native-source", source?.work ?? "");
        assert.isTrue(copies.conversationMoved(THREAD, "native-source", fork?.work ?? ""));

        // What either is given afterwards is its own.
        yield* copies.prepareTurn({ threadId: second, text: "Read @later.txt", attachments: [] });
        assert.isTrue(NodeFS.existsSync(NodePath.join(fork?.work ?? "", "later.txt")));
        yield* copies.prepareTurn({ threadId: THREAD, text: "Go on.", attachments: [] });
        assert.isFalse(NodeFS.existsSync(NodePath.join(source?.work ?? "", "later.txt")));
        // Naming a source again later adds nothing: only a chat's first copy starts from one.
        put("third.txt", "x\n");
        yield* copies.prepareTurn({ threadId: THREAD, text: "Read @third.txt", attachments: [] });
        assert.strictEqual((yield* forkPlace())?.work, fork?.work);
        yield* copies.prepareTurn({ threadId: second, text: "Go on.", attachments: [] });
        assert.isFalse(NodeFS.existsSync(NodePath.join(fork?.work ?? "", "third.txt")));
      }),
    ),
  );

  it.effect("two chats on one folder each have a copy, and neither sees the other's files", () =>
    withService(
      Effect.fn(function* ({ copies, place, put, real, read }) {
        put("one.txt", "one\n");
        put("two.txt", "two\n");
        const first = yield* place("masked");
        const other = yield* copies.placeFor({
          threadId: second,
          projectId: PROJECT,
          real,
          mode: "redacted",
          driver: "codex",
        });
        assert.notStrictEqual(first?.work, other?.work);
        yield* copies.prepareTurn({ threadId: THREAD, text: "Edit @one.txt", attachments: [] });
        yield* copies.prepareTurn({ threadId: second, text: "Edit @two.txt", attachments: [] });
        assert.deepStrictEqual(NodeFS.readdirSync(first?.work ?? "").toSorted(), [
          NOTICE_FILE,
          "one.txt",
        ]);
        assert.deepStrictEqual(NodeFS.readdirSync(other?.work ?? "").toSorted(), [
          NOTICE_FILE,
          "two.txt",
        ]);
        assert.strictEqual(workingCopyAt(first?.work)?.threadId, THREAD);
        assert.strictEqual(workingCopyAt(other?.work)?.threadId, second);

        // Each chat's work reaches the one folder they share.
        NodeFS.writeFileSync(NodePath.join(first?.work ?? "", "one.txt"), "one, edited\n");
        NodeFS.writeFileSync(NodePath.join(other?.work ?? "", "two.txt"), "two, edited\n");
        yield* copies.finishTurn(THREAD, "run-1");
        yield* copies.finishTurn(second, "run-1");
        assert.strictEqual(read("one.txt"), "one, edited\n");
        assert.strictEqual(read("two.txt"), "two, edited\n");
      }),
    ),
  );

  it.effect("a chat in a git worktree copies from the worktree and writes back to it", () =>
    withService(
      Effect.fn(function* ({ copies, place, put, real, read }) {
        put("notes.txt", "main\n");
        const worktree = NodePath.join(NodePath.dirname(real), "worktree");
        NodeFS.mkdirSync(worktree);
        NodeFS.writeFileSync(NodePath.join(worktree, "notes.txt"), "branch\n");
        const inWorktree = () =>
          copies.placeFor({
            threadId: THREAD,
            projectId: PROJECT,
            real: worktree,
            mode: "masked",
            driver: "claudeAgent",
            runtimeMode: "approval-required",
          });
        const copy = yield* inWorktree();
        assert.strictEqual(copy?.real, worktree);
        yield* copies.prepareTurn({ threadId: THREAD, text: "Edit @notes.txt", attachments: [] });
        const file = NodePath.join(copy?.work ?? "", "notes.txt");
        assert.strictEqual(NodeFS.readFileSync(file, "utf8"), "branch\n");
        NodeFS.writeFileSync(file, "branch, edited\n");
        yield* copies.finishTurn(THREAD, "run-1");

        // The chat is moved to the main folder while a change still waits: it does not start
        // there, since the copy that holds the change would go.
        const refused = yield* Effect.flip(place("masked", "claudeAgent", "approval-required"));
        assert.strictEqual(refused.reason, "heldChangesFolder");
        assert.include(refused.message, "moving this chat to another folder");
        const status = yield* copies.status(THREAD);
        yield* copies.update({
          threadId: THREAD,
          action: "resolve",
          ids: status.held.map((change) => change.id),
          resolution: "apply",
        });
        assert.strictEqual(
          NodeFS.readFileSync(NodePath.join(worktree, "notes.txt"), "utf8"),
          "branch, edited\n",
        );
        assert.strictEqual(read("notes.txt"), "main\n");

        // Settled, the chat moves: another folder of the person's is another copy, and the
        // conversation held in the old one is not taken up in it.
        copies.noteConversation(THREAD, "native-1", copy?.work ?? "");
        const moved = yield* place("masked");
        assert.notStrictEqual(moved?.work, copy?.work);
        assert.strictEqual(moved?.real, real);
        assert.isFalse(NodeFS.existsSync(copy?.work ?? ""));
        assert.isTrue(copies.conversationMoved(THREAD, "native-1", moved?.work ?? ""));
      }),
    ),
  );

  it.effect("a chat with no folder is masked and confined, and keeps what the agent makes", () =>
    withService(
      Effect.fn(function* ({ copies, vault }) {
        const copy = yield* copies.placeFor({
          threadId: THREAD,
          projectId: PROJECT,
          real: null,
          mode: "masked",
          driver: "codex",
        });
        assert.isDefined(copy);
        assert.strictEqual(workingCopyAt(copy?.work)?.threadId, THREAD);
        const prepared = yield* copies.prepareTurn({
          threadId: THREAD,
          text: `Draft a letter to ${NAME}.`,
          attachments: [],
        });
        const person = vault.entries().find((entry) => entry.kind === "PERSON")?.token ?? "";
        assert.strictEqual(prepared.text, `Draft a letter to ${person}.`);
        NodeFS.writeFileSync(NodePath.join(copy?.work ?? "", "letter.txt"), `Dear ${person},\n`);
        yield* copies.finishTurn(THREAD, "run-1");
        // The letter is kept, with the name in it, in a folder of the chat's own.
        assert.strictEqual(
          NodeFS.readFileSync(NodePath.join(copy?.real ?? "", "letter.txt"), "utf8"),
          `Dear ${NAME},\n`,
        );
      }),
    ),
  );

  it.effect("keeps agent chat ids distinct and resumes older copies by their original names", () =>
    withService(
      Effect.fn(function* ({ copies, real, restarted, place }) {
        const original = yield* place("masked");
        const state = NodePath.join(real, "..", "state");
        const [folder] = NodeFS.readdirSync(state, { withFileTypes: true }).filter((entry) =>
          entry.isDirectory(),
        );
        assert.isDefined(folder);
        NodeFS.renameSync(NodePath.join(state, folder.name), NodePath.join(state, THREAD));
        const ids = [ThreadId.make("mcp:launch:abc"), ThreadId.make("mcp:launch:ABC")];
        const started = [];
        for (const threadId of ids) {
          const copy = yield* copies.placeFor({
            threadId,
            projectId: PROJECT,
            real: null,
            mode: "masked",
            driver: "claudeAgent",
          });
          assert.isDefined(copy);
          assert.match(NodePath.basename(NodePath.dirname(copy.real)), /^[\w~-]+$/u);
          started.push(copy);
        }
        assert.notStrictEqual(started[0]?.real.toLowerCase(), started[1]?.real.toLowerCase());
        const again = yield* restarted;
        for (const copy of started) assert.deepStrictEqual(again.ofThread(copy.threadId), copy);
        yield* again.discard(THREAD);
        assert.isFalse(NodeFS.existsSync(NodePath.join(state, THREAD)));
        assert.isFalse(NodeFS.existsSync(original?.work ?? ""));
        for (const copy of started) assert.isTrue(NodeFS.existsSync(copy.work));
      }),
    ),
  );

  it.effect("a chat goes on in the same copy and conversation after the server starts again", () =>
    withService(
      Effect.fn(function* ({ copies, place, put, real, restarted }) {
        put("notes.txt", `Client: ${NAME}\n`);
        const copy = yield* place("masked");
        yield* copies.prepareTurn({ threadId: THREAD, text: "Read @notes.txt", attachments: [] });
        copies.noteConversation(THREAD, "native-1", copy?.work ?? "");
        yield* copies.finishTurn(THREAD, "run-1");

        const again = yield* restarted;
        yield* again.settleStopped;
        // Before any turn: the adapters still find the copy, by its folder and by the chat.
        assert.strictEqual(workingCopyAt(copy?.work)?.threadId, THREAD);
        assert.strictEqual(again.ofThread(THREAD)?.work, copy?.work);
        const resumed = yield* again.placeFor({
          threadId: THREAD,
          projectId: PROJECT,
          real,
          mode: "masked",
          driver: "claudeAgent",
        });
        assert.strictEqual(resumed?.work, copy?.work);
        assert.isFalse(again.conversationMoved(THREAD, "native-1", resumed?.work ?? ""));
        assert.isTrue(NodeFS.existsSync(NodePath.join(resumed?.work ?? "", "notes.txt")));
        assert.deepStrictEqual((yield* again.status(THREAD)).held, []);
      }),
    ),
  );
});

describe("a provider session that carries chats in copies", () => {
  type Runtime = ProviderAdapter.ProviderAdapterSessionRuntime;
  type TurnInput = ProviderAdapter.ProviderAdapterTurnInput;

  /** A provider's session that keeps what it was started with and reports what it is told to. */
  const fakeRuntime = (events: ReadonlyArray<unknown>) => {
    const started: Array<TurnInput> = [];
    const runtime = {
      driver: "claudeAgent",
      events: Stream.fromIterable(events),
      startTurn: (input: TurnInput) => Effect.sync(() => void started.push(input)),
      ensureThread: (input: { readonly threadId: ThreadId }) =>
        Effect.succeed({
          id: "pt-1",
          appThreadId: input.threadId,
          nativeThreadRef: { nativeId: "native-1" },
        }),
    } as unknown as Runtime;
    return { runtime, started };
  };
  const turn = (text: string, inlineContextLength?: number) =>
    ({
      threadId: THREAD,
      runId: "run-1",
      providerThread: { id: "pt-1", appThreadId: THREAD },
      message: { messageId: "m-1", text, attachments: [] },
      ...(inlineContextLength === undefined ? {} : { inlineContextLength }),
      runtimePolicy: { cwd: null },
    }) as unknown as TurnInput;

  it.effect("Stop interrupts a saved review and the next message checks the same file again", () =>
    Effect.gen(function* () {
      const entered = yield* Deferred.make<void>();
      let block = true;
      yield* withService(
        Effect.fn(function* ({ copies, place, put, studio }) {
          const file = { kind: "workspace", projectId: PROJECT, path: "memo.txt" } as const;
          put(file.path, `Client: ${NAME}`);
          yield* studio.inspect({ file });
          yield* studio.updateLayer({
            file,
            changes: [{ type: "setReviewState", state: "reviewed" }],
          });
          put(file.path, `Updated client: ${NAME}`);
          const copy = yield* place("masked");
          const { runtime, started } = fakeRuntime([]);
          const carried = carryInCopies(runtime, copies);
          const send = carried.startTurn(turn("Read @memo.txt")).pipe(
            Effect.provideService(
              WorkingCopies.CheckCurrent,
              Effect.sync(() => block),
            ),
          );
          const first = yield* send.pipe(Effect.flip, Effect.forkChild);
          yield* Deferred.await(entered);
          block = false;
          yield* TestClock.adjust(1000);
          yield* Fiber.join(first);
          assert.lengthOf(started, 0);
          yield* carried
            .startTurn(turn("Read @memo.txt"))
            .pipe(Effect.provideService(WorkingCopies.CheckCurrent, Effect.succeed(true)));
          assert.lengthOf(started, 1);
          const text = NodeFS.readFileSync(NodePath.join(copy!.work, file.path), "utf8");
          assert.include(text, "Updated client:");
          assert.notInclude(text, NAME);
        }),
        {
          beforeReview: () =>
            block
              ? Effect.andThen(Deferred.succeed(entered, undefined), Effect.never)
              : Effect.void,
        },
      );
    }),
  );

  it.effect("a delayed check follows the run and never hands off a stopped message", () =>
    withService(
      Effect.fn(function* ({ copies, place }) {
        yield* place("masked");
        const { runtime, started } = fakeRuntime([]);
        const entered = yield* Deferred.make<AbortSignal>();
        const release = yield* Deferred.make<void>();
        const carried = carryInCopies(runtime, {
          ...copies,
          prepareTurn: Effect.fn(function* () {
            const check = yield* WorkingCopies.TurnCheck;
            assert.isNotNull(check);
            check!.waiting?.(1);
            yield* Deferred.succeed(entered, check!.signal);
            yield* Deferred.await(release);
            return { text: "checked", inCopy: true };
          }),
        });
        let current = true;
        const task = yield* carried.startTurn(turn("Do not send this.")).pipe(
          Effect.provideService(
            WorkingCopies.CheckCurrent,
            Effect.sync(() => current),
          ),
          Effect.flip,
          Effect.forkChild,
        );
        const signal = yield* Deferred.await(entered);
        assert.isUndefined((yield* copies.status(THREAD)).check);
        for (const [ms, phase] of [
          [3000, "checking"],
          [7000, "longer"],
          [20000, "waiting"],
          [60000, "choice"],
        ] as const) {
          yield* TestClock.adjust(ms);
          assert.deepStrictEqual((yield* copies.status(THREAD)).check, {
            phase,
            busy: true,
            runId: "run-1",
          });
        }
        current = false;
        yield* TestClock.adjust(1000);
        assert.isTrue(signal.aborted);
        yield* Deferred.succeed(release, undefined);
        const refusal = yield* Fiber.join(task);
        assert.isTrue(
          refusal._tag === "ProviderAdapterTurnStartError" && refusal.refusedBeforePrompt === true,
        );
        assert.isUndefined((yield* copies.status(THREAD)).check);
        assert.lengthOf(started, 0);
      }),
    ),
  );

  it.effect("masks what goes to the agent and restores what comes back, for a chat in a copy", () =>
    withService(
      Effect.fn(function* ({ copies, place, put, vault }) {
        put("notes.txt", `Client: ${NAME}\n`);
        const copy = yield* place("masked");
        yield* copies.update({ threadId: THREAD, action: "add", paths: ["notes.txt"] });
        const person = vault.entries().find((entry) => entry.kind === "PERSON")?.token ?? "";
        const { runtime, started } = fakeRuntime([
          {
            type: "message.updated",
            message: {
              threadId: THREAD,
              text: `Dear ${person}, see ${person.slice(0, 7)}`,
              streaming: true,
            },
          },
          {
            type: "turn_item.updated",
            turnItem: {
              threadId: THREAD,
              type: "file_change",
              path: `${copy?.work}/notes.txt`,
              detail: { old: person },
            },
          },
          // A subagent of the program reports under a thread of its own, in its parent's copy.
          {
            type: "app_thread.created",
            appThread: {
              id: "thread-sub",
              title: `Read about ${person}`,
              lineage: { parentThreadId: THREAD, relationshipToParent: "subagent" },
            },
          },
          {
            type: "message.updated",
            message: { threadId: "thread-sub", text: person, streaming: false },
          },
          // Another chat on the same session works in its own folder: nothing of it is touched.
          {
            type: "message.updated",
            message: { threadId: "thread-2", text: person, streaming: false },
          },
        ]);
        const carried = carryInCopies(runtime, copies);

        // History the app carries over is masked like the person's own words.
        const context = `Earlier: ${NAME} called.\n\n`;
        yield* carried.startTurn(turn(`${context}Write to ${NAME}.`, context.length));
        assert.strictEqual(
          started[0]?.message.text,
          `Earlier: ${person} called.\n\nWrite to ${person}.`,
        );
        assert.strictEqual(
          started[0]?.inlineContextLength,
          `Earlier: ${person} called.\n\n`.length,
        );

        const shown = yield* Stream.runCollect(carried.events);
        assert.deepStrictEqual(
          shown.map((event): unknown => ("message" in event ? event.message.text : event)),
          [
            // The start of a stand-in still arriving is not shown half made.
            `Dear ${NAME}, see `,
            {
              type: "turn_item.updated",
              turnItem: {
                threadId: THREAD,
                type: "file_change",
                path: `${copy?.real}/notes.txt`,
                detail: { old: NAME },
              },
            },
            {
              type: "app_thread.created",
              appThread: {
                id: "thread-sub",
                title: `Read about ${NAME}`,
                lineage: { parentThreadId: THREAD, relationshipToParent: "subagent" },
              },
            },
            NAME,
            person,
          ],
        );
        // The conversation is remembered with the folder it was started in.
        yield* carried.ensureThread({
          threadId: THREAD,
          runtimePolicy: { cwd: copy?.work },
        } as never);
        assert.isFalse(copies.conversationMoved(THREAD, "native-1", copy?.work ?? null));
        assert.isTrue(copies.conversationMoved(THREAD, "native-1", copy?.real ?? null));
      }),
    ),
  );

  it.effect("notes the stand-ins a reply was written with, for a value no text file holds", () =>
    withService(
      Effect.fn(function* ({ copies, place, vault }) {
        yield* place("masked");
        // As a PDF's copy does it: the stand-in is painted on a page, and no text records it.
        const person = vault.tokenFor("PERSON", NAME);
        const phone = vault.tokenFor("PHONE", "0551234567");
        const { runtime } = fakeRuntime([
          {
            type: "message.updated",
            message: {
              threadId: THREAD,
              text: `The contract is with **${person}** (${person}), ${phone.slice(0, 9)}`,
              streaming: true,
            },
          },
          {
            type: "app_thread.created",
            appThread: {
              id: "thread-sub",
              title: "Read the contract",
              lineage: { parentThreadId: THREAD, relationshipToParent: "subagent" },
            },
          },
          // A subagent works in its parent's copy: what it writes is the parent chat's.
          {
            type: "message.updated",
            message: { threadId: "thread-sub", text: `Call \`${phone}\`.`, streaming: false },
          },
          // Neither a stand-in the vault does not hold, nor a chat with no copy, is noted.
          {
            type: "message.updated",
            message: { threadId: THREAD, text: "DOE_PERSON_ZZZZZ wrote.", streaming: false },
          },
          {
            type: "message.updated",
            message: { threadId: "thread-2", text: person, streaming: false },
          },
        ]);
        const shownTo: Array<readonly [string, ReadonlyArray<string>]> = [];
        const carried = carryInCopies(runtime, copies, (threadId, standIns) =>
          Effect.sync(() => void shownTo.push([threadId, standIns])),
        );
        yield* carried.startTurn(turn("What does the contract say?"));

        const shown = yield* Stream.runCollect(carried.events);
        assert.deepStrictEqual(
          shown.flatMap((event) => ("message" in event ? [event.message.text] : [])),
          [
            `The contract is with **${NAME}** (${NAME}), `,
            "Call `0551234567`.",
            "DOE_PERSON_ZZZZZ wrote.",
            person,
          ],
        );
        assert.deepStrictEqual(shownTo, [
          [THREAD, [person]],
          [THREAD, [phone]],
        ]);
      }),
    ),
  );

  it.effect("notes no stand-in for a redacted chat, where none is turned back", () =>
    withService(
      Effect.fn(function* ({ copies, place, vault }) {
        yield* place("redacted");
        const person = vault.tokenFor("PERSON", NAME);
        const { runtime } = fakeRuntime([
          {
            type: "message.updated",
            message: { threadId: THREAD, text: `Dear ${person}`, streaming: false },
          },
        ]);
        const shownTo: Array<ReadonlyArray<string>> = [];
        const carried = carryInCopies(runtime, copies, (_threadId, standIns) =>
          Effect.sync(() => void shownTo.push(standIns)),
        );
        yield* carried.startTurn(turn("What does the contract say?"));
        const shown = yield* Stream.runCollect(carried.events);
        assert.deepStrictEqual(
          shown.map((event) => ("message" in event ? event.message.text : "")),
          [`Dear ${person}`],
        );
        assert.deepStrictEqual(shownTo, []);
      }),
    ),
  );

  /** The message a refused turn carries for the person, from the session's own failure. */
  const refusalOf = (failure: unknown): string =>
    (failure as { readonly cause?: Error }).cause?.message ?? "";

  it.effect("hands the agent nothing when detection cannot be reached", () =>
    withService(
      Effect.fn(function* ({ copies, place, put, real }) {
        put("notes.txt", `Client: ${NAME}\n`);
        const copy = yield* place("masked");
        const { runtime, started } = fakeRuntime([]);
        const carried = carryInCopies(runtime, copies);

        // A message alone, and a message that names a file: neither is handed over.
        for (const text of [`Write to ${NAME}.`, `Summarise @notes.txt for ${NAME}.`]) {
          const refused = yield* Effect.flip(carried.startTurn(turn(text)));
          assert.strictEqual(refused._tag, "ProviderAdapterTurnStartError");
          assert.include(refusalOf(refused), "could not be checked for personal data");
          assert.notInclude(refusalOf(refused), NAME);
        }
        assert.lengthOf(started, 0);
        // Nothing of the file reached the copy either, and the real file is as it was.
        assert.isFalse(NodeFS.existsSync(NodePath.join(copy?.work ?? "", "notes.txt")));
        assert.strictEqual(
          NodeFS.readFileSync(NodePath.join(real, "notes.txt"), "utf8"),
          `Client: ${NAME}\n`,
        );
      }),
      { detectionDown: true },
    ),
  );

  it.effect("hands the agent nothing when a file given with the message cannot be read", () =>
    withService(
      Effect.fn(function* ({ copies, place, put, real }) {
        put("locked.txt", `Client: ${NAME}\n`);
        NodeFS.chmodSync(NodePath.join(real, "locked.txt"), 0o000);
        // Bytes that are no text and no document DoeDesk reads.
        NodeFS.writeFileSync(
          NodePath.join(real, "scan.bin"),
          Buffer.from([0xff, 0xfe, 0x00, 0x81]),
        );
        put("fine.txt", "Call back on Monday.\n");
        yield* place("masked");
        const { runtime, started } = fakeRuntime([]);
        const carried = carryInCopies(runtime, copies);

        const locked = yield* Effect.flip(carried.startTurn(turn("Summarise @locked.txt")));
        assert.include(
          refusalOf(locked),
          '"locked.txt" could not be given to your AI, so your message was not sent. It could not be opened.',
        );
        const unknown = yield* Effect.flip(carried.startTurn(turn("Read @scan.bin and @fine.txt")));
        assert.include(refusalOf(unknown), '"scan.bin" could not be given to your AI');
        assert.include(
          refusalOf(unknown),
          "This kind of file cannot be checked for personal data.",
        );
        assert.lengthOf(started, 0);

        // Without the file that cannot be read, the same chat goes on.
        yield* carried.startTurn(turn("Read @fine.txt"));
        assert.strictEqual(started[0]?.message.text, "Read `fine.txt`");
        NodeFS.chmodSync(NodePath.join(real, "locked.txt"), 0o600);
      }),
    ),
  );

  it.effect("makes no copy where one cannot be made, and says so in plain words", () =>
    withService(
      Effect.fn(function* ({ copies, place }) {
        const refused = yield* Effect.flip(place("masked"));
        assert.strictEqual(refused.reason, "failed");
        assert.strictEqual(refused.message, "The de-identified copy could not be prepared.");
        // The chat has no folder to work in: nothing can be started in the real one by mistake.
        assert.isUndefined(copies.ofThread(THREAD));
        assert.isUndefined(workingCopyAt("/"));
      }),
      // A file stands where the folder for copies would be made.
      {
        copyRoot: (root) => {
          NodeFS.writeFileSync(NodePath.join(root, "not-a-folder"), "");
          return NodePath.join(root, "not-a-folder", "copies");
        },
      },
    ),
  );

  it.effect("starts no turn it could not check, and leaves a chat with no copy as it is", () =>
    withService(
      Effect.fn(function* ({ copies, place }) {
        const { runtime, started } = fakeRuntime([]);
        const carried = carryInCopies(runtime, copies);
        // Unmasked: the person's words go as they wrote them.
        yield* carried.startTurn(turn(`Write to ${NAME}.`));
        assert.strictEqual(started[0]?.message.text, `Write to ${NAME}.`);

        yield* place("masked");
        const refused = yield* Effect.flip(carried.startTurn(turn(`Write to ${NAME}.`)));
        assert.strictEqual(refused._tag, "ProviderAdapterTurnStartError");
        // Nothing was handed over, and the person is told why in the turn's own failure.
        assert.lengthOf(started, 1);
        assert.include(
          (refused as { readonly cause?: Error }).cause?.message ?? "",
          "DoeDesk privacy is not set up yet",
        );
      }),
      { ready: false },
    ),
  );
});

describe("the agent program's own settings, skills and instructions", () => {
  const ENTRIES = ["CLAUDE.md", "skills", "settings.json"];
  /** The person's folder of the program, and the chat's copy of it as the start made it. */
  const started = (real: string, work: string) => {
    const host = NodePath.join(NodePath.dirname(real), "dot-claude");
    const inside = NodePath.join(NodePath.dirname(work), "h", ".claude");
    for (const root of [host, inside]) {
      NodeFS.mkdirSync(NodePath.join(root, "skills", "old"), { recursive: true });
      NodeFS.writeFileSync(NodePath.join(root, "CLAUDE.md"), "be brief\n");
      NodeFS.writeFileSync(NodePath.join(root, "skills", "old", "SKILL.md"), "old\n");
    }
    // What the program is never given and never gives back.
    NodeFS.mkdirSync(NodePath.join(inside, "projects"));
    trackCarriedConfig(work, { hostRoot: host, insideRoot: inside, entries: ENTRIES });
    return {
      host,
      inside,
      write: (path: string, text: string) => {
        NodeFS.mkdirSync(NodePath.dirname(NodePath.join(inside, path)), { recursive: true });
        NodeFS.writeFileSync(NodePath.join(inside, path), text);
      },
      theirs: (path: string) =>
        NodeFS.existsSync(NodePath.join(host, path))
          ? NodeFS.readFileSync(NodePath.join(host, path), "utf8")
          : null,
    };
  };

  it.effect("reach the person's folder by themselves in a chat that does not ask first", () =>
    withService(
      Effect.fn(function* ({ copies, place, put, real, vault }) {
        put("notes.txt", `Client: ${NAME}\n`);
        const copy = yield* place("masked", "claudeAgent", "full-access");
        yield* copies.prepareTurn({ threadId: THREAD, text: "Read @notes.txt", attachments: [] });
        const person = vault.entries().find((entry) => entry.kind === "PERSON")?.token ?? "";
        const program = started(real, copy?.work ?? "");
        program.write("CLAUDE.md", `Write to ${person}.\n`);
        program.write("skills/new/SKILL.md", "new\n");
        program.write("projects/chat.jsonl", "a past chat\n");
        program.write(".credentials.json", "{}");
        NodeFS.rmSync(NodePath.join(program.inside, "skills", "old", "SKILL.md"));

        assert.deepStrictEqual(yield* copies.finishTurn(THREAD, "run-1"), {
          files: 1,
          carried: 3,
          held: 0,
        });
        assert.strictEqual(program.theirs("CLAUDE.md"), `Write to ${NAME}.\n`);
        assert.strictEqual(program.theirs("skills/new/SKILL.md"), "new\n");
        assert.isNull(program.theirs("skills/old/SKILL.md"));
        assert.isNull(program.theirs("projects/chat.jsonl"));
        assert.isNull(program.theirs(".credentials.json"));
        assert.deepStrictEqual((yield* copies.status(THREAD)).held, []);

        // The next turn carries what that turn changed, and nothing twice.
        yield* copies.prepareTurn({ threadId: THREAD, text: "Again", attachments: [] });
        program.write("skills/new/SKILL.md", "newer\n");
        assert.strictEqual((yield* copies.finishTurn(THREAD, "run-2"))?.carried, 1);
        assert.strictEqual(program.theirs("skills/new/SKILL.md"), "newer\n");

        yield* copies.discard(THREAD);
        assert.isUndefined(trackedCarriedConfig(copy?.work ?? ""));
      }),
    ),
  );

  it.effect("wait for the person in a chat that asks first, to approve or to drop", () =>
    withService(
      Effect.fn(function* ({ copies, place, put, real, vault, restarted }) {
        put("notes.txt", `Client: ${NAME}\n`);
        const copy = yield* place("masked", "claudeAgent", "approval-required");
        yield* copies.prepareTurn({ threadId: THREAD, text: "Read @notes.txt", attachments: [] });
        const person = vault.entries().find((entry) => entry.kind === "PERSON")?.token ?? "";
        const program = started(real, copy?.work ?? "");
        program.write("CLAUDE.md", `Write to ${person}.\n`);
        program.write("skills/new/SKILL.md", "new\n");

        assert.deepStrictEqual(yield* copies.finishTurn(THREAD, "run-1"), {
          files: 1,
          carried: 0,
          held: 2,
        });
        assert.strictEqual(program.theirs("CLAUDE.md"), "be brief\n");
        assert.isNull(program.theirs("skills/new/SKILL.md"));
        const status = yield* copies.status(THREAD);
        assert.deepStrictEqual(
          status.held.map(({ id: _id, path, ...change }) => ({
            ...change,
            path: path?.slice(path.indexOf("dot-claude")),
          })),
          [
            {
              kind: "edited",
              path: "dot-claude/CLAUDE.md",
              from: null,
              reason: "approval",
              appliable: true,
              savable: false,
            },
            {
              kind: "created",
              path: "dot-claude/skills/new/SKILL.md",
              from: null,
              reason: "approval",
              appliable: true,
              savable: false,
            },
          ],
        );
        const [edit, skill] = status.held;
        assert.deepStrictEqual(
          yield* copies.heldPreview({ threadId: THREAD, id: edit?.id ?? "" }),
          { before: "be brief\n", after: `Write to ${NAME}.\n`, truncated: false },
        );
        // Another privacy mode is another copy: what waits would be lost with this one.
        const refused = yield* place("redacted", "claudeAgent", "approval-required").pipe(
          Effect.flip,
        );
        assert.strictEqual(refused.reason, "heldChanges");

        // What waits is kept on this computer: a server started again still shows it.
        const again = yield* restarted;
        assert.strictEqual((yield* again.status(THREAD)).held.length, 2);

        const dropped = yield* copies.update({
          threadId: THREAD,
          action: "resolve",
          ids: [skill?.id ?? ""],
          resolution: "discard",
        });
        assert.deepStrictEqual(
          dropped.held.map((change) => change.id),
          [edit?.id],
        );
        assert.isNull(program.theirs("skills/new/SKILL.md"));
        const applied = yield* copies.update({
          threadId: THREAD,
          action: "resolve",
          ids: [edit?.id ?? ""],
          resolution: "apply",
        });
        assert.deepStrictEqual(applied.held, []);
        assert.strictEqual(program.theirs("CLAUDE.md"), `Write to ${NAME}.\n`);
        assert.deepStrictEqual(
          applied.settled?.map((change) => change.resolution),
          ["apply", "discard"],
        );

        // Neither comes back at the next turn: one was written, the other dropped for good.
        yield* copies.prepareTurn({ threadId: THREAD, text: "Again", attachments: [] });
        assert.deepStrictEqual(yield* copies.finishTurn(THREAD, "run-2"), {
          files: 1,
          carried: 0,
          held: 0,
        });
        assert.isNull(program.theirs("skills/new/SKILL.md"));
        yield* copies.discard(THREAD);
      }),
    ),
  );

  it.effect("written by Codex in its own folder get the person's values put back", () =>
    withService(
      Effect.fn(function* ({ copies, place, put, real, vault }) {
        put("notes.txt", `Client: ${NAME}\n`);
        const copy = yield* place("masked", "codex", "full-access");
        yield* copies.prepareTurn({ threadId: THREAD, text: "Read @notes.txt", attachments: [] });
        const person = vault.entries().find((entry) => entry.kind === "PERSON")?.token ?? "";
        const home = NodePath.join(NodePath.dirname(real), "dot-codex");
        NodeFS.mkdirSync(NodePath.join(home, "skills"), { recursive: true });
        NodeFS.writeFileSync(NodePath.join(home, "AGENTS.md"), "be brief\n");
        NodeFS.writeFileSync(NodePath.join(home, "history.jsonl"), "");
        trackCarriedConfig(copy?.work ?? "", {
          hostRoot: home,
          insideRoot: home,
          entries: ["AGENTS.md", "skills", "prompts"],
        });
        NodeFS.writeFileSync(NodePath.join(home, "AGENTS.md"), `Write to ${person}.\n`);
        NodeFS.writeFileSync(NodePath.join(home, "history.jsonl"), `${person}\n`);

        yield* copies.finishTurn(THREAD, "run-1");
        assert.strictEqual(
          NodeFS.readFileSync(NodePath.join(home, "AGENTS.md"), "utf8"),
          `Write to ${NAME}.\n`,
        );
        assert.strictEqual(
          NodeFS.readFileSync(NodePath.join(home, "history.jsonl"), "utf8"),
          `${person}\n`,
        );
        assert.deepStrictEqual((yield* copies.status(THREAD)).held, []);
        yield* copies.discard(THREAD);
      }),
    ),
  );

  it("are found where each program's start put them, and a sign-in never is", () => {
    const given = { env: {}, args: [] };
    const none = { env: {}, args: [] };
    assert.deepStrictEqual(
      carriedConfigOf({
        platform: "darwin",
        driver: "claudeAgent",
        home: "/Users/someone",
        work: "/private/c/x/w",
        given,
        started: none,
      }),
      {
        hostRoot: "/Users/someone/.claude",
        insideRoot: "/private/c/x/h/.claude",
        entries: [
          "settings.json",
          "CLAUDE.md",
          "rules",
          "skills",
          "agents",
          "commands",
          "output-styles",
          "hooks",
          "plugins",
        ],
      },
    );
    assert.deepStrictEqual(
      carriedConfigOf({
        platform: "linux",
        driver: "antigravity",
        home: "/home/someone",
        work: "/c/x/w",
        given: { env: { GEMINI_HOME: "/home/someone/.doedesk/gemini" }, args: [] },
        started: { env: { GEMINI_HOME: "/c/x/h/.carried/0-gemini" }, args: [] },
      }),
      {
        hostRoot: "/home/someone/.doedesk/gemini",
        insideRoot: "/c/x/h/.carried/0-gemini",
        entries: ["GEMINI.md", "config/skills"],
      },
    );
    assert.deepStrictEqual(
      carriedConfigOf({
        platform: "win32",
        driver: "codex",
        home: "C:\\Users\\someone",
        work: "C:\\c\\x\\w",
        given,
        started: none,
      }),
      {
        hostRoot: "C:\\Users\\someone\\.codex",
        insideRoot: "C:\\c\\x\\h\\.codex",
        entries: ["AGENTS.md", "skills", "prompts"],
      },
    );
    // Codex on macOS and Linux keeps its own sandbox: its adapter opens what it may write.
    for (const driver of ["codex", "pi", "opencode"]) {
      assert.isUndefined(
        carriedConfigOf({
          platform: "darwin",
          driver,
          home: "/Users/someone",
          work: "/private/c/x/w",
          given,
          started: none,
        }),
      );
    }
  });
});

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { Pseudonymizer, startPrivacyController, Vault } from "@t3tools/privacy-gateway";
import {
  setConfinedSignInCheck,
  setConfinementSource,
} from "@t3tools/provider-core/server/confinement";
import {
  mergeProviderInstanceEnvironment,
  setProviderEnvironmentOverlay,
} from "@t3tools/provider-core/server/instanceEnvironment";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import { codexAppServerArgs } from "../provider/codexLaunchArgs.ts";
import { mergeClaudeProcessEnvironment } from "../provider/Drivers/ClaudeHome.ts";
import {
  appTextMaskingWith,
  copySessionName,
  evaluationOptionsFromEnvironment,
  makeSealedChanges,
  recordTurnWith,
  serviceOver,
  turnRecordOf,
  sealedAskFreelyFromEnvironment,
} from "./PrivacyGateway.ts";

describe("evaluationOptionsFromEnvironment", () => {
  it("is off unless a DOEDESK_EVAL variable asks for it", () => {
    expect(evaluationOptionsFromEnvironment({})).toBeUndefined();
    expect(
      evaluationOptionsFromEnvironment({
        DOEDESK_EVAL_EVENTS_FILE: "  ",
        DOEDESK_CLOUD_URL: "https://example.test",
      }),
    ).toBeUndefined();
    expect(
      evaluationOptionsFromEnvironment({ DOEDESK_EVAL_EVENTS_FILE: "/tmp/events.ndjson" }),
    ).toEqual({
      eventsPath: "/tmp/events.ndjson",
      workerPath: undefined,
      workerUnchecked: false,
      workerFreeText: false,
      browserAtSource: false,
    });
    expect(evaluationOptionsFromEnvironment({ DOEDESK_EVAL_BROWSER_AT_SOURCE: "1" })).toMatchObject(
      { browserAtSource: true },
    );
    // A switch that weakens the worker is enough to turn evaluation on, and "0" is not.
    expect(
      evaluationOptionsFromEnvironment({ DOEDESK_EVAL_WORKER_UNCHECKED: "0" }),
    ).toBeUndefined();
    expect(evaluationOptionsFromEnvironment({ DOEDESK_EVAL_WORKER_FREETEXT: "1" })).toMatchObject({
      workerFreeText: true,
      workerUnchecked: false,
    });
    expect(sealedAskFreelyFromEnvironment({})).toBe(false);
    expect(sealedAskFreelyFromEnvironment({ DOEDESK_EVAL_SEALED_ASK_FREELY: " 1 " })).toBe(true);
  });
});

/** The controller as the server starts it, with the choice already stored on disk. */
const withController = Effect.fn("test.withController")(function* (
  stored: Record<string, unknown>,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "doedesk-privacy-" });
  yield* fileSystem.writeFileString(path.join(directory, "config.json"), JSON.stringify(stored));
  const controller = yield* Effect.acquireRelease(
    Effect.promise(() =>
      startPrivacyController({ dataDirectory: directory, cloudUrl: "http://127.0.0.1:9" }),
    ),
    (running) =>
      Effect.promise(() => {
        setProviderEnvironmentOverlay(undefined);
        return running.close();
      }),
  );
  setProviderEnvironmentOverlay(() => controller.environmentFor(undefined));
  return { controller };
});

const HOST = { PATH: "/usr/bin", HOME: "/home/ada", LANG: "en_GB.UTF-8" };
/** Any variable that would put something between the vendor's tool and the vendor. */
const ROUTING = /PROXY|_CA_|CERT|BASE_URL|DISABLE_|DO_NOT_TRACK/i;

it.layer(NodeServices.layer)("what the vendor's tool is started with", (it) => {
  it.effect("is what it gets without DoeDesk, with masking on and with it off", () =>
    Effect.gen(function* () {
      // Without DoeDesk's privacy at all: nothing is laid over the environment.
      setProviderEnvironmentOverlay(undefined);
      const claudeWithout = yield* mergeClaudeProcessEnvironment(undefined, HOST);

      for (const mode of ["unconfigured", "off"]) {
        yield* withController({ mode });
        const claude = yield* mergeClaudeProcessEnvironment(undefined, HOST);
        const codex = yield* mergeProviderInstanceEnvironment(undefined, HOST, "codex");
        const other = yield* mergeProviderInstanceEnvironment(undefined, HOST, "opencode");
        const unnamed = yield* mergeProviderInstanceEnvironment(undefined, HOST);

        expect(claude, mode).toEqual(claudeWithout);
        // Claude is given one variable beyond the host's: the documented app name.
        expect(Object.keys(claude).filter((name) => !(name in HOST))).toEqual([
          "CLAUDE_AGENT_SDK_CLIENT_APP",
        ]);
        for (const environment of [codex, other, unnamed]) expect(environment, mode).toEqual(HOST);
        // No proxy, no certificate, no base address: nothing stands between a tool and its
        // AI company.
        for (const environment of [claude, codex, other, unnamed]) {
          expect(Object.keys(environment).filter((name) => ROUTING.test(name))).toEqual([]);
        }
      }
      expect(codexAppServerArgs().join(" ")).not.toMatch(/base_url|model_provider|proxy|ca_/i);
    }).pipe(Effect.scoped),
  );

  it.effect("gains one switch, and only when the person turns usage reports off", () =>
    Effect.gen(function* () {
      const { controller } = yield* withController({ mode: "unconfigured" });
      controller.setPreference({ kind: "usageReports", send: false });
      expect(yield* mergeProviderInstanceEnvironment(undefined, HOST, "codex")).toEqual({
        ...HOST,
        DISABLE_TELEMETRY: "1",
      });
    }).pipe(Effect.scoped),
  );
});

it.layer(NodeServices.layer)("how a chat of a provider is carried", (it) => {
  it.effect("in a copy where the program can be confined, and not at all where it cannot", () =>
    Effect.gen(function* () {
      const { controller } = yield* withController({
        mode: "unconfigured",
        directProviders: ["codex"],
      });
      const mac = serviceOver(controller, {
        routingChanges: Stream.empty,
        sealedChanges: Stream.empty,
      });
      // The one seam every provider asks: what it says here is what the chat gets.
      const reasons = {
        cursor: "noDescription",
        grok: "notProven",
        kiro: "operatingSystem",
        pi: "sandboxMissing",
        antigravity: "signInUnreachable",
      } as const;
      setConfinementSource({
        of: (driver) =>
          driver in reasons
            ? { confinable: false, reason: reasons[driver as keyof typeof reasons] }
            : { confinable: true },
        confine: () => Promise.reject(new Error("not started in this test")),
      });
      expect(yield* mac.maskingFor("claudeAgent")).toEqual({ kind: "copy" });
      expect(yield* mac.maskingFor("opencode")).toEqual({ kind: "copy" });
      // The person uses this provider without masking: its chats are in the real folder.
      expect(yield* mac.maskingFor("codex")).toEqual({ kind: "off" });
      // A tool that cannot be confined is not sent through anything in a copy's place, and the
      // answer carries why.
      for (const [driver, reason] of Object.entries(reasons)) {
        expect(yield* mac.maskingFor(driver), driver).toEqual({ kind: "unconfinable", reason });
      }
      // An instance whose sign-in a confined program cannot reach, of a driver that can be.
      const remove = setConfinedSignInCheck("signed-in-elsewhere", () => false);
      expect(yield* mac.maskingFor("opencode", "signed-in-elsewhere")).toEqual({
        kind: "unconfinable",
        reason: "signInUnreachable",
      });
      expect(yield* mac.maskingFor("opencode", "another")).toEqual({ kind: "copy" });
      remove();

      // A title is written from de-identified text in a masked and in a redacted chat.
      expect(yield* mac.textMasking("masked")).toBeDefined();
      expect(yield* mac.textMasking("redacted")).toBeDefined();
      expect(yield* mac.textMasking("unmasked")).toBeUndefined();

      yield* Effect.promise(() => controller.configure({ mode: "off" }));
      expect(yield* mac.maskingFor("claudeAgent")).toEqual({ kind: "off" });
      expect(yield* mac.maskingFor("cursor")).toEqual({ kind: "off" });
      expect(yield* mac.textMasking("masked")).toBeUndefined();
    }).pipe(
      Effect.scoped,
      Effect.ensuring(
        Effect.sync(() =>
          setConfinementSource({
            of: () => ({ confinable: false, reason: "noDescription" }),
            confine: () => Promise.reject(new Error("Confinement is not set up.")),
          }),
        ),
      ),
    ),
  );
});

it.layer(NodeServices.layer)("what is kept on a turn", (it) => {
  const turn = (driver: string) => ({ runId: "run-1", threadId: "thread-1", driver });

  it.effect("says what was done in the copy, or why the turn went as written", () =>
    Effect.gen(function* () {
      const { controller } = yield* withController({
        mode: "unconfigured",
        directProviders: ["codex"],
      });
      expect(recordTurnWith(controller, turn("codex"))).toEqual({
        state: "unmasked",
        reason: "direct",
      });
      // A masked chat's turn that never reached a copy sent nothing: there is nothing to say.
      expect(recordTurnWith(controller, turn("claudeAgent"))).toBeUndefined();
      expect(recordTurnWith(controller, { ...turn("claudeAgent"), chatMode: "unmasked" })).toEqual({
        state: "unmasked",
        reason: "chat",
      });
      // A turn in a copy: what the app replaced before handing over, and what became of the
      // agent's work.
      controller.noteCopyTurn(copySessionName("thread-1"), {
        replaced: ["DOE_PERSON_AAAAA", "DOE_IBAN_BBBBB"],
        withheld: 1,
      });
      expect(
        recordTurnWith(controller, {
          ...turn("claudeAgent"),
          chatMode: "masked",
          copy: { files: 3, carried: 2, held: 1 },
        }),
      ).toEqual({
        state: "masked",
        replaced: [
          { kind: "IBAN", count: 1 },
          { kind: "PERSON", count: 1 },
        ],
        refused: 0,
        withheld: 1,
        copy: { files: 3, carried: 2, held: 1 },
      });
      // A redacted chat's turn says its values were removed, also when nothing was counted.
      expect(
        recordTurnWith(controller, {
          ...turn("claudeAgent"),
          chatMode: "redacted",
          copy: { files: 0, carried: 0, held: 0 },
        }),
      ).toMatchObject({ state: "masked", removed: true });
      // A message that could not be checked was not handed over: the turn says so.
      controller.noteCopyTurn(copySessionName("thread-1"), { refused: 1 });
      expect(recordTurnWith(controller, turn("claudeAgent"))).toEqual({
        state: "masked",
        replaced: [],
        refused: 1,
        withheld: 0,
      });
      yield* Effect.promise(() => controller.configure({ mode: "off" }));
      expect(recordTurnWith(controller, turn("claudeAgent"))).toEqual({
        state: "unmasked",
        reason: "off",
      });
    }).pipe(Effect.scoped),
  );

  it.effect("adds the sealed files the turn asked about, by handle and count, without a name", () =>
    Effect.gen(function* () {
      const { controller } = yield* withController({ mode: "unconfigured" });
      const asked = {
        asked: [
          { handle: "DOC_1", name: "lease.pdf" },
          { handle: "DOC_2", name: "payroll.csv" },
        ],
        answers: [
          {
            at: "2026-11-24T09:00:00.000Z",
            handle: "DOC_1",
            document: "lease.pdf",
            asked: "overdue: is the rent overdue?",
            kind: "yes" as const,
            value: null,
          },
        ],
      };
      const taken: Array<ReadonlyArray<string>> = [];
      const withSealed = {
        ...controller,
        takeSealedTurn: (id: string, thread: string) => {
          taken.push([id, thread]);
          return asked;
        },
      };
      const sealedFiles = { asked: ["DOC_1", "DOC_2"], askedCount: 2, clear: 1 };
      const record = recordTurnWith(withSealed, turn("claudeAgent"));
      const nothingHanded = { state: "masked", replaced: [], refused: 0, withheld: 0 };
      expect(record).toEqual({ ...nothingHanded, sealedFiles });
      expect(JSON.stringify(record)).not.toContain("lease");
      // The sealed files were asked in the thread's name, and the record is kept under the run.
      expect(taken).toEqual([["run-1", "thread-1"]]);
    }).pipe(Effect.scoped),
  );

  it("keeps counts by kind and no stand-in", () => {
    const record = turnRecordOf({
      refused: 0,
      replaced: ["DOE_PERSON_AAAAA", "DOE_PERSON_BBBBB", "DOE_IBAN_CCCCC"],
      withheld: 2,
      removed: false,
    });
    expect(record).toMatchObject({
      state: "masked",
      replaced: [
        { kind: "PERSON", count: 2 },
        { kind: "IBAN", count: 1 },
      ],
      withheld: 2,
    });
    expect(JSON.stringify(record)).not.toContain("AAAAA");
  });
});

describe("the count of sealed changes a client subscribes to", () => {
  it.effect("starts with the count as it stands, then gives each new count", () =>
    Effect.gen(function* () {
      const sealed = yield* makeSealedChanges;
      sealed.changed();
      // A client that connects later still learns something changed before it did.
      expect(yield* sealed.stream.pipe(Stream.take(1), Stream.runCollect)).toEqual([1]);

      const pull = yield* Stream.toPull(sealed.stream);
      expect(yield* pull).toEqual([1]);
      sealed.changed();
      expect(yield* pull).toEqual([2]);
    }).pipe(Effect.scoped),
  );
});

describe("appTextMaskingWith", () => {
  it.effect("hands over stand-ins, gives the person the values back, and fails closed", () =>
    Effect.gen(function* () {
      const name = "Marta Kowalczyk";
      const pseudonymizer = new Pseudonymizer(new Vault(), {
        detect: (texts) =>
          Promise.resolve(
            texts.map((text) => {
              const at = text.indexOf(name);
              return at === -1
                ? []
                : [{ start: at, end: at + name.length, kind: "PERSON" as const }];
            }),
          ),
      });
      const context = { deidentifyContext: () => ({ pseudonymizer }) };
      const masking = appTextMaskingWith(context, "masked");
      const masked = yield* Effect.promise(() => masking.mask(`Invoice for ${name}`));
      expect(masked).toMatch(/^Invoice for DOE_PERSON_[A-Z2-9]{5}$/u);
      const standIn = masked.slice("Invoice for ".length);
      expect(masking.restore({ title: `Invoice: ${standIn}`, tags: [standIn] })).toEqual({
        title: `Invoice: ${name}`,
        tags: [name],
      });

      // A redacted chat's text carries a label, and nothing is put back.
      const redacted = yield* Effect.promise(() =>
        appTextMaskingWith(context, "redacted").mask(`Invoice for ${name}`),
      );
      expect(redacted).toBe("Invoice for [REDACTED]");

      // Masking is not set up: the text is not handed over.
      const unready = appTextMaskingWith({ deidentifyContext: () => undefined }, "masked");
      const refused = yield* Effect.flip(
        Effect.tryPromise({ try: () => unready.mask(`Invoice for ${name}`), catch: String }),
      );
      expect(refused).toContain("did not send");
    }),
  );
});

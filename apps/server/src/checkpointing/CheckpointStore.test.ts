// @effect-diagnostics nodeBuiltinImport:off
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import { CheckpointRef, ThreadId, type VcsError } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as PlatformError from "effect/PlatformError";
import * as Scope from "effect/Scope";
import * as TestClock from "effect/testing/TestClock";
import { describe, expect } from "vite-plus/test";

import * as Base64Url from "effect/encoding/Base64Url";
import { parseTurnDiffFilesFromNumstat } from "./Diffs.ts";
import * as CheckpointStore from "./CheckpointStore.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as ServerConfig from "../config.ts";
import { setSealedFolderPaths } from "../privacy/agentWorkspaces.ts";

function checkpointRefForThreadTurn(threadId: ThreadId, turnCount: number): CheckpointRef {
  return CheckpointRef.make(`refs/t3/checkpoints/${Base64Url.encode(threadId)}/turn/${turnCount}`);
}

const layerServerConfig = ServerConfig.ServerConfig.layerTest(process.cwd(), {
  prefix: "t3-checkpoint-store-test-",
});
const layerVcsProcessTest = VcsProcess.layer.pipe(
  Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);
const layerVcsDriverTest = VcsDriverRegistry.layer.pipe(Layer.provide(layerVcsProcessTest));
const layerCheckpointStoreTest = CheckpointStore.layer.pipe(
  Layer.provideMerge(layerVcsDriverTest),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);
const layerTest = layerCheckpointStoreTest.pipe(
  Layer.provideMerge(layerVcsProcessTest),
  Layer.provideMerge(layerVcsDriverTest),
  Layer.provideMerge(layerServerConfig),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

function makeTmpDir(
  prefix = "checkpoint-store-test-",
): Effect.Effect<string, PlatformError.PlatformError, FileSystem.FileSystem | Scope.Scope> {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    return yield* fileSystem.makeTempDirectoryScoped({ prefix });
  });
}

function writeTextFile(
  filePath: string,
  contents: string,
): Effect.Effect<void, PlatformError.PlatformError, FileSystem.FileSystem> {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    yield* fileSystem.writeFileString(filePath, contents);
  });
}

function git(
  cwd: string,
  args: ReadonlyArray<string>,
  options: {
    readonly committedAt?: string;
    readonly allowNonZeroExit?: boolean;
    readonly stdin?: string;
  } = {},
): Effect.Effect<string, VcsError, VcsProcess.VcsProcess> {
  return Effect.gen(function* () {
    const vcsProcess = yield* VcsProcess.VcsProcess;
    const result = yield* vcsProcess.run({
      operation: "CheckpointStore.test.git",
      command: "git",
      cwd,
      args,
      timeoutMs: 10_000,
      ...(options.committedAt === undefined
        ? {}
        : { env: { ...process.env, GIT_COMMITTER_DATE: options.committedAt } }),
      ...(options.allowNonZeroExit === undefined
        ? {}
        : { allowNonZeroExit: options.allowNonZeroExit }),
      ...(options.stdin === undefined ? {} : { stdin: options.stdin }),
    });
    return result.stdout.trim();
  });
}

function initRepoWithCommit(
  cwd: string,
): Effect.Effect<
  void,
  VcsError | PlatformError.PlatformError,
  VcsProcess.VcsProcess | FileSystem.FileSystem
> {
  return Effect.gen(function* () {
    yield* git(cwd, ["init"]);
    yield* git(cwd, ["config", "user.email", "test@test.com"]);
    yield* git(cwd, ["config", "user.name", "Test"]);
    yield* writeTextFile(NodePath.join(cwd, "README.md"), "# test\n");
    yield* git(cwd, ["add", "."]);
    yield* git(cwd, ["commit", "-m", "initial commit"]);
  });
}

function buildLargeText(lineCount = 5_000): string {
  return Array.from({ length: lineCount }, (_, index) => `line ${String(index).padStart(5, "0")}`)
    .join("\n")
    .concat("\n");
}

it.layer(layerTest)("CheckpointStore.layer", (it) => {
  it.effect("detects a nested workspace without its own .git entry", () =>
    Effect.gen(function* () {
      const tmp = yield* makeTmpDir();
      yield* initRepoWithCommit(tmp);
      const fileSystem = yield* FileSystem.FileSystem;
      const nested = NodePath.join(tmp, "packages", "nested");
      yield* fileSystem.makeDirectory(nested, { recursive: true });
      const checkpointStore = yield* CheckpointStore.CheckpointStore;
      expect(yield* checkpointStore.isGitRepository(nested)).toBe(true);
    }),
  );
  it.effect("keeps history for a plain folder outside it, so undo and changes work", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const folder = yield* makeTmpDir("plain-folder-");
      const letter = NodePath.join(folder, "letter.txt");
      yield* writeTextFile(letter, "Dear Khalid,\n");
      const checkpointStore = yield* CheckpointStore.CheckpointStore;
      const { stateDir } = yield* ServerConfig.ServerConfig;

      expect(yield* checkpointStore.isGitRepository(folder)).toBe(false);
      expect(yield* checkpointStore.ensureRepository(folder)).toBe(true);
      // The folder gets a pointer, not a repository: the history is in the app's data folder.
      const pointer = yield* fileSystem.readFileString(NodePath.join(folder, ".git"));
      expect(pointer.startsWith("gitdir:")).toBe(true);
      expect(pointer).toContain(NodePath.join(stateDir, "folder-history"));

      const threadId = ThreadId.make("thread-plain-folder");
      const before = checkpointRefForThreadTurn(threadId, 0);
      const after = checkpointRefForThreadTurn(threadId, 1);
      yield* checkpointStore.captureCheckpoint({ cwd: folder, checkpointRef: before });
      yield* writeTextFile(letter, "Dear Khalid,\nYour extension is approved.\n");
      yield* writeTextFile(NodePath.join(folder, ".DS_Store"), "noise");
      yield* checkpointStore.captureCheckpoint({
        cwd: folder,
        checkpointRef: after,
        previousCheckpointRef: before,
      });

      const diff = yield* checkpointStore.diffCheckpoints({
        cwd: folder,
        fromCheckpointRef: before,
        toCheckpointRef: after,
        ignoreWhitespace: false,
      });
      expect(diff).toContain("+Your extension is approved.");
      expect(diff).not.toContain(".DS_Store");

      expect(yield* checkpointStore.restoreCheckpoint({ cwd: folder, checkpointRef: before })).toBe(
        true,
      );
      expect(yield* fileSystem.readFileString(letter)).toBe("Dear Khalid,\n");
    }),
  );

  it.effect("takes a sealed file out of a plain folder's history and keeps it out", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const folder = yield* makeTmpDir("plain-folder-");
      // A space, Arabic letters and brackets: quoted where history is rewritten, and no pattern.
      const contract = NodePath.join(folder, "contracts", "عقد الإيجار [1].md");
      const annex = NodePath.join(folder, "annex.md");
      const notes = NodePath.join(folder, "notes.txt");
      yield* fileSystem.makeDirectory(NodePath.dirname(contract));
      yield* writeTextFile(contract, "Rent: 480,000 SAR a year.\n");
      yield* writeTextFile(annex, "Deposit: 40,000 SAR.\n");
      yield* writeTextFile(notes, "first\n");
      const checkpointStore = yield* CheckpointStore.CheckpointStore;
      yield* checkpointStore.ensureRepository(folder);
      const threadId = ThreadId.make("thread-sealed-history");
      const first = checkpointRefForThreadTurn(threadId, 0);
      const second = checkpointRefForThreadTurn(threadId, 1);
      yield* checkpointStore.captureCheckpoint({ cwd: folder, checkpointRef: first });
      yield* writeTextFile(contract, "Rent: 520,000 SAR a year.\n");
      yield* writeTextFile(notes, "second\n");
      yield* checkpointStore.captureCheckpoint({
        cwd: folder,
        checkpointRef: second,
        previousCheckpointRef: first,
      });
      const copies = (yield* git(folder, ["rev-list", "--all", "--objects"]))
        .split("\n")
        .filter((line) => line.endsWith(".md"))
        .map((line) => line.slice(0, 40));
      // Two versions of the contract and one of the annex.
      expect(copies).toHaveLength(3);
      expect(yield* checkpointStore.fileHistory(contract)).toEqual({
        keptByGit: false,
        seenByTurns: true,
      });

      // An agent that takes the folder for a repository can have staged the file itself.
      yield* git(folder, ["add", "--", "contracts"]);
      // Sealing moves the files out of the folder, then has their history forgotten: both at once.
      yield* fileSystem.remove(contract);
      yield* fileSystem.remove(annex);
      yield* checkpointStore.sealChanged({ kind: "sealed", paths: [contract, annex] });

      expect(
        yield* git(folder, ["log", "--all", "--format=%H", "--", "contracts", "annex.md"]),
      ).toBe("");
      expect(yield* git(folder, ["ls-files", "--", "contracts"])).toBe("");
      for (const copy of copies) {
        expect(yield* git(folder, ["cat-file", "-t", copy], { allowNonZeroExit: true })).toBe("");
      }
      // The rest of the history is as it was.
      const diff = yield* checkpointStore.diffCheckpoints({
        cwd: folder,
        fromCheckpointRef: first,
        toCheckpointRef: second,
        ignoreWhitespace: false,
      });
      expect(diff).toContain("+second");
      expect(diff).not.toContain("SAR");

      // Unsealed again, the file is neither stored by a checkpoint nor removed by a restore.
      yield* writeTextFile(contract, "Rent: 520,000 SAR a year.\n");
      const third = checkpointRefForThreadTurn(threadId, 2);
      yield* checkpointStore.captureCheckpoint({
        cwd: folder,
        checkpointRef: third,
        previousCheckpointRef: second,
      });
      expect(yield* git(folder, ["log", "--all", "--format=%H", "--", "contracts"])).toBe("");
      expect(yield* checkpointStore.restoreCheckpoint({ cwd: folder, checkpointRef: first })).toBe(
        true,
      );
      expect(yield* fileSystem.readFileString(notes)).toBe("first\n");
      expect(yield* fileSystem.readFileString(contract)).toBe("Rent: 520,000 SAR a year.\n");
    }),
  );

  it.effect.each([{ packed: false }, { packed: true }])(
    "takes a sealed file out of DoeDesk's checkpoints in the person's repository, and nothing of theirs: %j",
    ({ packed }) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const repository = yield* makeTmpDir();
        yield* initRepoWithCommit(repository);
        const review = NodePath.join(repository, "hr", "Reem review.txt");
        const draft = NodePath.join(repository, "draft.txt");
        yield* fileSystem.makeDirectory(NodePath.dirname(review));
        yield* writeTextFile(review, "Rating: meets expectations.\n");
        yield* git(repository, ["add", "."]);
        yield* git(repository, ["commit", "-m", "the review as filed"]);
        const checkpointStore = yield* CheckpointStore.CheckpointStore;
        const threadId = ThreadId.make("thread-own-repository");
        const first = checkpointRefForThreadTurn(threadId, 0);
        const second = checkpointRefForThreadTurn(threadId, 1);
        const untracked = NodePath.join(repository, "export.json");
        yield* writeTextFile(untracked, "[]\n");
        expect(yield* checkpointStore.fileHistory(untracked)).toEqual({
          keptByGit: false,
          seenByTurns: false,
        });
        // Typed and never committed: only DoeDesk's checkpoints hold these lines.
        yield* writeTextFile(review, "Rating: meets expectations.\nSalary to be cut by 12%.\n");
        yield* writeTextFile(draft, "first\n");
        yield* checkpointStore.captureCheckpoint({ cwd: repository, checkpointRef: first });
        yield* writeTextFile(
          review,
          "Rating: meets expectations.\nSalary to be cut by 12%.\nNot to be shared.\n",
        );
        yield* writeTextFile(draft, "second\n");
        yield* checkpointStore.captureCheckpoint({
          cwd: repository,
          checkpointRef: second,
          previousCheckpointRef: first,
        });
        // The warning is for the person's own commits: a file only checkpoints hold gets none.
        expect(yield* checkpointStore.fileHistory(untracked)).toEqual({
          keptByGit: false,
          seenByTurns: true,
        });
        // A checkpoint is not a chat: asked about the chats that ran here, one made by another
        // DoeDesk home in this repository, or for a turn that sent nothing, does not count.
        const ofThisChat = first.slice(0, -1);
        const ofAnotherHome = checkpointRefForThreadTurn(ThreadId.make("thread-elsewhere"), 0);
        expect(yield* checkpointStore.fileHistory(untracked, [])).toEqual({
          keptByGit: false,
          seenByTurns: false,
        });
        expect(yield* checkpointStore.fileHistory(untracked, [ofAnotherHome.slice(0, -1)])).toEqual(
          { keptByGit: false, seenByTurns: false },
        );
        expect(yield* checkpointStore.fileHistory(untracked, [ofThisChat])).toEqual({
          keptByGit: false,
          seenByTurns: true,
        });
        expect(yield* checkpointStore.fileHistory(review)).toEqual({
          keptByGit: true,
          seenByTurns: true,
        });
        // What is the person's and must stay: a staged change, a dangling object, the reflog.
        yield* writeTextFile(NodePath.join(repository, "README.md"), "# test\n\nStaged.\n");
        yield* git(repository, ["add", "README.md"]);
        const dangling = yield* git(repository, ["hash-object", "-w", "--stdin"], {
          stdin: "a note the person hashed and never used\n",
        });
        if (packed) yield* git(repository, ["gc", "--quiet"]);
        const theirs = () =>
          Effect.all([
            git(repository, ["rev-parse", "HEAD"]),
            git(repository, ["ls-files", "--stage"]),
            git(repository, ["reflog", "--format=%H %gs"]),
            git(repository, ["cat-file", "-p", dangling]),
            git(repository, ["show", "HEAD:hr/Reem review.txt"]),
          ]);
        const before = yield* theirs();
        /** Every object an agent can reach by a ref, or find as lost, that holds the text. */
        const holding = (text: string) =>
          Effect.gen(function* () {
            const reachable = (yield* git(repository, ["rev-list", "--all", "--objects"]))
              .split("\n")
              .map((line) => line.slice(0, 40));
            const lost = [
              ...(yield* git(repository, ["fsck", "--unreachable", "--no-reflogs"], {
                allowNonZeroExit: true,
              })).matchAll(/^unreachable \w+ ([0-9a-f]{40})$/gm),
            ].map((match) => match[1] ?? "");
            const found: Array<string> = [];
            for (const oid of [...reachable, ...lost]) {
              if ((yield* git(repository, ["cat-file", "-t", oid])) !== "blob") continue;
              if ((yield* git(repository, ["cat-file", "-p", oid])).includes(text)) found.push(oid);
            }
            return found;
          });
        expect((yield* holding("Salary to be cut")).length).toBeGreaterThan(0);

        yield* fileSystem.remove(review);
        yield* checkpointStore.sealChanged({ kind: "sealed", paths: [review] });

        expect(yield* holding("Salary to be cut")).toEqual([]);
        expect(yield* holding("Not to be shared")).toEqual([]);
        // The store is whole: nothing that is left points at something that was removed.
        expect(yield* git(repository, ["fsck", "--no-dangling"])).toBe("");
        expect(yield* theirs()).toEqual(before);
        // The checkpoints are still there, and still tell the rest of the turn's changes.
        const diff = yield* checkpointStore.diffCheckpoints({
          cwd: repository,
          fromCheckpointRef: first,
          toCheckpointRef: second,
          ignoreWhitespace: false,
        });
        expect(diff).toContain("+second");
        expect(diff).not.toContain("Salary");

        // Unsealed again with its unsaved text, it is neither stored nor touched by a restore.
        yield* writeTextFile(review, "Rating: meets expectations.\nSalary to be cut by 12%.\n");
        yield* checkpointStore.captureCheckpoint({
          cwd: repository,
          checkpointRef: checkpointRefForThreadTurn(threadId, 2),
          previousCheckpointRef: second,
        });
        expect(yield* holding("Salary to be cut")).toEqual([]);
        expect(
          yield* checkpointStore.restoreCheckpoint({ cwd: repository, checkpointRef: first }),
        ).toBe(true);
        expect(yield* fileSystem.readFileString(draft)).toBe("first\n");
        expect(yield* fileSystem.readFileString(review)).toContain("Salary to be cut by 12%.");
      }),
  );

  it.effect("does not count a file the person unsealed between turns as the turn's change", () =>
    Effect.gen(function* () {
      const repository = yield* makeTmpDir();
      yield* initRepoWithCommit(repository);
      const checkpointStore = yield* CheckpointStore.CheckpointStore;
      const threadId = ThreadId.make("thread-unsealed-between-turns");
      const before = checkpointRefForThreadTurn(threadId, 0);
      const after = checkpointRefForThreadTurn(threadId, 1);
      yield* checkpointStore.captureCheckpoint({ cwd: repository, checkpointRef: before });

      const unsealed = NodePath.join(repository, "data", "export.json");
      yield* (yield* FileSystem.FileSystem).makeDirectory(NodePath.dirname(unsealed));
      yield* writeTextFile(unsealed, "[1, 2, 3]\n");
      // Checkpoints carry Git's own time, so the note is made at the first one's.
      yield* TestClock.setTime(
        Number(yield* git(repository, ["log", "-1", "--format=%ct", before])) * 1000,
      );
      yield* checkpointStore.sealChanged({ kind: "unsealed", paths: [unsealed] });
      yield* writeTextFile(
        NodePath.join(repository, "README.md"),
        "# test\n\nThe turn wrote this.\n",
      );
      yield* checkpointStore.captureCheckpoint({
        cwd: repository,
        checkpointRef: after,
        previousCheckpointRef: before,
      });

      const files = parseTurnDiffFilesFromNumstat(
        yield* checkpointStore.diffCheckpoints({
          cwd: repository,
          fromCheckpointRef: before,
          toCheckpointRef: after,
          ignoreWhitespace: false,
          format: "numstat",
        }),
      );
      expect(files.map((file) => file.path)).toEqual(["README.md"]);

      // A store started later, as after a restart, has kept the note.
      const restarted = yield* CheckpointStore.make;
      expect(
        parseTurnDiffFilesFromNumstat(
          yield* restarted.diffCheckpoints({
            cwd: repository,
            fromCheckpointRef: before,
            toCheckpointRef: after,
            ignoreWhitespace: false,
            format: "numstat",
          }),
        ).map((file) => file.path),
      ).toEqual(["README.md"]);
    }),
  );

  it.effect("keeps a file that lies in a sealed folder out of a checkpoint", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const folder = yield* makeTmpDir("plain-folder-");
      const sealedFolder = NodePath.join(folder, "contracts");
      yield* fileSystem.makeDirectory(sealedFolder);
      yield* writeTextFile(NodePath.join(folder, "notes.txt"), "first\n");
      // It arrived a moment ago: the sweep that seals it has not run yet.
      yield* writeTextFile(NodePath.join(sealedFolder, "lease.md"), "Rent: 480,000 SAR.\n");
      setSealedFolderPaths(() => [sealedFolder]);
      yield* Effect.addFinalizer(() => Effect.sync(() => setSealedFolderPaths(() => [])));
      const checkpointStore = yield* CheckpointStore.CheckpointStore;
      yield* checkpointStore.ensureRepository(folder);
      yield* checkpointStore.captureCheckpoint({
        cwd: folder,
        checkpointRef: checkpointRefForThreadTurn(ThreadId.make("thread-sealed-folder"), 0),
      });

      expect(yield* git(folder, ["log", "--all", "--format=%H", "--", "notes.txt"])).not.toBe("");
      expect(yield* git(folder, ["log", "--all", "--format=%H", "--", "contracts"])).toBe("");
    }),
  );

  it.effect("does not start tracking the home folder", () =>
    Effect.gen(function* () {
      const checkpointStore = yield* CheckpointStore.CheckpointStore;
      const home = yield* HostProcess.HomeDirectory;
      if (yield* checkpointStore.isGitRepository(home)) return;
      expect(yield* checkpointStore.ensureRepository(home)).toBe(false);
    }),
  );

  it.effect("fails the repository probe that other callers read as no repository", () =>
    Effect.gen(function* () {
      const tmp = yield* makeTmpDir();
      yield* git(tmp, ["init"]);
      yield* writeTextFile(NodePath.join(tmp, ".git", "config"), "invalid config\n");
      const registry = yield* VcsDriverRegistry.VcsDriverRegistry;
      const checkpointStore = yield* CheckpointStore.CheckpointStore;

      expect(yield* registry.detect({ cwd: tmp })).toBeNull();
      const probe = yield* Effect.flip(checkpointStore.isGitRepository(tmp));
      expect(probe._tag).toBe("VcsProcessExitError");
    }),
  );
  describe("diffCheckpoints", () => {
    it.effect("returns full oversized checkpoint diffs without truncation", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const checkpointStore = yield* CheckpointStore.CheckpointStore;
        const threadId = ThreadId.make("thread-checkpoint-store");
        const fromCheckpointRef = checkpointRefForThreadTurn(threadId, 0);
        const toCheckpointRef = checkpointRefForThreadTurn(threadId, 1);

        yield* checkpointStore.captureCheckpoint({
          cwd: tmp,
          checkpointRef: fromCheckpointRef,
        });
        yield* writeTextFile(NodePath.join(tmp, "README.md"), buildLargeText());
        yield* checkpointStore.captureCheckpoint({
          cwd: tmp,
          checkpointRef: toCheckpointRef,
        });

        const diff = yield* checkpointStore.diffCheckpoints({
          cwd: tmp,
          fromCheckpointRef,
          toCheckpointRef,
          ignoreWhitespace: true,
        });

        expect(diff).toContain("diff --git");
        expect(diff).not.toContain("[truncated]");
        expect(diff).toContain("+line 04999");
      }),
    );

    it.effect("keeps the patch format clients parse when the repository changes it", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        yield* git(tmp, ["config", "diff.noprefix", "true"]);
        yield* git(tmp, ["config", "diff.suppressBlankEmpty", "true"]);
        yield* git(tmp, ["config", "diff.submodule", "log"]);
        const sub = NodePath.join(tmp, "sub");
        yield* git(tmp, ["init", "sub"]);
        yield* initRepoWithCommit(sub);
        const checkpointStore = yield* CheckpointStore.CheckpointStore;
        const threadId = ThreadId.make("thread-checkpoint-store-noprefix");
        const fromCheckpointRef = checkpointRefForThreadTurn(threadId, 0);
        const toCheckpointRef = checkpointRefForThreadTurn(threadId, 1);

        yield* writeTextFile(NodePath.join(tmp, "README.md"), "# test\n\nbefore\n");
        yield* checkpointStore.captureCheckpoint({
          cwd: tmp,
          checkpointRef: fromCheckpointRef,
        });
        yield* writeTextFile(NodePath.join(tmp, "README.md"), "# test\n\nafter\n");
        yield* git(sub, ["commit", "--allow-empty", "-m", "moved"]);
        yield* checkpointStore.captureCheckpoint({
          cwd: tmp,
          checkpointRef: toCheckpointRef,
        });

        const diff = yield* checkpointStore.diffCheckpoints({
          cwd: tmp,
          fromCheckpointRef,
          toCheckpointRef,
          ignoreWhitespace: false,
        });

        expect(diff).toContain("diff --git a/README.md b/README.md");
        expect(diff).toContain(" # test\n \n-before\n+after\n");
        expect(diff).toContain("diff --git a/sub b/sub");
        expect(diff).toContain("+Subproject commit ");
      }),
    );

    it.effect("can hide indentation churn when changes wrap existing lines", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const checkpointStore = yield* CheckpointStore.CheckpointStore;
        const threadId = ThreadId.make("thread-checkpoint-store-whitespace");
        const fromCheckpointRef = checkpointRefForThreadTurn(threadId, 0);
        const toCheckpointRef = checkpointRefForThreadTurn(threadId, 1);

        const componentPath = NodePath.join(tmp, "Component.tsx");
        yield* writeTextFile(
          componentPath,
          [
            "export function View() {",
            "  return (",
            "    <section>",
            "      <h1>Title</h1>",
            "      <p>Body</p>",
            "    </section>",
            "  );",
            "}",
            "",
          ].join("\n"),
        );
        yield* checkpointStore.captureCheckpoint({
          cwd: tmp,
          checkpointRef: fromCheckpointRef,
        });
        yield* writeTextFile(
          componentPath,
          [
            "export function View() {",
            "  return (",
            "    <section>",
            "      {isReady ? (",
            "        <div>",
            "          <h1>Title</h1>",
            "          <p>Body</p>",
            "        </div>",
            "      ) : null}",
            "    </section>",
            "  );",
            "}",
            "",
          ].join("\n"),
        );
        yield* checkpointStore.captureCheckpoint({
          cwd: tmp,
          checkpointRef: toCheckpointRef,
        });

        const normalDiff = yield* checkpointStore.diffCheckpoints({
          cwd: tmp,
          fromCheckpointRef,
          toCheckpointRef,
          ignoreWhitespace: false,
        });
        const whitespaceIgnoredDiff = yield* checkpointStore.diffCheckpoints({
          cwd: tmp,
          fromCheckpointRef,
          toCheckpointRef,
          ignoreWhitespace: true,
        });

        expect(normalDiff).toContain("diff --git");
        expect(normalDiff).toContain("-      <h1>Title</h1>");
        expect(normalDiff).toContain("+          <h1>Title</h1>");
        expect(whitespaceIgnoredDiff).toContain("diff --git");
        expect(whitespaceIgnoredDiff).toContain("+      {isReady ? (");
        expect(whitespaceIgnoredDiff).toContain("+        <div>");
        expect(whitespaceIgnoredDiff).not.toContain("-      <h1>Title</h1>");
        expect(whitespaceIgnoredDiff).not.toContain("+          <h1>Title</h1>");

        for (const ignoreWhitespace of [false, true]) {
          const numstat = yield* checkpointStore.diffCheckpoints({
            cwd: tmp,
            fromCheckpointRef,
            toCheckpointRef,
            ignoreWhitespace,
            format: "numstat",
          });
          expect(parseTurnDiffFilesFromNumstat(numstat)).toEqual([
            {
              path: "Component.tsx",
              additions: ignoreWhitespace ? 4 : 6,
              deletions: ignoreWhitespace ? 0 : 2,
            },
          ]);
        }
      }),
    );
  });

  describe("checkpoint file summaries", () => {
    it.effect("counts changes whose full patch exceeds the output limit", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const checkpointStore = yield* CheckpointStore.CheckpointStore;
        const threadId = ThreadId.make("large-checkpoint-summary");
        const fromCheckpointRef = checkpointRefForThreadTurn(threadId, 0);
        const toCheckpointRef = checkpointRefForThreadTurn(threadId, 1);
        const filePath = NodePath.join(tmp, "README.md");
        const lineCount = 20_000;
        yield* writeTextFile(filePath, `${"before".repeat(50)}\n`.repeat(lineCount));
        yield* checkpointStore.captureCheckpoint({ cwd: tmp, checkpointRef: fromCheckpointRef });
        yield* writeTextFile(filePath, `${"after".repeat(60)}\n`.repeat(lineCount));
        yield* checkpointStore.captureCheckpoint({ cwd: tmp, checkpointRef: toCheckpointRef });

        const numstat = yield* checkpointStore.diffCheckpoints({
          cwd: tmp,
          fromCheckpointRef,
          toCheckpointRef,
          ignoreWhitespace: false,
          format: "numstat",
        });

        expect(parseTurnDiffFilesFromNumstat(numstat)).toEqual([
          { path: "README.md", additions: lineCount, deletions: lineCount },
        ]);
        expect(numstat.length).toBeLessThan(100);
      }),
    );

    it.effect("preserves file paths and turn ranges without changing the user index", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        yield* git(tmp, ["config", "diff.renames", "copies"]);
        const fileSystem = yield* FileSystem.FileSystem;
        const checkpointStore = yield* CheckpointStore.CheckpointStore;
        const threadId = ThreadId.make("checkpoint-summary-paths");
        const baseline = checkpointRefForThreadTurn(threadId, 0);
        const firstTurn = checkpointRefForThreadTurn(threadId, 1);
        const secondTurn = checkpointRefForThreadTurn(threadId, 2);
        const copiedText = Array.from({ length: 20 }, (_, index) => `copy line ${index}\n`).join(
          "",
        );
        const platform = yield* HostProcess.Platform;
        const renamedPath = platform === "win32" ? "renamed café.txt" : "renamed\tcafé\nname.txt";
        const addedPath = platform === "win32" ? "new café.txt" : "new\tfile\n名.txt";
        for (const [path, contents] of Object.entries({
          "copy-source.txt": copiedText,
          "deleted.txt": "delete me\n",
          "rename-old.txt": "before\nkeep one\nkeep two\nkeep three\n",
          "binary.bin": "\0before",
        })) {
          yield* writeTextFile(NodePath.join(tmp, path), contents);
        }
        yield* checkpointStore.captureCheckpoint({ cwd: tmp, checkpointRef: baseline });

        yield* fileSystem.rename(
          NodePath.join(tmp, "rename-old.txt"),
          NodePath.join(tmp, renamedPath),
        );
        yield* fileSystem.remove(NodePath.join(tmp, "deleted.txt"));
        for (const [path, contents] of Object.entries({
          "copy-source.txt": `${copiedText}one more\n`,
          "copied.txt": copiedText,
          [renamedPath]: "after\nkeep one\nkeep two\nkeep three\n",
          "binary.bin": "\0after",
          "empty.txt": "",
          [addedPath]: "first\nsecond\n",
        })) {
          yield* writeTextFile(NodePath.join(tmp, path), contents);
        }
        yield* checkpointStore.captureCheckpoint({ cwd: tmp, checkpointRef: firstTurn });
        const userIndex = yield* fileSystem.readFile(NodePath.join(tmp, ".git/index"));
        const input = {
          cwd: tmp,
          fromCheckpointRef: baseline,
          toCheckpointRef: firstTurn,
          ignoreWhitespace: false,
          format: "numstat" as const,
        };
        const firstSummary = parseTurnDiffFilesFromNumstat(
          yield* checkpointStore.diffCheckpoints(input),
        );
        const expectedFiles = [
          { path: "binary.bin", additions: 0, deletions: 0 },
          { path: "copied.txt", previousPath: "copy-source.txt", additions: 0, deletions: 0 },
          { path: "copy-source.txt", additions: 1, deletions: 0 },
          { path: "deleted.txt", additions: 0, deletions: 1 },
          { path: "empty.txt", additions: 0, deletions: 0 },
          { path: addedPath, additions: 2, deletions: 0 },
          { path: renamedPath, previousPath: "rename-old.txt", additions: 1, deletions: 1 },
        ].toSorted((left, right) => left.path.localeCompare(right.path));
        expect(firstSummary).toEqual(expectedFiles);

        yield* fileSystem.remove(NodePath.join(tmp, "empty.txt"));
        yield* writeTextFile(NodePath.join(tmp, "copy-source.txt"), "replacement\n");
        yield* checkpointStore.captureCheckpoint({ cwd: tmp, checkpointRef: secondTurn });
        const secondSummary = parseTurnDiffFilesFromNumstat(
          yield* checkpointStore.diffCheckpoints({
            ...input,
            fromCheckpointRef: firstTurn,
            toCheckpointRef: secondTurn,
          }),
        );
        expect(secondSummary).toEqual([
          { path: "copy-source.txt", additions: 1, deletions: 21 },
          { path: "empty.txt", additions: 0, deletions: 0 },
        ]);

        const inclusiveSummary = parseTurnDiffFilesFromNumstat(
          yield* checkpointStore.diffCheckpoints({ ...input, toCheckpointRef: secondTurn }),
        );
        expect(inclusiveSummary).toEqual(
          expectedFiles
            .filter((file) => file.path !== "empty.txt")
            .map((file) =>
              file.path === "copy-source.txt" ? { ...file, additions: 1, deletions: 20 } : file,
            ),
        );
        expect(
          yield* checkpointStore.diffCheckpoints({ ...input, toCheckpointRef: baseline }),
        ).toBe("");
        expect(yield* fileSystem.readFile(NodePath.join(tmp, ".git/index"))).toEqual(userIndex);
      }),
    );

    it.effect("uses HEAD for a missing baseline only when requested", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const checkpointStore = yield* CheckpointStore.CheckpointStore;
        const threadId = ThreadId.make("checkpoint-summary-fallback");
        const fromCheckpointRef = checkpointRefForThreadTurn(threadId, 0);
        const toCheckpointRef = checkpointRefForThreadTurn(threadId, 1);
        yield* writeTextFile(NodePath.join(tmp, "README.md"), "changed\n");
        yield* checkpointStore.captureCheckpoint({ cwd: tmp, checkpointRef: toCheckpointRef });
        const input = {
          cwd: tmp,
          fromCheckpointRef,
          toCheckpointRef,
          ignoreWhitespace: false,
          format: "numstat" as const,
        };

        const error = yield* Effect.flip(checkpointStore.diffCheckpoints(input));
        expect(error._tag).toBe("VcsProcessExitError");
        const numstat = yield* checkpointStore.diffCheckpoints({
          ...input,
          fallbackFromToHead: true,
        });
        expect(parseTurnDiffFilesFromNumstat(numstat)).toEqual([
          { path: "README.md", additions: 1, deletions: 1 },
        ]);
      }),
    );
    it.effect("reads repository paths from a subdirectory workspace under diff.relative", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        yield* git(tmp, ["config", "diff.relative", "true"]);
        const fileSystem = yield* FileSystem.FileSystem;
        const cwd = NodePath.join(tmp, "app");
        yield* fileSystem.makeDirectory(cwd);
        const checkpointStore = yield* CheckpointStore.CheckpointStore;
        const threadId = ThreadId.make("checkpoint-file-paths-subdirectory");
        const refs = {
          cwd,
          fromCheckpointRef: checkpointRefForThreadTurn(threadId, 0),
          toCheckpointRef: checkpointRefForThreadTurn(threadId, 1),
        };
        yield* checkpointStore.captureCheckpoint({ cwd, checkpointRef: refs.fromCheckpointRef });
        yield* writeTextFile(NodePath.join(cwd, "kept.txt"), "kept\n");
        yield* git(cwd, ["add", "kept.txt"]);
        yield* git(cwd, ["commit", "-m", "kept"]);
        yield* writeTextFile(NodePath.join(tmp, "README.md"), "# hidden\n");
        yield* checkpointStore.captureCheckpoint({ cwd, checkpointRef: refs.toCheckpointRef });

        const patch = yield* checkpointStore.diffCheckpoints({
          ...refs,
          ignoreWhitespace: false,
          filePaths: ["app/kept.txt"],
        });
        expect(patch).toContain("+++ b/app/kept.txt");
        expect(patch).toContain("+kept");
        expect(patch).not.toContain("hidden");
        expect(yield* checkpointStore.listAuthoredPaths(refs)).toEqual(new Set(["app/kept.txt"]));
      }),
    );
  });

  describe("listAuthoredPaths", () => {
    it.effect("leaves out paths that only a merged upstream changed", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const checkpointStore = yield* CheckpointStore.CheckpointStore;
        const threadId = ThreadId.make("checkpoint-authored-paths");
        const refs = {
          cwd: tmp,
          fromCheckpointRef: checkpointRefForThreadTurn(threadId, 0),
          toCheckpointRef: checkpointRefForThreadTurn(threadId, 1),
        };
        const commitBeforeTurn = (file: string, contents: string) =>
          Effect.gen(function* () {
            yield* writeTextFile(NodePath.join(tmp, file), contents);
            yield* git(tmp, ["add", "."]);
            yield* git(tmp, ["commit", "-m", file], { committedAt: "2020-01-01T00:00:00Z" });
          });

        yield* git(tmp, ["checkout", "-b", "upstream"]);
        yield* commitBeforeTurn("upstream.txt", "upstream\n");
        yield* commitBeforeTurn("shared.txt", "upstream\n");
        yield* git(tmp, ["checkout", "-"]);
        yield* commitBeforeTurn("shared.txt", "ours\n");
        yield* checkpointStore.captureCheckpoint({
          cwd: tmp,
          checkpointRef: refs.fromCheckpointRef,
        });

        yield* checkpointStore.captureCheckpoint({ cwd: tmp, checkpointRef: refs.toCheckpointRef });
        expect(yield* checkpointStore.listAuthoredPaths(refs)).toBeNull();

        yield* git(tmp, ["merge", "upstream", "--no-edit"], { allowNonZeroExit: true });
        yield* writeTextFile(NodePath.join(tmp, "shared.txt"), "upstream\n");
        yield* git(tmp, ["commit", "-am", "merge upstream"]);
        yield* writeTextFile(NodePath.join(tmp, "README.md"), "# edited\n");
        yield* checkpointStore.captureCheckpoint({ cwd: tmp, checkpointRef: refs.toCheckpointRef });

        const numstat = yield* checkpointStore.diffCheckpoints({
          ...refs,
          ignoreWhitespace: false,
          format: "numstat",
        });
        expect(parseTurnDiffFilesFromNumstat(numstat).map((file) => file.path)).toEqual([
          "README.md",
          "shared.txt",
          "upstream.txt",
        ]);
        expect(yield* checkpointStore.listAuthoredPaths(refs)).toEqual(
          new Set(["README.md", "shared.txt"]),
        );
      }),
    );

    it.effect("leaves out fetched commits newer than the checkpoint, keeping local ones", () =>
      Effect.gen(function* () {
        const root = yield* makeTmpDir();
        const upstream = NodePath.join(root, "upstream");
        const primary = NodePath.join(root, "primary");
        const cwd = NodePath.join(root, "turn");
        yield* (yield* FileSystem.FileSystem).makeDirectory(upstream);
        yield* initRepoWithCommit(upstream);
        yield* git(root, ["clone", upstream, primary]);
        yield* git(primary, ["config", "user.email", "test@test.com"]);
        yield* git(primary, ["config", "user.name", "Test"]);
        yield* git(primary, ["worktree", "add", cwd, "-b", "turn"]);
        const checkpointStore = yield* CheckpointStore.CheckpointStore;
        const threadId = ThreadId.make("checkpoint-authored-paths-fetched");
        const refs = {
          cwd,
          fromCheckpointRef: checkpointRefForThreadTurn(threadId, 0),
          toCheckpointRef: checkpointRefForThreadTurn(threadId, 1),
        };
        yield* checkpointStore.captureCheckpoint({ cwd, checkpointRef: refs.fromCheckpointRef });

        const commitFile = (repo: string, file: string) =>
          Effect.gen(function* () {
            yield* writeTextFile(NodePath.join(repo, file), `${file}\n`);
            yield* git(repo, ["add", "."]);
            yield* git(repo, ["commit", "-m", file]);
          });

        yield* git(upstream, ["checkout", "-b", "release"]);
        yield* commitFile(upstream, "first.txt");
        yield* git(cwd, ["fetch", "origin"]);
        yield* commitFile(upstream, "second.txt");
        // The primary worktree's HEAD reflog is the only record that this commit was made here.
        yield* git(primary, ["checkout", "--detach"]);
        yield* commitFile(primary, "own.txt");
        yield* git(primary, ["push", "origin", "HEAD:refs/heads/pushed"]);
        yield* git(upstream, ["merge", "pushed", "--no-edit"]);

        yield* git(cwd, ["fetch", "origin"]);
        yield* git(cwd, ["merge", "--ff-only", "origin/release"]);
        yield* commitFile(cwd, "local.txt");
        // Pushing imported commits to another branch must not make them look local.
        yield* git(cwd, ["push", "origin", "HEAD:refs/heads/mirror"]);
        yield* checkpointStore.captureCheckpoint({ cwd, checkpointRef: refs.toCheckpointRef });

        expect(yield* checkpointStore.listAuthoredPaths(refs)).toEqual(
          new Set(["local.txt", "own.txt"]),
        );
      }),
    );

    it.effect.each([{ committed: "before the turn" }, { committed: "during the turn" }])(
      "starts a turn that switched branches from the branch it landed on (committed $committed)",
      ({ committed }) =>
        Effect.gen(function* () {
          const tmp = yield* makeTmpDir();
          yield* initRepoWithCommit(tmp);
          const checkpointStore = yield* CheckpointStore.CheckpointStore;
          const threadId = ThreadId.make("checkpoint-branch-switch");
          const [first, second, third] = [0, 1, 2].map((turn) =>
            checkpointRefForThreadTurn(threadId, turn),
          ) as [CheckpointRef, CheckpointRef, CheckpointRef];
          const changedSince = (fromCheckpointRef: CheckpointRef, toCheckpointRef: CheckpointRef) =>
            Effect.gen(function* () {
              const refs = { cwd: tmp, fromCheckpointRef, toCheckpointRef };
              return {
                patch: yield* checkpointStore.diffCheckpoints({ ...refs, ignoreWhitespace: false }),
                authored: yield* checkpointStore.listAuthoredPaths(refs),
              };
            });
          const commitOnA = git(tmp, ["commit", "-am", "work on a"]);

          yield* git(tmp, ["branch", "b"]);
          yield* git(tmp, ["checkout", "-b", "a"]);
          yield* writeTextFile(NodePath.join(tmp, "a.txt"), "a\n");
          yield* writeTextFile(NodePath.join(tmp, "README.md"), "# on a\n");
          yield* git(tmp, ["add", "."]);
          if (committed === "before the turn") yield* commitOnA;
          yield* checkpointStore.captureCheckpoint({ cwd: tmp, checkpointRef: first });

          if (committed === "during the turn") yield* commitOnA;
          yield* git(tmp, ["checkout", "b"]);
          yield* writeTextFile(NodePath.join(tmp, "README.md"), "# on b\n");
          yield* writeTextFile(NodePath.join(tmp, "b.txt"), "b\n");
          yield* checkpointStore.captureCheckpoint({
            cwd: tmp,
            checkpointRef: second,
            previousCheckpointRef: first,
          });

          const switched = yield* changedSince(first, second);
          expect(switched.patch).not.toContain("a.txt");
          expect(switched.patch).toContain("-# test\n+# on b\n");
          expect(switched.patch).toContain("b/b.txt");
          expect(switched.authored).toBeNull();

          // A reset also moves HEAD off a commit, and what it removed is the turn's doing.
          yield* git(tmp, ["add", "."]);
          yield* git(tmp, ["commit", "-m", "work on b"]);
          yield* checkpointStore.captureCheckpoint({
            cwd: tmp,
            checkpointRef: second,
            previousCheckpointRef: first,
          });
          yield* git(tmp, ["reset", "--hard", "HEAD~1"]);
          yield* checkpointStore.captureCheckpoint({
            cwd: tmp,
            checkpointRef: third,
            previousCheckpointRef: second,
          });

          const reset = yield* changedSince(second, third);
          expect(reset.patch).toContain("--- a/b.txt\n+++ /dev/null");
          expect(reset.authored).toEqual(new Set(["README.md", "b.txt"]));
        }),
    );

    it.effect("keeps paths from signed commits under log.showSignature", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const signingKey = NodePath.join(yield* makeTmpDir("checkpoint-signing-key-"), "key");
        yield* (yield* VcsProcess.VcsProcess).run({
          operation: "CheckpointStore.test.sshKeygen",
          command: "ssh-keygen",
          cwd: tmp,
          args: ["-q", "-t", "ed25519", "-N", "", "-f", signingKey],
          timeoutMs: 10_000,
        });
        yield* git(tmp, ["config", "gpg.format", "ssh"]);
        yield* git(tmp, ["config", "user.signingkey", `${signingKey}.pub`]);
        yield* git(tmp, ["config", "log.showSignature", "true"]);
        const checkpointStore = yield* CheckpointStore.CheckpointStore;
        const threadId = ThreadId.make("checkpoint-authored-paths-signed");
        const refs = {
          cwd: tmp,
          fromCheckpointRef: checkpointRefForThreadTurn(threadId, 0),
          toCheckpointRef: checkpointRefForThreadTurn(threadId, 1),
        };
        yield* checkpointStore.captureCheckpoint({
          cwd: tmp,
          checkpointRef: refs.fromCheckpointRef,
        });
        yield* writeTextFile(NodePath.join(tmp, "kept.txt"), "kept\n");
        yield* git(tmp, ["add", "kept.txt"]);
        yield* git(tmp, ["commit", "-S", "-m", "kept"]);
        yield* checkpointStore.captureCheckpoint({ cwd: tmp, checkpointRef: refs.toCheckpointRef });

        expect(yield* checkpointStore.listAuthoredPaths(refs)).toEqual(new Set(["kept.txt"]));
      }),
    );
  });

  describe("captureCheckpoint", () => {
    it.effect("leaves nested checkouts that have their own checkpoints out of a capture", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        const checkpointStore = yield* CheckpointStore.CheckpointStore;
        yield* initRepoWithCommit(tmp);
        yield* writeTextFile(NodePath.join(tmp, ".gitignore"), "ignored-clone/\n");
        yield* git(tmp, ["add", "."]);
        yield* git(tmp, ["commit", "-m", "ignore a clone"]);
        const fileSystem = yield* FileSystem.FileSystem;
        for (const clone of ["plain-clone", "ignored-clone"]) {
          yield* fileSystem.makeDirectory(NodePath.join(tmp, clone));
          yield* initRepoWithCommit(NodePath.join(tmp, clone));
        }
        const refs = {
          fromCheckpointRef: CheckpointRef.make("refs/t3/test/nested/0"),
          toCheckpointRef: CheckpointRef.make("refs/t3/test/nested/1"),
        };
        // Captured before the clone was tracked, so this snapshot holds it as a gitlink.
        yield* checkpointStore.captureCheckpoint({
          cwd: tmp,
          checkpointRef: refs.fromCheckpointRef,
        });
        const excludePaths = ["plain-clone", "ignored-clone"];
        yield* writeTextFile(NodePath.join(tmp, "README.md"), "# changed\n");
        yield* writeTextFile(NodePath.join(tmp, "plain-clone", "README.md"), "# clone edit\n");
        yield* git(NodePath.join(tmp, "plain-clone"), ["commit", "-am", "clone commit"]);
        yield* checkpointStore.captureCheckpoint({
          cwd: tmp,
          checkpointRef: refs.toCheckpointRef,
          excludePaths,
        });

        expect(yield* git(tmp, ["ls-tree", "-r", "--name-only", refs.toCheckpointRef])).toBe(
          ".gitignore\nREADME.md",
        );
        const diff = { cwd: tmp, ...refs, ignoreWhitespace: false, format: "numstat" as const };
        expect(
          parseTurnDiffFilesFromNumstat(
            yield* checkpointStore.diffCheckpoints({ ...diff, excludePaths }),
          ).map((file) => file.path),
        ).toEqual(["README.md"]);
        expect(
          parseTurnDiffFilesFromNumstat(yield* checkpointStore.diffCheckpoints(diff)).map(
            (file) => file.path,
          ),
        ).toEqual(["plain-clone", "README.md"]);
      }),
    );

    it.effect("reads a folder as clean only when nothing in it differs from HEAD", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        const checkpointStore = yield* CheckpointStore.CheckpointStore;
        yield* initRepoWithCommit(tmp);
        yield* writeTextFile(NodePath.join(tmp, "pinned.txt"), "committed\n");
        yield* git(tmp, ["add", "."]);
        yield* git(tmp, ["commit", "-m", "pinned"]);
        const head = yield* git(tmp, ["rev-parse", "HEAD"]);

        expect(yield* checkpointStore.resolveCleanHead(tmp)).toBe(head);
        const checkpointRef = CheckpointRef.make("refs/t3/test/clean/head");
        yield* checkpointStore.captureHeadCheckpoint({ cwd: tmp, checkpointRef, head, seenAt: 1 });
        expect(yield* git(tmp, ["ls-tree", "-r", checkpointRef])).toBe(
          yield* git(tmp, ["ls-tree", "-r", "HEAD"]),
        );
        // HEAD is the parent and the date is when the folder was seen, as authored paths expect.
        expect(yield* git(tmp, ["log", "-1", "--format=%P %ct", checkpointRef])).toBe(`${head} 1`);

        yield* writeTextFile(NodePath.join(tmp, "untracked.txt"), "new\n");
        expect(yield* checkpointStore.resolveCleanHead(tmp)).toBeNull();
        yield* git(tmp, ["clean", "-fd"]);
        expect(yield* checkpointStore.resolveCleanHead(tmp)).toBe(head);
        // Status does not report an edit behind this flag; a capture would still record it.
        yield* git(tmp, ["update-index", "--assume-unchanged", "pinned.txt"]);
        yield* writeTextFile(NodePath.join(tmp, "pinned.txt"), "edited behind the flag\n");
        expect(yield* checkpointStore.resolveCleanHead(tmp)).toBeNull();

        // A commit after the folder was seen is the turn's own, however early that date is.
        yield* writeTextFile(NodePath.join(tmp, "later.txt"), "later\n");
        yield* git(tmp, ["add", "later.txt"]);
        yield* git(tmp, ["commit", "-m", "later"], { committedAt: "@1000 +0000" });
        const toCheckpointRef = CheckpointRef.make("refs/t3/test/clean/after");
        yield* checkpointStore.captureCheckpoint({ cwd: tmp, checkpointRef: toCheckpointRef });
        expect(
          yield* checkpointStore.listAuthoredPaths({
            cwd: tmp,
            fromCheckpointRef: checkpointRef,
            toCheckpointRef,
          }),
        ).toContain("later.txt");
      }),
    );
  });
});

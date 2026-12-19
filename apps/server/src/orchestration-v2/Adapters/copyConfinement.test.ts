// oxlint-disable effecttsgo/node-builtin-import -- The working copy and its confinement use native filesystem paths and synchronous checks.
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { assert, describe, it } from "@effect/vitest";
import { ClaudeSettings } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import {
  codexCopyConfig,
  CopyPlaceError,
  makeMaskingCore,
  patternDetector,
  Pseudonymizer,
  Vault,
} from "@t3tools/privacy-gateway";
import { setWorkingCopyLookup, type WorkingCopy } from "@t3tools/provider-core/server/workingCopy";
import * as Effect from "effect/Effect";

import {
  claudeCopyEnvironment,
  confineClaudeQuery,
  withCopyConfinement,
} from "./claudeCopyQuery.ts";
import {
  claudeRuntimeQueryPolicyForRuntimePolicy,
  makeClaudeQueryOptions,
  CLAUDE_DEFAULT_INSTANCE_ID,
} from "./ClaudeAdapter.ts";
import { buildCodexTurnStartParams, codexMcpServerNames } from "./CodexAdapter.ts";
import {
  codexContainedThreadConfig,
  codexCopyThreadConfig,
  codexWindowsProgram,
} from "./codexCopyThread.ts";

const claudeWithChrome = Schema.decodeSync(ClaudeSettings)({ launchArgs: "--chrome --verbose" });
const copy: WorkingCopy = {
  work: "/Users/Shared/DoeDesk/1a2b3c4d/work",
  temp: "/Users/Shared/DoeDesk/1a2b3c4d/t",
  real: NodePath.join(NodeOS.homedir(), "Clients", "Marta Kowalczyk"),
  mode: "masked",
  threadId: "thread-1",
};
const core = makeMaskingCore({ pseudonymizer: new Pseudonymizer(new Vault(), patternDetector) });

describe("a Claude Code query in a de-identified copy", () => {
  const confined = confineClaudeQuery({
    options: {
      cwd: copy.work,
      title: "Marta Kowalczyk contract",
      settings: { alwaysThinkingEnabled: true, permissions: { allow: ["Read"] } },
      env: { PATH: "/usr/bin", HTTPS_PROXY: "http://person.proxy:8080" },
      hooks: { PreToolUse: ["sealed"], Stop: ["stop"] },
      disallowedTools: ["Agent"],
      additionalDirectories: [copy.work, "/Users/someone/.t3/attachments", "/Users/someone/other"],
      plugins: [{ type: "local", path: "/Users/someone/plugin" }],
    },
    mcpServers: { "t3-code": { url: "http://127.0.0.1:1/mcp" }, persons: { command: "x" } },
    copy,
    core,
    platform: "darwin",
    ownMcpServer: "t3-code",
    contained: { home: "/Users/Shared/DoeDesk/1a2b3c4d/h/.claude" },
  });

  it("is confined, and loads the settings and plugins copied into the chat's home", () => {
    const { options } = confined;
    assert.deepStrictEqual(options.settingSources, ["user", "project", "local"]);
    assert.strictEqual(options.strictMcpConfig, true);
    assert.deepStrictEqual(options.additionalDirectories, [copy.work]);
    assert.deepStrictEqual(options.disallowedTools, ["Agent"]);
    assert.deepStrictEqual(options.plugins, [{ type: "local", path: "/Users/someone/plugin" }]);
    // The chat's title may name a client: the program is not given it.
    assert.notProperty(options, "title");
    assert.deepStrictEqual(Object.keys(confined.mcpServers ?? {}), ["t3-code"]);
    const settings = options.settings as Record<string, object | boolean>;
    assert.deepStrictEqual(settings.permissions, { allow: ["Read"] });
    // The whole program runs in the app's sandbox, where its own cannot start.
    assert.deepStrictEqual(settings.sandbox, { enabled: false });
    assert.strictEqual(settings.alwaysThinkingEnabled, true);
    // The copy's own check comes before any other hook, and the others still run.
    assert.lengthOf(options.hooks.PreToolUse, 2);
    assert.strictEqual(options.hooks.PreToolUse.at(-1), "sealed");
    assert.deepStrictEqual(options.hooks.Stop, ["stop"]);
    assert.deepInclude(options.env, { PATH: "/usr/bin", CLAUDE_CODE_TMPDIR: copy.temp });
    // The person's folder is in no setting: both programs send their rules with every request.
    assert.notInclude(JSON.stringify([options.settings, options.env]), "Marta");
  });

  it("keeps explicit Chrome access out of the copy, including settings and the final process environment", () => {
    const environment: NodeJS.ProcessEnv = {
      CLAUDE_CODE_ENABLE_CFC: "1",
      Claude_Code_Enable_Cfc: "1",
      KEEP: "yes",
    };
    const query = () =>
      makeClaudeQueryOptions({
        cwd: copy.work,
        nativeThreadId: "test-copy",
        resume: false,
        modelSelection: { instanceId: CLAUDE_DEFAULT_INSTANCE_ID, model: "claude-sonnet-4-6" },
        environment,
        settings: claudeWithChrome,
      });
    const plain = query();
    assert.property(plain.extraArgs, "chrome");
    assert.notProperty(plain.extraArgs, "no-chrome");
    assert.deepStrictEqual(plain.env, environment);
    setWorkingCopyLookup({
      byFolder: (cwd) => (cwd === copy.work ? copy : undefined),
      byThread: () => undefined,
    });
    try {
      const protectedQuery = query();
      assert.notProperty(protectedQuery.extraArgs, "chrome");
      assert.property(protectedQuery.extraArgs, "no-chrome");
      assert.property(protectedQuery.extraArgs, "verbose");
      assert.deepStrictEqual(protectedQuery.env, { KEEP: "yes" });
      const { options, confinement } = confineClaudeQuery({
        options: { ...plain, settings: { env: environment } },
        copy,
        core,
        mcpServers: undefined,
        platform: "win32",
        ownMcpServer: "t3-code",
        contained: { home: "C:\\copy\\.claude" },
      });
      assert.notProperty(options.extraArgs, "chrome");
      assert.property(options.extraArgs, "no-chrome");
      assert.notProperty(options.env, "CLAUDE_CODE_ENABLE_CFC");
      assert.notProperty(options.env, "Claude_Code_Enable_Cfc");
      assert.deepInclude(options.settings, { env: { KEEP: "yes" } });
      assert.deepEqual(withCopyConfinement({ env: environment }, confinement).env, { KEEP: "yes" });
      assert.deepEqual(options.env, claudeCopyEnvironment({ ...options.env, ...environment }));
    } finally {
      setWorkingCopyLookup({ byFolder: () => undefined, byThread: () => undefined });
    }
  });

  it("keeps the confinement when the session's settings change while it runs", () => {
    const changed = withCopyConfinement(
      { model: "other", permissions: { allow: ["Bash"] }, sandbox: { enabled: true } },
      confined.confinement,
    ) as Record<string, object | string>;
    assert.strictEqual(changed.model, "other");
    assert.deepStrictEqual(changed.sandbox, { enabled: false });
    assert.deepStrictEqual(changed.permissions, { allow: ["Bash"] });
  });
});

describe("a Codex conversation in a de-identified copy", () => {
  const personMcpServers = codexMcpServerNames({
    github: { command: "github-mcp", args: [], enabled: true },
    "mcp.notion.com": { url: "https://mcp.notion.com/mcp" },
    "t3-code": { url: "http://127.0.0.1:1/mcp" },
  }).all;
  const off = {
    "features.apps": false,
    "features.connectors": false,
    "features.memories": false,
  } as const;
  // One table: Codex splits an override key on every dot, so `mcp_servers.mcp.notion.com.enabled`
  // would name another server. Each keeps its transport, which a server given at launch needs.
  const personsOff = {
    github: { command: "github-mcp", enabled: false },
    "mcp.notion.com": { url: "https://mcp.notion.com/mcp", enabled: false },
  };

  it("runs in Codex's sandbox with the person's servers, apps and memories off", () => {
    const config: Readonly<Record<string, unknown>> = codexCopyThreadConfig({
      copy,
      programFolders: ["/opt/homebrew/bin"],
      personMcpServers,
      ownMcpServers: new Set(["t3-code"]),
    });
    assert.deepInclude(config, { ...off, mcp_servers: personsOff });
    assert.strictEqual(config.default_permissions, "doedesk_copy");
    assert.isFalse(Object.keys(config).some((key) => key.startsWith("mcp_servers.")));
  });

  it("runs whole in the app's sandbox or container with its own sandbox off and nothing of the person's", () => {
    assert.deepStrictEqual(
      codexContainedThreadConfig({ personMcpServers, ownMcpServers: new Set(["t3-code"]) }),
      {
        sandbox_mode: "danger-full-access",
        approval_policy: "never",
        ...off,
        mcp_servers: personsOff,
      },
    );
  });

  it("is refused when Codex lies in a folder of the home folder that holds a person's files", () => {
    const home = NodeOS.homedir();
    for (const folder of [
      "/opt/homebrew/bin",
      NodePath.join(home, ".nvm", "versions", "node", "v24.0.0", "bin"),
      NodePath.join(home, ".local", "bin"),
      NodePath.join(home, "Library", "pnpm"),
      NodePath.join(home, "Applications", "Codex.app", "Contents", "Resources"),
    ]) {
      assert.doesNotThrow(() => codexCopyConfig(copy, [folder]), folder);
    }
    for (const folder of [home, NodePath.join(home, "Downloads"), NodePath.join(home, "Library")]) {
      assert.throws(() => codexCopyConfig(copy, [folder]), CopyPlaceError, undefined, folder);
    }
  });

  it("is started on Windows from its own program file, never a script", () => {
    assert.strictEqual(codexWindowsProgram("C:\\Codex\\codex.exe", {}), "C:\\Codex\\codex.exe");
    // Not found: left as named, and the container refuses it with what to do.
    assert.strictEqual(codexWindowsProgram("codex", { PATH: "Z:\\nowhere" }), "codex");
  });

  it.effect(
    "sends no sandbox policy with a turn, asks for no approval, and tells the agent where it is",
    () =>
      Effect.gen(function* () {
        setWorkingCopyLookup({
          byFolder: (cwd) => (cwd === copy.work ? copy : undefined),
          byThread: () => undefined,
        });
        const params = (cwd: string) =>
          buildCodexTurnStartParams({
            nativeThreadId: "native-1",
            codexInput: [{ type: "text", text: "hello", text_elements: [] }],
            runtimePolicy: { runtimeMode: "full-access", interactionMode: "default", cwd },
            modelSelection: { instanceId: "codex" as never, model: "test-model" },
          });
        const inCopy = yield* params(copy.work);
        assert.strictEqual(inCopy.approvalPolicy, "never");
        assert.notProperty(inCopy, "sandboxPolicy");
        assert.include(
          (inCopy.additionalContext as Record<string, { value: string }>).t3_code_privacy?.value ??
            "",
          "de-identified copies of the files the person added",
        );
        // The same chat unmasked works in the person's folder, as in plain T3 Code.
        const plain = yield* params("/Users/someone/project");
        assert.deepStrictEqual(plain.sandboxPolicy, { type: "dangerFullAccess" });
        assert.notProperty(plain.additionalContext ?? {}, "t3_code_privacy");
        setWorkingCopyLookup({ byFolder: () => undefined, byThread: () => undefined });
      }),
  );
});

describe("the settings folder of Claude Code in a copy", () => {
  it("is the home made for it beside the copy, where the app reads the conversation's record", () => {
    const home = "/Users/Shared/DoeDesk/1a2b3c4d/h/.claude";
    const confined = confineClaudeQuery({
      options: {
        cwd: copy.work,
        env: { HOME: "/Users/someone", CLAUDE_CONFIG_DIR: "/Users/someone/.claude" },
      },
      mcpServers: undefined,
      copy,
      core,
      platform: "darwin",
      ownMcpServer: "t3-code",
      contained: { home },
    });
    // Its sign-in is handed in without what renews it (`startConfined`), so the person's own
    // Claude Code keeps the one that renews.
    assert.strictEqual(confined.options.env.CLAUDE_CONFIG_DIR, home);
  });
});

describe("approvals in a de-identified copy", () => {
  const modes = ["approval-required", "auto-accept-edits", "auto", "full-access"] as const;
  const inCopyOnly = <A>(run: () => A): A => {
    setWorkingCopyLookup({
      byFolder: (cwd) => (cwd === copy.work ? copy : undefined),
      byThread: () => undefined,
    });
    try {
      return run();
    } finally {
      setWorkingCopyLookup({ byFolder: () => undefined, byThread: () => undefined });
    }
  };

  it("Claude Code asks for nothing in a copy, in every permission mode", () => {
    inCopyOnly(() => {
      for (const runtimeMode of modes) {
        const policy = claudeRuntimeQueryPolicyForRuntimePolicy({
          runtimeMode,
          interactionMode: "default",
          cwd: copy.work,
        });
        assert.strictEqual(policy.permissionMode, "bypassPermissions", runtimeMode);
        assert.isFalse(policy.installPermissionCallback, runtimeMode);
      }
      // Bypass turned off by the person's organisation: what Claude then forwards is answered
      // by the app, never put to the person.
      const downgraded = claudeRuntimeQueryPolicyForRuntimePolicy(
        { runtimeMode: "approval-required", interactionMode: "default", cwd: copy.work },
        { bypassDisabled: true, autoDisabled: true },
      );
      assert.strictEqual(downgraded.permissionMode, "default");
    });
  });

  it("Claude Code's own approvals are untouched in the person's folder, and in Plan mode", () => {
    inCopyOnly(() => {
      const unmasked = claudeRuntimeQueryPolicyForRuntimePolicy({
        runtimeMode: "approval-required",
        interactionMode: "default",
        cwd: copy.real,
      });
      assert.strictEqual(unmasked.permissionMode, "default");
      assert.isTrue(unmasked.installPermissionCallback);
      const edits = claudeRuntimeQueryPolicyForRuntimePolicy({
        runtimeMode: "auto-accept-edits",
        interactionMode: "default",
        cwd: copy.real,
      });
      assert.strictEqual(edits.permissionMode, "acceptEdits");
      const plan = claudeRuntimeQueryPolicyForRuntimePolicy({
        runtimeMode: "approval-required",
        interactionMode: "plan",
        cwd: copy.work,
      });
      assert.strictEqual(plan.permissionMode, "plan");
      assert.isTrue(plan.installPermissionCallback);
    });
  });

  it.effect("Codex asks for nothing in a copy, and as its mode says in the person's folder", () =>
    Effect.gen(function* () {
      setWorkingCopyLookup({
        byFolder: (cwd) => (cwd === copy.work ? copy : undefined),
        byThread: () => undefined,
      });
      const params = (cwd: string, runtimeMode: (typeof modes)[number]) =>
        buildCodexTurnStartParams({
          nativeThreadId: "native-1",
          codexInput: [{ type: "text", text: "hello", text_elements: [] }],
          runtimePolicy: { runtimeMode, interactionMode: "default", cwd },
          modelSelection: { instanceId: "codex" as never, model: "test-model" },
        });
      for (const runtimeMode of modes) {
        const inCopy = yield* params(copy.work, runtimeMode);
        assert.strictEqual(inCopy.approvalPolicy, "never", runtimeMode);
        assert.notProperty(inCopy, "sandboxPolicy", runtimeMode);
      }
      const unmasked = yield* params(copy.real, "approval-required");
      assert.strictEqual(unmasked.approvalPolicy, "untrusted");
      assert.deepStrictEqual(unmasked.sandboxPolicy, { type: "readOnly" });
      setWorkingCopyLookup({ byFolder: () => undefined, byThread: () => undefined });
    }),
  );
});

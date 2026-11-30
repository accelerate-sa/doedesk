// @effect-diagnostics nodeBuiltinImport:off
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { assert, describe, it } from "@effect/vitest";
import { makeMaskingCore, patternDetector, Pseudonymizer, Vault } from "@t3tools/privacy-gateway";
import { setWorkingCopyLookup, type WorkingCopy } from "@t3tools/provider-core/server/workingCopy";
import * as Effect from "effect/Effect";

import { confineClaudeQuery, withCopyConfinement } from "./claudeCopyQuery.ts";
import { claudeRuntimeQueryPolicyForRuntimePolicy } from "./ClaudeAdapterV2.ts";
import { buildCodexTurnStartParams } from "./CodexAdapterV2.ts";
import {
  codexContainedThreadConfig,
  codexCopyThreadConfig,
  codexWindowsProgram,
} from "./codexCopyThread.ts";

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
  });

  it("is the configuration that was measured: confined, with nothing of the person's loaded", () => {
    const { options } = confined;
    assert.deepStrictEqual(options.settingSources, []);
    assert.strictEqual(options.strictMcpConfig, true);
    assert.deepStrictEqual(options.additionalDirectories, [copy.work]);
    assert.deepStrictEqual(options.disallowedTools, ["Agent", "WebFetch"]);
    assert.notProperty(options, "plugins");
    // The chat's title may name a client: the program is not given it.
    assert.notProperty(options, "title");
    assert.deepStrictEqual(Object.keys(confined.mcpServers ?? {}), ["t3-code"]);
    const settings = options.settings as Record<string, object | boolean>;
    assert.deepInclude(settings.permissions as object, {
      allow: ["Read"],
      blockReadsOutsideWorkingDirectories: true,
      blockWritesOutsideWorkingDirectories: true,
    });
    assert.deepInclude(settings.sandbox as object, {
      enabled: true,
      allowUnsandboxedCommands: false,
    });
    assert.strictEqual(settings.alwaysThinkingEnabled, true);
    // The copy's own check comes before any other hook, and the others still run.
    assert.lengthOf(options.hooks.PreToolUse, 2);
    assert.strictEqual(options.hooks.PreToolUse.at(-1), "sealed");
    assert.deepStrictEqual(options.hooks.Stop, ["stop"]);
    assert.deepInclude(options.env, { PATH: "/usr/bin", CLAUDE_CODE_TMPDIR: copy.temp });
    // The person's folder is in no setting: both programs send their rules with every request.
    assert.notInclude(JSON.stringify([options.settings, options.env]), "Marta");
  });

  it("keeps the confinement when the session's settings change while it runs", () => {
    const changed = withCopyConfinement(
      { model: "other", permissions: { allow: ["Bash"] }, sandbox: { enabled: false } },
      confined.confinement,
    ) as Record<string, object | string>;
    assert.strictEqual(changed.model, "other");
    assert.deepInclude(changed.sandbox as object, { enabled: true, failIfUnavailable: true });
    assert.deepInclude(changed.permissions as object, {
      allow: ["Bash"],
      blockReadsOutsideWorkingDirectories: true,
    });
  });
});

describe("a Codex conversation in a de-identified copy", () => {
  it("gets the measured profile and none of the person's own MCP servers", () => {
    const config = codexCopyThreadConfig({
      copy,
      programFolders: ["/opt/homebrew/bin"],
      personMcpServers: ["github", "t3-code", "notes"],
      ownMcpServers: new Set(["t3-code"]),
    });
    assert.deepStrictEqual(config, {
      "permissions.doedesk_copy": {
        filesystem: {
          ":minimal": "read",
          ":slash_tmp": "deny",
          "/opt/homebrew/bin": "read",
          [copy.temp]: "write",
          ":workspace_roots": { ".": "write" },
        },
        network: { enabled: true, domains: { "*": "allow" } },
      },
      default_permissions: "doedesk_copy",
      "features.network_proxy": true,
      approval_policy: "never",
      "shell_environment_policy.set.TMPDIR": copy.temp,
      "mcp_servers.github.enabled": false,
      "mcp_servers.notes.enabled": false,
    });
    assert.notInclude(JSON.stringify(config), "Marta");
  });

  it("runs whole in a Windows container with its own sandbox off and nothing of the person's", () => {
    assert.deepStrictEqual(
      codexContainedThreadConfig({
        personMcpServers: ["github", "t3-code"],
        ownMcpServers: new Set(["t3-code"]),
      }),
      {
        sandbox_mode: "danger-full-access",
        approval_policy: "never",
        "features.apps": false,
        "features.connectors": false,
        "features.plugins": false,
        "mcp_servers.github.enabled": false,
      },
    );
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

describe("the sign-in of a tool that runs in a copy", () => {
  it("stays where the person's own tool keeps it, so a renewed sign-in is not lost", () => {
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
    });
    // Only the program's commands are confined. The program itself keeps its own home and its
    // own settings folder: what it renews there is what the next chat finds.
    assert.strictEqual(confined.options.env.HOME, "/Users/someone");
    assert.strictEqual(confined.options.env.CLAUDE_CONFIG_DIR, "/Users/someone/.claude");
    const codex = codexCopyThreadConfig({
      copy,
      programFolders: ["/opt/homebrew/bin"],
      personMcpServers: [],
      ownMcpServers: new Set(),
    });
    assert.isEmpty(
      Object.keys(codex).filter((key) => /home|auth|credential/iu.test(key)),
      "Codex is given no home or sign-in of the copy's own",
    );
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

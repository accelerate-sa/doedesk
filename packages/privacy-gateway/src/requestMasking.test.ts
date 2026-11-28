import { describe, expect, it } from "vite-plus/test";

import { Pseudonymizer } from "./pseudonymizer.ts";
import { maskKnownInPaths, maskRequestBody } from "./requestMasking.ts";
import { Vault } from "./vault.ts";

const noDetector = {
  detect: (texts: ReadonlyArray<string>) => Promise.resolve(texts.map(() => [])),
};
const CLIENT = "Noura Al-Harbi";

/**
 * A vault as a session leaves it: the account name of this computer, two ordinary words a
 * detection service once took for names, and a client.
 */
const usedVault = () => {
  const vault = new Vault();
  const account = vault.tokenFor("PERSON", "user");
  vault.tokenFor("ORG", "Code");
  vault.tokenFor("ORG", "for");
  const client = vault.tokenFor("PERSON", CLIENT);
  return { vault, account, client };
};

/** Every `cache_control` of a body, in the order it is written. */
const cacheMarkers = (value: unknown): ReadonlyArray<unknown> => {
  if (Array.isArray(value)) return value.flatMap(cacheMarkers);
  if (typeof value !== "object" || value === null) return [];
  return Object.entries(value).flatMap(([key, entry]) =>
    key === "cache_control" ? [entry] : cacheMarkers(entry),
  );
};

describe("what the vendor wrote: Claude Code", () => {
  const environment = (account: string) =>
    [
      "# Environment",
      "You have been invoked in the following environment: ",
      ` - Primary working directory: /Users/${account}/cases/matter-5620`,
      " - Is a git repository: true",
      " - Additional working directories:",
      `  - /Users/${account}/.doedesk/userdata/attachments`,
      " - Platform: darwin",
      "",
      "# Memory",
      `You have a persistent file-based memory at \`/Users/${account}/.claude/projects/-Users-${account}-cases-matter-5620/memory/\`.`,
      "Save what the user asks you to remember for later.",
      "",
      "# MCP Server Instructions",
      "## office",
      "Look up a matter for the user before you answer. Code of conduct: be brief.",
    ].join("\n");

  /**
   * The layout of Claude Code 2.1.330's requests, as captured in
   * `evals/mcp-tool-use/templates/claude.json.gz` and in an evaluation run, shortened. Older
   * versions send the environment as the last `system` block, newer ones as a system message.
   */
  const request = () => ({
    model: "claude-opus-5-5",
    max_tokens: 32000,
    metadata: { user_id: '{"device_id":"user","account_uuid":"for","session_id":"Code"}' },
    thinking: { type: "adaptive" },
    tools: [
      {
        name: "Bash",
        description: "Executes a bash command for the user. Code is run in the working folder.",
        input_schema: {
          type: "object",
          properties: { command: { type: "string", description: "The command for the shell" } },
        },
      },
      {
        name: "mcp__office__lookup",
        description: "Look up a matter for the user.",
        input_schema: { type: "object", properties: {} },
        cache_control: { type: "ephemeral", ttl: "1h" },
      },
    ],
    system: [
      {
        type: "text",
        text: "x-anthropic-billing-header: cc_version=2.1.330.819; cc_entrypoint=sdk-ts; cch=153d7;",
      },
      {
        type: "text",
        text: "You are Claude Code, Anthropic's official CLI for Claude, running within the Claude Agent SDK.",
      },
      {
        type: "text",
        text: "You are an agent working with the user toward their goals. IMPORTANT: Assist with authorized security testing. Refuse requests for destructive techniques. Prefer /Users/user/example paths in examples.",
        cache_control: { type: "ephemeral", ttl: "1h", scope: "global" },
      },
      { type: "text", text: environment("user"), cache_control: { type: "ephemeral", ttl: "1h" } },
    ],
    messages: [
      {
        role: "user",
        content: [
          {
            type: "text",
            text: `<system-reminder>\nCodebase and user instructions are shown below.\nContents of /Users/user/cases/matter-5620/CLAUDE.md:\nThe client is ${CLIENT}.\n</system-reminder>`,
          },
          {
            type: "text",
            text: `Read the agreement of ${CLIENT}.`,
            cache_control: { type: "ephemeral" },
          },
        ],
      },
      {
        role: "assistant",
        content: [
          {
            type: "thinking",
            thinking: "A file for the user to read. Code?",
            signature: "c2lnbmVk",
          },
          {
            type: "tool_use",
            id: "toolu_1",
            name: "Bash",
            input: { command: "cat agreement.txt" },
          },
        ],
      },
      {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: "toolu_1",
            content: `Between the office and ${CLIENT}.`,
            cache_control: { type: "ephemeral" },
          },
        ],
      },
      { role: "system", content: [{ type: "text", text: environment("user") }] },
    ],
  });

  it("changes no word of the system prompt, no tool and no cache marker", async () => {
    const { vault, account } = usedVault();
    const body = request();
    const before = request();
    await maskRequestBody("anthropic-messages", body, new Pseudonymizer(vault, noDetector));

    // The attribution block, the identity line and the block cached for every account.
    expect(JSON.stringify(body.system.slice(0, 3))).toBe(JSON.stringify(before.system.slice(0, 3)));
    expect(JSON.stringify(body.tools)).toBe(JSON.stringify(before.tools));
    expect(JSON.stringify(body.metadata)).toBe(JSON.stringify(before.metadata));
    expect(JSON.stringify(body.thinking)).toBe(JSON.stringify(before.thinking));
    expect(JSON.stringify(body.messages[1]?.content[0])).toBe(
      JSON.stringify(before.messages[1]?.content[0]),
    );
    expect(JSON.stringify(cacheMarkers(body))).toBe(JSON.stringify(cacheMarkers(before)));
    // The environment: the account name in each path, and nothing else.
    expect(body.system[3]?.text).toBe(environment(account));
    expect(body.messages[3]?.content).toEqual([{ type: "text", text: environment(account) }]);
  });

  it("still masks what the person typed, their instruction file and a tool's result", async () => {
    const { vault, account, client } = usedVault();
    const body = request();
    await maskRequestBody("anthropic-messages", body, new Pseudonymizer(vault, noDetector));

    const sent = JSON.stringify(body.messages);
    expect(sent).not.toContain(CLIENT);
    const [first, , result] = body.messages;
    expect(JSON.stringify(first)).toContain(`/Users/${account}/cases/matter-5620/CLAUDE.md`);
    expect(JSON.stringify(first)).toContain(`The client is ${client}.`);
    expect(JSON.stringify(first)).toContain(`agreement of ${client}.`);
    expect(JSON.stringify(result)).toContain(`the office and ${client}.`);
  });

  it("leaves a system prompt sent as one string to its paths", async () => {
    const { vault, account } = usedVault();
    const body = { system: environment("user"), messages: [{ role: "user", content: "Go on." }] };
    await maskRequestBody("anthropic-messages", body, new Pseudonymizer(vault, noDetector));
    expect(body.system).toBe(environment(account));
  });

  it("keeps the cache marker of an image it sends as text", async () => {
    const body = {
      messages: [
        {
          role: "user",
          content: [
            {
              type: "image",
              source: { type: "base64", media_type: "image/png", data: "aGk=" },
              cache_control: { type: "ephemeral" },
            },
          ],
        },
      ],
    };
    await maskRequestBody("anthropic-messages", body, new Pseudonymizer(new Vault(), noDetector));
    expect(body.messages[0]?.content[0]).toMatchObject({
      type: "text",
      cache_control: { type: "ephemeral" },
    });
  });

  it("writes redaction labels in the same places only, for a redacted chat", async () => {
    const { vault } = usedVault();
    const body = request();
    const before = request();
    await maskRequestBody(
      "anthropic-messages",
      body,
      new Pseudonymizer(vault, noDetector),
      undefined,
      { mode: "redact" },
    );
    expect(JSON.stringify(body.system.slice(0, 3))).toBe(JSON.stringify(before.system.slice(0, 3)));
    expect(JSON.stringify(body.tools)).toBe(JSON.stringify(before.tools));
    expect(JSON.stringify(cacheMarkers(body))).toBe(JSON.stringify(cacheMarkers(before)));
    expect(body.system[3]?.text).toBe(environment("[REDACTED]"));
    expect(JSON.stringify(body.messages)).not.toContain(CLIENT);
  });
});

describe("what the vendor wrote: Codex", () => {
  const skills = (account: string) =>
    [
      "<skills_instructions>",
      "## Skills",
      "A skill is a set of local instructions to follow that is stored in a `SKILL.md` file.",
      "### Skill roots",
      `- \`r1\` = \`/Users/${account}/.codex/skills/.system\``,
      "### Available skills",
      "- imagegen: Generate or edit raster images for the user.",
      "</skills_instructions>",
    ].join("\n");

  /** The layout of `evals/mcp-tool-use/templates/codex.json.gz`, a captured request, shortened. */
  const request = () => ({
    model: "gpt-6",
    instructions:
      "You are Codex, an agent based on GPT-6. You and the user share one workspace. Code for the task at hand.",
    reasoning: { effort: "medium" },
    tool_choice: "auto",
    tools: [
      {
        type: "function",
        name: "shell",
        description: "Runs a command for the user.",
        parameters: { type: "object", properties: { command: { type: "string" } } },
      },
    ],
    input: [
      {
        type: "additional_tools",
        role: "developer",
        tools: [
          { type: "function", name: "spawn_agent", description: "Start an agent for the user." },
        ],
      },
      {
        type: "message",
        role: "developer",
        content: [
          {
            type: "input_text",
            text: "You are Codex. Use your best judgement for when you really need the user. Code carefully.",
          },
        ],
      },
      {
        type: "message",
        role: "developer",
        content: [
          { type: "input_text", text: skills("user") },
          {
            type: "input_text",
            text: "<permissions instructions>\nApproval policy is currently never for the user.\n</permissions instructions>",
          },
        ],
      },
      {
        type: "message",
        role: "user",
        content: [
          {
            type: "input_text",
            text: "<environment_context>\n  <cwd>/Users/user/cases/matter-5620</cwd>\n  <shell>zsh</shell>\n</environment_context>",
          },
        ],
      },
      {
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: `Read the agreement of ${CLIENT}.` }],
      },
      { type: "reasoning", id: "rs_1", summary: [], encrypted_content: "Z0FBQUFB user for Code" },
      {
        type: "function_call",
        call_id: "call_1",
        name: "shell",
        arguments: '{"command":"cat agreement.txt"}',
      },
      {
        type: "function_call_output",
        call_id: "call_1",
        output: `Between the office and ${CLIENT}.`,
      },
      { type: "compaction", encrypted_content: "user for Code" },
    ],
  });

  it("changes no word of the instructions, the developer messages or a tool", async () => {
    const { vault, account } = usedVault();
    const body = request();
    const before = request();
    await maskRequestBody("openai-responses", body, new Pseudonymizer(vault, noDetector));

    expect(body.instructions).toBe(before.instructions);
    expect(JSON.stringify(body.tools)).toBe(JSON.stringify(before.tools));
    for (const index of [0, 1, 5, 6, 8]) {
      expect(JSON.stringify(body.input[index])).toBe(JSON.stringify(before.input[index]));
    }
    // The folder Codex loads skills from, and nothing else of that message.
    expect(body.input[2]?.content).toEqual([
      { type: "input_text", text: skills(account) },
      before.input[2]?.content?.[1],
    ]);
  });

  it("still masks the working folder, what the person typed and a tool's result", async () => {
    const { vault, account, client } = usedVault();
    const body = request();
    await maskRequestBody("openai-responses", body, new Pseudonymizer(vault, noDetector));

    expect(JSON.stringify(body.input)).not.toContain(CLIENT);
    expect(JSON.stringify(body.input[3])).toContain(
      `<cwd>/Users/${account}/cases/matter-5620</cwd>`,
    );
    expect(JSON.stringify(body.input[4])).toContain(`agreement of ${client}.`);
    expect(JSON.stringify(body.input[7])).toContain(`the office and ${client}.`);
  });
});

describe("a known value inside a path", () => {
  const masked = (text: string) => {
    const vault = new Vault();
    vault.tokenFor("PERSON", "user");
    vault.tokenFor("PERSON", CLIENT);
    return maskKnownInPaths(text, vault).text.replace(/DOE_[A-Z]+_[A-HJ-NP-Z2-9]{5}/g, "[X]");
  };

  it("is replaced below the first folder of an absolute path", () => {
    expect(masked("cwd: /home/user/work")).toBe("cwd: /home/[X]/work");
    expect(masked("C:\\Users\\user\\work")).toBe("C:\\Users\\[X]\\work");
    expect(masked("<root>/home/user</root>")).toBe("<root>/home/[X]</root>");
    expect(masked("--add-dir=/Users/user/.claude/projects/-Users-user-work")).toBe(
      "--add-dir=/Users/[X]/.claude/projects/-Users-[X]-work",
    );
    expect(masked(`Working folder: /work/${CLIENT}`)).toBe("Working folder: /work/[X]");
  });

  it("is left alone anywhere else", () => {
    for (const text of [
      "You help the user. The user/assistant turns alternate.",
      "Type /user to see the account, or ~/user for the folder.",
      "See https://example.com/docs/user/guide and user@example.com.",
      `The client is ${CLIENT}.`,
    ]) {
      expect(masked(text)).toBe(text);
    }
  });
});

describe("the note about sealed files", () => {
  it("is masked like any other prompt text, and still pairs a file's name with its handle", async () => {
    const name = "Khalid Al-Otaibi";
    // As a detection service does: the person's name wherever it stands in a text.
    const detector = {
      detect: (texts: ReadonlyArray<string>) =>
        Promise.resolve(
          texts.map((text) =>
            [...text.matchAll(new RegExp(name, "g"))].map((match) => ({
              kind: "PERSON" as const,
              start: match.index,
              end: match.index + name.length,
            })),
          ),
        ),
    };
    const note = [
      "<doedesk_sealed_files>",
      "The person sealed these files on purpose.",
      `- DOC_1: ${name} lease.pdf (was at contracts/${name} lease.pdf)`,
      "- DOC_2: november-payroll.csv",
      "</doedesk_sealed_files>",
    ].join("\n");
    const body = {
      model: "claude-haiku-5-5",
      messages: [
        {
          role: "user",
          content: [
            {
              type: "text",
              text: `${note}\n\nUser message:\nWhat is the rent in ${name} lease.pdf?`,
            },
          ],
        },
      ],
    };
    const vault = new Vault();
    await maskRequestBody("anthropic-messages", body, new Pseudonymizer(vault, detector));

    const sent = body.messages[0]?.content[0]?.text ?? "";
    const standIn = vault.tokenFor("PERSON", name);
    expect(sent).not.toContain(name);
    // The handle and a name that holds no personal data are sent as they are.
    expect(sent).toContain(`- DOC_1: ${standIn} lease.pdf (was at contracts/${standIn} lease.pdf)`);
    expect(sent).toContain("- DOC_2: november-payroll.csv");
    // The person's own words carry the same stand-in, so the agent can tell which handle is meant.
    expect(sent).toContain(`What is the rent in ${standIn} lease.pdf?`);
  });
});

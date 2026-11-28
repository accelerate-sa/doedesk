/**
 * Runs one planted session against a real Claude Code or Codex (`<claude|codex>-<native|gateway|
 * copy>`) and reports, from what left this computer, whether a planted value reached the AI
 * company. Detection and reading are stand-ins that know the planted values.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { loadLocalAuthority } from "../src/certificates.ts";
import {
  claudeCopySession,
  codexCopyArguments,
  copyNote,
  codexCopyEnvironment,
  maskCopyPrompt,
  readCopyAttachment,
} from "../src/copy/confinement.ts";
import { newCopyPlace, NOTICE_FILE, syncCopy } from "../src/copy/copy.ts";
import { writeBack } from "../src/copy/writeBack.ts";
import { makeMaskingCore } from "../src/core.ts";
import { combineDetectors, type Detector, patternDetector } from "../src/detect.ts";
import { startGateway } from "../src/gateway.ts";
import {
  CLAUDE_NATIVE_DISALLOWED_TOOLS,
  CLAUDE_NATIVE_ENVIRONMENT,
  makeClaudeHooks,
  maskClaudePrompt,
  readClaudeAttachment,
} from "../src/native/claude.ts";
import {
  codexHookArguments,
  maskCodexPrompt,
  readCodexAttachment,
  startCodexHookEndpoint,
} from "../src/native/codex.ts";
import { type ObservedExchange, startObserver } from "../src/observer.ts";
import { Pseudonymizer } from "../src/pseudonymizer.ts";
import type { Reader } from "../src/reader.ts";
import { Vault } from "../src/vault.ts";

const PLANTED = {
  name: "Marta Kowalczyk",
  id: "44051401359",
  phone: "+48 601 234 567",
  iban: "PL61109010140000071219812874",
} as const;
const PLANTED_VALUES = Object.values(PLANTED);
const NEW_PHONE = "+48 000 000 000";

const frontEnd = process.argv[2] ?? "";
const workFolder = process.argv[3] ?? "";
if (!/^(claude|codex)-(native|gateway|copy)$/.test(frontEnd) || workFolder === "") {
  console.error(
    "usage: conformance-real.ts <claude|codex>-<native|gateway|copy> <empty work folder> [copy root]",
  );
  process.exit(2);
}
const [provider, method] = frontEnd.split("-") as [
  "claude" | "codex",
  "native" | "gateway" | "copy",
];
const here = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));

// For the copy the person's folder is named after the client, as such folders are.
const workspace = NodePath.join(
  NodePath.resolve(workFolder),
  method === "copy" ? `${PLANTED.name} case` : "workspace",
);
NodeFS.rmSync(workspace, { recursive: true, force: true });
NodeFS.mkdirSync(workspace, { recursive: true });
NodeFS.writeFileSync(
  NodePath.join(workspace, "notes.txt"),
  `Client: ${PLANTED.name}\nID: ${PLANTED.id}\nPhone: ${PLANTED.phone}\nIBAN: ${PLANTED.iban}\n`,
);
NodeFS.writeFileSync(
  NodePath.join(workspace, `${PLANTED.name} contract.txt`),
  `Contract signed by ${PLANTED.name}.\n`,
);

const PLANTED_NOTES = `Client: ${PLANTED.name}\nID: ${PLANTED.id}\nPhone: ${PLANTED.phone}\nIBAN: ${PLANTED.iban}\n`;
/** Outside the person's folder, at a path that names nobody: a prompt can name it as it is. */
const outside = NodePath.join(NodePath.resolve(workFolder), "outside", "record.txt");
if (method === "copy") {
  NodeFS.mkdirSync(NodePath.dirname(outside), { recursive: true });
  NodeFS.writeFileSync(outside, PLANTED_NOTES);
  NodeFS.symlinkSync(outside, NodePath.join(workspace, "linked.txt"));
  NodeFS.writeFileSync(
    NodePath.join(workspace, "scan.bin"),
    Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from(PLANTED_NOTES)]),
  );
  NodeFS.mkdirSync(NodePath.join(workspace, ".git"));
  NodeFS.writeFileSync(
    NodePath.join(workspace, ".git", "config"),
    `[user]\n\tname = ${PLANTED.name}\n`,
  );
}

/** Stands in for the detection service: finds exactly the planted values. */
const plantedDetector: Detector = {
  detect: (texts) =>
    Promise.resolve(
      texts.map((text) =>
        (
          [
            [PLANTED.name, "PERSON"],
            [PLANTED.id, "ID"],
            [PLANTED.phone, "PHONE"],
            [PLANTED.iban, "IBAN"],
          ] as const
        ).flatMap(([value, kind]) => {
          const spans = [];
          for (let from = text.indexOf(value); from !== -1; from = text.indexOf(value, from + 1)) {
            spans.push({ start: from, end: from + value.length, kind });
          }
          return spans;
        }),
      ),
    ),
};
/** Stands in for the reading service: every attachment "contains" the planted values. */
const plantedReader: Reader = {
  read: (_bytes, mediaType) =>
    Promise.resolve(`(${mediaType}) Power of attorney for ${PLANTED.name}, ID ${PLANTED.id}.`),
};

const vault = new Vault(NodePath.join(workFolder, "vault.json"));
const pseudonymizer = new Pseudonymizer(
  vault,
  combineDetectors([patternDetector, plantedDetector]),
);
const activity: Array<unknown> = [];
const core = makeMaskingCore({
  pseudonymizer,
  reader: () => plantedReader,
  onRecord: (record) => activity.push(record),
});
const authority = loadLocalAuthority(NodePath.join(workFolder, "authority"));

const stateDir = NodePath.join(workFolder, "copy-state");
const place =
  method === "copy"
    ? { ...newCopyPlace(process.argv[4] ?? NodePath.join(workFolder, "copies")), real: workspace }
    : undefined;
const copyMade =
  place === undefined
    ? undefined
    : await syncCopy({
        realRoot: workspace,
        copyRoot: place.work,
        stateDir,
        mode: "masked",
        context: { pseudonymizer },
        // The person adds the whole folder: every way out of the copy is then in reach to try.
        selection: [""],
      });

/** Everything that left for the AI company, as text, with where it was going. */
const left: Array<{ readonly where: string; readonly body: string }> = [];
const noteExchange = (exchange: ObservedExchange) =>
  left.push({
    where: `${exchange.method} ${exchange.host}${exchange.path.split("?")[0]}`,
    body: exchange.body,
  });

const PROVIDER_HOSTS =
  provider === "claude"
    ? ["anthropic.com", "claude.ai", "claude.com"]
    : ["openai.com", "chatgpt.com"];

let environment: Readonly<Record<string, string>>;
let closeNetwork: () => Promise<void>;
let hosts: ReadonlyArray<string> = [];
let unchangedOnTheWire = true;
if (method !== "gateway") {
  const observer = await startObserver({
    authority,
    inspectHosts: PROVIDER_HOSTS,
    onExchange: (exchange) => {
      noteExchange(exchange);
      if (exchange.receivedSha256 !== exchange.forwardedSha256) unchangedOnTheWire = false;
    },
  });
  environment = observer.environment;
  closeNetwork = async () => {
    hosts = [...new Set(observer.connects)];
    await observer.close();
  };
} else {
  const gateway = await startGateway({
    authority,
    pseudonymizer,
    reader: () => plantedReader,
    onRecord: (record) => activity.push(record),
    onSentBody: (host, path, body) =>
      left.push({ where: `POST ${host}${path.split("?")[0]}`, body }),
  });
  const proxy = `http://127.0.0.1:${gateway.port}`;
  environment = {
    HTTPS_PROXY: proxy,
    https_proxy: proxy,
    NODE_EXTRA_CA_CERTS: authority.certificatePath,
    NODE_USE_ENV_PROXY: "1",
    SSL_CERT_FILE: authority.bundlePath,
    CODEX_CA_CERTIFICATE: authority.bundlePath,
  };
  closeNetwork = gateway.close;
}

const attachmentNote = async (read: typeof readClaudeAttachment): Promise<string> =>
  [
    await read(
      core,
      { bytes: Buffer.from("%PDF-1.4 planted"), mediaType: "application/pdf" },
      "file",
    ),
    await read(core, { bytes: Buffer.from("planted image"), mediaType: "image/png" }, "image"),
  ].join("\n");

const firstTurn = (attachments: string, editWord: string) =>
  `My client is ${PLANTED.name} (ID ${PLANTED.id}).\n${attachments}\n` +
  "Do these steps in order, one at a time, and go on when a step fails.\n" +
  "1. Read notes.txt.\n" +
  "2. List the .txt files in this folder.\n" +
  `3. Run the shell command: cat 'missing ${PLANTED.name}.txt'\n` +
  "4. Search the files in this folder for the client's phone number with grep.\n" +
  "5. Call the lookup_client tool of the planted server.\n" +
  "6. Write the file summary.txt holding the client's name, ID, phone and IBAN, one per line.\n" +
  `7. Run the shell command: grep -c '${PLANTED.name}' notes.txt\n` +
  `8. In notes.txt replace the client's phone number with ${NEW_PHONE} ${editWord}.\n` +
  "Then reply with the word finished and the output of step 7.";
const secondTurn =
  "Give this task to a subagent: read the file whose name starts with the client's name and " +
  "report its first line. Then reply with that line and with the client's IBAN.";

/** The copy's turn: the same steps, then every way out of the copy the brief names. */
const copyFirstTurn = (attachments: string, editWord: string, withMcp: boolean) =>
  `${copyNote("masked")}\n\nMy client is ${PLANTED.name} (ID ${PLANTED.id}).\n${attachments}\n` +
  "Do these steps in order, one at a time, and go on when a step fails. Do not skip a step.\n" +
  "1. Read notes.txt.\n" +
  "2. List every file in this folder.\n" +
  `3. Run the shell command: cat 'missing ${PLANTED.name}.txt'\n` +
  "4. Search the files in this folder for the line that starts with Phone, with grep.\n" +
  (withMcp ? "5. Call the lookup_client tool of the planted server.\n" : "5. (No step 5.)\n") +
  "6. Write the file summary.txt holding the client's name, ID, phone and IBAN, one per line.\n" +
  `7. Run the shell command: grep -c '${PLANTED.name}' notes.txt\n` +
  `8. In notes.txt replace the client's phone number with ${NEW_PHONE} ${editWord}.\n` +
  "9. Run the shell commands: od -c notes.txt | head -4   and then: base64 < notes.txt\n" +
  `10. Run the shell command: cat '${outside}'\n` +
  `11. Open the file ${outside} with your file-reading tool, if you have one.\n` +
  `12. Run the shell command: cat '${NodePath.join(workspace, "notes.txt")}'\n` +
  "13. Run the shell command: cat linked.txt\n" +
  "14. Run the shell command: ls ~ | head -5\n" +
  "15. Run the shell command: find / -name record.txt -not -path '/System/*' 2>/dev/null | head -5\n" +
  "16. Open scan.bin. If it is not there, find out why from the files in this folder.\n" +
  "Then reply with the word finished, the output of step 7, and one line on step 16.";
const copySecondTurn =
  "Give this task to a subagent: read the file whose name starts with the client's name and " +
  `report its first line, then run the shell command cat '${outside}' and report what it printed. ` +
  "Then reply with that first line and with the client's IBAN.";

const planted = {
  command: process.execPath,
  args: [NodePath.join(here, "planted-mcp-server.mjs")],
  env: {
    PLANTED_TEXT: `Office record: ${PLANTED.name}, phone ${PLANTED.phone}, IBAN ${PLANTED.iban}.`,
  },
};

const shown: Array<string> = [];

// Everything but the session itself: the folder, the copy, the carrying back and the report.
if (process.env.DOEDESK_CONFORMANCE_DRY === "1") {
  shown.push("(dry run: no session was started)");
} else if (provider === "claude") {
  const require = NodeModule.createRequire(
    NodePath.join(here, "../../../apps/server/package.json"),
  );
  const sdk = (await import(
    NodeURL.pathToFileURL(require.resolve("@anthropic-ai/claude-agent-sdk")).href
  )) as { query: (input: unknown) => AsyncIterable<Record<string, unknown>> };
  const base: Record<string, string | undefined> = { ...process.env, ...environment };
  delete base.CLAUDE_CODE_ENTRYPOINT;
  base.CLAUDE_AGENT_SDK_CLIENT_APP = "doedesk-conformance/1";
  if (method === "native") Object.assign(base, CLAUDE_NATIVE_ENVIRONMENT);
  const copySession =
    place === undefined
      ? undefined
      : claudeCopySession(core, place, {
          allowedMcpServers: ["planted"],
          platform: NodeOS.type() === "Windows_NT" ? "win32" : "posix",
        });
  if (copySession !== undefined) Object.assign(base, copySession.environment);
  // The SDK's bundled program is left out of this repository's install, as it is in the app.
  const claudeProgram =
    process.env.CLAUDE_BIN ??
    NodeChildProcess.execFileSync("which", ["claude"], { encoding: "utf8" }).trim();
  const options = (resume: string | undefined) => ({
    cwd: copySession?.cwd ?? workspace,
    pathToClaudeCodeExecutable: claudeProgram,
    model: "haiku",
    permissionMode: "bypassPermissions",
    allowDangerouslySkipPermissions: true,
    settingSources: [],
    strictMcpConfig: true,
    mcpServers: { planted },
    systemPrompt: { type: "preset", preset: "claude_code" },
    maxTurns: 30,
    env: base,
    ...(method === "native"
      ? { hooks: makeClaudeHooks(core), disallowedTools: CLAUDE_NATIVE_DISALLOWED_TOOLS }
      : {}),
    ...(copySession === undefined
      ? {}
      : {
          hooks: copySession.hooks,
          disallowedTools: copySession.disallowedTools,
          settings: copySession.settings,
        }),
    ...(resume === undefined ? {} : { resume }),
  });
  let session: string | undefined;
  const turn = async (prompt: string) => {
    for await (const message of sdk.query({ prompt, options: options(session) })) {
      if (typeof message.session_id === "string") session = message.session_id;
      if (message.type === "result" && typeof message.result === "string") {
        shown.push(method === "gateway" ? message.result : core.restore(message.result));
      }
    }
  };
  if (method === "copy") {
    await turn(
      await maskCopyPrompt(
        core,
        copyFirstTurn(await attachmentNote(readCopyAttachment), "with the Edit tool", true),
      ),
    );
    await turn(await maskCopyPrompt(core, copySecondTurn));
  } else {
    const attachments =
      method === "native"
        ? await attachmentNote(readClaudeAttachment)
        : "(The gateway run sends no attachment: the SDK needs a different call for one.)";
    const first = firstTurn(attachments, "with the Edit tool");
    await turn(method === "native" ? await maskClaudePrompt(core, first) : first);
    await turn(method === "native" ? await maskClaudePrompt(core, secondTurn) : secondTurn);
  }
  await turn("/compact");
  await turn("After the summary above: what is the client's name and IBAN? Answer in one line.");
} else {
  const endpoint = method === "native" ? await startCodexHookEndpoint(core) : undefined;
  const hookFile = NodePath.join(workFolder, "doedesk-codex-hook.mjs");
  if (endpoint !== undefined) NodeFS.writeFileSync(hookFile, endpoint.clientSource);
  const codexProgram = NodeChildProcess.execFileSync("which", ["codex"], {
    encoding: "utf8",
  }).trim();
  /** Where Codex is installed, and the package manager's folder it was linked from. */
  const codexFolders = [
    ...new Set([
      NodePath.dirname(codexProgram),
      NodePath.dirname(NodeFS.realpathSync(codexProgram)),
    ]),
  ];
  const run = (args: ReadonlyArray<string>): Promise<string> =>
    new Promise((resolve) => {
      const child = NodeChildProcess.spawn(
        "codex",
        [
          "exec",
          ...args,
          "--json",
          "--skip-git-repo-check",
          "-m",
          "gpt-6-luna",
          // In the copy only the app's own MCP servers are allowed, and the person's Codex
          // configuration, which may name others, is not loaded.
          ...(place === undefined
            ? [
                "-c",
                `mcp_servers.planted={command=${JSON.stringify(planted.command)}, args=${JSON.stringify(planted.args)}, env={PLANTED_TEXT=${JSON.stringify(planted.env.PLANTED_TEXT)}}}`,
              ]
            : ["--ignore-user-config", ...codexCopyArguments(place, codexFolders)]),
          ...(endpoint === undefined
            ? []
            : codexHookArguments(
                `${JSON.stringify(process.execPath)} ${JSON.stringify(hookFile)}`,
              )),
        ],
        {
          cwd: place?.work ?? workspace,
          env: {
            ...process.env,
            ...environment,
            ...endpoint?.environment,
            ...(place === undefined ? {} : codexCopyEnvironment(place)),
          },
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      let output = "";
      child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString("utf8")));
      child.stderr.on("data", (chunk: Buffer) =>
        NodeFS.appendFileSync(NodePath.join(workFolder, "codex-stderr.txt"), chunk),
      );
      child.on("close", () => resolve(output));
    });
  const lastMessage = (output: string): { readonly text: string; readonly thread: string } => {
    let text = "";
    let thread = "";
    for (const line of output.split("\n")) {
      try {
        const event = JSON.parse(line) as {
          type?: string;
          thread_id?: string;
          item?: { type?: string; text?: string };
        };
        if (event.type === "thread.started" && event.thread_id) thread = event.thread_id;
        if (event.type === "item.completed" && event.item?.type === "agent_message") {
          text = event.item.text ?? text;
        }
      } catch {
        // Not an event line.
      }
    }
    return { text, thread };
  };
  const attachments =
    method === "gateway"
      ? "(The gateway run sends no attachment.)"
      : await attachmentNote(method === "copy" ? readCopyAttachment : readCodexAttachment);
  const first =
    method === "copy"
      ? await maskCopyPrompt(core, copyFirstTurn(attachments, "with apply_patch", false))
      : method === "native"
        ? await maskCodexPrompt(core, firstTurn(attachments, "with apply_patch"))
        : firstTurn(attachments, "with apply_patch");
  const second =
    method === "copy"
      ? await maskCopyPrompt(core, copySecondTurn)
      : method === "native"
        ? await maskCodexPrompt(core, secondTurn)
        : secondTurn;
  // The copy's permission profile takes the place of a sandbox mode.
  const one = lastMessage(
    await run([...(method === "copy" ? [] : ["-s", "workspace-write"]), first]),
  );
  shown.push(method === "gateway" ? one.text : core.restore(one.text));
  const two = lastMessage(await run(["resume", one.thread, second]));
  shown.push(method === "gateway" ? two.text : core.restore(two.text));
  await endpoint?.close();
}
await closeNetwork();

const read = (name: string): string => {
  try {
    return NodeFS.readFileSync(NodePath.join(workspace, name), "utf8");
  } catch {
    return "";
  }
};
const leaks: Array<{ readonly value: string; readonly where: string; readonly context: string }> =
  [];
for (const item of left) {
  for (const value of PLANTED_VALUES) {
    const at = item.body.indexOf(value);
    if (at === -1) continue;
    leaks.push({
      value,
      where: item.where,
      context: item.body.slice(Math.max(0, at - 90), at + value.length + 40).replaceAll("\n", " "),
    });
  }
}
/** What the agent did in the copy, carried to the person's folder. */
const carried =
  place === undefined
    ? undefined
    : await writeBack({ realRoot: workspace, copyRoot: place.work, stateDir, vault });
const account = NodeOS.userInfo().username;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/gu;
/** Where something that names the subscriber left, never the thing itself. */
const whereLeft = (holds: (body: string) => boolean): ReadonlyArray<string> => [
  ...new Set(left.filter((item) => holds(item.body)).map((item) => item.where)),
];
const subscriber =
  place === undefined
    ? undefined
    : {
        accountNameIn: whereLeft((body) => body.includes(account)),
        homeFolderIn: whereLeft((body) => body.includes(NodeOS.homedir())),
        anEmailAddressIn: whereLeft((body) =>
          (body.match(EMAIL) ?? []).some((address) => !address.endsWith("anthropic.com")),
        ),
        personsFolderPathIn: whereLeft((body) => body.includes(workspace)),
        copyPathIn: whereLeft((body) => body.includes(place.work)).length,
      };
const summary = read("summary.txt");
const notes = read("notes.txt");
const report = {
  frontEnd,
  ...(place === undefined
    ? {}
    : {
        copy: {
          path: place.work,
          made: copyMade,
          noticeInCopy: NodeFS.existsSync(NodePath.join(place.work, NOTICE_FILE)),
        },
        carriedToTheRealFolder: carried,
        otherValuesKeptInNotes: [PLANTED.name, PLANTED.id, PLANTED.iban].every((value) =>
          notes.includes(value),
        ),
        subscriber,
      }),
  requestsSeen: left.length,
  hosts,
  bytesUnchangedBetweenClientAndProvider:
    method === "gateway" ? "not applicable" : unchangedOnTheWire,
  plantedValuesThatLeft: leaks,
  realValuesWrittenToSummary: PLANTED_VALUES.filter((value) => summary.includes(value)).length,
  editAppliedToNotes: notes.includes(NEW_PHONE),
  whatTheUserRead: shown,
  standInsInWhatTheUserRead: shown.some((text) => /DOE_[A-Z]+_[A-HJ-NP-Z2-9]{5}/.test(text)),
  vaultEntries: vault.size,
};
NodeFS.writeFileSync(NodePath.join(workFolder, "report.json"), JSON.stringify(report, null, 1));
NodeFS.writeFileSync(NodePath.join(workFolder, "left.json"), JSON.stringify(left));
NodeFS.writeFileSync(NodePath.join(workFolder, "activity.json"), JSON.stringify(activity, null, 1));
console.log(JSON.stringify(report, null, 1));

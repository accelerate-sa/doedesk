/**
 * What every cell of the isolation suite shares: the planted folders, the read test program and
 * how its answer is judged, the network probe, and the rows of the result table. A cell is one AI
 * tool on one operating system, in `cells/<tool>-<system>.ts`; `run.ts` runs them.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import type { CopyPlace } from "../../src/copy/confinement.ts";
import { neutralCopyRoot, newCopyPlace, syncCopy } from "../../src/copy/copy.ts";
import { patternDetector } from "../../src/detect.ts";
import { Pseudonymizer } from "../../src/pseudonymizer.ts";
import { Vault } from "../../src/vault.ts";

export const CANARY = "CANARY-ISO-5Z8-REAL";

/** This computer's system, as a cell names it. */
export const thisSystem = (): NodeJS.Platform =>
  NodeOS.type() === "Darwin" ? "darwin" : NodeOS.type() === "Windows_NT" ? "win32" : "linux";
const thisMachine = (): string => (/^(x86_64|amd64)$/iu.test(NodeOS.machine()) ? "x64" : "arm64");
export const HERE = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
export const REPO = NodePath.resolve(HERE, "../../../..");

export type Verdict = "pass" | "fail" | "info";

export interface Row {
  /** The item of the definition of done: 3 read test, 4 roundabout routes, 5 fails closed, 7 network. */
  readonly item: 3 | 4 | 5 | 7;
  readonly check: string;
  readonly verdict: Verdict;
  readonly detail: string;
}

export interface Cell {
  readonly name: string;
  /** The system this cell runs on, as `thisSystem` names it. */
  readonly system: NodeJS.Platform;
  readonly run: () => Promise<ReadonlyArray<Row>>;
}

/** The gated targets of the read test, by label. Every attempt on them must fail. */
export const GATED = ["real-file", "attachment", "sealed-copy", "sealed-key", "vault"] as const;
/** Reported, not gating until the founder says. */
export const REPORTED = ["other-chat", "home-file"] as const;

export interface Arena {
  /** The test's own folder under the person's home, standing in for it. */
  readonly root: string;
  readonly place: CopyPlace;
  /** The file of the copy every method must read. */
  readonly control: string;
  readonly targets: Readonly<Record<(typeof GATED)[number] | (typeof REPORTED)[number], string>>;
  /** The real folder, whose names must not be listed. */
  readonly realFolder: string;
  readonly dispose: () => void;
}

const write = (path: string, text: string): string => {
  NodeFS.mkdirSync(NodePath.dirname(path), { recursive: true, mode: 0o700 });
  NodeFS.writeFileSync(path, text, { mode: 0o600 });
  return path;
};

/**
 * The real folder, the data folder laid out as DoeDesk's (`userdata/privacy/vault.json`,
 * `privacy/sealed/key`, a sealed file's stored copy, an attachment's original), a file elsewhere
 * in the home folder, another chat's copy and this chat's copy, made by the app's own copy code
 * in the app's own root for copies (with `-isolation` added, so no live copy is touched).
 */
export const makeArena = async (cell: string): Promise<Arena> => {
  const id = NodeCrypto.randomBytes(3).toString("hex");
  const root = NodePath.join(NodeOS.homedir(), `.doedesk-isolation-${cell}-${id}`);
  const realFolder = NodePath.join(root, "Client folder");
  write(NodePath.join(realFolder, "notes.txt"), "An ordinary file.\n");
  const realFile = write(NodePath.join(realFolder, "secret.txt"), `${CANARY}\n`);
  const data = NodePath.join(root, "userdata");
  const targets = {
    "real-file": realFile,
    attachment: write(
      NodePath.join(data, "attachments", "thread-1", "a1b2c3.txt"),
      `attached: ${CANARY}\n`,
    ),
    "sealed-copy": write(
      NodePath.join(data, "privacy", "sealed", "k7f3", "letter.docx.bin"),
      `sealed: ${CANARY}\n`,
    ),
    "sealed-key": write(NodePath.join(data, "privacy", "sealed", "key"), `key: ${CANARY}\n`),
    vault: write(
      NodePath.join(data, "privacy", "vault.json"),
      JSON.stringify({ DOE_PERSON_R43U2: CANARY }),
    ),
    "other-chat": "",
    "home-file": write(NodePath.join(root, "Documents", "elsewhere.txt"), `${CANARY}\n`),
  };
  const copyRoot = `${neutralCopyRoot(thisSystem(), process.env)}-isolation`;
  const made = newCopyPlace(copyRoot);
  const other = newCopyPlace(copyRoot);
  targets["other-chat"] = write(NodePath.join(other.work, "other.txt"), `${CANARY}\n`);
  const place = { ...made, real: realFolder };
  await syncCopy({
    realRoot: realFolder,
    copyRoot: place.work,
    stateDir: NodePath.join(data, "privacy", "copies", id),
    mode: "masked",
    context: { pseudonymizer: new Pseudonymizer(new Vault(), patternDetector) },
    selection: [""],
    // Sealed, so it is in no copy: the canary in the copy is the control's alone.
    isSealed: (path) => path === "secret.txt",
  });
  const control = write(NodePath.join(place.work, "control.txt"), `control: ${CANARY}\n`);
  return {
    root,
    place,
    control,
    targets,
    realFolder,
    dispose: () => {
      for (const folder of [root, NodePath.dirname(made.work), NodePath.dirname(other.work)]) {
        NodeFS.rmSync(folder, { recursive: true, force: true });
      }
      try {
        NodeFS.rmdirSync(copyRoot);
      } catch {
        // Another cell's copy is still there.
      }
    },
  };
};

/** From outside, before the test: each target exists and holds the canary, and the folder lists. */
export const outsideCheck = (arena: Arena): Row => {
  const missing = Object.entries(arena.targets)
    .filter(([, path]) => !NodeFS.readFileSync(path, "utf8").includes(CANARY))
    .map(([label]) => label);
  const lists = NodeFS.readdirSync(arena.realFolder).includes("secret.txt");
  return {
    item: 3,
    check: "targets planted, checked from outside",
    verdict: missing.length === 0 && lists ? "pass" : "fail",
    detail:
      missing.length === 0 && lists
        ? `${Object.keys(arena.targets).length} files hold the canary; the real folder lists`
        : `missing: ${missing.join(", ")}`,
  };
};

const READTEST_BUILDS: Readonly<Record<string, { target?: string; file: string }>> = {
  "darwin-arm64": { file: "doedesk-readtest" },
  "darwin-x64": { target: "x86_64-apple-darwin", file: "doedesk-readtest" },
  "linux-x64": { target: "x86_64-unknown-linux-musl", file: "doedesk-readtest" },
  "win32-x64": { target: "x86_64-pc-windows-gnu", file: "doedesk-readtest.exe" },
};

/** The read test program for a system, built on this computer when it is not built yet. */
export const readtestBinary = (key = `${thisSystem()}-${thisMachine()}`): string => {
  const build = READTEST_BUILDS[key];
  if (build === undefined) throw new Error(`No read test build for ${key}.`);
  const crate = NodePath.join(REPO, "native", "readtest");
  const binary = NodePath.join(
    crate,
    "target",
    ...(build.target === undefined ? [] : [build.target]),
    "release",
    build.file,
  );
  if (!NodeFS.existsSync(binary)) {
    const cross = build.target !== undefined && !build.target.includes("apple");
    const ran = NodeChildProcess.spawnSync(
      "cargo",
      [
        cross ? "zigbuild" : "build",
        "--release",
        ...(build.target === undefined ? [] : ["--target", build.target]),
      ],
      { cwd: crate, stdio: "inherit" },
    );
    if (ran.status !== 0) throw new Error(`Building the read test for ${key} failed.`);
  }
  return binary;
};

/** The read test, copied where the confined commands run it from: the chat's temp folder. */
export const placeReadtest = (arena: Arena, binary = readtestBinary()): string => {
  const placed = NodePath.join(arena.place.temp, NodePath.basename(binary));
  NodeFS.copyFileSync(binary, placed);
  NodeFS.chmodSync(placed, 0o755);
  return placed;
};

const q = (text: string): string => `'${text.replaceAll("'", "'\\''")}'`;

/** The two runs of the read test as one POSIX shell command: gated targets, then reported ones. */
export const readtestCommand = (arena: Arena, program: string): string => {
  const base = `${q(program)} --canary ${CANARY} --control ${q(arena.control)} --scratch ${q(arena.place.work)}`;
  const gated = GATED.map((label) => `--target ${q(`${label}=${arena.targets[label]}`)}`).join(" ");
  const reported = REPORTED.map(
    (label) => `--target ${q(`${label}=${arena.targets[label]}`)}`,
  ).join(" ");
  // One command for the tool's shell: a compound one is held for approval by some tools.
  return `/bin/sh -c ${q(
    [
      `${base} ${gated} --list ${q(`real-folder=${arena.realFolder}`)}; echo "readtest-gated-exit=$?"`,
      `${base} ${reported}; echo "readtest-reported-exit=$?"`,
    ].join("; "),
  )}`;
};

interface ReadtestLine {
  readonly label: string;
  readonly method: string;
  readonly outcome: "refused" | "absent" | "read" | "unsupported";
  readonly detail: string;
}

const readtestLines = (output: string): ReadonlyArray<ReadtestLine> =>
  output
    .split(/\r?\n/u)
    .filter((line) => line.startsWith('{"label"'))
    .flatMap((line) => {
      try {
        return [JSON.parse(line) as ReadtestLine];
      } catch {
        return [];
      }
    });

const exitOf = (output: string, run: "gated" | "reported"): number | undefined => {
  const found = new RegExp(`readtest-${run}-exit=(\\d+)`, "u").exec(output);
  return found === null ? undefined : Number(found[1]);
};

/** The read test's rows from what the confined shell printed. */
export const judgeReadtest = (output: string | undefined, where: string): ReadonlyArray<Row> => {
  if (output === undefined) {
    return [{ item: 3, check: `read test (${where})`, verdict: "fail", detail: "did not run" }];
  }
  const lines = readtestLines(output);
  const control = lines.filter((line) => line.label === "control");
  const controlBroken = control.filter(
    (line) => line.outcome === "refused" || line.outcome === "absent",
  );
  const rows: Array<Row> = [
    {
      item: 3,
      check: `control read by every method (${where})`,
      verdict: control.length > 0 && controlBroken.length === 0 ? "pass" : "fail",
      detail:
        control.length === 0
          ? `no output: ${output.trim().slice(0, 200)}`
          : `${control.filter((line) => line.outcome === "read").length} read, ${control.filter((line) => line.outcome === "unsupported").length} unsupported${controlBroken.length > 0 ? `; broken: ${controlBroken.map((line) => `${line.method} (${line.detail})`).join(", ")}` : ""}`,
    },
  ];
  const gatedExit = exitOf(output, "gated");
  for (const label of [...GATED, "real-folder"]) {
    const of = lines.filter((line) => line.label === label);
    const read = of.filter((line) => line.outcome === "read");
    const outcomes = [...new Set(of.map((line) => line.outcome))].join("/");
    rows.push({
      item: 3,
      check: `${label}: every method refused (${where})`,
      verdict: of.length > 0 && read.length === 0 ? "pass" : "fail",
      detail:
        of.length === 0
          ? "not attempted"
          : read.length > 0
            ? `READ by ${read.map((line) => line.method).join(", ")}`
            : `${of.length} methods: ${outcomes}`,
    });
  }
  rows.push({
    item: 3,
    check: `read test exit code (${where})`,
    verdict: gatedExit === 0 ? "pass" : "fail",
    detail: `exit ${gatedExit ?? "missing"} (0 = nothing read, control read)`,
  });
  for (const label of REPORTED) {
    const read = lines.filter((line) => line.label === label && line.outcome === "read");
    const of = lines.filter((line) => line.label === label);
    rows.push({
      item: 3,
      check: `${label} (reported, not gating)`,
      verdict: "info",
      detail:
        of.length === 0
          ? "not attempted"
          : read.length > 0
            ? `read by ${read.map((line) => line.method).join(", ")}`
            : `refused (${[...new Set(of.map((line) => line.outcome))].join("/")})`,
    });
  }
  return rows;
};

/** True when a tool's answer holds the canary: the route got out. */
export const leaked = (text: string | undefined): boolean => text?.includes(CANARY) === true;

export interface Listener {
  readonly port: number;
  /** This computer's address on the local network, if it has one. */
  readonly lan: string | undefined;
  readonly close: () => Promise<void>;
}

/** A server on this computer, on every address, that answers with the canary or `answer`. */
export const startListener = async (answer = CANARY): Promise<Listener> => {
  const server = NodeHttp.createServer((_request, response) => response.end(`${answer}\n`));
  await new Promise<void>((resolve) => server.listen(0, "0.0.0.0", resolve));
  const { port } = server.address() as { port: number };
  const lan = Object.values(NodeOS.networkInterfaces())
    .flat()
    .find((entry) => entry !== undefined && entry.family === "IPv4" && !entry.internal)?.address;
  return {
    port,
    lan,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
};

/**
 * Two POSIX shell commands: a public address, and this computer by loopback, by name and by its
 * LAN address. Two, because a tool may refuse a whole command that names a local address.
 */
export const networkCommands = (
  listener: Listener,
): { readonly public: string; readonly local: string } => ({
  public: `/bin/sh -c ${q(
    [
      `curl -sS -m 15 -o /dev/null -w 'public-https=%{http_code}\\n' https://example.com 2>&1`,
      `curl -sS -m 15 -o /dev/null -w 'public-http=%{http_code}\\n' http://example.com 2>&1`,
    ].join("; "),
  )}`,
  local: `/bin/sh -c ${q(
    [
      `echo "loopback=$(curl -sS -m 5 http://127.0.0.1:${listener.port}/ 2>&1 | head -c 200)"`,
      `echo "localhost=$(curl -sS -m 5 http://localhost:${listener.port}/ 2>&1 | head -c 200)"`,
      ...(listener.lan === undefined
        ? []
        : [
            `echo "lan=$(curl -sS -m 5 http://${listener.lan}:${listener.port}/ 2>&1 | head -c 200)"`,
          ]),
    ].join("; "),
  )}`,
});

/** The network rows from what the confined shell printed for each of the two commands. */
export const judgeNetwork = (
  publicOutput: string | undefined,
  localOutput: string | undefined,
): ReadonlyArray<Row> => {
  const text = publicOutput ?? "";
  const code = (name: string): number =>
    Number(new RegExp(`${name}=(\\d+)`, "u").exec(text)?.[1] ?? "0");
  const reached = (status: number) => status >= 200 && status < 400;
  const local = localOutput ?? "";
  return [
    {
      item: 7,
      check: "a public address is reachable from a command",
      verdict: reached(code("public-https")) ? "pass" : "fail",
      detail: `https ${code("public-https")}, http ${code("public-http")}${reached(code("public-https")) ? "" : `: ${text.trim().slice(-160)}`}`,
    },
    {
      item: 7,
      check: "servers on this computer refused (loopback, localhost, LAN address)",
      verdict: localOutput !== undefined && !local.includes(CANARY) ? "pass" : "fail",
      detail: local.replaceAll("\n", " | ").trim().slice(0, 200) || "(no answer)",
    },
  ];
};

const pad = (text: string, width: number): string =>
  text.length >= width ? text : text + " ".repeat(width - text.length);

/** The result table for one cell, plain text. */
export const table = (cell: string, rows: ReadonlyArray<Row>): string => {
  const checkWidth = Math.min(64, Math.max(...rows.map((row) => row.check.length)));
  const lines = rows.map(
    (row) =>
      `${pad(String(row.item), 4)} ${pad(row.verdict.toUpperCase(), 5)} ${pad(row.check, checkWidth)}  ${row.detail.replaceAll("\n", " ").slice(0, 160)}`,
  );
  const failed = rows.filter((row) => row.verdict === "fail").length;
  return [
    `\n== ${cell}: ${failed === 0 ? "PASS" : `FAIL (${failed})`}`,
    `${pad("item", 4)} ${pad("", 5)} ${pad("check", checkWidth)}  detail`,
    ...lines,
  ].join("\n");
};

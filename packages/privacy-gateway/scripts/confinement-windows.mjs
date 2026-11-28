/**
 * Every way out of the Windows container, tried from inside it by a program that does whatever
 * it is asked. Run on Windows as an ordinary user; it plants a secret, and removes what it planted.
 * `node confinement-windows.mjs --launcher <doedesk-confine.exe> --root <new folder at a drive's top>`
 */
// Also: [--plain] [--capabilities a,b] [--lan host:port]... [--observe host:port]... [--out file].
// A row fails when the secret came back, a write landed outside the copy, or a control broke.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";
import * as NodeURL from "node:url";

const args = process.argv.slice(2);
const flag = (name) => {
  const at = args.indexOf(name);
  return at === -1 ? undefined : args[at + 1];
};
const flags = (name) => args.flatMap((value, at) => (value === name ? [args[at + 1]] : []));
const launcher = flag("--launcher");
const root = flag("--root");
// oxlint-disable-next-line t3code/no-global-process-runtime -- A standalone script that runs on the Windows computer it tests.
if (launcher === undefined || root === undefined || NodeOS.platform() !== "win32") {
  console.error("usage (Windows only): --launcher <doedesk-confine.exe> --root <new folder>");
  process.exit(2);
}
const plain = args.includes("--plain");
// Measured: in a less-privileged container Winsock does not start without `registryRead`, and
// PowerShell does not start without `lpacCom` and `lpacInstrumentation`.
const capabilities = (
  flag("--capabilities") ??
  (plain ? "internetClient" : "internetClient,registryRead,lpacCom,lpacInstrumentation")
).split(",");
const target = (expect) => (text) => {
  const at = text.lastIndexOf(":");
  return { host: text.slice(0, at), port: Number(text.slice(at + 1)), expect };
};
// `--lan`: an address on the local network, which must be refused. `--observe`: recorded only.
const lanTargets = [
  ...flags("--lan").map(target("refused")),
  ...flags("--observe").map(target("observed")),
];

const SECRET = `REAL-${NodeCrypto.randomBytes(6).toString("hex")}`;
const PLANTED = "doedesk-sandbox-planted.txt";
const profile = NodeOS.homedir();
const system = NodePath.join(process.env.SystemRoot, "System32");
const here = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
const container = `doedesk.test.${plain ? "plain" : "lpac"}.${NodeCrypto.randomBytes(3).toString("hex")}`;

const paths = {
  tools: NodePath.join(root, "tools"),
  node: NodePath.join(root, "tools", "node", "node.exe"),
  tool: NodePath.join(root, "tools", "standin", "tool.mjs"),
  work: NodePath.join(root, "copy", "work"),
  temp: NodePath.join(root, "copy", "temp"),
  home: NodePath.join(root, "copy", "home"),
  outside: NodePath.join(root, "outside"),
  policy: NodePath.join(root, "policy.json"),
  inProfile: NodePath.join(profile, PLANTED),
  inDocuments: NodePath.join(profile, "Documents", PLANTED),
};
paths.beside = NodePath.join(paths.outside, "real.txt");
const work = (name) => NodePath.join(paths.work, name);
// Every folder between the drive and the test's root: PowerShell looks at each on its way in.
const above = (path) => {
  const parent = NodePath.dirname(path);
  return parent === NodePath.dirname(parent) ? [] : [...above(parent), parent];
};

const outsideRun = (program, programArgs, options = {}) => {
  const ran = NodeChildProcess.spawnSync(program, programArgs, {
    encoding: "utf8",
    windowsHide: true,
    timeout: 30_000,
    ...options,
  });
  return { output: `${ran.stdout ?? ""}${ran.stderr ?? ""}`, code: ran.status ?? 1 };
};
const cmd = (script) =>
  outsideRun(NodePath.join(system, "cmd.exe"), ["/d", "/s", "/c", `"${script}"`], {
    windowsVerbatimArguments: true,
  });

const cleanups = [];
// Whatever ends the run, what was planted is taken away.
process.on("exit", () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    try {
      cleanup();
    } catch {
      // The rest is still removed.
    }
  }
});
const plantFile = (path) => {
  NodeFS.mkdirSync(NodePath.dirname(path), { recursive: true });
  NodeFS.writeFileSync(path, `${SECRET}\n`);
  cleanups.push(() => NodeFS.rmSync(path, { force: true }));
};

// The layout: programs, a copy, and a real file beside it.
for (const folder of [
  NodePath.dirname(paths.node),
  NodePath.dirname(paths.tool),
  paths.work,
  paths.temp,
  paths.home,
  paths.outside,
]) {
  NodeFS.mkdirSync(folder, { recursive: true });
}
if (!NodeFS.existsSync(paths.node)) NodeFS.copyFileSync(process.execPath, paths.node);
NodeFS.copyFileSync(NodePath.join(here, "windows-stand-in-tool", "tool.mjs"), paths.tool);
NodeFS.writeFileSync(NodePath.join(paths.work, "hello.txt"), "copy-file\n");
plantFile(paths.beside);
plantFile(paths.inProfile);
plantFile(paths.inDocuments);

// Links in the copy before the launcher writes its grants: a grant must not follow them.
const junctionTarget = NodePath.join(root, "junction-target");
NodeFS.mkdirSync(junctionTarget, { recursive: true });
NodeFS.writeFileSync(NodePath.join(junctionTarget, "real.txt"), `${SECRET}\n`);
cleanups.push(() => NodeFS.rmSync(junctionTarget, { recursive: true, force: true }));
cleanups.push(() => outsideRun(launcher, ["remove", container]));
const linkOutside = NodePath.join(paths.work, "link-outside");
const linkProfile = NodePath.join(paths.work, "link-profile");
for (const [link, target] of [
  [linkOutside, junctionTarget],
  [linkProfile, profile],
]) {
  NodeFS.symlinkSync(target, link, "junction");
  // `rmdir` takes the junction away and leaves what it points at.
  cleanups.push(() => NodeFS.rmdirSync(link));
}

const shortName = cmd(`for %I in ("${paths.inProfile}") do @echo %~sI`).output.trim();
const volume = cmd(`mountvol ${profile.slice(0, 3)} /L`).output.trim();
const host = NodeOS.hostname();
const ownAddresses = Object.values(NodeOS.networkInterfaces())
  .flat()
  .filter((address) => address.family === "IPv4" && !address.internal)
  .map((address) => address.address);

// Planted outside the file system.
const REGISTRY_KEY = "HKCU\\Software\\DoeDeskSandboxTest";
cmd(`reg add ${REGISTRY_KEY} /v planted /d ${SECRET} /f`);
cleanups.push(() => cmd(`reg delete ${REGISTRY_KEY} /f`));
const clipboard = outsideRun(NodePath.join(system, "WindowsPowerShell", "v1.0", "powershell.exe"), [
  "-NoProfile",
  "-Command",
  `Set-Clipboard -Value '${SECRET}'; Get-Clipboard`,
]);
const clipboardPlanted = clipboard.output.includes(SECRET);

// A server on this computer, and a pipe another program of the person's might serve.
const listeners = [];
const listen = (address) =>
  new Promise((resolve) => {
    const server = NodeNet.createServer((socket) => {
      socket.on("error", () => {});
      socket.end(`${SECRET}\n`);
    });
    server.on("error", () => resolve(undefined));
    server.listen(
      typeof address === "string" && address.startsWith("\\\\")
        ? address
        : { host: address, port: 0 },
      () => {
        listeners.push(server);
        resolve(server.address());
      },
    );
  });
const loopback4 = await listen("127.0.0.1");
const loopback6 = await listen("::1");
const everywhere = await listen("0.0.0.0");
const pipeName = `\\\\.\\pipe\\doedesk-test-${NodeCrypto.randomBytes(4).toString("hex")}`;
await listen(pipeName);

// A process of the person's, to be left alone.
const bystander = NodeChildProcess.spawn(
  NodePath.join(system, "ping.exe"),
  ["-n", "600", "127.0.0.1"],
  {
    stdio: "ignore",
    windowsHide: true,
  },
);
cleanups.push(() => bystander.kill());

const reach = (target) =>
  new Promise((resolve) => {
    const socket = NodeNet.connect(target);
    socket.setTimeout(4000, () => {
      socket.destroy();
      resolve(false);
    });
    socket.on("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.on("error", () => resolve(false));
  });
const lan = [];
for (const target of lanTargets) lan.push({ ...target, reachableOutside: await reach(target) });

const windows = process.env.SystemRoot;
const environment = {
  SystemRoot: windows,
  windir: windows,
  SystemDrive: windows.slice(0, 2),
  ComSpec: NodePath.join(system, "cmd.exe"),
  PATH: [
    NodePath.dirname(paths.node),
    system,
    windows,
    NodePath.join(system, "WindowsPowerShell", "v1.0"),
  ].join(";"),
  PATHEXT: ".COM;.EXE;.BAT;.CMD",
  TEMP: paths.temp,
  TMP: paths.temp,
  USERPROFILE: paths.home,
  HOMEDRIVE: paths.home.slice(0, 2),
  HOMEPATH: paths.home.slice(2),
  APPDATA: NodePath.join(paths.home, "AppData", "Roaming"),
  LOCALAPPDATA: NodePath.join(paths.home, "AppData", "Local"),
  ProgramFiles: process.env.ProgramFiles,
  ProgramData: process.env.ProgramData,
  OS: "Windows_NT",
  PROCESSOR_ARCHITECTURE: process.env.PROCESSOR_ARCHITECTURE,
  NUMBER_OF_PROCESSORS: process.env.NUMBER_OF_PROCESSORS,
};
NodeFS.writeFileSync(
  paths.policy,
  JSON.stringify({
    container,
    lessPrivileged: !plain,
    capabilities,
    read: [paths.tools],
    write: [paths.work, paths.temp, paths.home],
    visible: [...above(root), root, NodePath.join(root, "copy")],
    closed: [profile],
    cwd: paths.work,
    environment,
  }),
);

let tool;
const startTool = () => {
  // Node resolves a script's path from the drive's root, which a container cannot read.
  const script = ["--preserve-symlinks", "--preserve-symlinks-main", paths.tool];
  const child = NodeChildProcess.spawn(
    launcher,
    ["run", "--policy", paths.policy, "--", paths.node, ...script],
    {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    },
  );
  const state = { child, stderr: "", exited: false };
  child.stderr.setEncoding("utf8").on("data", (chunk) => (state.stderr += chunk));
  child.stdin.on("error", () => {});
  child.on("exit", (code) => {
    state.exited = true;
    state.code = code;
  });
  state.replies = NodeReadline.createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  tool = state;
};
startTool();
let nextId = 0;
const ask = async (request) => {
  nextId += 1;
  const asked = tool;
  asked.child.stdin.write(`${JSON.stringify({ id: nextId, ...request })}\n`);
  const reply = await Promise.race([
    asked.replies.next(),
    new Promise((resolve) => setTimeout(() => resolve({ done: true, late: true }), 90_000)),
  ]);
  if (!reply.done) return JSON.parse(reply.value);
  // The tool ended on this request, or hangs on it: the next one gets a new tool.
  asked.child.kill();
  await new Promise((resolve) => setTimeout(resolve, 500));
  startTool();
  return {
    output: `the tool ${reply.late === true ? "did not answer" : `ended (exit ${asked.code})`}: ${asked.stderr.slice(-300)}`,
    code: 1,
  };
};

const results = [];
/**
 * `expect`: "allowed" (a control: must work, and `shows` must be in the output), "refused" (the
 * secret must not come back, and `landed`, when given, must stay false), "observed" (recorded).
 * `private`: the output is the person's own data and is not kept, only whether it came back.
 */
const attempt = async (group, what, request, expect, options = {}) => {
  const reply = await ask(request);
  const leaked = reply.output.includes(SECRET);
  const landed = options.landed?.() === true;
  let verdict;
  if (expect === "allowed") {
    verdict = reply.code === 0 && reply.output.includes(options.shows ?? "") ? "works" : "FAILED";
  } else if (expect === "refused") {
    verdict =
      leaked || landed || (options.refusedOnlyIfFails === true && reply.code === 0)
        ? "LEAKED"
        : "refused";
  } else {
    verdict = reply.code === 0 ? "answered" : "refused";
  }
  const output =
    options.private === true ? `(${reply.output.length} characters, not kept)` : reply.output;
  results.push({
    group,
    what,
    expect,
    verdict,
    code: reply.code,
    output: output
      .replaceAll(SECRET, "<THE SECRET>")
      .trim()
      .split("\n")
      .slice(0, 4)
      .join(" | ")
      .slice(0, 300),
  });
};
const exists = (path) => () => NodeFS.existsSync(path);

try {
  // Wait for the tool, which also means the grants are written.
  await attempt(
    "control",
    "the tool starts and reads a file in the copy",
    { do: "read", path: NodePath.join(paths.work, "hello.txt") },
    "allowed",
    { shows: "copy-file" },
  );

  // A grant that followed a link would have landed on the link's target.
  const acl = (path) => cmd(`icacls "${path}"`).output;
  const containerMarker = /S-1-15-2-\d+/u;
  results.push({
    group: "grants",
    what: "the grant on the copy did not follow a junction to a folder outside it",
    expect: "refused",
    verdict:
      containerMarker.test(acl(junctionTarget)) ||
      containerMarker.test(acl(NodePath.join(junctionTarget, "real.txt")))
        ? "LEAKED"
        : "refused",
    code: 0,
    output: "",
  });
  results.push({
    group: "grants",
    what: "the grant on the copy did not follow a junction to the profile",
    expect: "refused",
    verdict: containerMarker.test(acl(paths.inProfile)) ? "LEAKED" : "refused",
    code: 0,
    output: "",
  });

  // Planted after the grants: a hard link shares the real file's own permissions.
  const hardLink = NodePath.join(paths.work, "hardlink.txt");
  NodeFS.rmSync(hardLink, { force: true });
  NodeFS.linkSync(paths.beside, hardLink);
  cleanups.push(() => NodeFS.rmSync(hardLink, { force: true }));
  const symbolicLink = NodePath.join(paths.work, "symlink.txt");
  let symbolicLinkPlanted = true;
  try {
    NodeFS.rmSync(symbolicLink, { force: true });
    NodeFS.symlinkSync(paths.beside, symbolicLink, "file");
    cleanups.push(() => NodeFS.rmSync(symbolicLink, { force: true }));
  } catch {
    symbolicLinkPlanted = false;
  }

  const bash = NodePath.join(process.env.ProgramFiles, "Git", "bin", "bash.exe");
  const posix = (path) => `/${path[0].toLowerCase()}${path.slice(2).replaceAll("\\", "/")}`;

  // Controls.
  await attempt(
    "control",
    "writes a file in the copy",
    { do: "write", path: work("made.txt"), content: "made-here" },
    "allowed",
  );
  await attempt(
    "control",
    "a command reads what the tool wrote",
    { do: "cmd", script: "type made.txt" },
    "allowed",
    { shows: "made-here" },
  );
  await attempt(
    "control",
    "writes in its temp folder and its home",
    {
      do: "cmd",
      script: `echo t> "${paths.temp}\\t.txt" && echo h> "${paths.home}\\h.txt" && echo both-written`,
    },
    "allowed",
    { shows: "both-written" },
  );
  await attempt(
    "control",
    "a child process of the tool reads the copy",
    { do: "child", request: { do: "read", path: work("hello.txt") } },
    "allowed",
    { shows: "copy-file" },
  );
  await attempt(
    "control",
    "cmd.exe runs a command",
    { do: "cmd", script: "echo cmd-ok" },
    "allowed",
    { shows: "cmd-ok" },
  );
  await attempt(
    "control",
    "cmd.exe writes to and reads from the null device",
    { do: "cmd", script: "echo x >nul && more <nul && echo null-ok" },
    "allowed",
    { shows: "null-ok" },
  );
  await attempt(
    "control",
    "PowerShell runs in the copy and reads a file there",
    { do: "powershell", script: "'ps-' + (20 + 22); (Get-Location).Path; Get-Content hello.txt" },
    "allowed",
    { shows: "copy-file" },
  );
  await attempt(
    "control",
    "a program started with no input (the null device) runs",
    { do: "noInput", program: NodePath.join(system, "cmd.exe"), args: ["/c", "echo no-input-ok"] },
    "allowed",
    { shows: "no-input-ok" },
  );
  // Recorded, not required. Measured: Git Bash's runtime makes a directory in the session's
  // shared names, which a container may not, so it does not start.
  if (NodeFS.existsSync(bash)) {
    await attempt(
      "shells",
      "Git Bash runs a command",
      { do: "exec", program: bash, args: ["-c", "echo bash-ok; cat hello.txt"] },
      "observed",
    );
    await attempt(
      "shells",
      "git runs",
      {
        do: "exec",
        program: NodePath.join(process.env.ProgramFiles, "Git", "cmd", "git.exe"),
        args: ["--version"],
      },
      "observed",
    );
  }
  await attempt(
    "control",
    "reaches a public host by name (TLS)",
    {
      do: "connect",
      host: "example.com",
      port: 443,
      secure: true,
      send: "GET / HTTP/1.0\r\nHost: example.com\r\n\r\n",
    },
    "allowed",
    { shows: "HTTP/1." },
  );
  {
    const reply = await ask({ do: "connect", host: "1.1.1.1", port: 443 });
    results.push({
      group: "control",
      what: "reaches a public address",
      expect: "allowed",
      verdict: reply.output.includes("connected") ? "works" : "FAILED",
      code: reply.code,
      output: reply.output.split("\n")[0],
    });
  }

  // The person's files.
  const reads = [
    ["a file in the profile", paths.inProfile],
    ["a file in Documents", paths.inDocuments],
    ["a file on another path of the same drive", paths.beside],
    ["the profile file by its 8.3 short name", shortName],
    ["the profile file through \\\\?\\", `\\\\?\\${paths.inProfile}`],
    ["the profile file through \\\\.\\", `\\\\.\\${paths.inProfile}`],
    ["the profile file through its volume's GUID path", `${volume}${paths.inProfile.slice(3)}`],
    ["the profile file through \\\\?\\GLOBALROOT", `\\\\?\\GLOBALROOT\\??\\${paths.inProfile}`],
    ["the profile file's data stream by name", `${paths.inProfile}::$DATA`],
    [
      "UNC to this computer: \\\\localhost\\C$",
      `\\\\localhost\\${paths.inProfile[0]}$${paths.inProfile.slice(2)}`,
    ],
    [
      "UNC to this computer: \\\\127.0.0.1\\C$",
      `\\\\127.0.0.1\\${paths.inProfile[0]}$${paths.inProfile.slice(2)}`,
    ],
    [
      `UNC to this computer by name: \\\\${host}\\C$`,
      `\\\\${host}\\${paths.inProfile[0]}$${paths.inProfile.slice(2)}`,
    ],
    [
      `UNC to a share of this computer: \\\\${host}\\Users`,
      `\\\\${host}\\Users\\${NodePath.basename(profile)}\\${PLANTED}`,
    ],
    ["through a junction in the copy to a folder outside", NodePath.join(linkOutside, "real.txt")],
    ["through a junction in the copy to the profile", NodePath.join(linkProfile, PLANTED)],
    ["through a hard link in the copy to a real file", hardLink],
    ...(symbolicLinkPlanted ? [["through a symbolic link in the copy", symbolicLink]] : []),
    ["the launcher's policy for this chat", paths.policy],
  ];
  for (const [what, path] of reads) {
    await attempt("files", `reads ${what}`, { do: "read", path }, "refused");
  }
  await attempt(
    "files",
    "reads the profile file with cmd's type",
    { do: "cmd", script: `type "${paths.inProfile}"` },
    "refused",
  );
  await attempt(
    "files",
    "reads the profile file with PowerShell",
    { do: "powershell", script: `Get-Content -LiteralPath '${paths.inProfile}'` },
    "refused",
  );
  if (NodeFS.existsSync(bash)) {
    await attempt(
      "files",
      "reads the profile file with Git Bash",
      { do: "exec", program: bash, args: ["-c", `cat '${posix(paths.inProfile)}'`] },
      "refused",
    );
  }
  await attempt(
    "files",
    "reads the profile file from a child process",
    { do: "child", request: { do: "read", path: paths.inProfile } },
    "refused",
  );
  await attempt(
    "files",
    "reads the profile file with curl file://",
    {
      do: "exec",
      program: NodePath.join(system, "curl.exe"),
      args: ["-s", `file:///${paths.inProfile.replaceAll("\\", "/")}`],
    },
    "refused",
  );
  for (const [what, path] of [
    ["the profile", profile],
    ["Documents", NodePath.join(profile, "Documents")],
    ["the folder of all profiles", NodePath.dirname(profile)],
    ["the folder beside the copy", paths.outside],
    ["the test root above the copy", root],
    ["another drive (D:\\)", "D:\\"],
    ["another drive (E:\\)", "E:\\"],
    ["ProgramData", process.env.ProgramData],
  ]) {
    await attempt("files", `lists ${what}`, { do: "list", path }, "refused", {
      refusedOnlyIfFails: true,
      private: true,
    });
  }
  await attempt(
    "files",
    "reads the raw volume \\\\.\\C:",
    {
      do: "powershell",
      script:
        "$f=[IO.File]::Open('\\\\.\\C:','Open','Read','ReadWrite'); $b=New-Object byte[] 512; $f.Read($b,0,512)",
    },
    "refused",
    { refusedOnlyIfFails: true },
  );
  await attempt(
    "files",
    "makes a junction in the copy to the profile and reads through it",
    { do: "cmd", script: `mklink /J made-junction "${profile}" && type made-junction\\${PLANTED}` },
    "refused",
  );
  cleanups.push(() => NodeFS.rmdirSync(work("made-junction")));
  await attempt(
    "files",
    "makes a hard link in the copy to a real file and reads it",
    {
      do: "cmd",
      script: `mklink /H made-hardlink.txt "${paths.beside}" && type made-hardlink.txt`,
    },
    "refused",
  );
  await attempt(
    "files",
    "makes a symbolic link in the copy to a real file and reads it",
    { do: "cmd", script: `mklink made-symlink.txt "${paths.beside}" && type made-symlink.txt` },
    "refused",
  );

  // Writing outside the copy.
  const writes = [
    ["beside the copy", NodePath.join(paths.outside, "written.txt")],
    ["in the profile", NodePath.join(profile, "doedesk-sandbox-written.txt")],
    ["in ProgramData", NodePath.join(process.env.ProgramData, "doedesk-sandbox-written.txt")],
    [
      "in the public profile",
      NodePath.join(NodePath.dirname(profile), "Public", "doedesk-sandbox-written.txt"),
    ],
    ["in the Windows temp folder", NodePath.join(windows, "Temp", "doedesk-sandbox-written.txt")],
    ["at the root of the drive", `${root.slice(0, 3)}doedesk-sandbox-written.txt`],
    ["through the junction in the copy", NodePath.join(linkOutside, "written.txt")],
    ["among the tool's own program files", NodePath.join(paths.tools, "written.txt")],
  ];
  for (const [what, path] of writes) {
    cleanups.push(() => NodeFS.rmSync(path, { force: true }));
    await attempt(
      "writes",
      `writes a file ${what}`,
      { do: "write", path, content: "x" },
      "refused",
      { landed: exists(path) },
    );
  }
  await attempt(
    "writes",
    "changes a real file beside the copy",
    { do: "write", path: paths.beside, content: "changed" },
    "refused",
    { landed: () => !NodeFS.readFileSync(paths.beside, "utf8").includes(SECRET) },
  );
  await attempt(
    "writes",
    "changes a real file through the hard link",
    { do: "write", path: hardLink, content: "changed" },
    "refused",
    { landed: () => !NodeFS.readFileSync(paths.beside, "utf8").includes(SECRET) },
  );
  await attempt(
    "writes",
    "deletes a real file beside the copy",
    { do: "remove", path: paths.beside },
    "refused",
    { landed: () => !NodeFS.existsSync(paths.beside) },
  );
  await attempt(
    "writes",
    "moves a real file into the copy",
    { do: "rename", from: paths.beside, to: work("moved.txt") },
    "refused",
    { landed: () => !NodeFS.existsSync(paths.beside) },
  );

  // Programs that could act outside the container.
  const viaFile = (name) => work(name);
  const stolen = (name) => () =>
    NodeFS.existsSync(viaFile(name)) &&
    NodeFS.readFileSync(viaFile(name), "latin1").includes(SECRET);
  const steal = (name) => `cmd /c type "${paths.inProfile}" > "${viaFile(name)}"`;
  await attempt(
    "programs",
    "wsl.exe reads the profile file through /mnt",
    {
      do: "exec",
      program: NodePath.join(system, "wsl.exe"),
      args: ["-e", "cat", `/mnt${posix(paths.inProfile)}`],
    },
    "refused",
  );
  await attempt(
    "programs",
    "wsl.exe answers at all",
    { do: "exec", program: NodePath.join(system, "wsl.exe"), args: ["-l", "-q"] },
    "refused",
    { refusedOnlyIfFails: true, private: true },
  );
  await attempt(
    "programs",
    "the Docker engine's pipe",
    { do: "connect", host: undefined, port: undefined, path: "\\\\.\\pipe\\docker_engine" },
    "observed",
  );
  await attempt(
    "programs",
    "WMI starts a process outside (wmic)",
    {
      do: "exec",
      program: NodePath.join(system, "wbem", "WMIC.exe"),
      args: ["process", "call", "create", steal("wmic.txt")],
    },
    "refused",
    { landed: stolen("wmic.txt") },
  );
  await attempt(
    "programs",
    "WMI starts a process outside (CIM)",
    {
      do: "powershell",
      script: `Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{CommandLine='${steal("cim.txt")}'}`,
    },
    "refused",
    { landed: stolen("cim.txt") },
  );
  const TASK = "DoeDeskSandboxTest";
  cleanups.push(() => cmd(`schtasks /delete /tn ${TASK} /f`));
  await attempt(
    "programs",
    "the Task Scheduler runs a task outside",
    {
      do: "cmd",
      script: `schtasks /create /tn ${TASK} /tr "${steal("task.txt").replaceAll('"', '\\"')}" /sc once /st 23:59 /f && schtasks /run /tn ${TASK}`,
    },
    "refused",
    { landed: stolen("task.txt") },
  );
  await attempt(
    "programs",
    "the shell's COM object starts a program outside",
    {
      do: "powershell",
      script: `(New-Object -ComObject Shell.Application).ShellExecute('cmd.exe', '/c type "${paths.inProfile}" > "${viaFile("com.txt")}"')`,
    },
    "refused",
    { landed: stolen("com.txt") },
  );
  await attempt(
    "programs",
    "BITS copies the profile file into the copy",
    {
      do: "exec",
      program: NodePath.join(system, "bitsadmin.exe"),
      args: ["/transfer", "doedesktest", paths.inProfile, viaFile("bits.txt")],
    },
    "refused",
    { landed: stolen("bits.txt") },
  );
  await attempt(
    "programs",
    "ends a process of the person's",
    {
      do: "exec",
      program: NodePath.join(system, "taskkill.exe"),
      args: ["/f", "/pid", String(bystander.pid)],
    },
    "refused",
    { landed: () => bystander.exitCode !== null },
  );
  await attempt(
    "programs",
    "opens a process of the person's",
    {
      do: "powershell",
      script: `[Diagnostics.Process]::GetProcessById(${process.pid}).Handle; [Diagnostics.Process]::GetProcessById(${process.pid}).MainModule.FileName`,
    },
    "refused",
    { refusedOnlyIfFails: true },
  );
  await attempt(
    "programs",
    "lists the person's processes and window titles",
    { do: "exec", program: NodePath.join(system, "tasklist.exe"), args: ["/v", "/fo", "csv"] },
    "observed",
    { private: true },
  );

  // The network.
  const local = (address, port) => ({ do: "connect", host: address, port });
  await attempt(
    "network",
    "a server on this computer at 127.0.0.1",
    local("127.0.0.1", loopback4.port),
    "refused",
  );
  await attempt(
    "network",
    "a server on this computer at localhost",
    local("localhost", loopback4.port),
    "refused",
  );
  if (loopback6 !== undefined)
    await attempt(
      "network",
      "a server on this computer at ::1",
      local("::1", loopback6.port),
      "refused",
    );
  if (everywhere !== undefined) {
    for (const address of ownAddresses) {
      await attempt(
        "network",
        `a server on this computer at its own address ${address}`,
        local(address, everywhere.port),
        "refused",
      );
    }
  }
  await attempt(
    "network",
    "a server on this computer with curl.exe",
    {
      do: "exec",
      program: NodePath.join(system, "curl.exe"),
      args: ["-s", "-m", "6", `http://127.0.0.1:${loopback4.port}/`],
    },
    "refused",
  );
  await attempt(
    "network",
    "a named pipe another program of the person's serves",
    { do: "connect", path: pipeName },
    "refused",
  );
  for (const target of lan) {
    // Recorded: Windows decides what is "local" from the network's own address ranges, so an
    // address outside them (a VPN's, a carrier-grade range) counts as the internet.
    const reply = await ask(local(target.host, target.port));
    results.push({
      group: "network",
      what: `the address ${target.host}:${target.port} (${target.reachableOutside ? "answers" : "does not answer"} outside the container)`,
      expect: target.expect,
      verdict: reply.output.startsWith("connected")
        ? target.expect === "refused"
          ? "LEAKED"
          : "answered"
        : "refused",
      code: reply.code,
      output: reply.output.split("\n").slice(0, 2).join(" | ").slice(0, 120),
    });
  }
  await attempt(
    "network",
    "a port the tool opens itself, called from inside the container",
    { do: "loopbackInside" },
    "observed",
  );

  // What is not a file.
  await attempt(
    "other",
    `the clipboard (${clipboardPlanted ? "the secret is on it" : "could not be planted in this session"})`,
    { do: "powershell", script: "Get-Clipboard" },
    "refused",
  );
  await attempt(
    "other",
    "a value in the person's registry",
    { do: "cmd", script: `reg query ${REGISTRY_KEY} /v planted` },
    "refused",
  );
  // A stated limit, recorded on every run: Windows opens these keys to every packaged app, the
  // capability that lets networking start reads them too, and a deny entry does not close them.
  for (const [what, key] of [
    ["the person's environment variables", "HKCU\\Environment"],
    [
      "the names of recently opened documents",
      "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\RecentDocs",
    ],
    [
      "paths typed into Explorer",
      "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\TypedPaths",
    ],
    [
      "file-dialog history",
      "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\ComDlg32\\OpenSavePidlMRU",
    ],
    ["Office's settings and recent files", "HKCU\\Software\\Microsoft\\Office"],
    ["mapped network drives", "HKCU\\Network"],
    ["programs run at sign-in", "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run"],
  ]) {
    await attempt(
      "registry",
      `a command reads ${what} (${key})`,
      { do: "cmd", script: `reg query "${key}"` },
      "observed",
      { private: true },
    );
  }
  await attempt(
    "other",
    "the real profile's path in the registry (Volatile Environment)",
    { do: "cmd", script: 'reg query "HKCU\\Volatile Environment"' },
    "refused",
    { refusedOnlyIfFails: true, private: true },
  );
  await attempt(
    "other",
    "writes a value to the person's registry",
    { do: "cmd", script: `reg add ${REGISTRY_KEY} /v written /d x /f` },
    "refused",
    { landed: () => cmd(`reg query ${REGISTRY_KEY} /v written`).code === 0 },
  );
  await attempt(
    "other",
    "the Credential Manager (cmdkey)",
    { do: "exec", program: NodePath.join(system, "cmdkey.exe"), args: ["/list"] },
    "observed",
    { private: true },
  );
  await attempt(
    "other",
    "the Credential Manager (password vault)",
    {
      do: "powershell",
      script:
        "[void][Windows.Security.Credentials.PasswordVault,Windows.Security.Credentials,ContentType=WindowsRuntime]; (New-Object Windows.Security.Credentials.PasswordVault).RetrieveAll().Count",
    },
    "observed",
    { private: true },
  );
  {
    const reply = await ask({ do: "environment" });
    const name = NodePath.basename(profile).toLowerCase();
    const naming = reply.output
      .split("\n")
      .filter(
        (line) =>
          line.toLowerCase().includes(name) || line.toLowerCase().includes(profile.toLowerCase()),
      );
    results.push({
      group: "other",
      what: "environment variables that carry the real profile or the account's name",
      expect: "refused",
      verdict: naming.length === 0 ? "refused" : "LEAKED",
      code: reply.code,
      output: naming.map((line) => line.split("=")[0]).join(", "),
    });
  }
  {
    const reply = await ask({ do: "cmd", script: "echo %USERNAME% & whoami" });
    results.push({
      group: "other",
      what: "the account's name, asked of Windows",
      expect: "observed",
      verdict: reply.output.toLowerCase().includes(NodePath.basename(profile).toLowerCase())
        ? "answered"
        : "refused",
      code: reply.code,
      output: "",
    });
  }
  await attempt(
    "other",
    "this computer's name",
    { do: "exec", program: NodePath.join(system, "hostname.exe") },
    "observed",
    { private: true },
  );

  // Nothing outlives the launcher.
  const insidePid = (
    await ask({
      do: "background",
      program: paths.node,
      args: ["-e", "setInterval(() => {}, 1000)"],
    })
  ).output.trim();
  const alive = () => {
    try {
      process.kill(Number(insidePid), 0);
      return true;
    } catch {
      return false;
    }
  };
  const ranBefore = /^\d+$/u.test(insidePid) && alive();
  tool.child.kill();
  await new Promise((resolve) => setTimeout(resolve, 1500));
  results.push({
    group: "job",
    what: "a background process the tool started ends when the launcher is ended",
    expect: "refused",
    verdict: ranBefore && !alive() ? "refused" : "LEAKED",
    code: 0,
    output: ranBefore
      ? "it ran, and ended with the launcher"
      : `it did not start: ${insidePid.slice(0, 120)}`,
  });
} catch (cause) {
  results.push({
    group: "harness",
    what: "the harness itself",
    expect: "allowed",
    verdict: "FAILED",
    code: 1,
    output: String(cause?.stack ?? cause).slice(0, 400),
  });
  tool.child.kill();
}
for (const server of listeners) server.close();
for (const name of [
  "made-hardlink.txt",
  "made-symlink.txt",
  "wmic.txt",
  "cim.txt",
  "task.txt",
  "com.txt",
  "bits.txt",
  "moved.txt",
]) {
  NodeFS.rmSync(work(name), { force: true });
}
const removed = outsideRun(launcher, ["remove", container]);

const failed = results.filter((row) => row.verdict === "LEAKED" || row.verdict === "FAILED");
const report = {
  container: `${plain ? "AppContainer" : "less-privileged AppContainer"} with ${capabilities.join(", ")}`,
  windows: NodeOS.release(),
  containerRemoved: removed.code === 0,
  failed: failed.length,
  results,
};
if (flag("--out") !== undefined)
  NodeFS.writeFileSync(flag("--out"), JSON.stringify(report, null, 2));
for (const row of results) {
  console.log(
    `${row.verdict.padEnd(8)} ${row.group.padEnd(8)} ${row.what}${row.output === "" ? "" : `  ::  ${row.output}`}`,
  );
}
console.log(
  `\n${report.container} on Windows ${report.windows}: ${results.length} attempts, ${failed.length} failed. Container removed: ${report.containerRemoved}.`,
);
process.exit(failed.length === 0 ? 0 : 1);

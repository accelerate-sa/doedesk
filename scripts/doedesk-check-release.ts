// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- The release verifier runs directly against packaged ASAR archives without a server runtime.
// Checks DoeDesk's Windows and Linux release files before they are uploaded.
//
//   payload --resources <dir> --update-repository <owner/repo> [--fonts <dir>] [--relay-url <origin>]
//     The packaged app's resources folder: app-update.yml points the updater at
//     the repository, the app's .asar archives carry every brand font byte for byte,
//     the server in them holds every file it names beside itself, and with --relay-url
//     the server and the web client were both built with DoeDesk Connect's address.
//   manifests --dir <dir>
//     Each latest*.yml in the folder names files that are in it, with their
//     sha512 and size.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import { missingSiblingFiles } from "./lib/packaged-sibling-files.ts";

const { positionals, values } = NodeUtil.parseArgs({
  allowPositionals: true,
  options: {
    resources: { type: "string" },
    "update-repository": { type: "string" },
    fonts: { type: "string" },
    "relay-url": { type: "string" },
    dir: { type: "string" },
  },
});

const problems: Array<string> = [];

// Loaded here so `manifests` runs from a bare checkout, with no install.
async function checkPayload(
  resources: string,
  updateRepository: string,
  fontsDir: string | undefined,
  relayUrl: string | undefined,
) {
  const { extractFile, listPackage } = await import("@electron/asar");
  const updateConfig = NodeFS.readFileSync(NodePath.join(resources, "app-update.yml"), "utf8");
  const [owner, repo] = updateRepository.split("/");
  if (!new RegExp(`^owner: ${owner}$`, "m").test(updateConfig)) {
    problems.push(`app-update.yml does not name owner ${owner}:\n${updateConfig}`);
  }
  if (!new RegExp(`^repo: ${repo}$`, "m").test(updateConfig)) {
    problems.push(`app-update.yml does not name repo ${repo}:\n${updateConfig}`);
  }

  // The names the app installs and stores under are DoeDesk's own, never the upstream app's:
  // Windows installs into `Programs\<package name>` and the updater caches in `<name>-updater`,
  // so with T3 Code's name the two apps overwrite each other on a person's computer.
  const upstream = /t3[ -]?code|t3tools/iu;
  const appPackage = JSON.parse(
    extractFile(NodePath.join(resources, "app.asar"), "package.json").toString("utf8"),
  ) as { readonly name?: unknown };
  if (appPackage.name !== "doedesk") {
    problems.push(
      `The packaged app's package name is ${JSON.stringify(appPackage.name)}, not "doedesk": it sets the Windows install folder.`,
    );
  }
  const cache = /^updaterCacheDirName: (.+)$/mu.exec(updateConfig)?.[1]?.trim();
  if (cache !== "doedesk-updater") {
    problems.push(
      `app-update.yml's updater cache is ${cache ?? "not named"}, not doedesk-updater.`,
    );
  }
  // macOS: Contents/Info.plist beside Contents/Resources.
  const infoPlist = NodePath.join(resources, "..", "Info.plist");
  if (NodeFS.existsSync(infoPlist)) {
    const bundleId = /<key>CFBundleIdentifier<\/key>\s*<string>([^<]+)<\/string>/u.exec(
      NodeFS.readFileSync(infoPlist, "utf8"),
    )?.[1];
    if (bundleId === undefined || upstream.test(bundleId) || !bundleId.startsWith("com.doedesk.")) {
      problems.push(`The app's bundle identifier is ${bundleId ?? "missing"}, not DoeDesk's.`);
    }
  }
  for (const name of NodeFS.readdirSync(resources)) {
    if (upstream.test(name))
      problems.push(`A packaged resource carries the upstream name: ${name}.`);
  }

  // The server is in app.asar on Linux and macOS, and in server.asar on Windows.
  for (const name of NodeFS.readdirSync(resources).filter((name) => name.endsWith(".asar"))) {
    for (const missing of missingSiblingFiles(NodePath.join(resources, name))) {
      problems.push(`${name}: ${missing}, which is not in the archive.`);
    }
  }

  // The address is read from the build's environment and nothing else supplies it: a build made
  // without T3CODE_RELAY_URL passes every other check and ships with DoeDesk Connect switched off.
  if (relayUrl !== undefined) {
    const before = problems.length;
    const builtWith = (part: RegExp) =>
      NodeFS.readdirSync(resources)
        .filter((name) => name.endsWith(".asar"))
        .some((name) => {
          const archive = NodePath.join(resources, name);
          return listPackage(archive, { isPack: false })
            .map((entry) => entry.replaceAll("\\", "/"))
            .filter((entry) => part.test(entry) && !entry.includes("/node_modules/"))
            .some((entry) => extractFile(archive, entry.slice(1)).includes(relayUrl));
        });
    if (!builtWith(/\/dist\/[^/]+\.mjs$/u)) {
      problems.push(`The packaged server was not built with T3CODE_RELAY_URL=${relayUrl}.`);
    }
    if (!builtWith(/\/client\/assets\/[^/]+\.js$/u)) {
      problems.push(`The packaged web client was not built with T3CODE_RELAY_URL=${relayUrl}.`);
    }
    if (problems.length === before) {
      console.log(`The server and the web client were built with ${relayUrl}.`);
    }
  }

  // The web client is in app.asar on Linux and macOS, and in server.asar on Windows.
  const fontEntries = NodeFS.readdirSync(resources)
    .filter((name) => name.endsWith(".asar"))
    .flatMap((name) => {
      const archive = NodePath.join(resources, name);
      return listPackage(archive, { isPack: false })
        .filter((entry) => /[\\/]client[\\/]brand-fonts[\\/][^\\/]+\.otf$/.test(entry))
        .map((entry) => ({ archive, entry }));
    });
  if (fontEntries.length === 0) {
    problems.push(`No .asar in ${resources} has brand-fonts/*.otf in the web client.`);
    return;
  }
  if (fontsDir === undefined) {
    console.log(`The app carries ${fontEntries.length} brand fonts.`);
    return;
  }
  const expected = NodeFS.readdirSync(fontsDir).filter((name) => name.endsWith(".otf"));
  const before = problems.length;
  for (const name of expected) {
    const found = fontEntries.find(({ entry }) => NodePath.basename(entry) === name);
    if (found === undefined) {
      problems.push(`The app is missing brand font ${name}.`);
      continue;
    }
    const packaged = extractFile(found.archive, found.entry.replace(/^[\\/]/, ""));
    if (!packaged.equals(NodeFS.readFileSync(NodePath.join(fontsDir, name)))) {
      problems.push(
        `${NodePath.basename(found.archive)}'s ${name} differs from the original file.`,
      );
    }
  }
  if (problems.length === before) {
    console.log(`The app carries the ${expected.length} original brand fonts.`);
  }
}

interface ManifestFile {
  readonly url: string;
  readonly sha512: string;
  readonly size: number | undefined;
}

// electron-builder writes these manifests in a fixed, flat shape.
function readManifest(text: string) {
  const files: Array<ManifestFile> = [];
  const [header = "", ...entries] = text.split(/^\s+- url: /m);
  for (const entry of entries) {
    const url = entry.split("\n")[0]!.trim();
    const sha512 = /^\s+sha512: (\S+)$/m.exec(entry)?.[1] ?? "";
    const size = /^\s+size: (\d+)$/m.exec(entry)?.[1];
    files.push({ url, sha512, size: size === undefined ? undefined : Number(size) });
  }
  // The top-level path and sha512 come after the files list.
  const tail =
    entries
      .at(-1)
      ?.split(/^(?=\S)/m)
      .slice(1)
      .join("") ?? header;
  return {
    files,
    path: /^path: (\S+)$/m.exec(tail)?.[1],
    sha512: /^sha512: (\S+)$/m.exec(tail)?.[1],
  };
}

function checkManifests(dir: string) {
  const manifests = NodeFS.readdirSync(dir).filter((name) => /^latest.*\.yml$/.test(name));
  if (manifests.length === 0) problems.push(`No latest*.yml in ${dir}.`);
  for (const name of manifests) {
    const manifest = readManifest(NodeFS.readFileSync(NodePath.join(dir, name), "utf8"));
    if (manifest.files.length === 0) problems.push(`${name} lists no files.`);
    for (const file of manifest.files) {
      const filePath = NodePath.join(dir, file.url);
      if (!NodeFS.existsSync(filePath)) {
        problems.push(`${name} names ${file.url}, which is not in ${dir}.`);
        continue;
      }
      const bytes = NodeFS.readFileSync(filePath);
      const sha512 = NodeCrypto.createHash("sha512").update(bytes).digest("base64");
      if (sha512 !== file.sha512) {
        problems.push(`${name}: sha512 of ${file.url} does not match.`);
      } else if (file.size !== undefined && file.size !== bytes.length) {
        problems.push(`${name}: size of ${file.url} is ${bytes.length}, not ${file.size}.`);
      } else {
        console.log(`${name}: ${file.url} matches (${bytes.length} bytes).`);
      }
    }
    const main = manifest.files.find((file) => file.url === manifest.path);
    if (manifest.path !== undefined && main?.sha512 !== manifest.sha512) {
      problems.push(`${name}: path ${manifest.path} and its sha512 do not match the files list.`);
    }
  }
}

const [command] = positionals;
if (command === "payload" && values.resources && values["update-repository"]) {
  await checkPayload(
    values.resources,
    values["update-repository"],
    values.fonts,
    values["relay-url"],
  );
} else if (command === "manifests" && values.dir) {
  checkManifests(values.dir);
} else {
  throw new Error(
    "Usage: doedesk-check-release.ts payload --resources <dir> --update-repository <owner/repo> [--fonts <dir>] [--relay-url <origin>] | manifests --dir <dir>",
  );
}

if (problems.length > 0) {
  for (const problem of problems) console.error(problem);
  process.exit(1);
}

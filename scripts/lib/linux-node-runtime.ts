import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { assertLinuxArm64PageCompatibility } from "./linux-arm64-sea.ts";

export class LinuxRuntimeError extends Schema.TaggedError<LinuxRuntimeError>()(
  "LinuxRuntimeError",
  {
    inputPath: Schema.String,
    hint: Schema.String,
  },
) {
  override get message(): string {
    return `${this.inputPath}: ${this.hint}`;
  }
}

class LinuxArm64PageError extends Schema.TaggedError<LinuxArm64PageError>()("LinuxArm64PageError", {
  executablePath: Schema.String,
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return `${this.executablePath} is not page-compatible with Linux arm64.`;
  }
}

/** Node links libatomic.so.1, which Ubuntu server and container images lack, so both release formats carry their own. */
export const bundleLinuxRuntime = Effect.fn("bundleLinuxRuntime")(function* (input: {
  readonly repoRoot: string;
  readonly arch: string;
  readonly contentDir: string;
  readonly executablePath: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const ldd = yield* spawner.string(ChildProcess.make("ldd", [input.executablePath]));
  const source = /libatomic\.so\.1 => (\/\S+)/.exec(ldd)?.[1];
  if (source === undefined) {
    return yield* new LinuxRuntimeError({
      inputPath: "libatomic.so.1",
      hint: `ldd did not resolve it for ${input.executablePath}. Install libatomic1 on the build host.`,
    });
  }
  yield* fs.makeDirectory(path.join(input.contentDir, "lib"));
  yield* fs.copyFile(source, path.join(input.contentDir, "lib/libatomic.so.1"));

  // libatomic is GPL-3.0-or-later WITH GCC-exception-3.1, so its terms and source travel with it.
  const owner = yield* spawner.string(
    ChildProcess.make("dpkg-query", ["-S", yield* fs.realPath(source)]),
  );
  // Keep the arch qualifier so a second installed arch cannot add its own line.
  const [, qualifiedPkg, pkg] = /^(([^:\s]+)(?::[^:\s]+)?): /.exec(owner) ?? [];
  const versions = qualifiedPkg
    ? yield* spawner.string(
        ChildProcess.make("dpkg-query", [
          "-W",
          "-f=${Version} ${source:Package} ${source:Version}",
          qualifiedPkg,
        ]),
      )
    : "";
  const [version, sourcePackage, sourceVersion] = versions.trim().split(" ");
  if (!pkg || !version || !sourcePackage || !sourceVersion) {
    return yield* new LinuxRuntimeError({
      inputPath: `dpkg package for ${source}`,
      hint: "The archive copies libatomic's license and source reference from its Ubuntu package.",
    });
  }
  const header = [
    `libatomic.so.1 is copied from the Ubuntu package ${pkg} ${version}.`,
    `Source: https://launchpad.net/ubuntu/+source/${sourcePackage}/${sourceVersion}`,
  ].join("\n");
  // Vendored because CI runner images strip /usr/share/doc.
  const license = yield* fs.readFileString(
    path.join(input.repoRoot, "scripts/licenses/libatomic.LICENSE"),
  );
  yield* fs.writeFileString(
    path.join(input.contentDir, "lib/libatomic.so.1.LICENSE"),
    `${header}\n\n${license}`,
  );

  // RUNPATH resolves through symlinks and is not inherited by child processes, unlike LD_LIBRARY_PATH.
  const patch = yield* spawner.spawn(
    ChildProcess.make("patchelf", ["--set-rpath", "$ORIGIN/lib", input.executablePath], {
      stderr: "inherit",
    }),
  );
  if (Number(yield* patch.exitCode) !== 0) {
    return yield* new LinuxRuntimeError({
      inputPath: input.executablePath,
      hint: "patchelf --set-rpath failed.",
    });
  }
  const bundled = yield* spawner.string(ChildProcess.make("ldd", [input.executablePath]));
  const resolved = /libatomic\.so\.1 => (\/[^\n]+) \(0x/u.exec(bundled)?.[1];
  if (
    !resolved ||
    path.resolve(resolved) !== path.resolve(input.contentDir, "lib/libatomic.so.1")
  ) {
    return yield* new LinuxRuntimeError({
      inputPath: input.executablePath,
      hint: "Node did not load the bundled libatomic.",
    });
  }
  if (input.arch === "arm64") {
    const bytes = yield* fs.readFile(input.executablePath);
    yield* Effect.try({
      try: () => assertLinuxArm64PageCompatibility(bytes),
      catch: (cause) => new LinuxArm64PageError({ executablePath: input.executablePath, cause }),
    });
  }
  yield* Effect.log(`[linux-runtime] Bundled ${source} as lib/libatomic.so.1.`);
});

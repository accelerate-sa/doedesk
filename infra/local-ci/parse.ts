// No installs, workspace plugins, bundler config or dependency resolution.
const ts = new Bun.Transpiler({ loader: "ts" });
const tsx = new Bun.Transpiler({ loader: "tsx", tsconfig: { compilerOptions: { jsx: "react" } } });
const sources = new Bun.Glob("{apps,packages}/*/src/**/*.{ts,tsx}");
let count = 0;
for (const path of sources.scanSync({ onlyFiles: true, followSymlinks: false })) {
  if (path.endsWith(".d.ts")) continue;
  const parser = path.endsWith(".tsx") ? tsx : ts;
  parser.scan(await Bun.file(path).text());
  count++;
}
if (count === 0) throw new Error("Missing workspace sources");

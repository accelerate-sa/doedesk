/**
 * Runs inside a Windows container: the stand-in model, then the real tool as its child, in the
 * same container. A container reaches no server on this computer outside it, so the stand-in has
 * to be in there with the tool. `node --preserve-symlinks --preserve-symlinks-main
 * windowsStandIn.ts <spec.json>`; the tool's standard input and output are the launcher's.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";

import { anthropicStandIn, geminiStandIn, responsesStandIn, type Step } from "./standIns.ts";

interface Spec {
  readonly wire: "anthropic" | "responses" | "gemini";
  readonly steps: Array<Step>;
  readonly subagent?: { readonly marker: string; readonly steps: Array<Step> };
  readonly program: string;
  /** `{URL}` in an argument or a value stands for the stand-in's address. */
  readonly args: ReadonlyArray<string>;
  readonly env: Readonly<Record<string, string>>;
  readonly results: string;
}

const spec = JSON.parse(NodeFS.readFileSync(process.argv[2] ?? "", "utf8")) as Spec;
const model =
  spec.wire === "anthropic"
    ? await anthropicStandIn(spec.steps)
    : spec.wire === "responses"
      ? await responsesStandIn(spec.steps, spec.subagent)
      : await geminiStandIn(spec.steps);
const fill = (text: string) => text.replaceAll("{URL}", model.url);
// Inherited handles: a container lets Node.js make no pipe of its own for a child (measured).
const child = NodeChildProcess.spawn(spec.program, spec.args.map(fill), {
  stdio: "inherit",
  env: {
    ...process.env,
    ...Object.fromEntries(Object.entries(spec.env).map(([name, value]) => [name, fill(value)])),
  },
});
const code = await new Promise<number>((resolve) => {
  child.on("error", () => resolve(1));
  child.on("exit", (exit) => resolve(exit ?? 1));
});
NodeFS.writeFileSync(
  spec.results,
  JSON.stringify({
    steps: spec.steps,
    subagent: spec.subagent?.steps ?? [],
    written: model.written,
  }),
);
await model.close();
process.exit(code);

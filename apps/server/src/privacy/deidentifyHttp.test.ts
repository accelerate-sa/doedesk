import { describe, expect, it } from "vite-plus/test";

import { causeChain } from "./deidentifyHttp.ts";

describe("what a failed de-identification request logs", () => {
  it("names every failure under the one the person is shown, outermost first", () => {
    // The failure behind every PDF in the Windows app of 2026.12.4: only the innermost says why.
    const cause = new Error("The PDF is damaged, protected or could not be opened.", {
      cause: new TypeError(
        'Invalid factory url: "C:\\pdfjs-dist\\cmaps\\" must include trailing slash.',
      ),
    });
    cause.name = "UnreadablePdfError";
    expect(causeChain(cause)).toEqual([
      "UnreadablePdfError: The PDF is damaged, protected or could not be opened.",
      'TypeError: Invalid factory url: "C:\\pdfjs-dist\\cmaps\\" must include trailing slash.',
    ]);
  });

  it("writes no value that is not an error, and stops at a chain that does not end", () => {
    expect(causeChain(new Error("outer", { cause: "the text of a file" }))).toEqual([
      "Error: outer",
      "string",
    ]);
    const loop = new Error("loop");
    loop.cause = loop;
    expect(causeChain(loop)).toHaveLength(8);
    expect(causeChain(new Error("x".repeat(2000)))[0]).toHaveLength("Error: ".length + 500);
  });
});

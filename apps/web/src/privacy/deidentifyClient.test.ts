import type { DeidentifyFileRef } from "@t3tools/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

vi.mock("~/environments/primary/desktopAuth", () => ({
  readDesktopPrimaryBearerToken: async () => null,
}));
vi.mock("~/environments/primary/target", () => ({
  resolvePrimaryEnvironmentHttpUrl: () => "http://127.0.0.1:3773/",
}));
vi.mock("./privacyClient", () => ({ changeMaskedWords: async () => ({ ok: true }) }));

const { liveDeidentifyClient } = await import("./deidentifyClient");

const PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46]);
const contract: DeidentifyFileRef = {
  kind: "workspace",
  projectId: "project",
  path: "cases/عقد الإيجار.pdf",
};

interface Saved {
  readonly name: string;
  readonly address: string;
}

let saved: Array<Saved>;
let revoked: Array<string>;

const answer = (response: Response) => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => response),
  );
};

beforeEach(() => {
  vi.useFakeTimers();
  saved = [];
  revoked = [];
  let made = 0;
  vi.stubGlobal("window", globalThis);
  vi.stubGlobal("document", {
    createElement: () => {
      const link = {
        href: "",
        download: "",
        click: () => saved.push({ name: link.download, address: link.href }),
        remove: () => undefined,
      };
      return link;
    },
    body: { append: () => undefined },
  });
  vi.spyOn(URL, "createObjectURL").mockImplementation(() => `blob:copy-${++made}`);
  vi.spyOn(URL, "revokeObjectURL").mockImplementation((address) => {
    revoked.push(address);
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("liveDeidentifyClient.download", () => {
  it("saves a PDF under the plain name the server gives it", async () => {
    answer(
      new Response(PDF, {
        headers: {
          "content-type": "application/pdf",
          "content-disposition": 'attachment; filename="contract.deidentified.pdf"',
        },
      }),
    );
    await expect(liveDeidentifyClient.download(contract)).resolves.toBe(true);
    expect(saved).toEqual([{ name: "contract.deidentified.pdf", address: "blob:copy-1" }]);
  });

  it("prefers an Arabic name in filename* over its ASCII stand-in", async () => {
    const arabic = "عقد الإيجار.deidentified.pdf";
    answer(
      new Response(PDF, {
        headers: {
          "content-type": "application/pdf",
          "content-disposition": `attachment; filename="____ _______.deidentified.pdf"; filename*=UTF-8''${encodeURIComponent(arabic)}`,
        },
      }),
    );
    await expect(liveDeidentifyClient.download(contract)).resolves.toBe(true);
    expect(saved.map((entry) => entry.name)).toEqual([arabic]);
  });

  it("names the copy after the requested file when a proxy drops the header", async () => {
    answer(new Response(PDF, { headers: { "content-type": "application/pdf" } }));
    await expect(liveDeidentifyClient.download(contract)).resolves.toBe(true);
    expect(saved.map((entry) => entry.name)).toEqual(["عقد الإيجار.deidentified.pdf"]);

    answer(new Response(PDF, { headers: { "content-type": "application/octet-stream" } }));
    await expect(
      liveDeidentifyClient.download({ kind: "attachment", attachmentId: "a1" }),
    ).resolves.toBe(true);
    expect(saved.at(-1)?.name).toBe("deidentified");
  });

  it("saves nothing for a refusal or a failed request", async () => {
    answer(
      new Response(JSON.stringify({ ok: false, reason: "unavailable" }), {
        headers: { "content-type": "application/json; charset=utf-8" },
      }),
    );
    await expect(liveDeidentifyClient.download(contract)).resolves.toBe(false);

    answer(
      new Response(PDF, {
        status: 500,
        headers: {
          "content-type": "application/pdf",
          "content-disposition": 'attachment; filename="contract.pdf"',
        },
      }),
    );
    await expect(liveDeidentifyClient.download(contract)).resolves.toBe(false);

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }),
    );
    await expect(liveDeidentifyClient.download(contract)).resolves.toBe(false);
    expect(saved).toEqual([]);
  });

  it("keeps the copy's address alive past the click, and lets it go later", async () => {
    answer(
      new Response(PDF, {
        headers: {
          "content-type": "application/pdf",
          "content-disposition": 'attachment; filename="contract.pdf"',
        },
      }),
    );
    await expect(liveDeidentifyClient.download(contract)).resolves.toBe(true);
    expect(revoked).toEqual([]);
    await vi.runAllTimersAsync();
    expect(revoked).toEqual(["blob:copy-1"]);
  });
});

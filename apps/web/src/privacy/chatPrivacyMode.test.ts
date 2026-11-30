import { EnvironmentId, type PrivacyStatus } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import { newChatPrivacyMode } from "./chatPrivacyMode";

const client = vi.hoisted(() => ({
  readPrivacyStatus: vi.fn(),
  readSealedListing: vi.fn(),
  setPrivacyPreference: vi.fn(),
  usePrivacyStatus: vi.fn(),
  useSealedDocuments: vi.fn(),
}));
vi.mock("./privacyClient", () => client);

const here = EnvironmentId.make("environment-here");
const status = (fields: Partial<PrivacyStatus>): PrivacyStatus => ({
  mode: "cloud",
  active: true,
  accountLabel: null,
  endpoint: null,
  vaultSize: 0,
  problem: null,
  profileAnswered: true,
  ...fields,
});
const listing = (documents: number) => ({
  documents: Array.from({ length: documents }, (_, index) => ({ handle: `DOC_${index + 1}` })),
  outputs: [],
  folders: [],
  clear: { mostOnOneDocument: 0, perDocument: 40 },
});

describe("the mode a new chat starts in", () => {
  it("is the one used last, except Unmasked in a folder with sealed files", () => {
    client.readPrivacyStatus.mockReturnValue(
      status({ lastChatMode: "unmasked", sealedDocuments: 1 }),
    );
    client.readSealedListing.mockImplementation((project: string) =>
      listing(project === "sealed" ? 1 : 0),
    );
    expect(newChatPrivacyMode(here, here, "plain")).toBe("unmasked");
    expect(newChatPrivacyMode(here, here, "sealed")).toBeUndefined();

    // Redacted is allowed everywhere, sealed files or not.
    client.readPrivacyStatus.mockReturnValue(
      status({ lastChatMode: "redacted", sealedDocuments: 1 }),
    );
    expect(newChatPrivacyMode(here, here, "sealed")).toBe("redacted");

    // Once the last file is unsealed, the folder starts Unmasked again.
    client.readPrivacyStatus.mockReturnValue(
      status({ lastChatMode: "unmasked", sealedDocuments: 0 }),
    );
    expect(newChatPrivacyMode(here, here, "sealed")).toBe("unmasked");
  });
});

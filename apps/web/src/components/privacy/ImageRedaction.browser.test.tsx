import type { PrivacyRedaction, PrivacyStatus } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import type { Locator } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { ReadingToolSection, RedactionsSection } from "./ImageRedaction";
import { describeRedaction } from "./ImageRedaction.logic";

const client = vi.hoisted(() => ({
  clearPrivacyRedactions: vi.fn(),
  fetchRedactionFile: vi.fn(),
  refreshPrivacyRedactions: vi.fn(),
  setPrivacyPreference: vi.fn(),
  usePrivacyRedactions: vi.fn(),
}));
vi.mock("~/privacy/privacyClient", () => client);

const status = (overrides: Partial<PrivacyStatus> = {}): PrivacyStatus => ({
  mode: "cloud",
  active: true,
  accountLabel: "person@example.com",
  endpoint: null,
  vaultSize: 4,
  problem: null,
  profileAnswered: true,
  readingTool: true,
  ...overrides,
});

const record = (overrides: Partial<PrivacyRedaction> = {}): PrivacyRedaction => ({
  id: "a".repeat(24),
  at: "2026-11-19T08:00:00.000Z",
  kind: "image",
  outcome: "redacted",
  hasImage: true,
  hasText: true,
  width: 1000,
  height: 1300,
  valueBoxes: 13,
  unreadableBoxes: 2,
  ...overrides,
});

const press = async (locator: Locator) => {
  await expect.element(locator).toBeInTheDocument();
  (locator.element() as HTMLElement).click();
};

const setup = () => {
  for (const mock of Object.values(client)) mock.mockReset();
  client.setPrivacyPreference.mockResolvedValue(undefined);
  client.clearPrivacyRedactions.mockResolvedValue(undefined);
  client.usePrivacyRedactions.mockReturnValue([]);
};

describe("the reading tool", () => {
  it("says what a record of a sent file holds", () => {
    expect(describeRedaction(record())).toBe("Image sent redacted, 15 boxes");
    expect(describeRedaction(record({ valueBoxes: 1, unreadableBoxes: 0 }))).toBe(
      "Image sent redacted, 1 box",
    );
    expect(describeRedaction(record({ kind: "file", outcome: "text" }))).toBe(
      "Document sent as masked text",
    );
    expect(describeRedaction(record({ outcome: "withheld" }))).toBe("Image withheld");
  });

  it("turns the reading tool off when its switch is pressed", async () => {
    setup();
    await using screen = await render(<ReadingToolSection status={status()} />, {
      router: false,
    });
    await expect
      .element(screen.getByRole("switch", { name: "Reading tool for agents" }))
      .toBeChecked();
    await press(screen.getByRole("switch", { name: "Reading tool for agents" }));
    await vi.waitFor(() =>
      expect(client.setPrivacyPreference).toHaveBeenCalledWith({
        kind: "readingTool",
        offered: false,
      }),
    );
  });

  it("leaves unread graphics clear until asked, and covers them once the switch is pressed", async () => {
    setup();
    await using screen = await render(<ReadingToolSection status={status()} />, {
      router: false,
    });
    const cover = screen.getByRole("switch", { name: "Cover unreadable graphics and images" });
    await expect.element(cover).not.toBeChecked();
    await press(cover);
    await vi.waitFor(() =>
      expect(client.setPrivacyPreference).toHaveBeenCalledWith({
        kind: "coverUnreadMarks",
        on: true,
      }),
    );
  });

  it("locks the switch while de-identification is off", async () => {
    setup();
    await using screen = await render(
      <ReadingToolSection status={status({ mode: "off", active: false })} />,
      { router: false },
    );
    await expect
      .element(screen.getByRole("switch", { name: "Reading tool for agents" }))
      .toBeDisabled();
    await expect
      .element(screen.getByRole("switch", { name: "Cover unreadable graphics and images" }))
      .toBeDisabled();
  });
});

describe("what was sent in place of files", () => {
  it("offers both files of a redacted image and only the text of a document", async () => {
    setup();
    client.usePrivacyRedactions.mockReturnValue([
      record(),
      record({ id: "b".repeat(24), kind: "file", outcome: "text", hasImage: false }),
    ]);
    client.fetchRedactionFile.mockResolvedValue({
      fileName: "redacted-aaaaaaaa.png",
      blob: new Blob(["x"]),
    });
    await using screen = await render(<RedactionsSection />, { router: false });
    await expect.element(screen.getByText(/Image sent redacted, 15 boxes/)).toBeVisible();
    await expect.element(screen.getByText(/Document sent as masked text/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Redacted image" }).elements()).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Masked text" }).elements()).toHaveLength(2);

    await press(screen.getByRole("button", { name: "Redacted image" }));
    await vi.waitFor(() =>
      expect(client.fetchRedactionFile).toHaveBeenCalledWith("a".repeat(24), "image"),
    );
  });

  it("says so when a file is no longer kept, and reads the list again", async () => {
    setup();
    client.usePrivacyRedactions.mockReturnValue([record()]);
    client.fetchRedactionFile.mockResolvedValue(null);
    await using screen = await render(<RedactionsSection />, { router: false });
    await press(screen.getByRole("button", { name: "Masked text" }));
    await expect.element(screen.getByText("That file is no longer kept.")).toBeVisible();
    expect(client.refreshPrivacyRedactions).toHaveBeenCalled();
  });

  it("deletes everything when asked, and shows nothing yet for an empty list", async () => {
    setup();
    client.usePrivacyRedactions.mockReturnValue([record()]);
    await using screen = await render(<RedactionsSection />, { router: false });
    await press(screen.getByRole("button", { name: "Delete all" }));
    await vi.waitFor(() => expect(client.clearPrivacyRedactions).toHaveBeenCalled());

    client.usePrivacyRedactions.mockReturnValue([]);
    await using empty = await render(<RedactionsSection />, { router: false });
    await expect.element(empty.getByText("Nothing yet.")).toBeVisible();
  });
});

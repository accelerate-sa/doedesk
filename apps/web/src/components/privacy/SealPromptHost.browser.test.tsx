import {
  type PrivacySealedResult,
  type PrivacyStatus,
  ProviderDriverKind,
} from "@t3tools/contracts";
import { type Locator, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { toastManager } from "~/components/ui/toast";
import { fileNameInText, pathInText } from "~/lib/fileNameText";
import {
  requestSeal,
  requestSealFiles,
  requestSealFolder,
  requestUnseal,
  useSealPrompt,
} from "~/privacy/sealPrompt";
import { clearOpenChatMode, setOpenChatMode } from "~/privacy/openChatMode";
import { SealPromptHost } from "./SealPromptHost";

const client = vi.hoisted(() => ({
  accountAction: vi.fn(),
  changeSealedDocuments: vi.fn(),
  configurePrivacyWorker: vi.fn(),
  privacyStatusNow: vi.fn(),
  reloadPrivacyStatus: vi.fn(),
  setPrivacyPreference: vi.fn(),
  usePrivacyStatus: vi.fn(),
}));
vi.mock("~/privacy/privacyClient", () => client);

const OWN_SERVER = {
  kind: "custom",
  address: "http://localhost:11434/v1",
  model: "qwen3",
  driver: "chatCompletions",
  reasoningEffort: null,
  available: true,
  servedFrom: null,
} as const;

/** DoeDesk Cloud's worker, for an account in the Saudi Arabia region. */
const HOSTED = {
  kind: "cloud",
  address: "https://api.doedesk.com/v1/worker",
  model: "qwen/qwen3.8-27b",
  driver: "chatCompletions",
  reasoningEffort: null,
  available: true,
  servedFrom: null,
  region: "sa",
} as const;

const status = (overrides: Partial<PrivacyStatus> = {}): PrivacyStatus => ({
  mode: "cloud",
  active: true,
  accountLabel: "a@example.com",
  endpoint: null,
  vaultSize: 0,
  problem: null,
  profileAnswered: true,
  ...overrides,
});

// The dialog's backdrop takes pointer events in the test page, so the box is ticked directly.
const tick = async (locator: Locator) => {
  await expect.element(locator).toBeInTheDocument();
  (locator.element() as HTMLElement).click();
};

// The dialog's own backdrop takes pointer events in the test page, so the button is pressed directly.
const press = async (locator: Locator) => {
  await expect.element(locator).toBeVisible();
  // A confirmation waits for what the server found before it can be pressed.
  await expect.element(locator).toBeEnabled();
  (locator.element() as HTMLElement).click();
};

const answer = (overrides: Partial<PrivacySealedResult> = {}): PrivacySealedResult => ({
  ok: true,
  message: null,
  listing: {
    documents: [],
    outputs: [],
    clear: { mostOnOneDocument: 0, perDocument: 100 },
  },
  handle: null,
  output: null,
  ...overrides,
});

const OWN_SERVER_READER = "1|own|localhost:11434";
/** The person already confirmed sealing with their own server. */
const CONFIRMED = { readers: [OWN_SERVER_READER], neutralLabel: false };

const openDetails = (screen: {
  getByRole: (role: "button", options: { name: string }) => Locator;
}) => press(screen.getByRole("button", { name: "Details" }));

const setup = (current: PrivacyStatus) => {
  for (const mock of Object.values(client)) mock.mockReset();
  useSealPrompt.setState({ prompt: null, open: false, working: [] });
  let shown = current;
  client.usePrivacyStatus.mockImplementation(() => ({ kind: "ready", status: shown }));
  client.privacyStatusNow.mockImplementation(() => shown);
  // As the server does: the reader is remembered, and the file-name choice becomes the default.
  client.setPrivacyPreference.mockImplementation(
    async (preference: { reader: string; neutralLabel: boolean }) => {
      shown = {
        ...shown,
        sealConfirmed: {
          readers: [...(shown.sealConfirmed?.readers ?? []), preference.reader],
          neutralLabel: preference.neutralLabel,
        },
      };
    },
  );
  client.changeSealedDocuments.mockResolvedValue(answer());
  client.reloadPrivacyStatus.mockResolvedValue(undefined);
  return {
    setStatus: (next: PrivacyStatus) => {
      shown = next;
    },
  };
};

describe("sealing a file", () => {
  it("says once, in a few lines, what sealing does and where the file is read, then remembers the reader", async () => {
    setup(status({ worker: OWN_SERVER }));
    client.changeSealedDocuments.mockImplementation(async (request: { action: string }) =>
      request.action === "inspect"
        ? answer({ inGit: true, seenByChats: true })
        : answer({ handle: "DOC_4" }),
    );
    const onSealed = vi.fn();
    await using screen = await render(<SealPromptHost />);
    requestSeal({
      projectId: "p",
      name: "lease.txt",
      path: "/case/lease.txt",
      ai: { driver: ProviderDriverKind.make("claudeAgent"), model: "Claude Fable 5.2" },
      onSealed,
    });

    await expect.element(screen.getByText(`Seal ${fileNameInText("lease.txt")}?`)).toBeVisible();
    for (const line of [
      "Sealing keeps Claude Fable 5.2 from opening this file.",
      "When it needs something from it, Claude Fable 5.2 asks a separate model that reads the file instead.",
      "The file itself never reaches Anthropic, only its name and short answers such as a yes or no.",
      "Sealed files are read by your own server at localhost:11434.",
    ]) {
      await expect.element(screen.getByText(line)).toBeVisible();
    }
    await expect.element(screen.getByText(/Git still holds earlier versions/)).toBeVisible();
    await expect.element(screen.getByText(/was already sent to your AI company/)).toBeVisible();

    await press(screen.getByRole("button", { name: "Seal", exact: true }));
    await vi.waitFor(() => expect(onSealed).toHaveBeenCalledWith("DOC_4"));
    expect(client.setPrivacyPreference).toHaveBeenCalledWith({
      kind: "sealConfirmed",
      reader: OWN_SERVER_READER,
      neutralLabel: false,
    });
    expect(client.changeSealedDocuments).toHaveBeenCalledWith({
      action: "addPath",
      projectId: "p",
      path: "/case/lease.txt",
      move: true,
    });
  });

  it("seals at once after that, with the file-name choice made before, and Undo puts the file back", async () => {
    setup(status({ worker: OWN_SERVER, sealConfirmed: { ...CONFIRMED, neutralLabel: true } }));
    let inspected = (_result: PrivacySealedResult) => {};
    client.changeSealedDocuments.mockImplementation(async (request: { action: string }) =>
      request.action === "inspect"
        ? new Promise<PrivacySealedResult>((resolve) => {
            inspected = resolve;
          })
        : request.action === "remove"
          ? answer({ unsealed: { name: "lease.txt", path: "/case/lease.txt", renamed: false } })
          : answer({ handle: "DOC_4" }),
    );
    const onUndone = vi.fn();
    await using screen = await render(<SealPromptHost />);
    using toasts = vi.spyOn(toastManager, "add");
    const request = { projectId: "p", name: "lease.txt", path: "/case/lease.txt", onUndone };
    requestSeal(request);

    // The control that asked waits for what the server knows of the file; no dialog opens.
    await vi.waitFor(() => expect(useSealPrompt.getState().working).toEqual([request]));
    inspected(answer());
    await vi.waitFor(() =>
      expect(client.changeSealedDocuments).toHaveBeenCalledWith({
        action: "addPath",
        projectId: "p",
        path: "/case/lease.txt",
        move: true,
        neutralLabel: true,
      }),
    );
    await vi.waitFor(() => expect(useSealPrompt.getState().working).toEqual([]));
    expect(useSealPrompt.getState().open).toBe(false);
    expect(screen.getByRole("alertdialog").query()).toBeNull();
    expect(client.setPrivacyPreference).not.toHaveBeenCalled();

    const sealed = toasts.mock.lastCall?.[0];
    expect(sealed).toMatchObject({
      type: "success",
      title: `${fileNameInText("lease.txt")} is sealed`,
      actionProps: { children: "Undo" },
    });
    const undo = sealed?.actionProps as { onClick: () => void } | undefined;
    undo?.onClick();
    await vi.waitFor(() => expect(onUndone).toHaveBeenCalledWith("DOC_4"));
    expect(client.changeSealedDocuments).toHaveBeenLastCalledWith({
      action: "remove",
      projectId: "p",
      handle: "DOC_4",
    });
    expect(toasts).toHaveBeenLastCalledWith(
      expect.objectContaining({ title: `${fileNameInText("lease.txt")} is back in the folder` }),
    );
  });

  it("asks again when somebody else reads sealed files now", async () => {
    const privacy = setup(status({ worker: OWN_SERVER, sealConfirmed: CONFIRMED }));
    // Changed from another window since this one last read the status.
    client.reloadPrivacyStatus.mockImplementation(async () => {
      privacy.setStatus(status({ accountRegion: "sa", worker: HOSTED, sealConfirmed: CONFIRMED }));
    });
    await using screen = await render(<SealPromptHost />);
    requestSeal({ projectId: "p", name: "lease.txt", path: "/case/lease.txt" });

    await expect
      .element(screen.getByText("Sealing keeps your AI from opening this file."))
      .toBeVisible();
    await expect
      .element(
        screen.getByText(
          "Sealed files are read through DoeDesk Cloud in Saudi Arabia by deep.sa, in Saudi Arabia according to deep.sa.",
        ),
      )
      .toBeVisible();
    expect(client.changeSealedDocuments).not.toHaveBeenCalledWith(
      expect.objectContaining({ action: "addPath" }),
    );
    await press(screen.getByRole("button", { name: "Seal", exact: true }));
    await vi.waitFor(() =>
      expect(client.setPrivacyPreference).toHaveBeenCalledWith({
        kind: "sealConfirmed",
        reader: "1|hosted|sa||",
        neutralLabel: false,
      }),
    );
  });

  it("comes back with the one sentence that matters when sealing would leave something readable", async () => {
    setup(status({ worker: OWN_SERVER, sealConfirmed: CONFIRMED }));
    client.changeSealedDocuments.mockImplementation(async (request: { action: string }) =>
      request.action === "inspect" ? answer({ inGit: true }) : answer({ handle: "DOC_4" }),
    );
    await using screen = await render(<SealPromptHost />);
    using toasts = vi.spyOn(toastManager, "add");
    requestSeal({ projectId: "p", name: "lease.txt", path: "/case/lease.txt" });

    await expect.element(screen.getByText(/Git still holds earlier versions/)).toBeVisible();
    await expect
      .element(screen.getByText("Sealed files are read by your own server at localhost:11434."))
      .toBeVisible();
    // What sealing does was said the first time.
    expect(screen.getByText(/Sealing keeps/).query()).toBeNull();
    expect(client.changeSealedDocuments).not.toHaveBeenCalledWith(
      expect.objectContaining({ action: "addPath" }),
    );
    await press(screen.getByRole("button", { name: "Seal", exact: true }));
    await vi.waitFor(() =>
      expect(client.changeSealedDocuments).toHaveBeenCalledWith({
        action: "addPath",
        projectId: "p",
        path: "/case/lease.txt",
        move: true,
      }),
    );
    await expect.element(screen.getByText(/Git still holds/)).not.toBeInTheDocument();

    // An attached file that lies in the folder is sealed there: nothing stays readable, so no dialog.
    const inFolder = { original: "contracts/lease.txt", readable: [], complete: true };
    client.changeSealedDocuments.mockImplementation(async (request: { action: string }) =>
      request.action === "inspectCopy"
        ? answer({ copy: inFolder })
        : answer({ handle: "DOC_5", copy: inFolder }),
    );
    requestSeal({ projectId: "p", name: "lease.txt", file: new File(["Rent"], "lease.txt") });
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("Rent"));
    await vi.waitFor(() =>
      expect(client.changeSealedDocuments).toHaveBeenCalledWith(
        expect.objectContaining({ action: "add", name: "lease.txt" }),
      ),
    );
    await vi.waitFor(() =>
      expect(toasts).toHaveBeenLastCalledWith(
        expect.objectContaining({
          type: "success",
          description: expect.stringContaining("It moved out of the folder"),
        }),
      ),
    );
    expect(client.changeSealedDocuments).toHaveBeenCalledWith({
      action: "inspectCopy",
      projectId: "p",
      name: "lease.txt",
      // SHA-256 of "Rent": the file itself is not sent to be looked for.
      sha256: [...new Uint8Array(digest)]
        .map((byte) => byte.toString(16).padStart(2, "0"))
        .join(""),
      size: 4,
    });
    expect(useSealPrompt.getState().open).toBe(false);

    // A scan made smaller to send has other bytes than its file. The folder is searched for the
    // file it was made from, and the copy that is sent to be sealed says which file that is.
    client.changeSealedDocuments.mockClear();
    requestSeal({
      projectId: "p",
      name: "id-card.png",
      file: new File(["smaller"], "id-card.png"),
      source: new File(["as scanned"], "id-card.png"),
    });
    const scanned = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("as scanned"));
    const madeFrom = {
      sha256: [...new Uint8Array(scanned)]
        .map((byte) => byte.toString(16).padStart(2, "0"))
        .join(""),
      size: 10,
    };
    await vi.waitFor(() =>
      expect(client.changeSealedDocuments).toHaveBeenCalledWith({
        action: "add",
        projectId: "p",
        name: "id-card.png",
        data: btoa("smaller"),
        madeFrom: { name: "id-card.png", ...madeFrom },
      }),
    );
    expect(client.changeSealedDocuments).toHaveBeenCalledWith({
      action: "inspectCopy",
      projectId: "p",
      name: "id-card.png",
      ...madeFrom,
    });

    // Two files in the folder could be the one: the copy alone is sealed, and both are named.
    const twice = { original: null, readable: ["a/report.txt", "b/report.txt"], complete: true };
    client.changeSealedDocuments.mockImplementation(async (request: { action: string }) =>
      request.action === "inspectCopy"
        ? answer({ copy: twice })
        : answer({ handle: "DOC_6", copy: twice }),
    );
    requestSeal({ projectId: "p", name: "report.txt", file: new File(["Q1"], "report.txt") });
    await expect
      .element(screen.getByText(/Only the copy attached to your message is sealed\./))
      .toBeVisible();
    await expect
      .element(
        screen.getByText(
          `2 files in the folder stay readable by your AI: ${pathInText("a/report.txt")}, ${pathInText("b/report.txt")}.`,
          { exact: false },
        ),
      )
      .toBeVisible();
    await expect.element(screen.getByText(/choose Seal… on the file/).first()).toBeVisible();
    await press(screen.getByRole("button", { name: "Seal", exact: true }));
    await vi.waitFor(() =>
      expect(toasts).toHaveBeenLastCalledWith(
        expect.objectContaining({
          type: "warning",
          title: `Only the attached copy of ${fileNameInText("report.txt")} is sealed`,
        }),
      ),
    );
  });

  it("goes to the question when the server was connected from another window", async () => {
    const privacy = setup(status({ mode: "selfHosted" }));
    client.reloadPrivacyStatus.mockImplementation(async () => {
      privacy.setStatus(status({ worker: OWN_SERVER }));
    });
    await using screen = await render(<SealPromptHost />);
    requestSeal({ projectId: "p", name: "lease.txt", path: "/case/lease.txt" });

    await expect.element(screen.getByText(`Seal ${fileNameInText("lease.txt")}?`)).toBeVisible();
  });

  it("names the region's worker for a signed-in account, and keeps the reading service and the region under Details", async () => {
    setup(
      status({
        accountRegion: "sa",
        worker: {
          kind: "cloud",
          address: "https://api.doedesk.com/v1/worker",
          model: "qwen/qwen3.8-27b",
          driver: "chatCompletions",
          reasoningEffort: null,
          available: true,
          servedFrom: null,
          region: "sa",
        },
      }),
    );
    await using screen = await render(<SealPromptHost />);
    requestSeal({ projectId: "p", name: "scan.pdf", file: new File(["x"], "scan.pdf") });

    await expect.element(screen.getByText(`Seal ${fileNameInText("scan.pdf")}?`)).toBeVisible();
    await expect
      .element(
        screen.getByText(
          "Sealed files are read through DoeDesk Cloud in Saudi Arabia by deep.sa, in Saudi Arabia according to deep.sa.",
        ),
      )
      .toBeVisible();
    expect(screen.getByText(/Account region/).query()).toBeNull();
    await openDetails(screen);
    await expect
      .element(screen.getByText(/DoeDesk Cloud reads its text first in Saudi Arabia/))
      .toBeVisible();
    await expect.element(screen.getByText("Account region: Saudi Arabia")).toBeVisible();
    await press(screen.getByRole("button", { name: "Change", exact: true }));
    await expect.element(screen.getByLabelText("Account region")).toBeVisible();
    expect(client.configurePrivacyWorker).not.toHaveBeenCalled();
  });

  it("asks for the person's own server when nobody is connected to read, then goes on to the question", async () => {
    // No account is signed in, so DoeDesk Cloud's worker is not theirs to choose.
    const privacy = setup(status({ mode: "selfHosted" }));
    client.configurePrivacyWorker
      .mockResolvedValueOnce({ ok: false, message: "The worker answered 401.", status: status() })
      .mockImplementation(async () => {
        privacy.setStatus(status({ mode: "selfHosted", worker: OWN_SERVER }));
        return {
          ok: true,
          message: null,
          status: status({ mode: "selfHosted", worker: OWN_SERVER }),
        };
      });
    await using screen = await render(<SealPromptHost />);
    requestSeal({ projectId: "p", name: "id.png", file: new File(["x"], "id.png") });

    await expect.element(screen.getByText("Connect your own server to seal files")).toBeVisible();
    expect(screen.getByRole("button", { name: "Use DoeDesk Cloud's worker" }).query()).toBeNull();
    await expect.element(screen.getByText(/the file then goes to that service/)).toBeVisible();
    await expect
      .element(
        screen.getByText(
          "No model hardware of your own yet? Organizations can ask for a managed in-region worker at hello@doedesk.com.",
        ),
      )
      .toBeVisible();
    expect(screen.getByText(/is not included in this account/).query()).toBeNull();

    await press(screen.getByRole("button", { name: "Connect" }));
    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent("Enter the server's address.");
    expect(client.configurePrivacyWorker).not.toHaveBeenCalled();

    await userEvent.fill(screen.getByLabelText("Server address"), "http://localhost:11434/v1");
    await userEvent.fill(screen.getByLabelText("Model"), "qwen3");
    await press(screen.getByRole("button", { name: "Connect" }));
    await expect.element(screen.getByRole("alert")).toHaveTextContent("The worker answered 401.");
    expect(client.configurePrivacyWorker).toHaveBeenCalledWith({
      kind: "custom",
      baseUrl: "http://localhost:11434/v1",
      model: "qwen3",
      driver: "chatCompletions",
    });

    await press(screen.getByRole("button", { name: "Connect" }));
    await expect.element(screen.getByText(`Seal ${fileNameInText("id.png")}?`)).toBeVisible();
    await expect
      .element(screen.getByText("Sealed files are read by your own server at localhost:11434."))
      .toBeVisible();
    // The server did not say what the folder holds of this file, so nothing is promised of it.
    await expect
      .element(screen.getByText(/Only the copy attached to your message is sealed/))
      .toBeVisible();
  });

  it("offers DoeDesk Cloud's worker beside their own server only to a signed-in account that has it", async () => {
    // Signed in, with files sealed while DoeDesk Cloud's worker read them, and no longer with it.
    const lapsed = {
      ...OWN_SERVER,
      kind: "off",
      address: null,
      model: null,
      available: false,
      notIncluded: true,
    } as const;
    const privacy = setup(status({ accountRegion: "sa", worker: lapsed }));
    const included = { accountRegion: "sa", hostedWorkerEntitled: true } as const;
    client.configurePrivacyWorker.mockImplementation(async () => {
      privacy.setStatus(status({ ...included, worker: HOSTED }));
      return { ok: true, message: null, status: status({ ...included, worker: HOSTED }) };
    });
    await using screen = await render(<SealPromptHost />);
    requestSeal({ projectId: "p", name: "lease.txt", path: "/case/lease.txt" });

    await expect.element(screen.getByText("Connect your own server to seal files")).toBeVisible();
    await expect
      .element(
        screen.getByText(
          "DoeDesk Cloud's worker is not included in this account. Your sealed files stay sealed and encrypted on this computer, and nothing is sent anywhere else. Connect your own server to ask about them again.",
        ),
      )
      .toBeVisible();
    await expect
      .element(screen.getByText(/Organizations can ask for a managed in-region worker/))
      .toBeVisible();
    expect(screen.getByRole("button", { name: "Use DoeDesk Cloud's worker" }).query()).toBeNull();
    expect(screen.getByText(/Account region/).query()).toBeNull();

    // The organization takes the worker, and the person asks to seal again.
    privacy.setStatus(status(included));
    requestSeal({ projectId: "p", name: "lease.txt", path: "/case/lease.txt" });
    await expect.element(screen.getByText("Choose who reads sealed files")).toBeVisible();
    expect(
      screen.getByText(/Organizations can ask for a managed in-region worker/).query(),
    ).toBeNull();
    // Their own server is still there to connect.
    await expect.element(screen.getByLabelText("Server address")).toBeVisible();
    await press(screen.getByRole("button", { name: "Use DoeDesk Cloud's worker" }));
    expect(client.configurePrivacyWorker).toHaveBeenCalledWith({ kind: "cloud" });
    // Nothing is sealed by choosing: the question that says where the text goes comes next.
    await expect.element(screen.getByText(`Seal ${fileNameInText("lease.txt")}?`)).toBeVisible();
    await expect
      .element(screen.getByText(/Sealed files are read through DoeDesk Cloud in Saudi Arabia/))
      .toBeVisible();
    expect(client.changeSealedDocuments).not.toHaveBeenCalledWith(
      expect.objectContaining({ action: "addPath" }),
    );
  });

  it("says of a file it cannot read only that, names no reader, and needs no dialog once sealing is known", async () => {
    const privacy = setup(status({ worker: OWN_SERVER }));
    const unread = { kind: "unsupported" as const, message: "This kind of file cannot be read." };
    client.changeSealedDocuments.mockImplementation(async (request: { action: string }) =>
      request.action === "inspect"
        ? answer({ inspected: { files: 0, unsupported: 1, readFirst: 0, inGit: 0 } })
        : answer({
            handle: "DOC_7",
            listing: {
              documents: [
                {
                  handle: "DOC_7",
                  name: "signing.mp4",
                  mediaType: "application/octet-stream",
                  characters: 0,
                  lines: 0,
                  addedAt: "2026-11-24T09:00:00.000Z",
                  origin: "/case/signing.mp4",
                  unread,
                },
              ],
              outputs: [],
              clear: { mostOnOneDocument: 0, perDocument: 100 },
            },
          }),
    );
    await using screen = await render(<SealPromptHost />);
    requestSeal({ projectId: "p", name: "signing.mp4", path: "/case/signing.mp4" });

    await expect
      .element(
        screen.getByText(
          /DoeDesk cannot read this kind of file, so your AI will not be able to ask/,
        ),
      )
      .toBeVisible();
    // Nobody will read it, so no reader is named: not their server, and not DoeDesk Cloud.
    expect(screen.getByText(/Sealed files are read|Sealing keeps/).query()).toBeNull();
    await press(screen.getByRole("button", { name: "Seal", exact: true }));
    await vi.waitFor(() =>
      expect(client.changeSealedDocuments).toHaveBeenCalledWith({
        action: "addPath",
        projectId: "p",
        path: "/case/signing.mp4",
        move: true,
      }),
    );
    // No reader was named, so none is remembered as confirmed.
    expect(client.setPrivacyPreference).not.toHaveBeenCalled();
    await expect.element(screen.getByText(/DoeDesk cannot read/)).not.toBeInTheDocument();

    privacy.setStatus(status({ worker: OWN_SERVER, sealConfirmed: CONFIRMED }));
    using toasts = vi.spyOn(toastManager, "add");
    requestSeal({ projectId: "p", name: "signing.mp4", path: "/case/signing.mp4" });
    await vi.waitFor(() =>
      expect(toasts).toHaveBeenLastCalledWith(
        expect.objectContaining({
          type: "warning",
          title: `${fileNameInText("signing.mp4")} is sealed, but cannot be asked about yet`,
        }),
      ),
    );
    expect(useSealPrompt.getState().open).toBe(false);
  });

  it("names the person's own server, and keeps the file when sealing fails", async () => {
    setup(status({ mode: "selfHosted", worker: OWN_SERVER }));
    client.changeSealedDocuments.mockResolvedValue(
      answer({ ok: false, message: "No text was found in the file." }),
    );
    const onSealed = vi.fn();
    await using screen = await render(<SealPromptHost />);
    requestSeal({ projectId: "p", name: "scan.pdf", file: new File(["x"], "scan.pdf"), onSealed });

    await expect
      .element(screen.getByText("Sealed files are read by your own server at localhost:11434."))
      .toBeVisible();
    await press(screen.getByRole("button", { name: "Seal", exact: true }));
    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent("No text was found in the file.");
    expect(onSealed).not.toHaveBeenCalled();
  });
});

describe("sealing several files, or a folder", () => {
  const inspected = { files: 40, unsupported: 2, readFirst: 3, inGit: 0 };

  it("always asks for a folder, a standing rule, after counting its files", async () => {
    setup(status({ worker: OWN_SERVER, sealConfirmed: CONFIRMED }));
    let counted: (result: PrivacySealedResult) => void = () => undefined;
    client.changeSealedDocuments.mockImplementation((request: { action: string }) =>
      request.action === "inspectFolder"
        ? new Promise<PrivacySealedResult>((resolve) => (counted = resolve))
        : Promise.resolve(answer({ batch: { sealed: 40, failed: [] } })),
    );
    await using screen = await render(<SealPromptHost />);
    requestSealFolder({ projectId: "p", name: "contracts", path: "/case/contracts" });

    await expect
      .element(screen.getByText(`Seal the folder ${fileNameInText("contracts")}?`))
      .toBeVisible();
    // Nothing can be confirmed before the count is known.
    await expect.element(screen.getByRole("button", { name: "Seal", exact: true })).toBeDisabled();
    counted(answer({ inspected }));
    await expect
      .element(
        screen.getByText(
          "Sealing keeps your AI from opening the files in this folder, and any file that appears in it later.",
        ),
      )
      .toBeVisible();
    await expect
      .element(screen.getByText("Sealed files are read by your own server at localhost:11434."))
      .toBeVisible();
    // Nothing stays readable: what cannot be read is sealed too, and the person is told.
    await expect
      .element(screen.getByText(/2 files are of a kind DoeDesk cannot read. They are sealed too/))
      .toBeVisible();
    await openDetails(screen);
    await expect.element(screen.getByText(/3 of them are PDFs or images/)).toBeVisible();

    await press(screen.getByRole("button", { name: "Seal", exact: true }));
    await vi.waitFor(() =>
      expect(client.changeSealedDocuments).toHaveBeenCalledWith({
        action: "sealFolder",
        projectId: "p",
        path: "/case/contracts",
      }),
    );
  });

  it("shows under Details what the AI company will be told the files are called, and keeps the neutral-label choice for later seals", async () => {
    setup(status({ worker: OWN_SERVER }));
    client.changeSealedDocuments.mockImplementation(async (request: { action: string }) => {
      switch (request.action) {
        case "inspect":
          return answer({
            inspected: { files: 1, unsupported: 0, readFirst: 0, inGit: 0 },
            labels: [
              {
                name: "Adel_AlAmri_PulmonaryEmbolism.txt",
                label: "DOE_PERSON_K2M4P_PulmonaryEmbolism.txt",
              },
            ],
          });
        case "inspectCopy":
          // The detection service did not answer: the name cannot be checked now.
          return answer({ labels: [{ name: "KhalidAlOtaibi-diabetes.pdf", label: null }] });
        case "inspectFolder":
          return answer({
            inspected: { files: 7, unsupported: 0, readFirst: 0, inGit: 0 },
            labels: [{ name: "ward_notes.txt", label: "ward_notes.txt" }],
          });
        case "sealFolder":
          return answer({ batch: { sealed: 7, failed: [] } });
        default:
          return answer({ handle: "DOC_4" });
      }
    });
    await using screen = await render(<SealPromptHost />);
    const names = screen.getByRole("list", { name: "Names your AI company will receive" });
    const neutral = screen.getByRole("checkbox");

    // A file of the folder: the name as it will be sent, and what masking leaves in it.
    requestSeal({
      projectId: "p",
      name: "Adel_AlAmri_PulmonaryEmbolism.txt",
      path: "/case/Adel_AlAmri_PulmonaryEmbolism.txt",
    });
    await openDetails(screen);
    await expect.element(names.getByText("DOE_PERSON_K2M4P_PulmonaryEmbolism.txt")).toBeVisible();
    await expect
      .element(
        screen.getByText(
          /Everything else is sent as it is, such as a date, a diagnosis or the name of a deal/,
        ),
      )
      .toBeVisible();
    await tick(neutral);
    await expect.element(names.getByText("DOC_….txt")).toBeVisible();
    await press(screen.getByRole("button", { name: "Seal", exact: true }));
    await vi.waitFor(() =>
      expect(client.changeSealedDocuments).toHaveBeenCalledWith({
        action: "addPath",
        projectId: "p",
        path: "/case/Adel_AlAmri_PulmonaryEmbolism.txt",
        move: true,
        neutralLabel: true,
      }),
    );
    await expect.element(screen.getByText(/Seal Adel_AlAmri/)).not.toBeInTheDocument();

    // An attached file the folder could not be searched for: the dialog is back for that, and the
    // choice made for the last file is now the default.
    requestSeal({
      projectId: "p",
      name: "KhalidAlOtaibi-diabetes.pdf",
      file: new File(["%PDF"], "KhalidAlOtaibi-diabetes.pdf"),
    });
    await openDetails(screen);
    await expect.element(names.getByText("DOC_….pdf")).toBeVisible();
    await expect.element(neutral).toBeChecked();
    expect(client.changeSealedDocuments).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "inspectCopy",
        projectId: "p",
        name: "KhalidAlOtaibi-diabetes.pdf",
        size: 4,
      }),
    );
    await press(screen.getByRole("button", { name: "Cancel" }));
    await expect.element(screen.getByText(/Seal KhalidAlOtaibi/)).not.toBeInTheDocument();

    // A folder: the choice is for its files now and later, and changing it changes the default.
    requestSealFolder({ projectId: "p", name: "ward", path: "/case/ward" });
    await openDetails(screen);
    await expect.element(names.getByText("and 6 more")).toBeVisible();
    await tick(screen.getByRole("checkbox", { name: /every file in this folder, now and later/ }));
    await expect.element(names.getByText("ward_notes.txt")).toBeVisible();
    await press(screen.getByRole("button", { name: "Seal", exact: true }));
    await vi.waitFor(() =>
      expect(client.changeSealedDocuments).toHaveBeenCalledWith({
        action: "sealFolder",
        projectId: "p",
        path: "/case/ward",
      }),
    );
    expect(client.setPrivacyPreference).toHaveBeenLastCalledWith({
      kind: "sealConfirmed",
      reader: OWN_SERVER_READER,
      neutralLabel: false,
    });
  });

  it("names DoeDesk Cloud's worker for several files and for a folder, and asks for no server", async () => {
    setup(status({ accountRegion: "sa", worker: HOSTED }));
    client.changeSealedDocuments.mockImplementation(async (request: { action: string }) =>
      request.action === "inspectPaths" || request.action === "inspectFolder"
        ? answer({ inspected })
        : answer({ batch: { sealed: 40, failed: [] } }),
    );
    await using screen = await render(<SealPromptHost />);
    requestSealFolder({ projectId: "p", name: "contracts", path: "/case/contracts" });

    await expect
      .element(screen.getByText(`Seal the folder ${fileNameInText("contracts")}?`))
      .toBeVisible();
    await expect
      .element(screen.getByText(/Sealed files are read through DoeDesk Cloud in Saudi Arabia/))
      .toBeVisible();
    await openDetails(screen);
    await expect
      .element(
        screen.getByText(/3 of them are PDFs or images, so DoeDesk Cloud reads their text first/),
      )
      .toBeVisible();
    await expect.element(screen.getByText("Account region: Saudi Arabia")).toBeVisible();
    // Nowhere is the person asked for a server of their own.
    expect(screen.getByLabelText("Server address").query()).toBeNull();
    expect(client.configurePrivacyWorker).not.toHaveBeenCalled();

    requestSealFiles({ projectId: "p", paths: ["/case/a.txt", "/case/b.txt"] });
    await expect.element(screen.getByText("Seal 2 files?")).toBeVisible();
    await expect
      .element(screen.getByText("Sealing keeps your AI from opening these files."))
      .toBeVisible();
    await expect
      .element(screen.getByText(/Sealed files are read through DoeDesk Cloud in Saudi Arabia/))
      .toBeVisible();
    expect(screen.getByLabelText("Server address").query()).toBeNull();
  });

  it("still asks for several files, which have no Undo, and seals them in one request", async () => {
    setup(status({ worker: OWN_SERVER, sealConfirmed: CONFIRMED }));
    client.changeSealedDocuments.mockImplementation(async (request: { action: string }) =>
      request.action === "inspectPaths"
        ? answer({ inspected: { files: 2, unsupported: 0, readFirst: 0, inGit: 1 } })
        : answer({ batch: { sealed: 2, failed: [] } }),
    );
    await using screen = await render(<SealPromptHost />);
    const paths = ["/case/a.txt", "/case/b.txt"];
    requestSealFiles({ projectId: "p", paths });

    await expect.element(screen.getByText("Seal 2 files?")).toBeVisible();
    await expect
      .element(screen.getByText("Sealing keeps your AI from opening these files."))
      .toBeVisible();
    await expect.element(screen.getByText(/earlier versions of 1 of these files/)).toBeVisible();
    await press(screen.getByRole("button", { name: "Seal", exact: true }));
    await vi.waitFor(() =>
      expect(client.changeSealedDocuments).toHaveBeenCalledWith({
        action: "addPaths",
        projectId: "p",
        paths,
      }),
    );

    // One file takes the single-file rule: sealed at once with this reader.
    requestSealFiles({ projectId: "p", paths: ["/case/c.txt"] });
    await vi.waitFor(() =>
      expect(client.changeSealedDocuments).toHaveBeenCalledWith(
        expect.objectContaining({ action: "addPath", path: "/case/c.txt" }),
      ),
    );
  });
});

describe("sealing from an Unmasked chat", () => {
  const ai = { driver: ProviderDriverKind.make("claudeAgent"), model: "Haiku" };
  const SWITCH =
    "Sealing this file requires Masked mode so your AI cannot reach it. Seal it and switch this chat to Masked?";
  /** The chat on screen is Unmasked: a seal asked from it switches it first. */
  const unmaskedChat = (switched: boolean) => {
    const choose = vi.fn();
    const leaveUnmasked = vi.fn(async (_next: "masked" | "redacted") => switched);
    setOpenChatMode({
      control: { kind: "choose", mode: "unmasked", deidentifies: true, sealed: false },
      choose,
      leaveUnmasked,
    });
    return { leaveUnmasked, [Symbol.dispose]: () => clearOpenChatMode(choose) };
  };

  it("offers one step that switches the chat to Masked and then seals, even once sealing is known", async () => {
    setup(status({ worker: OWN_SERVER, sealConfirmed: CONFIRMED }));
    client.changeSealedDocuments.mockImplementation(async (request: { action: string }) =>
      request.action === "inspect" ? answer() : answer({ handle: "DOC_4" }),
    );
    using chat = unmaskedChat(true);
    await using screen = await render(<SealPromptHost />);
    requestSeal({ projectId: "p", name: "lease.txt", path: "/case/lease.txt", ai });

    await expect.element(screen.getByText(SWITCH)).toBeVisible();
    expect(client.changeSealedDocuments).not.toHaveBeenCalledWith(
      expect.objectContaining({ action: "addPath" }),
    );
    await press(screen.getByRole("button", { name: "Seal and switch to Masked" }));
    await vi.waitFor(() =>
      expect(client.changeSealedDocuments).toHaveBeenCalledWith(
        expect.objectContaining({ action: "addPath", path: "/case/lease.txt" }),
      ),
    );
    expect(chat.leaveUnmasked).toHaveBeenCalledWith("masked");
    expect(chat.leaveUnmasked.mock.invocationCallOrder[0]).toBeLessThan(
      client.changeSealedDocuments.mock.invocationCallOrder.at(-1) ?? 0,
    );
  });

  it("seals nothing when the person declines, or when the chat could not be switched", async () => {
    setup(status({ worker: OWN_SERVER, sealConfirmed: CONFIRMED }));
    using chat = unmaskedChat(false);
    await using screen = await render(<SealPromptHost />);
    requestSeal({ projectId: "p", name: "lease.txt", path: "/case/lease.txt", ai });
    await press(screen.getByRole("button", { name: "Cancel" }));
    await vi.waitFor(() => expect(useSealPrompt.getState().open).toBe(false));
    expect(chat.leaveUnmasked).not.toHaveBeenCalled();

    requestSeal({ projectId: "p", name: "lease.txt", path: "/case/lease.txt", ai });
    await press(screen.getByRole("button", { name: "Seal and switch to Masked" }));
    await expect
      .element(
        screen.getByText("This chat could not be switched to Masked, so nothing was sealed."),
      )
      .toBeVisible();
    expect(client.changeSealedDocuments).not.toHaveBeenCalledWith(
      expect.objectContaining({ action: "addPath" }),
    );
  });

  it("asks the same for several files and for a folder", async () => {
    setup(status({ worker: OWN_SERVER, sealConfirmed: CONFIRMED }));
    client.changeSealedDocuments.mockImplementation(async (request: { action: string }) =>
      request.action === "inspectPaths" || request.action === "inspectFolder"
        ? answer({ inspected: { files: 2, unsupported: 0, readFirst: 0, inGit: 0 } })
        : answer({ batch: { sealed: 2, failed: [] } }),
    );
    using chat = unmaskedChat(true);
    await using screen = await render(<SealPromptHost />);
    requestSealFiles({ projectId: "p", paths: ["/case/a.txt", "/case/b.txt"], ai });
    await expect
      .element(screen.getByText(/Sealing these files requires Masked mode/))
      .toBeVisible();
    await press(screen.getByRole("button", { name: "Seal and switch to Masked" }));
    await vi.waitFor(() =>
      expect(client.changeSealedDocuments).toHaveBeenCalledWith(
        expect.objectContaining({ action: "addPaths" }),
      ),
    );
    await vi.waitFor(() => expect(useSealPrompt.getState().open).toBe(false));

    requestSealFolder({ projectId: "p", name: "contracts", path: "/case/contracts", ai });
    await expect
      .element(screen.getByText(/Sealing this folder requires Masked mode/))
      .toBeVisible();
    await press(screen.getByRole("button", { name: "Seal and switch to Masked" }));
    await vi.waitFor(() =>
      expect(client.changeSealedDocuments).toHaveBeenCalledWith(
        expect.objectContaining({ action: "sealFolder" }),
      ),
    );
    expect(chat.leaveUnmasked).toHaveBeenCalledTimes(2);
  });
});

describe("unsealing a file", () => {
  it("asks first, then puts the file back", async () => {
    setup(status({ worker: OWN_SERVER }));
    client.changeSealedDocuments.mockResolvedValue(
      answer({ unsealed: { name: "lease.txt", path: "/case/lease.txt", renamed: false } }),
    );
    await using screen = await render(<SealPromptHost />);
    requestUnseal({ projectId: "p", handle: "DOC_4", name: "lease.txt", movedOut: true });

    await expect.element(screen.getByText(`Unseal ${fileNameInText("lease.txt")}?`)).toBeVisible();
    expect(client.changeSealedDocuments).not.toHaveBeenCalled();
    await press(screen.getByRole("button", { name: "Unseal" }));
    await vi.waitFor(() =>
      expect(client.changeSealedDocuments).toHaveBeenCalledWith({
        action: "remove",
        projectId: "p",
        handle: "DOC_4",
      }),
    );
  });
});

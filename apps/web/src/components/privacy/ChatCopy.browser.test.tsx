import type { ToolConfinement } from "@t3tools/client-runtime/state/chat-copy";
import type { ChatModeControl } from "@t3tools/client-runtime/state/thread-privacy";
import type {
  ChatPrivacyMode,
  DeidentifyFileRef,
  PrivacyStatus,
  WorkingCopyStatus,
} from "@t3tools/contracts";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult, type Atom } from "effect/reactivity";
import { getTranslationsSnapshot, GTProvider } from "gt-react";
import { type ReactNode, useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { type Locator, page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import arabicCatalog from "~/i18n/translations/ar.json";
import englishCatalog from "~/i18n/translations/en.json";
import { initializeI18n } from "~/i18n/initializeI18n";

import { clearAddedSinceSend, markSettledSeen } from "~/privacy/chatCopy";
import type { DeidentifyClient } from "~/privacy/deidentifyClient";
import { AppAtomRegistryProvider, appAtomRegistry } from "~/rpc/atomRegistry";

import { render } from "../../../test/render";
import { ComposerBanner } from "../chat/ComposerBanner";
import { ComposerBannerStack } from "../chat/ComposerBannerStack";
import { useChatCopyComposer } from "./useChatCopyComposer";

interface Entry {
  readonly path: string;
  readonly kind: "file" | "directory";
}

// The server these screens read: the chat's files as it last said, its answer to a change, and
// the chat's folder as the file search and the folder listing see it.
const server = vi.hoisted(() => ({
  update: vi.fn(),
  folder: [] as Array<{ path: string; kind: "file" | "directory" }>,
  previews: {} as Record<
    string,
    { before: string | null; after: string | null; truncated: boolean }
  >,
  previewsAsked: [] as Array<string>,
  atoms: {} as { status?: unknown },
}));

vi.mock("~/state/server", async () => {
  const reactivity = await import("effect/reactivity");
  const status = reactivity.Atom.make(reactivity.AsyncResult.initial()).pipe(
    reactivity.Atom.keepAlive,
  );
  const allowed = reactivity.Atom.make(true);
  server.atoms.status = status;
  // One answer for each change asked about, made when it is first asked for.
  const previews = reactivity.Atom.family((id: string) =>
    reactivity.Atom.make(() => {
      server.previewsAsked.push(id);
      const preview = server.previews[id];
      return preview === undefined
        ? reactivity.AsyncResult.initial()
        : reactivity.AsyncResult.success(preview);
    }),
  );
  return {
    serverEnvironment: {
      privacyWorkingCopy: () => status,
      privacyWorkingCopyHeldPreview: (target: { input: { id: string } }) =>
        previews(target.input.id),
      updatePrivacyWorkingCopy: { permissionAtom: () => allowed },
    },
  };
});
vi.mock("~/hooks/useSettings", () => ({
  useClientSettings: (select: (settings: { timestampFormat: string }) => unknown) =>
    select({ timestampFormat: "locale" }),
}));
vi.mock("~/state/use-atom-command", () => ({ useAtomCommand: () => server.update }));
vi.mock("~/state/use-atom-query-runner", () => ({ useAtomQueryRunner: () => vi.fn() }));
vi.mock("~/state/projects", () => ({
  projectEnvironment: { listEntries: (target: unknown) => target },
}));
vi.mock("~/state/query", () => ({
  useEnvironmentQuery: (target: unknown) => ({
    data: target === null ? null : { entries: server.folder, truncated: false },
  }),
}));
vi.mock("~/state/queries", () => ({
  useProjectPathSearch: (target: { environmentId: string | null; query: string | null }) => ({
    entries:
      target.environmentId === null
        ? []
        : server.folder.filter((entry) => entry.path.includes(target.query ?? "")),
    isPending: false,
  }),
}));

const environmentId = EnvironmentId.make("environment-here");
const threadRef = { environmentId, threadId: ThreadId.make("thread-1") };
const projectId = ProjectId.make("project-al-harbi");
const statusAtom = () =>
  server.atoms.status as Atom.Writable<AsyncResult.AsyncResult<WorkingCopyStatus, never>>;

const copyStatus = (fields: Partial<WorkingCopyStatus> = {}): WorkingCopyStatus => ({
  threadId: threadRef.threadId,
  active: true,
  mode: "masked",
  items: [],
  attached: 0,
  withheld: [],
  held: [],
  approval: false,
  progress: null,
  ...fields,
});

const privacy = (fields: Partial<PrivacyStatus> = {}): PrivacyStatus => ({
  mode: "cloud",
  active: true,
  accountLabel: null,
  endpoint: null,
  vaultSize: 0,
  problem: null,
  profileAnswered: true,
  ...fields,
});

const held = (
  fields: Partial<WorkingCopyStatus["held"][number]>,
): WorkingCopyStatus["held"][number] => ({
  id: "h1",
  kind: "edited",
  path: null,
  from: null,
  reason: "approval",
  appliable: true,
  savable: false,
  ...fields,
});

const CONFINABLE: ToolConfinement = { kind: "confinable" };
const CHOOSE: ChatModeControl = {
  kind: "choose",
  mode: "masked",
  deidentifies: true,
  sealed: false,
};

const setServer = (status: WorkingCopyStatus | null, folder: ReadonlyArray<Entry> = []) => {
  server.update.mockReset();
  server.update.mockResolvedValue(AsyncResult.success(copyStatus()));
  server.previewsAsked.length = 0;
  // Every change in the server's record is news to this window, and nothing was added before.
  markSettledSeen(threadRef, new Date(0).toISOString());
  clearAddedSinceSend(threadRef);
  server.folder = [...folder];
  appAtomRegistry.set(
    statusAtom(),
    status === null ? AsyncResult.initial() : AsyncResult.success(status),
  );
};

const serverSays = (status: WorkingCopyStatus) =>
  appAtomRegistry.set(statusAtom(), AsyncResult.success(status));

/** The server takes the change and tells every view of the chat what its files are now. */
const serverAnswers = (status: WorkingCopyStatus) =>
  server.update.mockImplementation(async () => {
    serverSays(status);
    return AsyncResult.success(status);
  });

type Settled = NonNullable<WorkingCopyStatus["settled"]>[number];

const settled = (fields: Partial<Settled> & Pick<Settled, "id" | "resolution">): Settled => ({
  kind: "edited",
  path: null,
  from: null,
  reason: "approval",
  savedAs: null,
  at: "2026-11-28T20:00:00.000Z",
  ...fields,
});

interface ChatProps {
  readonly sent?: boolean;
  readonly mode?: ChatPrivacyMode;
  readonly status?: PrivacyStatus | null;
  readonly confinement?: ToolConfinement;
  readonly control?: ChatModeControl;
  readonly prompt?: string;
  readonly chatKey?: string;
  readonly onSent?: (prompt: string) => void;
  readonly onSendUnmasked?: () => void;
  readonly onLeaveUnmasked?: (next: "masked" | "redacted") => void;
  readonly sealedRefusal?: boolean;
  readonly onChooseTool?: () => void;
  readonly deidentifyClient?: DeidentifyClient;
}

/** A message box reduced to what these screens touch: the text, Send, and the notices above. */
function Chat(props: ChatProps) {
  const [prompt, setPrompt] = useState(props.prompt ?? "");
  const sent = props.sent ?? true;
  const chat = useChatCopyComposer({
    environmentId,
    threadRef,
    sent,
    projectId,
    chatKey: props.chatKey ?? (sent ? "thread-1" : "draft-1"),
    cwd: "/Users/sara/Matters/Al-Harbi",
    mode: props.mode ?? "masked",
    control: props.control ?? CHOOSE,
    status: props.status === undefined ? privacy() : props.status,
    confinement: props.confinement ?? CONFINABLE,
    toolName: "OpenCode",
    firstMessage: !sent,
    prompt,
    attachments: [],
    canOperate: true,
    onSendAnyway: () => send(),
    onSendUnmasked: props.onSendUnmasked ?? (() => {}),
    onLeaveUnmasked: props.onLeaveUnmasked,
    sealedRefusal: props.sealedRefusal ?? false,
    onChooseTool: props.onChooseTool ?? null,
    ...(props.deidentifyClient === undefined ? {} : { deidentifyClient: props.deidentifyClient }),
  });
  const send = () => {
    if (chat.guardSend()) props.onSent?.(prompt);
  };
  return (
    <div data-chat data-newly-given={chat.newlyGiven.map((item) => item.path || ".").join(",")}>
      <ComposerBanner.Column>
        <ComposerBannerStack items={chat.bannerItems} />
      </ComposerBanner.Column>
      <textarea
        aria-label="Message"
        value={prompt}
        onChange={(event) => setPrompt(event.target.value)}
      />
      <div data-footer className="flex items-center">
        {chat.filesControl}
        <button type="button" onClick={send}>
          Send
        </button>
      </div>
      {chat.dialog}
    </div>
  );
}

/**
 * The page's direction for one test, as the app sets it: on the document, so a dialog, which is
 * drawn outside the chat's own element, runs the same way.
 */
const pageDirection = (dir: "ltr" | "rtl"): Disposable => {
  const root = document.documentElement;
  const before = { dir: root.dir, lang: root.lang };
  root.dir = dir;
  root.lang = dir === "rtl" ? "ar" : "en";
  return {
    [Symbol.dispose]: () => {
      root.dir = before.dir;
      root.lang = before.lang;
    },
  };
};

const renderChat = (
  props: ChatProps = {},
  frame: { width?: number; wrap?: (ui: ReactNode) => ReactNode } = {},
) =>
  render(
    (frame.wrap ?? ((ui) => ui))(
      <AppAtomRegistryProvider>
        <div style={{ width: `${frame.width ?? 640}px` }}>
          <Chat {...props} />
        </div>
      </AppAtomRegistryProvider>,
    ),
  );

/** The app in Arabic, with the catalog as it is shipped; English again when the test is over. */
const inArabic = async () => {
  initializeI18n(() => {});
  const translations = await getTranslationsSnapshot("ar");
  return {
    wrap: (ui: ReactNode): ReactNode => (
      <GTProvider locale="ar" translations={translations}>
        {ui}
      </GTProvider>
    ),
    [Symbol.dispose]: () => initializeI18n(() => {}),
  };
};

/** What the shipped Arabic catalog says for an English sentence; the English where it has none. */
const arabicFor = (english: string): string => {
  const key = Object.entries(englishCatalog).find(([, value]) => value === english)?.[0];
  const arabic = key === undefined ? undefined : (arabicCatalog as Record<string, unknown>)[key];
  return typeof arabic === "string" ? arabic : english;
};

// A real pointer click waits for animation frames, which a test browser in the background
// does not paint; the element's own click reaches the same handlers.
const press = async (locator: Locator) => {
  await expect.element(locator).toBeInTheDocument();
  (locator.element() as HTMLElement).click();
};

const box = (element: Element | null | undefined) => {
  if (element == null) throw new Error("element not found");
  return element.getBoundingClientRect();
};

describe("the files the AI can see in a chat", () => {
  const folder: ReadonlyArray<Entry> = [
    { path: "contracts", kind: "directory" },
    { path: "contracts/lease.docx", kind: "file" },
    { path: "تسوية.docx", kind: "file" },
  ];
  const given = copyStatus({
    items: [
      { path: "contracts", kind: "folder", files: 12, withheld: 1 },
      { path: "notes/claim.md", kind: "file", files: 1, withheld: 0 },
      { path: "scan.heic", kind: "file", files: 0, withheld: 1 },
      { path: "gone.docx", kind: "missing", files: 0, withheld: 0 },
    ],
    attached: 2,
    withheld: [
      { path: "scan.heic", reason: "unsupported" },
      { path: "contracts/big.pdf", reason: "tooLarge" },
    ],
  });

  it.each(["ltr", "rtl"] as const)(
    "lists each file with where it stands, and adds and removes one (%s)",
    async (dir) => {
      setServer(given, folder);
      using _direction = pageDirection(dir);
      await using _screen = await renderChat();
      // Twelve files of a folder, one file by itself and two attachments: the control counts
      // what the AI has, not the file that was left out or the one that is gone.
      const control = page.getByRole("button", {
        name: "What your AI can see in this chat: 15 files",
      });
      await press(control);
      await expect
        .element(page.getByRole("heading", { name: "Files your AI can see in this chat" }))
        .toBeVisible();
      const rows = [...document.querySelectorAll<HTMLElement>("[data-chat-file]")];
      expect(rows.map((row) => [row.dataset.chatFilePath, row.dataset.chatFile])).toEqual([
        ["contracts", "ready"],
        ["notes/claim.md", "ready"],
        ["scan.heic", "leftOut"],
        ["gone.docx", "missing"],
      ]);
      await expect.element(page.getByText("12 files, 1 left out")).toBeVisible();
      await expect
        .element(page.getByText("Left out: this kind of file cannot be de-identified"))
        .toBeVisible();
      await expect.element(page.getByText("No longer in the folder")).toBeVisible();
      await expect.element(page.getByText("2 files you attached to messages")).toBeVisible();
      // A file inside a folder that was given, and why the AI does not have it.
      await expect.element(page.getByText(/big\.pdf.*: too large to de-identify/)).toBeVisible();

      // Each row keeps its name at the start and its remove button at the end, either way round.
      const row = rows[1];
      // A row skips drawing while it is off screen, and measures nothing until it is first drawn.
      await vi.waitFor(() =>
        expect(box(row?.querySelector(".file-name")).width).toBeGreaterThan(0),
      );
      const name = box(row?.querySelector(".file-name"));
      const remove = box(row?.querySelector("button"));
      const panel = box(document.querySelector("[data-chat-files]"));
      if (dir === "rtl") expect(remove.right).toBeLessThanOrEqual(name.left + 1);
      else expect(name.right).toBeLessThanOrEqual(remove.left + 1);
      expect(remove.left).toBeGreaterThanOrEqual(panel.left - 1);
      expect(remove.right).toBeLessThanOrEqual(panel.right + 1);

      await press(page.getByRole("button", { name: "Remove claim.md from this chat" }));
      expect(server.update).toHaveBeenLastCalledWith({
        environmentId,
        input: {
          threadId: threadRef.threadId,
          action: "remove",
          paths: ["notes/claim.md"],
          projectId,
        },
      });

      // A file from the chat's folder, found by name; one already given says so.
      await userEvent.fill(page.getByRole("searchbox"), "docx");
      await press(page.getByRole("button", { name: "Add تسوية.docx to this chat" }));
      expect(server.update).toHaveBeenLastCalledWith({
        environmentId,
        input: { threadId: threadRef.threadId, action: "add", paths: ["تسوية.docx"], projectId },
      });
      await userEvent.fill(page.getByRole("searchbox"), "contracts");
      await expect
        .element(page.getByRole("button", { name: "Add contracts to this chat" }))
        .toBeDisabled();

      await press(page.getByRole("button", { name: "Add the whole folder" }));
      expect(server.update).toHaveBeenLastCalledWith({
        environmentId,
        input: { threadId: threadRef.threadId, action: "add", paths: ["."], projectId },
      });
    },
  );

  it("names each attached file, and opens it or a file of the folder for review from the list", async () => {
    setServer(
      copyStatus({
        mode: "redacted",
        items: [
          { path: "contracts", kind: "folder", files: 12, withheld: 0 },
          { path: "notes/claim.md", kind: "file", files: 1, withheld: 0 },
          { path: "gone.docx", kind: "missing", files: 0, withheld: 0 },
        ],
        attached: 2,
        attachedFiles: [
          { id: "att-lease", name: "lease.pdf", reviewed: true },
          { id: "att-notes", name: "notes.txt", reviewed: false },
          { id: "att-scan", name: "scan.heic", reviewed: false, withheld: "unsupported" },
        ],
      }),
    );
    // A computer that reads no file: the studio opens on the file asked for and says so.
    const asked: Array<DeidentifyFileRef> = [];
    const policy = {
      defaultMode: "mask",
      requireReviewBeforeAi: false,
      alwaysReviewBeforeSend: true,
    } as const;
    const deidentifyClient: DeidentifyClient = {
      inspect: async (file) => {
        asked.push(file);
        return { ok: false, reason: "missing" };
      },
      update: async () => ({ ok: false, reason: "missing" }),
      layout: async () => ({ ok: false, reason: "invalid" }),
      picture: async () => null,
      download: async () => false,
      reveal: async () => false,
      stage: async () => ({ ok: false, reason: "unsupported" }),
      workspace: async () => ({ ok: true, policy, files: [], truncated: false }),
      scan: async () => ({ ok: true, policy, files: [], truncated: false }),
      policy: async () => policy,
      rules: async () => ({ ok: true, neverHide: [] }),
      everywhere: async () => ({ ok: true }),
    };
    await using _screen = await renderChat({ mode: "redacted", deidentifyClient });
    await press(page.getByRole("button", { name: /^What your AI can see in this chat/ }));
    const list = page.getByRole("heading", { name: "Files your AI can see in this chat" });
    await expect.element(list).toBeVisible();

    const attached = [...document.querySelectorAll<HTMLElement>("[data-chat-attached-file]")];
    expect(attached.map((row) => row.textContent)).toEqual([
      "lease.pdfAttached · ReviewedReview masking",
      "notes.txtAttachedReview masking",
      // A kind of file the studio cannot read says why it was left out, and offers no review.
      "scan.heicLeft out: this kind of file cannot be de-identified",
    ]);
    // A file of the folder says where it came from, beside the attached ones.
    expect(document.querySelector('[data-chat-file-path="notes/claim.md"]')?.textContent).toContain(
      "From folder · notes",
    );
    await expect.element(page.getByText("Add from this folder")).toBeVisible();
    // The names say it: the count is not repeated beside them.
    expect(document.body.textContent).not.toContain("you attached to");
    // One file of the folder can be opened; a folder, or a file that is gone, cannot.
    const reviewable = [...document.querySelectorAll<HTMLElement>("[data-chat-file-review]")].map(
      (button) => button.getAttribute("aria-label"),
    );
    expect(reviewable).toEqual([
      "Review masking for claim.md",
      "Review masking for lease.pdf",
      "Review masking for notes.txt",
    ]);

    await press(page.getByRole("button", { name: "Review masking for lease.pdf" }));
    const studio = page.getByRole("dialog", { name: "lease.pdf" });
    await expect.element(studio).toBeVisible();
    expect(asked.at(-1)).toEqual({
      kind: "attachment",
      attachmentId: "att-lease",
      name: "lease.pdf",
    });
    await expect
      .element(
        studio.getByText(
          "Changes apply to your AI's copy on your next message. Earlier messages keep what was already sent.",
        ),
      )
      .toBeVisible();
    // Closing the studio brings the list back.
    await press(studio.getByRole("button", { name: "Close" }));
    await expect.element(list).toBeVisible();

    await press(page.getByRole("button", { name: "Review masking for claim.md" }));
    await expect.element(page.getByRole("dialog", { name: "claim.md" })).toBeVisible();
    expect(asked.at(-1)).toEqual({
      kind: "workspace",
      projectId,
      path: "notes/claim.md",
    });
  });

  it("offers no review where the chat's files are on another computer, and counts for an older one", async () => {
    setServer(
      copyStatus({
        items: [{ path: "notes/claim.md", kind: "file", files: 1, withheld: 0 }],
        attached: 2,
      }),
    );
    // Another computer's privacy status is not known here.
    await using _screen = await renderChat({ status: null });
    await press(page.getByRole("button", { name: /^What your AI can see in this chat/ }));
    await expect.element(page.getByText("2 files you attached to messages")).toBeVisible();
    expect(document.querySelector("[data-chat-file-review]")).toBeNull();
  });

  it("says how many files of a folder the person reviewed, and gives the whole folder as one item", async () => {
    setServer(
      copyStatus({
        items: [
          { path: "", kind: "folder", files: 200, withheld: 0, reviewed: 12 },
          { path: "notes/claim.md", kind: "file", files: 1, withheld: 0, reviewed: 1 },
        ],
      }),
    );
    await using _screen = await renderChat();
    await press(page.getByRole("button", { name: /What your AI can see in this chat/ }));
    // The control reads as the whole folder with the folder's own count: the file listed beside
    // it lies inside the folder and is not counted twice.
    await expect
      .element(
        page.getByRole("button", {
          name: "What your AI can see in this chat: the whole folder, 200 files",
          includeHidden: true,
        }),
      )
      .toBeInTheDocument();
    await expect
      .element(page.getByText("The whole folder · 200 files · 12 of 200 reviewed by you"))
      .toBeVisible();
    // Nothing more can be added that way, so the button is not offered.
    expect(page.getByRole("button", { name: "Add the whole folder" }).query()).toBeNull();
    await expect.element(page.getByText("Reviewed by you", { exact: true })).toBeVisible();
    // The whole folder is taken back as it was given: one item, not its files one by one.
    await press(page.getByRole("button", { name: "Remove Al-Harbi from this chat" }));
    expect(server.update).toHaveBeenLastCalledWith({
      environmentId,
      input: { threadId: threadRef.threadId, action: "remove", paths: ["."], projectId },
    });
  });

  it("shows a large folder being prepared, and why a change was refused", async () => {
    setServer(
      copyStatus({
        items: [{ path: "archive", kind: "folder", files: 0, withheld: 0 }],
        progress: { done: 40, total: 900 },
      }),
      [{ path: "archive", kind: "directory" }],
    );
    await using _screen = await renderChat();
    await press(page.getByRole("button", { name: /What your AI can see in this chat/ }));
    await expect.element(page.getByText("Preparing 40 of 900 files…")).toBeVisible();
    await expect.element(page.getByText("Being prepared")).toBeVisible();

    // The server's count moves on, and the row is ready once its files are.
    serverSays(
      copyStatus({
        items: [{ path: "archive", kind: "folder", files: 900, withheld: 0 }],
      }),
    );
    await expect
      .element(page.getByRole("dialog").getByText("900 files", { exact: true }))
      .toBeVisible();
    // The control beside the message box says what it counts, not a bare number.
    expect(document.querySelector("[data-chat-files-control]")?.textContent).toBe("900 files");
    expect(document.querySelector("[data-chat-files-progress]")).toBeNull();

    server.update.mockResolvedValue(
      AsyncResult.failure(Cause.fail({ _tag: "WorkingCopyError", reason: "busy" })),
    );
    await press(page.getByRole("button", { name: "Remove archive from this chat" }));
    await expect
      .element(
        page.getByText(
          "Your AI is working in this chat right now. Try again when it has finished.",
        ),
      )
      .toBeVisible();
  });

  it("keeps a thousand files in a list that scrolls, in a narrow message box", async () => {
    setServer(
      copyStatus({
        items: Array.from({ length: 1000 }, (_unused, index) => ({
          path: `evidence/exhibit-${index}.pdf`,
          kind: "file" as const,
          files: 1,
          withheld: 0,
        })),
      }),
    );
    using _direction = pageDirection("rtl");
    await using screen = await renderChat({}, { width: 220 });
    // The control is an icon and a number: it fits a message box no wider than a phone's.
    const control = screen.getByRole("button", { name: /What your AI can see in this chat/ });
    const frame = box(screen.container.querySelector("[data-footer]"));
    expect(box(control.element()).left).toBeGreaterThanOrEqual(frame.left - 1);
    expect(box(control.element()).right).toBeLessThanOrEqual(frame.right + 1);
    await press(control);
    const list = document.querySelector<HTMLElement>("[data-chat-files-list]");
    await vi.waitFor(() => expect(list?.querySelectorAll("[data-chat-file]").length).toBe(1000));
    // The list scrolls inside the dialog; the dialog does not grow with it.
    expect(list?.clientHeight).toBeLessThanOrEqual(300);
    expect(list?.scrollHeight).toBeGreaterThan(10_000);
  });

  it("says an unmasked chat works in the folder itself", async () => {
    setServer(copyStatus({ active: false, mode: null }));
    await using screen = await renderChat({ mode: "unmasked" });
    // No list to open: the AI can read everything, and the mode's own control says so.
    expect(
      screen.getByRole("button", { name: /What your AI can see in this chat/ }).query(),
    ).toBeNull();
  });
});

describe("a first message that gives the AI no file", () => {
  const folder: ReadonlyArray<Entry> = [
    { path: "Settlement.docx", kind: "file" },
    { path: "Correspondence", kind: "directory" },
    { path: ".DS_Store", kind: "file" },
  ];

  const draft = (items: WorkingCopyStatus["items"]) =>
    copyStatus({ active: false, mode: null, draft: items.length > 0, items });

  it("says so once before sending, and gives the whole folder before the first message", async () => {
    setServer(draft([]), folder);
    const onSent = vi.fn();
    await using screen = await renderChat({
      sent: false,
      chatKey: "draft-folder",
      prompt: "summarise the settlement",
      onSent,
    });
    await press(screen.getByRole("button", { name: "Send" }));
    expect(onSent).not.toHaveBeenCalled();
    await expect
      .element(
        screen.getByText(
          "Your AI has no files in this chat, so it cannot read this folder's documents.",
        ),
      )
      .toBeVisible();

    // The server writes the choice down for the chat that is not sent yet: one item, the folder.
    serverAnswers(draft([{ path: "", kind: "folder", files: 0, withheld: 0 }]));
    await press(screen.getByRole("button", { name: "Add the whole folder" }));
    expect(server.update).toHaveBeenLastCalledWith({
      environmentId,
      input: { threadId: threadRef.threadId, action: "add", paths: ["."], projectId },
    });
    // The message is not rewritten: the folder is the chat's, not named file by file.
    expect(screen.container.querySelector("textarea")?.value).toBe("summarise the settlement");
    await vi.waitFor(() =>
      expect(screen.container.textContent).not.toContain("Your AI has no files in this chat"),
    );
    // Sending now would give the AI the whole folder for the first time.
    expect(screen.container.querySelector("[data-chat]")?.getAttribute("data-newly-given")).toBe(
      ".",
    );
    // Before the first message its files are not counted: the control says the whole folder.
    const control = screen.getByRole("button", {
      name: "What your AI can see in this chat: the whole folder",
    });
    await expect.element(control).toHaveTextContent("All");
    await press(control);
    const note = page.getByText(
      "The whole folder · Checked for personal details when you send your message",
    );
    await expect.element(note).toBeVisible();
    // The sentence is read whole: it wraps inside the dialog and is not cut off.
    expect(note.element().scrollWidth).toBeLessThanOrEqual(note.element().clientWidth + 1);
    expect(getComputedStyle(note.element()).textOverflow).not.toBe("ellipsis");
    expect(page.getByRole("button", { name: "Add the whole folder" }).query()).toBeNull();

    // Taken back before the first message, the chat is empty-handed again and says so again.
    serverAnswers(draft([]));
    await press(page.getByRole("button", { name: "Remove Al-Harbi from this chat" }));
    expect(server.update).toHaveBeenLastCalledWith({
      environmentId,
      input: { threadId: threadRef.threadId, action: "remove", paths: ["."], projectId },
    });
    const send = () =>
      screen.container.querySelectorAll("button").forEach((button) => {
        if (button.textContent === "Send") button.click();
      });
    await vi.waitFor(() =>
      expect(screen.container.querySelector("[data-chat]")?.getAttribute("data-newly-given")).toBe(
        "",
      ),
    );
    send();
    expect(onSent).not.toHaveBeenCalled();
    await vi.waitFor(() =>
      expect(screen.container.textContent).toContain("Your AI has no files in this chat"),
    );
    send();
    expect(onSent).toHaveBeenCalledExactlyOnceWith("summarise the settlement");
  });

  it("never stops a general question: Send anyway goes, and it does not ask again", async () => {
    setServer(null, folder);
    const onSent = vi.fn();
    await using screen = await renderChat({
      sent: false,
      chatKey: "draft-general",
      prompt: "what is a tolling agreement?",
      onSent,
    });
    await press(screen.getByRole("button", { name: "Send" }));
    expect(onSent).not.toHaveBeenCalled();
    await press(screen.getByRole("button", { name: "Send anyway" }));
    expect(onSent).toHaveBeenCalledExactlyOnceWith("what is a tolling agreement?");
    // Asked once in this chat: pressing Send again goes straight through.
    await press(screen.getByRole("button", { name: "Send" }));
    expect(onSent).toHaveBeenCalledTimes(2);
  });

  it("opens the list from the notice, and stays quiet where the AI is not empty-handed", async () => {
    setServer(draft([]), folder);
    const onSent = vi.fn();
    await using screen = await renderChat({
      sent: false,
      chatKey: "draft-pick",
      prompt: "summarise the settlement",
      onSent,
    });
    await press(screen.getByRole("button", { name: "Send" }));
    await press(screen.getByRole("button", { name: "Add files" }));
    serverAnswers(draft([{ path: "Settlement.docx", kind: "file", files: 0, withheld: 0 }]));
    await press(page.getByRole("button", { name: "Add Settlement.docx to this chat" }));
    expect(server.update).toHaveBeenLastCalledWith({
      environmentId,
      input: { threadId: threadRef.threadId, action: "add", paths: ["Settlement.docx"], projectId },
    });
    // Chosen before the first message: listed, and read only when the message is sent.
    await expect
      .element(page.getByText("Checked for personal details when you send your message"))
      .toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Add Settlement.docx to this chat" }))
      .toBeDisabled();
    expect(screen.container.querySelector("[data-chat]")?.getAttribute("data-newly-given")).toBe(
      "Settlement.docx",
    );

    // An unmasked chat works in the real folder, and an empty folder has nothing to give.
    for (const [props, files] of [
      [{ mode: "unmasked" as const, chatKey: "draft-unmasked" }, folder],
      [{ chatKey: "draft-empty" }, []],
    ] as const) {
      setServer(null, files);
      const sent = vi.fn();
      await using other = await renderChat({
        sent: false,
        prompt: "summarise the settlement",
        onSent: sent,
        ...props,
      });
      await press(other.getByRole("button", { name: "Send" }));
      expect(sent).toHaveBeenCalledOnce();
    }
  });
});

describe("changes that wait for the person", () => {
  const waiting = copyStatus({
    approval: true,
    held: [
      held({ id: "wait-lease", path: "contracts/عقد الإيجار.txt", savable: true }),
      held({
        id: "wait-claim",
        path: "notes/claim.md",
        reason: "changedUnderneath",
        savable: true,
      }),
      held({
        id: "wait-scan",
        kind: "created",
        path: "scan.pdf",
        reason: "document",
        appliable: false,
        savable: true,
      }),
      held({
        id: "wait-rename",
        kind: "renamed",
        path: "letters/final.txt",
        from: "letters/draft.txt",
      }),
    ],
  });
  const leasePreview = {
    before: "Clause 3\nThe tenant, Sara Al-Dossari, pays monthly.\nClause 4",
    after: "Clause 3\nThe tenant, Sara Al-Dossari, pays quarterly.\nClause 4",
    truncated: false,
  };

  it.each(["ltr", "rtl"] as const)(
    "shows each change in the chat with its reason and its preview, and applies all at once (%s)",
    async (dir) => {
      setServer(waiting);
      server.previews = { "wait-lease": leasePreview };
      using _direction = pageDirection(dir);
      await using screen = await renderChat();
      await expect.element(screen.getByText("4 changes are waiting for you")).toBeVisible();
      const rows = [...screen.container.querySelectorAll<HTMLElement>("[data-held-change]")];
      expect(rows.map((row) => row.dataset.heldChange)).toEqual([
        "approval",
        "changedUnderneath",
        "document",
        "approval",
      ]);
      // The reason, in a sentence worded here from the server's code, in the person's language.
      await expect
        .element(
          screen
            .getByText(
              "Your AI wants to make this change. Nothing in your folder changes until you approve it.",
            )
            .first(),
        )
        .toBeVisible();
      // What the server lets the person do with each, and no more.
      const actionsOf = (row: HTMLElement | undefined) =>
        [...(row?.querySelectorAll<HTMLElement>("[data-held-action]") ?? [])].map(
          (button) => button.dataset.heldAction,
        );
      expect(actionsOf(rows[0])).toEqual(["apply", "discard", "saveAsNew"]);
      // What can be done sits right under the file's name, above the reason, however long.
      const action = rows[0]?.querySelector("[data-held-action]");
      const reason = rows[0]?.querySelector("[data-held-reason]");
      expect(
        action &&
          reason &&
          action.compareDocumentPosition(reason) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(actionsOf(rows[2])).toEqual(["discard", "saveAsNew"]);
      expect(actionsOf(rows[3])).toEqual(["apply", "discard"]);
      await expect.element(screen.getByRole("button", { name: "Keep my version" })).toBeVisible();
      // A rename shows the name the file has now and the one it would get.
      expect(rows[3]?.textContent).toContain("draft.txt");
      expect(rows[3]?.textContent).toContain("final.txt");

      // Nothing is asked of the server until the person opens a change.
      expect(server.previewsAsked).toEqual([]);
      await press(screen.getByRole("button", { name: "Show the change" }).first());
      await vi.waitFor(() =>
        expect(screen.container.querySelectorAll("[data-held-line]").length).toBe(4),
      );
      expect(server.previewsAsked).toEqual(["wait-lease"]);
      // The preview holds the person's real values, and each line reads its own way.
      const lines = [...screen.container.querySelectorAll<HTMLElement>("[data-held-line]")];
      expect(lines.map((line) => [line.dataset.heldLine, line.textContent?.slice(1)])).toEqual([
        ["same", "Clause 3"],
        ["removed", "The tenant, Sara Al-Dossari, pays monthly."],
        ["added", "The tenant, Sara Al-Dossari, pays quarterly."],
        ["same", "Clause 4"],
      ]);
      // Nothing spills out of the notice, whichever way the interface runs.
      const notice = box(screen.container.querySelector("[data-held-changes]"));
      for (const element of screen.container.querySelectorAll(
        "[data-held-preview], [data-held-action]",
      )) {
        expect(box(element).left).toBeGreaterThanOrEqual(notice.left - 1);
        expect(box(element).right).toBeLessThanOrEqual(notice.right + 1);
      }

      await press(screen.getByRole("button", { name: "Apply all" }));
      expect(server.update).toHaveBeenCalledExactlyOnceWith({
        environmentId,
        // The one the server will not apply is left waiting.
        input: {
          threadId: threadRef.threadId,
          action: "resolve",
          ids: ["wait-lease", "wait-claim", "wait-rename"],
          resolution: "apply",
        },
      });
      // The server's list comes back shorter, with its record of what was done.
      serverSays(
        copyStatus({
          held: [waiting.held[2]!],
          settled: [
            settled({ id: "wait-rename", resolution: "apply", path: "letters/final.txt" }),
            settled({ id: "wait-claim", resolution: "apply", path: "notes/claim.md" }),
            settled({ id: "wait-lease", resolution: "apply", path: "contracts/عقد الإيجار.txt" }),
          ],
        }),
      );
      await expect.element(screen.getByText("1 change is waiting for you")).toBeVisible();
      await expect.element(screen.getByText("3 changes settled")).toBeVisible();
      await expect
        .element(screen.getByText(/claim\.md.*: your AI's version is now in your folder\./))
        .toBeVisible();
    },
  );

  it("saves the AI's version beside the person's own, and says what a file that is not text cannot show", async () => {
    setServer(waiting);
    server.previews = { "wait-scan": { before: null, after: null, truncated: false } };
    await using screen = await renderChat();
    const scan = screen.container.querySelectorAll<HTMLElement>("[data-held-change]")[2];
    scan?.querySelector<HTMLElement>("[data-held-show]")?.click();
    await expect
      .element(screen.getByText("This change cannot be shown as text. Open the file to see it."))
      .toBeVisible();
    serverAnswers(
      copyStatus({
        settled: [
          settled({
            id: "wait-scan",
            kind: "created",
            resolution: "saveAsNew",
            path: "scan.pdf",
            savedAs: "scan (from your AI).pdf",
          }),
        ],
      }),
    );
    scan?.querySelector<HTMLElement>("[data-held-action=saveAsNew]")?.click();
    await vi.waitFor(() =>
      expect(server.update).toHaveBeenCalledExactlyOnceWith({
        environmentId,
        input: {
          threadId: threadRef.threadId,
          action: "resolve",
          ids: ["wait-scan"],
          resolution: "saveAsNew",
        },
      }),
    );
    // The record names the new file, so the person knows what to look for in their folder.
    await expect
      .element(
        screen.getByText(
          /scan\.pdf.*: your AI's version was saved beside yours as .*scan \(from your AI\)\.pdf/,
        ),
      )
      .toBeVisible();
  });

  it("says what was done on another device, and keeps the record in the list of files", async () => {
    setServer(copyStatus());
    await using screen = await renderChat();
    // Nothing was done in this window: the server's record alone brings the news.
    serverSays(
      copyStatus({
        settled: [settled({ id: "wait-claim", resolution: "discard", path: "notes/claim.md" })],
      }),
    );
    await expect
      .element(
        screen.getByText(/claim\.md.*: your AI's version was discarded\. Your file is unchanged\./),
      )
      .toBeVisible();
    await press(screen.getByRole("button", { name: "Dismiss" }));
    await expect.element(screen.getByText(/was discarded/)).not.toBeInTheDocument();
    // Waved away from the chat, it stays in the chat's record.
    await press(screen.getByRole("button", { name: /What your AI can see in this chat/ }));
    await expect.element(page.getByText("What was done with your AI's changes")).toBeVisible();
    expect(document.querySelector("[data-chat-files-settled]")?.textContent).toContain(
      "your AI's version was discarded",
    );
  });

  it("says plainly when an approved change was not made because the file changed since", async () => {
    setServer(copyStatus({ held: [held({ id: "wait-claim", path: "notes/claim.md" })] }));
    // The person saved the file meanwhile: the server writes nothing and holds it again.
    const again = copyStatus({
      held: [held({ id: "wait-claim", path: "notes/claim.md", reason: "changedUnderneath" })],
    });
    server.update.mockImplementation(async () => {
      serverSays(again);
      return AsyncResult.success(again);
    });
    await using screen = await renderChat();
    await press(screen.getByRole("button", { name: "Use the AI's version" }));
    await expect
      .element(
        screen.getByText(
          "1 change was not made: something changed in your folder since. It is still waiting, and now says why.",
        ),
      )
      .toBeVisible();
    // The row now gives the new reason, and nothing is reported as done.
    await expect
      .element(screen.getByText(/This file was changed in your folder after your AI got its copy/))
      .toBeVisible();
    expect(screen.getByText(/is now in your folder/).query()).toBeNull();
  });

  it("asks before throwing the AI's version away, and says it was discarded", async () => {
    setServer(copyStatus({ held: [held({ id: "wait-claim", path: "notes/claim.md" })] }));
    await using screen = await renderChat();
    await press(screen.getByRole("button", { name: "Discard the AI's version" }));
    await expect
      .element(page.getByText(/Discard your AI's version of .*claim\.md.*\?/))
      .toBeVisible();
    await expect
      .element(
        page.getByText(
          "Your own file stays as it is. Your AI's version is thrown away and cannot be brought back.",
        ),
      )
      .toBeVisible();
    await press(page.getByRole("button", { name: "Keep it waiting" }));
    expect(server.update).not.toHaveBeenCalled();

    await press(screen.getByRole("button", { name: "Discard the AI's version" }));
    await press(page.getByRole("button", { name: "Discard it" }));
    expect(server.update).toHaveBeenCalledExactlyOnceWith({
      environmentId,
      input: {
        threadId: threadRef.threadId,
        action: "resolve",
        ids: ["wait-claim"],
        resolution: "discard",
      },
    });
    serverSays(
      copyStatus({
        settled: [settled({ id: "wait-claim", resolution: "discard", path: "notes/claim.md" })],
      }),
    );
    await expect
      .element(
        screen.getByText(/claim\.md.*: your AI's version was discarded\. Your file is unchanged\./),
      )
      .toBeVisible();
    // Waved away, it does not come back.
    await press(screen.getByRole("button", { name: "Dismiss" }));
    await expect.element(screen.getByText(/was discarded/)).not.toBeInTheDocument();
  });

  it("says a waiting change's reason from its code, in the language of the app", async () => {
    setServer(
      copyStatus({
        held: [
          held({
            id: "wait-name",
            path: "notes/claim.md",
            reason: "name",
            appliable: false,
            where: "B4: Marta Kowalczyk, 4,000",
          }),
          // A reason a later server may send, which this version has no sentence for.
          held({ id: "wait-new", path: "notes/other.md", reason: "notYetKnown" as never }),
        ],
      }),
    );
    using _direction = pageDirection("rtl");
    using arabicApp = await inArabic();
    await using screen = await renderChat({}, { wrap: arabicApp.wrap });
    const english =
      "The file's name holds a stand-in or a removed value that cannot be turned back, so it was not put in your folder.";
    // The catalog's Arabic for this reason is shown, not the English it stands for.
    const arabic = arabicFor(english);
    expect(arabic).not.toBe(english);
    await expect.element(screen.getByText(arabic)).toBeVisible();
    expect(screen.container.textContent).not.toContain(english);
    // The place the reason is about, in the person's own words, right under the sentence.
    const where = screen.container.querySelector("[data-held-where]");
    expect(where?.textContent).toBe("B4: Marta Kowalczyk, 4,000");
    expect(where?.previousElementSibling?.hasAttribute("data-held-reason")).toBe(true);
    // The unknown code is still said in a sentence: the general one, as the catalog has it.
    await expect
      .element(
        screen.getByText(
          arabicFor("This change was not made to your files. You decide what happens to it."),
        ),
      )
      .toBeVisible();
  });

  it("says why a change could not be settled, and leaves it waiting", async () => {
    setServer(copyStatus({ held: [held({ id: "wait-claim", path: "notes/claim.md" })] }));
    server.update.mockResolvedValue(
      AsyncResult.failure(Cause.fail({ _tag: "WorkingCopyError", reason: "busy" })),
    );
    await using screen = await renderChat();
    await press(screen.getByRole("button", { name: "Use the AI's version" }));
    await expect
      .element(
        screen.getByText(
          "Your AI is working in this chat right now. Try again when it has finished.",
        ),
      )
      .toBeVisible();
    await expect.element(screen.getByText("1 change is waiting for you")).toBeVisible();
  });

  it("updates a second view of the chat when the first one applies a change", async () => {
    setServer(copyStatus({ held: [held({ id: "wait-claim", path: "notes/claim.md" })] }));
    // The server applies it, and tells every view of the chat through its change stream.
    server.update.mockImplementation(async () => {
      serverSays(copyStatus());
      return AsyncResult.success(copyStatus());
    });
    await using screen = await render(
      <AppAtomRegistryProvider>
        <div data-view="computer">
          <Chat />
        </div>
        <div data-view="phone">
          <Chat chatKey="thread-1-elsewhere" />
        </div>
      </AppAtomRegistryProvider>,
    );
    const views = [...screen.container.querySelectorAll<HTMLElement>("[data-view]")];
    for (const view of views) {
      await vi.waitFor(() => expect(view.textContent).toContain("1 change is waiting for you"));
    }
    views[0]?.querySelector<HTMLElement>("[data-held-action=apply]")?.click();
    for (const view of views) {
      await vi.waitFor(() => expect(view.querySelector("[data-held-change]")).toBeNull());
    }
  });
});

describe("an Unmasked chat in a folder with sealed files", () => {
  const sealedSentence =
    "Unmasked mode is unavailable while this folder has sealed files, because it lets your AI access your computer freely. Use Masked or Redacted, or unseal them first.";

  it("is not sent, says why, and offers Masked or Redacted", async () => {
    setServer(null);
    const onSent = vi.fn();
    const onLeaveUnmasked = vi.fn();
    await using screen = await renderChat({
      mode: "unmasked",
      control: { kind: "choose", mode: "unmasked", deidentifies: true, sealed: true },
      onSent,
      onLeaveUnmasked,
    });
    await press(screen.getByRole("button", { name: "Send" }));
    expect(onSent).not.toHaveBeenCalled();
    await expect.element(screen.getByText(sealedSentence)).toBeVisible();
    await press(screen.getByRole("button", { name: "Switch to Masked" }));
    expect(onLeaveUnmasked).toHaveBeenLastCalledWith("masked");
    await press(screen.getByRole("button", { name: "Switch to Redacted" }));
    expect(onLeaveUnmasked).toHaveBeenLastCalledWith("redacted");
  });

  it("offers only another AI tool when the chosen one cannot run Masked there", async () => {
    setServer(null);
    const onSendUnmasked = vi.fn();
    await using screen = await renderChat({
      sent: false,
      confinement: { kind: "notConfinable", reason: "notProven" },
      control: { kind: "choose", mode: "masked", deidentifies: false, sealed: true },
      onSendUnmasked,
      onChooseTool: vi.fn(),
    });
    await press(screen.getByRole("button", { name: "Send" }));
    await expect
      .element(screen.getByRole("button", { name: "Choose another AI tool" }))
      .toBeVisible();
    expect(screen.getByRole("button", { name: "Send this chat Unmasked" }).query()).toBeNull();
  });

  it("is held once another computer's server refused it, and sends once the last file is unsealed", async () => {
    setServer(null);
    const onSent = vi.fn();
    await using refused = await renderChat({
      status: null,
      mode: "unmasked",
      control: { kind: "readOnly", mode: "unmasked" },
      sealedRefusal: true,
      onSent,
    });
    await press(refused.getByRole("button", { name: "Send" }));
    expect(onSent).not.toHaveBeenCalled();
    await expect.element(refused.getByText(sealedSentence)).toBeVisible();

    // The way back: with no sealed file left, Unmasked is sent as before.
    await using unsealed = await renderChat({
      mode: "unmasked",
      control: { kind: "choose", mode: "unmasked", deidentifies: true, sealed: false },
      onSent,
    });
    expect(unsealed.getByText(sealedSentence).query()).toBeNull();
    await press(unsealed.getByRole("button", { name: "Send" }));
    expect(onSent).toHaveBeenCalledOnce();
  });
});

describe("an AI tool that cannot be de-identified on this computer", () => {
  const unable: ToolConfinement = { kind: "notConfinable", reason: "notProven" };

  it("does not send a Masked message, says why, and offers the two ways on", async () => {
    setServer(null);
    const onSent = vi.fn();
    const onSendUnmasked = vi.fn();
    const onChooseTool = vi.fn();
    await using screen = await renderChat({
      sent: false,
      prompt: "summarise @Settlement.docx",
      confinement: unable,
      control: { kind: "choose", mode: "masked", deidentifies: false, sealed: false },
      onSent,
      onSendUnmasked,
      onChooseTool,
    });
    await press(screen.getByRole("button", { name: "Send" }));
    expect(onSent).not.toHaveBeenCalled();
    await expect
      .element(
        screen.getByText(
          "OpenCode cannot be used in a Masked or Redacted chat yet: it has not been tested on the kind of computer this chat runs on.",
        ),
      )
      .toBeVisible();
    await press(screen.getByRole("button", { name: "Choose another AI tool" }));
    expect(onChooseTool).toHaveBeenCalledOnce();
    await press(screen.getByRole("button", { name: "Send this chat Unmasked" }));
    expect(onSendUnmasked).toHaveBeenCalledOnce();
  });

  it("sends once the chat is Unmasked, or while de-identification is off", async () => {
    for (const props of [
      { mode: "unmasked" as const },
      { status: privacy({ mode: "off", active: false }) },
    ]) {
      setServer(null);
      const onSent = vi.fn();
      await using screen = await renderChat({ sent: false, confinement: unable, onSent, ...props });
      expect(screen.getByText(/cannot be used in a Masked or Redacted chat/).query()).toBeNull();
      await press(screen.getByRole("button", { name: "Send" }));
      expect(onSent).toHaveBeenCalledOnce();
    }
  });

  it("leaves the decision to the computer a chat runs on, and holds the next message once it has refused one", async () => {
    setServer(copyStatus());
    const onSent = vi.fn();
    const onSendUnmasked = vi.fn();
    // That computer's settings are not known here: the message goes, and it decides.
    await using screen = await renderChat({
      status: null,
      confinement: unable,
      control: { kind: "readOnly", mode: "masked" },
      onSent,
      onSendUnmasked,
    });
    await press(screen.getByRole("button", { name: "Send" }));
    expect(onSent).toHaveBeenCalledOnce();

    // It refused the turn: the same state as at home, with the same sentence and the same ways on.
    await using refused = await renderChat({
      status: null,
      confinement: { kind: "notConfinable", reason: "refused" },
      control: { kind: "readOnly", mode: "masked" },
      onSent,
      onSendUnmasked,
    });
    await press(refused.getByRole("button", { name: "Send" }));
    expect(onSent).toHaveBeenCalledOnce();
    await expect
      .element(
        refused.getByText(
          "OpenCode cannot be used in a Masked or Redacted chat on the computer this chat runs on.",
        ),
      )
      .toBeVisible();
    await press(refused.getByRole("button", { name: "Send this chat Unmasked" }));
    expect(onSendUnmasked).toHaveBeenCalledOnce();
  });
});

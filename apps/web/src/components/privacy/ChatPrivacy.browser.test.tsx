import type { ToolConfinement } from "@t3tools/client-runtime/state/chat-copy";
import type { PrivacyStatus, PrivacyTurnRecord } from "@t3tools/contracts";
import { EnvironmentId, ProjectId, ProviderDriverKind, RunId, ThreadId } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import type { Locator } from "vite-plus/test/browser";

import { toastManager } from "~/components/ui/toast";
import { fileNameInText } from "~/lib/fileNameText";

import { AppAtomRegistryProvider } from "~/rpc/atomRegistry";

import { render } from "../../../test/render";
import { ChatPrivacyStatus } from "./ChatPrivacyStatus";
import { TurnPrivacyLine } from "./TurnPrivacy";
import { UnmaskedWarningHost } from "./UnmaskedWarningHost";

const client = vi.hoisted(() => ({
  fetchSealedTurn: vi.fn(),
  fetchTurnValues: vi.fn(),
  readPrivacyStatus: vi.fn(),
  setPrivacyPreference: vi.fn(),
  usePrivacyStatus: vi.fn(),
  useSealedDocuments: vi.fn(),
}));
vi.mock("~/privacy/privacyClient", () => client);
const commands = vi.hoisted(() => ({ setThreadMode: vi.fn() }));
vi.mock("~/state/threads", () => ({ threadEnvironment: { setPrivacyMode: {} } }));
vi.mock("~/state/use-orchestration-command", () => ({
  useOrchestrationCommand: () => commands.setThreadMode,
}));
const entities = vi.hoisted(() => ({
  useQuietThreadShell: vi.fn(),
  useThreadRunPrivacy: vi.fn(),
}));
vi.mock("~/state/entities", () => entities);
const environments = vi.hoisted(() => ({ usePrimaryEnvironmentId: vi.fn() }));
vi.mock("~/state/environments", () => environments);
// The chat's copy as its server last said: null where a test has no server to ask.
const copy = vi.hoisted(() => ({ useChatCopyStatus: vi.fn(), useOpenChatFiles: vi.fn() }));
vi.mock("~/privacy/chatCopy", () => copy);

const environmentId = EnvironmentId.make("environment-here");
const threadRef = { environmentId, threadId: ThreadId.make("thread-1") };
const runId = RunId.make("run-1");
const projectId = ProjectId.make("project-1");

const status = (overrides: Partial<PrivacyStatus> = {}): PrivacyStatus => ({
  mode: "cloud",
  active: true,
  accountLabel: "person@example.com",
  endpoint: null,
  vaultSize: 4,
  problem: null,
  profileAnswered: true,
  ...overrides,
});

// A turn in a de-identified copy. Cast, so the fixture outlives the record's request counts,
// which the server is dropping.
const MASKED = {
  state: "masked",
  replaced: [
    { kind: "PERSON", count: 1 },
    { kind: "IBAN", count: 1 },
  ],
  refused: 0,
  withheld: 0,
  copy: { files: 3, carried: 2, held: 0 },
} as unknown as PrivacyTurnRecord;

const CONFINABLE: ToolConfinement = { kind: "confinable" };

const press = async (locator: Locator) => {
  await expect.element(locator).toBeInTheDocument();
  (locator.element() as HTMLElement).click();
};

const setup = (privacy: PrivacyStatus, record?: PrivacyTurnRecord) => {
  for (const mock of [
    ...Object.values(client),
    ...Object.values(entities),
    ...Object.values(commands),
  ]) {
    mock.mockReset();
  }
  client.setPrivacyPreference.mockResolvedValue(undefined);
  commands.setThreadMode.mockResolvedValue(AsyncResult.success(undefined));
  copy.useChatCopyStatus.mockReset();
  copy.useChatCopyStatus.mockReturnValue(null);
  copy.useOpenChatFiles.mockReset();
  copy.useOpenChatFiles.mockReturnValue(null);
  environments.usePrimaryEnvironmentId.mockReturnValue(environmentId);
  client.usePrivacyStatus.mockReturnValue({ kind: "ready", status: privacy });
  client.useSealedDocuments.mockReturnValue(null);
  entities.useQuietThreadShell.mockReturnValue({ projectId });
  entities.useThreadRunPrivacy.mockReturnValue(
    record === undefined ? [] : [{ runId, privacy: record }],
  );
};

describe("the badge under a turn and its detail", () => {
  it("says a turn ran in a copy, and shows a real value only once asked", async () => {
    setup(status(), MASKED);
    client.fetchTurnValues.mockResolvedValue([
      { token: "DOE_PERSON_FBJD2", kind: "PERSON", value: "Khalid Al-Otaibi", sealed: false },
      { token: "DOE_IBAN_K7QW3", kind: "IBAN", value: "SA4420000001234567891234", sealed: true },
    ]);
    await using screen = await render(
      <TurnPrivacyLine threadRef={threadRef} runId={runId} environmentId={environmentId} />,
    );
    const badge = screen.getByRole("button", {
      name: "Your AI worked on a de-identified copy",
    });
    // The badge is the chat's own word and no number: the turn's count leaves out what was
    // replaced in Word, Excel, PowerPoint and PDF files. The sentence is its name and tooltip.
    await expect.element(badge).toHaveTextContent("Masked");
    expect(badge.element().textContent).not.toMatch(/\d/u);
    await press(badge);
    await expect.element(screen.getByText("Privacy in this turn")).toBeInTheDocument();
    // Counts by kind are on the turn; the values are not read until the person asks.
    await expect.element(screen.getByText("People 1")).toBeInTheDocument();
    // The turn ran in a copy: what the AI could reach, and what became of its work.
    await expect
      .element(screen.getByText("Your AI worked on a de-identified copy"))
      .toBeInTheDocument();
    await expect
      .element(screen.getByText("2 changes carried to your folder, with your real values"))
      .toBeInTheDocument();
    expect(client.fetchTurnValues).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toContain("Khalid");

    await press(screen.getByRole("button", { name: "Show real values" }));
    await expect.element(screen.getByText("Khalid Al-Otaibi")).toBeInTheDocument();
    await expect.element(screen.getByText("DOE_PERSON_FBJD2")).toBeInTheDocument();
    await expect.element(screen.getByText("Sealed file")).toBeInTheDocument();
    expect(client.fetchTurnValues).toHaveBeenCalledExactlyOnceWith(runId);

    await press(screen.getByRole("button", { name: "Hide real values" }));
    await expect.element(screen.getByText("Khalid Al-Otaibi")).not.toBeInTheDocument();
  });

  it("leads from a turn that ran in a copy to the chat's files, where each is reviewed", async () => {
    setup(status(), MASKED);
    const line = () => (
      <TurnPrivacyLine threadRef={threadRef} runId={runId} environmentId={environmentId} />
    );
    const badge = { name: "Your AI worked on a de-identified copy" };
    {
      // No list of files on screen, or no copy the server knows of: nothing to lead to.
      await using bare = await render(line());
      await press(bare.getByRole("button", badge));
      await expect.element(bare.getByText("Privacy in this turn")).toBeInTheDocument();
      expect(document.querySelector("[data-working-copy-review]")).toBeNull();
    }

    const open = vi.fn();
    copy.useOpenChatFiles.mockReturnValue({ open });
    copy.useChatCopyStatus.mockReturnValue({
      threadId: threadRef.threadId,
      active: true,
      mode: "masked",
      items: [],
      attached: 0,
      withheld: [],
      held: [],
      approval: false,
      progress: null,
    });
    await using screen = await render(line());
    await press(screen.getByRole("button", badge));
    await press(screen.getByRole("button", { name: "Review chat files" }));
    expect(open).toHaveBeenCalledOnce();
    // The turn's detail closes, so the list of files is not opened behind it.
    await expect.element(screen.getByText("Privacy in this turn")).not.toBeInTheDocument();
  });

  it("names the sealed files the turn asked about, and lists the answers that reached the AI", async () => {
    const sealedFiles = { asked: ["DOC_1", "DOC_2"], askedCount: 2, clear: 1 };
    setup(status(), { ...MASKED, sealedFiles });
    client.useSealedDocuments.mockReturnValue({
      documents: [{ handle: "DOC_1", name: "lease.pdf" }],
      outputs: [],
      clear: { mostOnOneDocument: 1, perDocument: 40 },
    });
    client.fetchSealedTurn.mockResolvedValue({
      asked: [
        // A record made before labels has none; a later one says what the AI company was told.
        { handle: "DOC_1", name: "lease.pdf" },
        {
          handle: "DOC_2",
          name: "Sara_AlDossari_payroll.csv",
          label: "DOE_PERSON_K2M4P_payroll.csv",
        },
      ],
      answers: [
        {
          at: "2026-11-24T09:00:00.000Z",
          handle: "DOC_1",
          document: "lease.pdf",
          asked: "overdue: is the rent overdue?",
          kind: "yes",
          value: null,
        },
      ],
    });
    await using screen = await render(
      <TurnPrivacyLine threadRef={threadRef} runId={runId} environmentId={environmentId} />,
    );
    // DOC_2 was unsealed since, so the badge knows it by its handle; the turn's record has its name.
    const badge = screen.getByRole("button", {
      // Each name is kept left to right inside the sentence, whichever way the sentence runs.
      name: `Your AI worked on a de-identified copy · 2 sealed files asked: ${fileNameInText("lease.pdf")}, ${fileNameInText("DOC_2")} · 1 answer reached your AI as it is`,
    });
    // On the badge the sealed files are a lock and their number; the names are on hover.
    await expect.element(badge).toHaveTextContent("Masked2");
    expect(screen.container.querySelector("[data-turn-sealed-asked]")?.textContent).toBe("2");
    await press(badge);
    await expect.element(screen.getByText("Sara_AlDossari_payroll.csv")).toBeInTheDocument();
    // Each file is a lock and its own name, with the handle the AI was told after them.
    const asked = [...document.querySelectorAll("li")].filter((row) =>
      row.textContent?.includes("Sara_AlDossari_payroll.csv"),
    )[0] as HTMLElement;
    const [lock, name, handle] = [
      asked.querySelector("svg"),
      asked.querySelector(".file-name"),
      asked.querySelector("code"),
    ].map((part) => part?.getBoundingClientRect());
    expect(handle && asked.querySelector("code")?.textContent).toBe("DOC_2");
    expect(lock?.right).toBeLessThanOrEqual((name?.left ?? 0) + 1);
    expect(name?.right).toBeLessThanOrEqual((handle?.left ?? 0) + 1);
    // Beside the file's own name, which stays on this computer, the name that was sent for it.
    await expect.element(screen.getByText("DOE_PERSON_K2M4P_payroll.csv")).toBeInTheDocument();
    // Said once: a locator that found the line twice would not resolve.
    await expect.element(screen.getByText(/Your AI company was told:/)).toBeInTheDocument();
    await expect.element(screen.getByText("overdue: is the rent overdue?")).toBeInTheDocument();
    await expect.element(screen.getByText("Yes", { exact: true })).toBeInTheDocument();
    expect(client.fetchSealedTurn).toHaveBeenCalledExactlyOnceWith(projectId, runId);
  });

  it("shows a chat on another computer the handles and the counts, and reads nothing here", async () => {
    setup(status(), {
      ...MASKED,
      sealedFiles: { asked: ["DOC_1"], askedCount: 1, clear: 1 },
    });
    environments.usePrimaryEnvironmentId.mockReturnValue(EnvironmentId.make("another-computer"));
    await using screen = await render(
      <TurnPrivacyLine threadRef={threadRef} runId={runId} environmentId={environmentId} />,
    );
    await press(
      screen.getByRole("button", {
        name: `1 sealed file asked: ${fileNameInText("DOC_1")}`,
        exact: false,
      }),
    );
    await expect
      .element(screen.getByText("File names and answers stay on the computer this chat runs on."))
      .toBeInTheDocument();
    expect(client.fetchSealedTurn).not.toHaveBeenCalled();
    expect(client.useSealedDocuments).toHaveBeenCalledWith(null);
  });

  it("says nothing for a turn that has no record", async () => {
    setup(status());
    await using screen = await render(
      <TurnPrivacyLine threadRef={threadRef} runId={runId} environmentId={environmentId} />,
    );
    expect(screen.container.querySelector("[data-turn-privacy]")).toBeNull();
  });
});

describe("the status beside the message box", () => {
  const onOpenFiles = vi.fn();
  const chip = (driver: string, compact = false, confinement: ToolConfinement = CONFINABLE) => (
    <ChatPrivacyStatus
      environmentId={environmentId}
      threadRef={threadRef}
      projectId={projectId}
      driver={ProviderDriverKind.make(driver)}
      confinement={confinement}
      toolName={driver === "opencode" ? "OpenCode" : "Claude"}
      compact={compact}
      onOpenFiles={onOpenFiles}
    />
  );

  it("follows the setting both ways, and keeps its words when it is a warning", async () => {
    setup(status({ mode: "off", active: false }));
    await using screen = await render(chip("claudeAgent", true));
    const trigger = screen.getByRole("button", { name: "Privacy of this chat: Unmasked" });
    // Narrow, and still labelled: an unlabelled warning is too easy to miss before Send.
    await expect.element(trigger).toHaveTextContent("Unmasked");
    await press(trigger);
    await expect
      .element(
        screen.getByText("De-identification is off. This chat reaches Anthropic as written."),
      )
      .toBeInTheDocument();
    // The chat shows the truth and says where it is decided; it offers no mode it cannot deliver.
    await expect
      .element(screen.getByText("That is set in Privacy settings, not in this chat."))
      .toBeInTheDocument();
    await expect.element(screen.getByRole("radio", { name: /^Unmasked/ })).toBeChecked();
    await expect.element(screen.getByRole("radio", { name: /^Masked/ })).toBeDisabled();
    await expect.element(screen.getByRole("radio", { name: /^Redacted/ })).toBeDisabled();

    // Turned back on in Settings: the same chat reads De-identified again.
    client.usePrivacyStatus.mockReturnValue({ kind: "ready", status: status() });
    await screen.rerender(chip("claudeAgent", true));
    const masked = screen.getByRole("button", { name: "Privacy of this chat: Masked" });
    await expect.element(masked).toBeInTheDocument();
    await expect.element(masked).toHaveTextContent("");
    // Without sealed files, the open popover says what still reaches the AI company.
    await expect
      .element(
        screen.getByText(
          "Amounts, dates and wording still reach Anthropic. Seal a file to keep it away.",
        ),
      )
      .toBeInTheDocument();

    // The popover leads to the list of files the AI has in this chat.
    await press(screen.getByRole("button", { name: "Files your AI can see" }));
    expect(onOpenFiles).toHaveBeenCalledOnce();
  });

  it("offers the three modes for any tool, and says which are not sent with one that cannot be de-identified", async () => {
    setup(status({ unmaskedWarningRead: true }));
    // A tool other than Claude and Codex gets the same three modes.
    await using screen = await render(chip("opencode"));
    const modes = screen.getByRole("group", { name: "How this chat is sent" });
    await expect
      .element(modes.getByRole("button", { name: "Masked" }))
      .toHaveAttribute("aria-pressed", "true");
    await expect.element(modes.getByRole("button", { name: "Redacted" })).toBeEnabled();
    expect(screen.container.querySelector("[data-not-sent]")).toBeNull();

    // The server says this computer cannot de-identify the tool: the chat is held, and says why.
    await screen.rerender(
      chip("opencode", false, { kind: "notConfinable", reason: "operatingSystem" }),
    );
    const held = screen.getByRole("button", { name: "Privacy of this chat: Held" });
    await expect.element(held).toHaveAttribute("data-chat-privacy-status", "notSending");
    await expect.element(held).toHaveTextContent("Held");
    // Masked and Redacted stay on show, marked as not sent; Unmasked is the one that works.
    await expect
      .element(modes.getByRole("button", { name: "Masked" }))
      .toHaveAttribute("data-not-sent", "true");
    await expect
      .element(modes.getByRole("button", { name: "Redacted" }))
      .toHaveAttribute("data-not-sent", "true");
    expect(
      modes.getByRole("button", { name: "Unmasked" }).element().dataset.notSent,
    ).toBeUndefined();
    await press(held);
    await expect
      .element(
        screen.getByText(
          "OpenCode cannot be used in a Masked or Redacted chat on the operating system of the computer this chat runs on.",
        ),
      )
      .toBeInTheDocument();
    await expect
      .element(
        screen.getByRole("radio", {
          name: /^Masked.*Not sent with the AI tool you chose/,
        }),
      )
      .toBeInTheDocument();
    await press(modes.getByRole("button", { name: "Unmasked" }));
    expect(commands.setThreadMode).toHaveBeenCalledWith({
      environmentId,
      input: { threadId: threadRef.threadId, privacyMode: "unmasked" },
    });
  });

  it("offers the three modes beside the message box, and in the chip's menu where it is narrow", async () => {
    setup(status({ unmaskedWarningRead: true }));
    await using screen = await render(chip("claudeAgent"));
    const modes = screen.getByRole("group", { name: "How this chat is sent" });
    await expect
      .element(modes.getByRole("button", { name: "Masked" }))
      .toHaveAttribute("aria-pressed", "true");
    await press(modes.getByRole("button", { name: "Redacted" }));
    // The thread's server holds the mode, and the choice is kept for the next new chat.
    expect(commands.setThreadMode).toHaveBeenCalledWith({
      environmentId,
      input: { threadId: threadRef.threadId, privacyMode: "redacted" },
    });
    expect(client.setPrivacyPreference).toHaveBeenCalledWith({
      kind: "chatMode",
      mode: "redacted",
    });

    // The server's answer arrives: Unmasked is tinted, so it is seen before Send.
    entities.useQuietThreadShell.mockReturnValue({ projectId, privacyMode: "unmasked" });
    await screen.rerender(chip("claudeAgent"));
    await expect
      .element(screen.getByRole("button", { name: "Privacy of this chat: Unmasked" }))
      .toHaveAttribute("data-chat-privacy-status", "notMasked");
    await expect
      .element(modes.getByRole("button", { name: "Unmasked" }))
      .toHaveAttribute("aria-pressed", "true");

    // Narrow: one chip that says the mode, with the three in its menu.
    await screen.rerender(chip("claudeAgent", true));
    expect(screen.container.querySelector("[data-chat-privacy-modes]")).toBeNull();
    const narrow = screen.getByRole("button", { name: "Privacy of this chat: Unmasked" });
    await expect.element(narrow).toHaveTextContent("Unmasked");
    await press(narrow);
    await expect
      .element(
        screen.getByText("Each message sends this chat's earlier messages again, as written."),
      )
      .toBeInTheDocument();
    await press(screen.getByRole("radio", { name: /^Masked/ }));
    expect(commands.setThreadMode).toHaveBeenLastCalledWith({
      environmentId,
      input: { threadId: threadRef.threadId, privacyMode: "masked" },
    });
  });

  it("keeps the mode while changes of the AI wait, and says what to do first", async () => {
    setup(status({ unmaskedWarningRead: true }));
    // The server refuses a change of mode then: it would lose what is waiting.
    copy.useChatCopyStatus.mockReturnValue({ held: [{ id: "h1" }] });
    await using screen = await render(chip("claudeAgent"));
    const modes = screen.getByRole("group", { name: "How this chat is sent" });
    await expect.element(modes.getByRole("button", { name: "Masked" })).toBeEnabled();
    const unmasked = modes.getByRole("button", { name: "Unmasked" });
    await expect.element(unmasked).toBeDisabled();
    await expect
      .element(unmasked)
      .toHaveAttribute("title", "Apply or discard the changes that are waiting for you first.");
    expect(commands.setThreadMode).not.toHaveBeenCalled();

    // Settled: the three modes are offered again.
    copy.useChatCopyStatus.mockReturnValue({ held: [] });
    await screen.rerender(chip("claudeAgent"));
    await expect.element(unmasked).toBeEnabled();
  });

  it("asks once before the first unmasked chat, and changes nothing until the person agrees", async () => {
    setup(status());
    const page = () => (
      <AppAtomRegistryProvider>
        {chip("claudeAgent")}
        <UnmaskedWarningHost />
      </AppAtomRegistryProvider>
    );
    await using screen = await render(page());
    const unmasked = screen
      .getByRole("group", { name: "How this chat is sent" })
      .getByRole("button", { name: "Unmasked" });
    await press(unmasked);
    await expect.element(screen.getByText("Send this chat unmasked?")).toBeInTheDocument();
    // An existing chat: the next message sends what came before, as written.
    await expect
      .element(
        screen.getByText(
          "Your next message sends this chat's earlier messages again, as written, to Anthropic.",
        ),
      )
      .toBeInTheDocument();
    expect(commands.setThreadMode).not.toHaveBeenCalled();

    await press(screen.getByRole("button", { name: "Keep it masked" }));
    await expect.element(screen.getByText("Send this chat unmasked?")).not.toBeInTheDocument();
    expect(commands.setThreadMode).not.toHaveBeenCalled();
    expect(client.setPrivacyPreference).not.toHaveBeenCalled();

    await press(unmasked);
    await press(screen.getByRole("button", { name: "Switch to Unmasked" }));
    expect(client.setPrivacyPreference).toHaveBeenCalledWith({ kind: "unmaskedWarningRead" });
    expect(commands.setThreadMode).toHaveBeenCalledWith({
      environmentId,
      input: { threadId: threadRef.threadId, privacyMode: "unmasked" },
    });

    // The server remembers it was read: the next time there is no question.
    client.usePrivacyStatus.mockReturnValue({
      kind: "ready",
      status: status({ unmaskedWarningRead: true }),
    });
    commands.setThreadMode.mockClear();
    await screen.rerender(page());
    await press(unmasked);
    expect(commands.setThreadMode).toHaveBeenCalledTimes(1);
    await expect.element(screen.getByText("Send this chat unmasked?")).not.toBeInTheDocument();
  });

  it("speaks only through the chat's own turns when the chat runs on another computer", async () => {
    setup(status());
    environments.usePrimaryEnvironmentId.mockReturnValue(EnvironmentId.make("another-computer"));
    await using screen = await render(chip("claudeAgent"));
    // No turn yet: this computer's settings say nothing about that one.
    expect(screen.container.querySelector("[data-chat-privacy-status]")).toBeNull();

    entities.useThreadRunPrivacy.mockReturnValue([
      { runId, privacy: { state: "unmasked", reason: "off" } },
    ]);
    await screen.rerender(chip("claudeAgent"));
    await expect
      .element(screen.getByRole("button", { name: "Privacy of this chat: Unmasked" }))
      .toBeInTheDocument();
    // That computer's settings are not known here: the mode is shown, not offered.
    expect(screen.container.querySelector("[data-chat-privacy-modes]")).toBeNull();
  });

  it("refuses Unmasked in a folder with sealed files, says why, and offers it again once unsealed", async () => {
    const sentence =
      "Unmasked mode is unavailable while this folder has sealed files, because it lets your AI access your computer freely. Use Masked or Redacted, or unseal them first.";
    setup(status({ unmaskedWarningRead: true, sealedDocuments: 1 }));
    client.useSealedDocuments.mockReturnValue({
      documents: [{ handle: "DOC_1" }],
      outputs: [],
      clear: { mostOnOneDocument: 0, perDocument: 40 },
    });
    using toasts = vi.spyOn(toastManager, "add");
    await using screen = await render(chip("claudeAgent"));
    const modes = screen.getByRole("group", { name: "How this chat is sent" });
    const unmasked = modes.getByRole("button", { name: "Unmasked" });
    await expect.element(unmasked).toHaveAttribute("title", sentence);
    await press(unmasked);
    expect(commands.setThreadMode).not.toHaveBeenCalled();
    expect(client.setPrivacyPreference).not.toHaveBeenCalled();
    expect(toasts).toHaveBeenLastCalledWith(expect.objectContaining({ title: sentence }));
    await press(modes.getByRole("button", { name: "Redacted" }));
    expect(commands.setThreadMode).toHaveBeenLastCalledWith({
      environmentId,
      input: { threadId: threadRef.threadId, privacyMode: "redacted" },
    });

    // A chat that was Unmasked before the file was sealed is held, and says why.
    entities.useQuietThreadShell.mockReturnValue({ projectId, privacyMode: "unmasked" });
    await screen.rerender(chip("claudeAgent"));
    await expect
      .element(screen.getByRole("button", { name: "Privacy of this chat: Held" }))
      .toHaveAttribute("data-chat-privacy-status", "notSending");
    // Its popover gives the reason once, on the Unmasked option, not again under the options.
    await press(screen.getByRole("button", { name: "Privacy of this chat: Held" }));
    await expect
      .element(screen.getByRole("radio", { name: /^Unmasked.*unavailable while this folder/ }))
      .toBeInTheDocument();
    expect(screen.getByText(sentence).elements()).toHaveLength(1);

    // The last sealed file is unsealed: Unmasked is offered there again.
    entities.useQuietThreadShell.mockReturnValue({ projectId });
    client.useSealedDocuments.mockReturnValue(null);
    client.usePrivacyStatus.mockReturnValue({
      kind: "ready",
      status: status({ unmaskedWarningRead: true, sealedDocuments: 0 }),
    });
    await screen.rerender(chip("claudeAgent"));
    await press(modes.getByRole("button", { name: "Unmasked" }));
    expect(commands.setThreadMode).toHaveBeenLastCalledWith({
      environmentId,
      input: { threadId: threadRef.threadId, privacyMode: "unmasked" },
    });
  });

  it("puts what sealed files cost in the popover, not in a notice above the message box", async () => {
    setup(status({ sealedDocuments: 2 }));
    client.useSealedDocuments.mockReturnValue({
      documents: [{ handle: "DOC_1" }, { handle: "DOC_2" }],
      outputs: [],
      clear: { mostOnOneDocument: 0, perDocument: 40 },
    });
    await using screen = await render(chip("claudeAgent"));
    const trigger = screen.getByRole("button", { name: "Privacy of this chat: Masked" });
    await press(trigger);
    await expect
      .element(
        screen.getByText("2 sealed files here. Work on them is slower and runs no commands."),
      )
      .toBeInTheDocument();
  });
});

import type { ConfinementRefusal } from "@t3tools/client-runtime/state/chat-copy";
import {
  EnvironmentId,
  type PrivacySealedListing,
  type PrivacyStatus,
  ThreadId,
  type ServerProvider,
  UNMASKED_SEALED_REFUSAL,
  type WorkingCopyStatus,
} from "@t3tools/contracts";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Cause from "effect/Cause";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import arabicCatalog from "../../i18n/translations/ar.json" with { type: "json" };
import englishCatalog from "../../i18n/translations/en.json" with { type: "json" };

interface AlertButton {
  readonly text: string;
  readonly onPress?: () => void;
}

// The computer the chat runs on, as this phone reads it, and what the phone asks of it.
const { Slot, computer, alerts } = vi.hoisted(() => ({
  Slot: ({ children }: { children?: ReactNode }) => children,
  computer: {
    status: null as WorkingCopyStatus | null,
    refusal: null as ConfinementRefusal | null,
    previews: {} as Record<string, { before: string | null; after: string | null }>,
    settle: vi.fn(),
    setPrivacyMode: vi.fn(),
    // The chat as the computer lists it, that computer's privacy, and its folder's files.
    chatMode: "masked" as "masked" | "redacted" | "unmasked",
    privacy: null as PrivacyStatus | null,
    sealedListing: null as PrivacySealedListing | null,
    setPreference: vi.fn(),
    mayChangeFiles: false,
    addFiles: vi.fn(),
    removeFiles: vi.fn(),
    found: [] as Array<{ path: string; kind: "file" | "directory" }>,
  },
  alerts: [] as Array<{ title: string; message: string; buttons: ReadonlyArray<AlertButton> }>,
}));

vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  ScrollView: Slot,
  View: Slot,
  Pressable: ({ children, onPress }: { children?: ReactNode; onPress?: () => void }) => (
    <button data-pressable onClick={onPress}>
      {children}
    </button>
  ),
  Alert: {
    alert: (title: string, message: string, buttons: ReadonlyArray<AlertButton>) =>
      alerts.push({ title, message, buttons }),
  },
}));
// The app's language for one test: the shipped Arabic catalog, looked up by the English it stands for.
const language = vi.hoisted(() => ({ arabic: false }));
vi.mock("gt-react-native", async (original) => {
  const actual = await original<typeof import("gt-react-native")>();
  const english = (await import("../../i18n/translations/en.json")).default as Record<
    string,
    unknown
  >;
  const arabic = (await import("../../i18n/translations/ar.json")).default as Record<
    string,
    unknown
  >;
  const arabicByEnglish = new Map(
    Object.entries(english).flatMap(([key, value]) =>
      typeof value === "string" && typeof arabic[key] === "string"
        ? [[value, arabic[key] as string] as const]
        : [],
    ),
  );
  return {
    ...actual,
    useMessages: () => {
      const inEnglish = actual.useMessages();
      if (!language.arabic) return inEnglish;
      return ((...input: Parameters<typeof inEnglish>) => {
        const sentence = inEnglish(...input);
        return typeof sentence === "string"
          ? (arabicByEnglish.get(sentence) ?? sentence)
          : sentence;
      }) as typeof inEnglish;
    },
  };
});
vi.mock("@react-navigation/native", () => ({ useNavigation: () => ({ goBack: () => {} }) }));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("../../state/chat-copy", () => ({
  useChatCopyStatus: () => computer.status,
  useThreadConfinementRefusal: () => computer.refusal,
  useThreadSealedRefusal: () => false,
  useHeldPreview: (_thread: unknown, id: string) => {
    const preview = computer.previews[id];
    return preview === undefined
      ? { kind: "loading" }
      : { kind: "shown", preview: { ...preview, truncated: false } };
  },
  useSettleHeldChanges: () => ({ allowed: true, settle: computer.settle }),
  useChatFilesUpdate: () => ({
    allowed: computer.mayChangeFiles,
    add: computer.addFiles,
    remove: computer.removeFiles,
  }),
}));
vi.mock("../../state/entities", () => ({
  useThreadShell: () => ({
    projectId: "project-1",
    privacyMode: computer.chatMode,
    modelSelection: { instanceId: "pi-1" },
    runtime: null,
  }),
  useProject: () => ({ workspaceRoot: "/work/case" }),
  useEnvironmentServerConfig: () => null,
}));
vi.mock("../../state/privacy", async () => {
  const { Atom } = await import("effect/reactivity");
  const noChoice = Atom.make<"masked" | "redacted" | "unmasked" | null>(null);
  return {
    draftChatModeAtom: () => noChoice,
    usePrivacyStatus: () => ({
      status: computer.privacy,
      loading: false,
      error: null,
      refresh: () => {},
    }),
    usePrivacyActions: () => ({ setPreference: computer.setPreference }),
    useSealedListing: () => computer.sealedListing,
  };
});
vi.mock("../../state/session", () => ({ useEnvironmentScope: () => true }));
vi.mock("../../state/queries", () => ({
  useComposerPathSearch: (target: { query: string | null }) => ({
    entries: target.query === null ? [] : computer.found,
    error: null,
    isPending: false,
  }),
}));
// Sealing reads a file from the phone's own storage: it has a test of its own.
vi.mock("../privacy/SealFromPhone", () => ({ SealFromPhone: () => null }));
vi.mock("../../components/ui/ListSection", () => ({
  ListSection: (props: { title?: string; footer?: string; children?: ReactNode }) => (
    <section>
      <h3>{props.title}</h3>
      {props.children}
      <p>{props.footer}</p>
    </section>
  ),
}));
vi.mock("../../components/ui/ListChoiceRow", () => ({
  ListChoiceRow: (props: {
    label: string;
    description?: string;
    selected: boolean;
    disabled?: boolean;
    onPress: () => void;
  }) => (
    <button
      data-mode
      aria-pressed={props.selected}
      aria-description={props.description}
      disabled={props.disabled}
      onClick={props.onPress}
    >
      {props.label}
    </button>
  ),
}));
vi.mock("../../state/threads", () => ({ threadEnvironment: { setPrivacyMode: {} } }));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: () => computer.setPrivacyMode,
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: Slot,
  AppTextInput: (props: {
    accessibilityLabel: string;
    value: string;
    onChangeText: (value: string) => void;
  }) => (
    <input
      aria-label={props.accessibilityLabel}
      value={props.value}
      onChange={(event) => props.onChangeText(event.target.value)}
    />
  ),
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/SheetHeader", () => ({ SheetHeader: () => null }));
vi.mock("../../components/ui/ScreenContent", () => ({ ScreenContent: Slot }));
vi.mock("../../components/ui/Button", () => ({
  Button: (props: { label: string; disabled?: boolean; onPress?: () => void }) => (
    <button disabled={props.disabled} onClick={props.onPress}>
      {props.label}
    </button>
  ),
}));

import { ChatCopyNotices } from "./ChatCopyNotices";
import { ThreadPrivacySheet } from "./ThreadPrivacySheet";

const environmentId = EnvironmentId.make("computer");
const threadId = ThreadId.make("thread-1");
const threadRef = { environmentId, threadId };

const copyStatus = (fields: Partial<WorkingCopyStatus> = {}): WorkingCopyStatus => ({
  threadId,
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

const held = (
  fields: Partial<WorkingCopyStatus["held"][number]>,
): WorkingCopyStatus["held"][number] => ({
  id: "h1",
  kind: "edited",
  path: "notes/claim.md",
  from: null,
  reason: "approval",
  appliable: true,
  savable: false,
  ...fields,
});

const mount = async (ui: () => ReactNode) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  const render = () => act(() => root.render(ui()));
  await render();
  const press = async (label: string) => {
    const button = [...container.querySelectorAll("button")].find(
      (candidate) => candidate.textContent === label,
    );
    if (button === undefined) throw new Error(`no button "${label}"`);
    await act(async () => button.click());
  };
  const type = async (label: string, text: string) => {
    const input = container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
    if (input === null) throw new Error(`no field "${label}"`);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  return {
    container,
    render,
    press,
    type,
    [Symbol.dispose]: () => {
      act(() => root.unmount());
      vi.unstubAllGlobals();
    },
  };
};

const reset = () => {
  language.arabic = false;
  computer.status = null;
  computer.refusal = null;
  computer.previews = {};
  computer.settle.mockReset();
  computer.setPrivacyMode.mockReset();
  computer.chatMode = "masked";
  computer.privacy = null;
  computer.sealedListing = null;
  computer.setPreference.mockReset();
  computer.mayChangeFiles = false;
  computer.addFiles.mockReset();
  computer.removeFiles.mockReset();
  computer.found = [];
  alerts.length = 0;
};

/** A computer where de-identification is set up and running. */
const privacyOn = (fields: Partial<PrivacyStatus> = {}): PrivacyStatus => ({
  mode: "cloud",
  active: true,
  accountLabel: "+966 5•• ••• 123",
  endpoint: null,
  vaultSize: 4,
  problem: null,
  profileAnswered: true,
  ...fields,
});

const sheet = () => <ThreadPrivacySheet route={{ params: { environmentId, threadId } }} />;

it("shows the changes that wait with their previews, and applies them from the phone", async () => {
  reset();
  const lease = held({ id: "lease", path: "contracts/lease.txt", savable: true });
  const scan = held({
    id: "scan",
    kind: "created",
    path: "scan.pdf",
    reason: "document",
    appliable: false,
    savable: true,
  });
  const claim = held({ id: "claim", reason: "changedUnderneath", savable: true });
  computer.status = copyStatus({ held: [lease, scan, claim], approval: true });
  computer.previews = {
    lease: { before: "Rent is paid monthly.", after: "Rent is paid quarterly." },
  };
  computer.settle.mockResolvedValue({ ok: true, done: [], stillWaiting: [] });
  using view = await mount(sheet);
  expect(view.container.textContent).toContain("3 changes are waiting for you");
  expect(view.container.textContent).toContain(
    "Your AI wants to make this change. Nothing in your folder changes until you approve it.",
  );
  // Each change offers what the computer allows: no "use it" for a file it cannot restore.
  const labels = [...view.container.querySelectorAll("button")].map((b) => b.textContent);
  expect(labels.filter((label) => label === "Use the AI's version")).toHaveLength(2);
  expect(labels.filter((label) => label === "Save as a new file")).toHaveLength(3);
  expect(labels).toContain("Keep my version");

  // The preview is read when the person opens it, with their real values.
  expect(view.container.textContent).not.toContain("Rent is paid quarterly.");
  await view.press("Show the change");
  expect(view.container.textContent).toContain("Rent is paid monthly.");
  expect(view.container.textContent).toContain("Rent is paid quarterly.");

  // Apply all asks for the ones that can be applied; the computer says which it carried out.
  const leaseChange = expect.objectContaining({ id: "lease" });
  const claimChange = expect.objectContaining({ id: "claim" });
  computer.settle.mockImplementation(async () => {
    // The computer keeps the record of what was done, for this phone and every other device.
    computer.status = copyStatus({
      held: [scan, claim],
      approval: true,
      settled: [
        {
          id: "lease",
          kind: "edited",
          path: "contracts/lease.txt",
          from: null,
          reason: "approval",
          resolution: "apply",
          savedAs: null,
          at: "2026-11-28T20:00:00.000Z",
        },
      ],
    });
    return {
      ok: true,
      done: [{ id: "lease", path: "contracts/lease.txt" }],
      stillWaiting: [{ id: "claim", path: "notes/claim.md" }],
    };
  });
  await view.press("Apply all");
  expect(computer.settle).toHaveBeenCalledExactlyOnceWith([leaseChange, claimChange], "apply");
  expect(view.container.textContent).toContain("What was done with your AI's changes");
  expect(view.container.textContent).toContain(
    "lease.txt: your AI's version is now in your folder.",
  );
  // One was not written because the file changed meanwhile: that is said, not passed over.
  expect(view.container.textContent).toContain(
    "1 change was not made: something changed in your folder since. It is still waiting, and now says why.",
  );
});

it("says a waiting change's reason from its code, in the language of the app", async () => {
  reset();
  language.arabic = true;
  computer.status = copyStatus({
    held: [
      held({
        id: "name",
        reason: "name",
        appliable: false,
        where: "B4: Marta Kowalczyk, 4,000",
      }),
      // A reason a later computer may send, which this version has no sentence for.
      held({ id: "new", reason: "notYetKnown" as never }),
    ],
  });
  using view = await mount(sheet);
  // The catalog's Arabic for the reason, read from the catalog so a reviewer's rewording holds.
  const reason = arabicCatalog["04ca9457c0ddc841"];
  expect(reason).not.toBe(englishCatalog["04ca9457c0ddc841"]);
  expect(view.container.textContent).toContain(reason);
  expect(view.container.textContent).not.toContain("The file's name holds a stand-in");
  // The place the reason is about, in the person's own words, under the sentence.
  expect(view.container.textContent).toContain("B4: Marta Kowalczyk, 4,000");
  // The unknown code is still said in a sentence, the general one.
  expect(view.container.textContent).toMatch(
    /This change was not made to your files\. You decide what happens to it\.|[\u0600-\u06FF]{3,}[^.]*\.[\s\S]*$/u,
  );
});

it("asks before discarding a change from the phone, and says why one could not be settled", async () => {
  reset();
  computer.status = copyStatus({ held: [held({ id: "claim" })] });
  using view = await mount(sheet);
  await view.press("Discard the AI's version");
  expect(computer.settle).not.toHaveBeenCalled();
  expect(alerts.at(-1)?.title).toBe("Discard your AI's version of claim.md?");
  expect(alerts.at(-1)?.message).toBe(
    "Your own file stays as it is. Your AI's version is thrown away and cannot be brought back.",
  );
  // Keeping it waiting changes nothing.
  expect(alerts.at(-1)?.buttons.map((button) => button.text)).toEqual([
    "Keep it waiting",
    "Discard it",
  ]);

  computer.settle.mockResolvedValue({
    ok: false,
    failure: { _tag: "WorkingCopyError", reason: "busy" },
  });
  await act(async () => alerts.at(-1)?.buttons[1]?.onPress?.());
  expect(computer.settle).toHaveBeenCalledExactlyOnceWith(
    [expect.objectContaining({ id: "claim" })],
    "discard",
  );
  expect(view.container.textContent).toContain(
    "Your AI is working in this chat right now. Try again when it has finished.",
  );
});

it("lists what the AI can see, with what was attached and what was left out, read-only where this device may not change it", async () => {
  reset();
  computer.status = copyStatus({
    items: [
      { path: "contracts", kind: "folder", files: 12, withheld: 1 },
      { path: "scan.heic", kind: "file", files: 0, withheld: 1 },
    ],
    attached: 2,
    withheld: [
      { path: "scan.heic", reason: "unsupported" },
      { path: "contracts/locked.pdf", reason: "encrypted" },
    ],
    progress: { done: 3, total: 40 },
  });
  using view = await mount(sheet);
  const text = view.container.textContent ?? "";
  expect(text).toContain("contracts");
  expect(text).toContain("12 files, 1 left out");
  expect(text).toContain("Left out: this kind of file cannot be de-identified");
  // Files attached from the phone are counted once the computer has them.
  expect(text).toContain("2 files you attached to messages");
  expect(text).toContain("locked.pdf: it is protected with a password");
  expect(text).toContain("Preparing 3 of 40 files…");
  // This device may only read the chat: nothing here changes the list.
  expect(text).toContain("This device may not change the files of this chat.");
  expect(view.container.querySelectorAll("button:not([data-mode])")).toHaveLength(0);
  expect(view.container.querySelector("input")).toBeNull();

  computer.status = copyStatus({ active: false, mode: null });
  await view.render();
  expect(view.container.textContent).toContain("This chat is Unmasked");
});

it("names each attached file with whether it was reviewed or left out, and counts them for an older computer", async () => {
  reset();
  computer.status = copyStatus({
    attached: 2,
    attachedFiles: [
      { id: "a1", name: "lease.pdf", reviewed: true },
      { id: "a2", name: "notes.txt", reviewed: false },
      { id: "a3", name: "locked.pdf", reviewed: false, withheld: "encrypted" },
    ],
  });
  using view = await mount(sheet);
  const text = () => view.container.textContent ?? "";
  expect(text()).toContain("lease.pdfAttached · Reviewed");
  expect(text()).toContain("notes.txtAttached");
  expect(text()).not.toContain("notes.txtAttached · Reviewed");
  expect(text()).toContain("locked.pdfLeft out: it is protected with a password");
  // The names say it: the count is not repeated beside them.
  expect(text()).not.toContain("you attached to");
  expect(text()).not.toContain("Your AI has no files in this chat yet.");

  // A file that was left out is still listed when it is the only one.
  computer.status = copyStatus({
    attachedFiles: [{ id: "a3", name: "locked.pdf", reviewed: false, withheld: "encrypted" }],
  });
  await view.render();
  expect(text()).toContain("locked.pdfLeft out: it is protected with a password");
  expect(text()).not.toContain("Your AI has no files in this chat yet.");

  // An older computer sends only how many.
  computer.status = copyStatus({ attached: 1 });
  await view.render();
  expect(text()).toContain("1 file you attached to a message");
});

it("shows above the message box what waits, what the AI can see, and a tool that computer cannot de-identify", async () => {
  reset();
  const onOpenPrivacy = vi.fn();
  const onChooseTool = vi.fn();
  const provider = {
    instanceId: "pi-1",
    driver: "pi",
    displayName: "Pi",
    confinement: { confinable: true },
  } as never as ServerProvider;
  const notices =
    (mode: "masked" | "unmasked" = "masked") =>
    () => (
      <ChatCopyNotices
        threadRef={threadRef}
        mode={mode}
        provider={provider}
        canOperateThread
        onOpenPrivacy={onOpenPrivacy}
        onChooseTool={onChooseTool}
      />
    );
  computer.status = copyStatus({
    items: [{ path: "contracts", kind: "folder", files: 12, withheld: 0 }],
    attached: 1,
    held: [held({})],
  });
  using view = await mount(notices());
  expect(view.container.textContent).toContain("1 change is waiting for you");
  // Twelve files of the folder and one attachment: what the AI has, not the things given.
  expect(view.container.textContent).toContain("Your AI can see 13 files in this chat");
  await view.press("Review");
  expect(onOpenPrivacy).toHaveBeenCalledOnce();
  expect(view.container.textContent).not.toContain("cannot be used in a Masked or Redacted chat");

  // The computer refused the last turn: the same sentence and the same two ways on as there.
  computer.refusal = { providerInstanceId: "pi-1", reason: "refused" };
  await view.render();
  expect(view.container.textContent).toContain(
    "Pi cannot be used in a Masked or Redacted chat on the computer this chat runs on.",
  );
  await view.press("Choose another AI tool");
  expect(onChooseTool).toHaveBeenCalledOnce();
  computer.setPrivacyMode.mockResolvedValue(AsyncResult.success(undefined));
  await view.press("Send this chat Unmasked");
  // The phone cannot know the question was read before, so it asks every time.
  expect(alerts.at(-1)?.title).toBe("Send this chat unmasked?");
  expect(computer.setPrivacyMode).not.toHaveBeenCalled();
  await act(async () => alerts.at(-1)?.buttons[1]?.onPress?.());
  expect(computer.setPrivacyMode).toHaveBeenCalledExactlyOnceWith({
    environmentId,
    input: { threadId, privacyMode: "unmasked" },
  });
  expect(alerts.at(-1)?.title).toBe("Send this chat unmasked?");

  // The folder has sealed files: the computer refuses, and the phone stops offering Unmasked.
  computer.setPrivacyMode.mockResolvedValue(
    AsyncResult.failure(Cause.fail(new Error(UNMASKED_SEALED_REFUSAL))),
  );
  await view.press("Send this chat Unmasked");
  await act(async () => alerts.at(-1)?.buttons[1]?.onPress?.());
  expect(alerts.at(-1)?.title).toBe("Unmasked mode is unavailable in this folder");
  expect(alerts.at(-1)?.message).toBe(UNMASKED_SEALED_REFUSAL);
  expect(alerts.at(-1)?.buttons.map((button) => button.text)).toEqual([
    "OK",
    "Choose another AI tool",
  ]);
  expect(view.container.textContent).toContain("Your message is not sent. Choose another AI tool.");
  expect(view.container.textContent).not.toContain("Send this chat Unmasked");

  // Unmasked needs no de-identification: the notice goes.
  const unmasked = notices("unmasked");
  await act(() => undefined);
  using other = await mount(unmasked);
  expect(other.container.textContent).not.toContain("cannot be used in a Masked or Redacted chat");
});

it("gives the chat files of its folder and takes them back from the phone", async () => {
  reset();
  computer.mayChangeFiles = true;
  computer.status = copyStatus({
    items: [{ path: "contracts", kind: "folder", files: 12, withheld: 0 }],
  });
  computer.removeFiles.mockResolvedValue({ ok: true });
  computer.addFiles.mockResolvedValue({ ok: true });
  using view = await mount(sheet);
  await view.press("Remove");
  expect(computer.removeFiles).toHaveBeenCalledExactlyOnceWith(["contracts"]);

  // The search offers what the chat lacks: a file inside a folder it holds is already given.
  computer.found = [
    { path: "contracts/lease.txt", kind: "file" },
    { path: "notes/lease-summary.txt", kind: "file" },
  ];
  await view.type("Search this folder's files", "lease");
  const text = view.container.textContent ?? "";
  expect(text).toContain("notes/lease-summary.txt");
  expect(text).not.toContain("contracts/lease.txt");
  await view.press("Add");
  expect(computer.addFiles).toHaveBeenCalledExactlyOnceWith(["notes/lease-summary.txt"]);

  // What the computer refuses is said in the person's words.
  computer.addFiles.mockResolvedValue({
    ok: false,
    failure: { _tag: "WorkingCopyError", reason: "busy" },
  });
  await view.press("Add");
  expect(view.container.textContent).toContain("Your AI is working in this chat");
});

it("switches the chat's mode from the phone, asks once before Unmasked, and refuses it beside sealed files", async () => {
  reset();
  computer.privacy = privacyOn();
  computer.status = copyStatus();
  computer.setPrivacyMode.mockResolvedValue(AsyncResult.success(undefined));
  using view = await mount(sheet);
  const pressed = () =>
    [...view.container.querySelectorAll('button[aria-pressed="true"]')].map((b) => b.textContent);
  expect(pressed()).toEqual(["Masked"]);

  await view.press("Redacted");
  expect(computer.setPrivacyMode).toHaveBeenCalledExactlyOnceWith({
    environmentId,
    input: { threadId, privacyMode: "redacted" },
  });
  // Kept on the computer as the mode the person's next new chat starts in.
  expect(computer.setPreference).toHaveBeenCalledExactlyOnceWith({
    kind: "chatMode",
    mode: "redacted",
  });

  // Unmasked sends everything as written: the person reads what that means first.
  await view.press("Unmasked");
  expect(alerts.at(-1)?.title).toBe("Send this chat unmasked?");
  expect(computer.setPrivacyMode).toHaveBeenCalledTimes(1);
  await act(async () => alerts.at(-1)?.buttons[1]?.onPress?.());
  expect(computer.setPreference).toHaveBeenCalledWith({ kind: "unmaskedWarningRead" });
  expect(computer.setPrivacyMode).toHaveBeenLastCalledWith({
    environmentId,
    input: { threadId, privacyMode: "unmasked" },
  });

  // Once the computer keeps that it was read, the question is not put again.
  computer.privacy = privacyOn({ unmaskedWarningRead: true });
  alerts.length = 0;
  await view.render();
  await view.press("Unmasked");
  expect(alerts).toHaveLength(0);
  expect(computer.setPrivacyMode).toHaveBeenCalledTimes(3);

  // A folder with sealed files is kept to Masked and Redacted: nothing is asked of the computer.
  computer.privacy = privacyOn({ unmaskedWarningRead: true, sealedDocuments: 1 });
  computer.sealedListing = {
    documents: [
      {
        handle: "DOC_1",
        name: "contract.pdf",
        mediaType: "application/pdf",
        characters: 10,
        lines: 1,
        addedAt: "2026-12-01T10:00:00.000Z",
      },
    ],
    outputs: [],
    clear: { mostOnOneDocument: 0, perDocument: 20 },
  };
  await view.render();
  await view.press("Unmasked");
  expect(alerts.at(-1)?.title).toBe("Unmasked mode is unavailable in this folder");
  expect(computer.setPrivacyMode).toHaveBeenCalledTimes(3);

  // Where de-identification is off, the mode is not the chat's to choose.
  computer.privacy = privacyOn({ mode: "off", active: false });
  await view.render();
  expect(view.container.textContent).toContain(
    "De-identification is off on this computer, so every chat is sent as written.",
  );
  expect(
    [...view.container.querySelectorAll<HTMLButtonElement>("button[data-mode]")].every(
      (button) => button.disabled,
    ),
  ).toBe(true);
});

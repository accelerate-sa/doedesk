import type { ConfinementRefusal } from "@t3tools/client-runtime/state/chat-copy";
import {
  EnvironmentId,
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
}));
vi.mock("../../state/threads", () => ({ threadEnvironment: { setPrivacyMode: {} } }));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: () => computer.setPrivacyMode,
}));
vi.mock("../../components/ui/AppText", () => ({ AppText: Slot }));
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
  return {
    container,
    render,
    press,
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
  alerts.length = 0;
};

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
  const reason = arabicCatalog["9ad877ad2a4511bb"];
  expect(reason).not.toBe(englishCatalog["9ad877ad2a4511bb"]);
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

it("lists what the AI can see, read-only, with what was attached and what was left out", async () => {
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
  expect(text).toContain("To add or remove files, open this chat in DoeDesk on a computer.");
  // Nothing here changes the list.
  expect(view.container.querySelectorAll("button")).toHaveLength(0);

  computer.status = copyStatus({ active: false, mode: null });
  await view.render();
  expect(view.container.textContent).toContain("This chat is Unmasked");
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

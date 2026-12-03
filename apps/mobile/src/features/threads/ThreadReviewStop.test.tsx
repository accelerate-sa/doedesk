import {
  type DeidentifyItem,
  type DeidentifyLayer,
  type DeidentifyWorkspaceFile,
  EnvironmentId,
} from "@t3tools/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

// The computer the chat runs on, as this phone asks it, and the sheet's place in the stack.
const { Slot, computer, stack, alerts } = vi.hoisted(() => ({
  Slot: ({ children }: { children?: ReactNode }) => children,
  computer: {
    scan: vi.fn(),
    found: vi.fn(),
    update: vi.fn(),
    // The never-hide lists: a folder's own, and the whole computer's.
    rules: vi.fn(),
    changeVault: vi.fn(),
  },
  stack: { removed: [] as Array<() => void>, back: vi.fn() },
  alerts: [] as Array<{
    title: string;
    message: string;
    buttons: ReadonlyArray<{ text: string; onPress?: () => void }>;
  }>,
}));

vi.mock("react-native", () => ({
  ScrollView: Slot,
  View: Slot,
  Alert: {
    alert: (
      title: string,
      message: string,
      buttons: ReadonlyArray<{ text: string; onPress?: () => void }>,
    ) => alerts.push({ title, message, buttons }),
  },
}));
vi.mock("../../state/privacy", () => ({
  usePrivacyActions: () => ({ rules: computer.rules, changeVault: computer.changeVault }),
}));
vi.mock("@react-navigation/native", () => ({
  useNavigation: () => ({
    goBack: stack.back,
    addListener: (_event: string, listener: () => void) => {
      stack.removed.push(listener);
      return () => {};
    },
  }),
}));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("../../state/chat-copy", () => ({ useChatCopyStatus: () => null }));
vi.mock("../../state/server", () => ({
  serverEnvironment: {
    scanDeidentifyWorkspace: "scan",
    readDeidentifyFound: "found",
    updateDeidentifyLayer: "update",
    listDeidentifyWorkspace: "list",
  },
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand:
    (command: "scan" | "found" | "update") => async (request: { readonly input: unknown }) => ({
      _tag: "Success",
      value: await computer[command](request.input),
    }),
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
vi.mock("../../components/ui/AppSymbol", () => ({
  SymbolView: (props: { name: string }) => (props.name === "checkmark" ? "[reviewed]" : null),
}));
vi.mock("../../components/ui/AppActivityIndicator", () => ({
  AppActivityIndicator: () => "[checking]",
}));
vi.mock("../../components/ui/ScreenContent", () => ({ ScreenContent: Slot }));
vi.mock("../../components/ui/SheetHeader", () => ({
  SheetHeader: (props: { title: string; subtitle?: string; onCancel?: () => void }) => (
    <header>
      <h1>{props.title}</h1>
      <h2>{props.subtitle}</h2>
      <button onClick={props.onCancel}>Close the sheet</button>
    </header>
  ),
}));
vi.mock("../../components/ui/Button", () => ({
  Button: (props: { label: string; disabled?: boolean; onPress?: () => void }) => (
    <button disabled={props.disabled} onClick={props.onPress}>
      {props.label}
    </button>
  ),
}));
vi.mock("../../components/ui/SegmentedControl", () => ({
  SegmentedControl: (props: {
    selected: string;
    onSelect: (value: string) => void;
    options: ReadonlyArray<{ value: string; label: string }>;
  }) =>
    props.options.map((option) => (
      <button
        key={option.value}
        aria-pressed={option.value === props.selected}
        onClick={() => props.onSelect(option.value)}
      >
        {option.label}
      </button>
    )),
}));

import { holdForReview, type ReviewStopRequest } from "../../state/review-stop";
import { ThreadReviewStopSheet } from "./ThreadReviewStopSheet";

const environmentId = EnvironmentId.make("computer");

const listed = (
  path: string,
  status: DeidentifyWorkspaceFile["status"],
  itemCount = 0,
): DeidentifyWorkspaceFile => ({ path, family: "text", status, itemCount, defaultMode: null });

const value = (id: string, kind: string, preview: string): DeidentifyItem => ({
  id,
  source: "auto",
  action: "mask",
  kind,
  label: kind,
  preview,
  target: { type: "text", start: 0, end: preview.length },
});

const layerOf = (items: ReadonlyArray<DeidentifyItem>, fields: Partial<DeidentifyLayer> = {}) =>
  ({
    family: "text",
    defaultMode: "mask",
    reviewState: "unreviewed",
    items,
    unchecked: false,
    fileRevision: "f1",
    revision: "r1",
    ...fields,
  }) satisfies DeidentifyLayer;

const requestOf = (fields: Partial<ReviewStopRequest>): ReviewStopRequest => ({
  environmentId,
  projectId: "project-1",
  kind: "ask",
  mode: "mask",
  items: [],
  attachments: [],
  files: [],
  ...fields,
});

const mount = async (request: ReviewStopRequest) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  stack.removed.length = 0;
  stack.back.mockReset();
  const held = holdForReview(request);
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () =>
    root.render(<ThreadReviewStopSheet route={{ params: { requestId: held.id } }} />),
  );
  const buttons = () => [...container.querySelectorAll("button")];
  const press = async (label: string, nth = 0) => {
    const button = buttons().filter((candidate) => candidate.textContent === label)[nth];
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
    decided: held.decided,
    labels: () => buttons().map((button) => button.textContent),
    press,
    type,
    /** The person swipes the sheet away, or the stack removes it. */
    remove: () => stack.removed.forEach((listener) => listener()),
    [Symbol.dispose]: () => {
      act(() => root.unmount());
      vi.unstubAllGlobals();
    },
  };
};

const reset = () => {
  computer.scan.mockReset();
  computer.found.mockReset();
  computer.update.mockReset();
  computer.rules.mockReset();
  computer.changeVault.mockReset();
  alerts.length = 0;
};

it("lists what a message gives, checks what nothing has looked at, and sends when told to", async () => {
  reset();
  computer.scan.mockResolvedValue({
    ok: true,
    policy: { defaultMode: "mask", requireReviewBeforeAi: false, alwaysReviewBeforeSend: true },
    truncated: false,
    files: [listed("letter.txt", "unreviewed", 3), listed("notes/claim.md", "reviewed")],
  });
  computer.found.mockResolvedValue({
    ok: true,
    name: "scan.pdf",
    layer: layerOf([value("v1", "PERSON", "Layla Hassan")]),
  });
  using view = await mount(
    requestOf({
      items: [
        { path: "letter.txt", kind: "unknown" },
        { path: "notes", kind: "unknown" },
      ],
      attachments: [
        {
          id: "a1",
          name: "scan.pdf",
          ref: { kind: "attachment", attachmentId: "up-1", name: "scan.pdf" },
        },
        { id: "a2", name: "photo.jpg", ref: null },
      ],
      files: [listed("letter.txt", "notScanned"), listed("notes/claim.md", "reviewed")],
    }),
  );
  // Only the single file nothing has looked at is checked; a folder is counted, not waited for.
  expect(computer.scan).toHaveBeenCalledExactlyOnceWith({
    projectId: "project-1",
    paths: ["letter.txt"],
  });
  const text = view.container.textContent;
  expect(text).toContain("Review before sending");
  expect(text).toContain("letter.txt3 found");
  expect(text).toContain("scan.pdf1 found");
  expect(text).toContain("photo.jpg");
  expect(text).toContain("notes1 of 1 reviewed by you");
  expect(text).toContain("Files you have not opened are checked automatically.");
  expect(view.labels()).toEqual(["Close the sheet", "Review", "Send"]);

  await view.press("Send");
  expect(await view.decided).toBe(true);
  expect(stack.back).toHaveBeenCalledOnce();
});

it("goes through what was found in each file, and is ready to send once all are reviewed", async () => {
  reset();
  const letter = layerOf([
    value("p1", "PERSON", "Layla Hassan"),
    value("e1", "EMAIL", "layla@example.com"),
  ]);
  computer.found.mockResolvedValue({ ok: true, name: "letter.txt", layer: letter });
  using view = await mount(
    requestOf({
      kind: "strict",
      mode: "redact",
      items: [{ path: "letter.txt", kind: "file" }],
      files: [listed("letter.txt", "unreviewed", 2)],
    }),
  );
  // A folder that requires the review offers no sending without it.
  expect(view.container.textContent).toContain(
    "This folder requires your review before anything in it is sent.",
  );
  expect(view.labels()).toEqual(["Close the sheet", "Review"]);

  // Opening a file brings it to the chat's mode, as the computer's own review does.
  const redacting = { ...letter, defaultMode: "redact" as const, revision: "r2" };
  computer.update.mockResolvedValueOnce({ ok: true, layer: redacting });
  await view.press("Review");
  const file = { kind: "workspace", projectId: "project-1", path: "letter.txt" };
  expect(computer.update).toHaveBeenCalledExactlyOnceWith({
    file,
    changes: [{ type: "setDefaultMode", mode: "redact" }],
  });
  // The values are shown as they stand in the person's file, each with what it is.
  expect(view.container.textContent).toContain("Layla HassanName");
  expect(view.container.textContent).toContain("layla@example.comEmail address");
  expect(view.container.textContent).toContain("The phone lists what was found");

  const kept = {
    ...redacting,
    revision: "r3",
    items: redacting.items.map((item) =>
      item.id === "e1" ? { ...item, action: "keep" as const } : item,
    ),
  };
  computer.update.mockResolvedValueOnce({ ok: true, layer: kept });
  await view.press("Keep", 1);
  expect(computer.update).toHaveBeenLastCalledWith({
    file,
    changes: [{ type: "setItemAction", id: "e1", action: "keep" }],
  });
  const pressed = [...view.container.querySelectorAll('button[aria-pressed="true"]')];
  expect(pressed.map((button) => button.textContent)).toEqual(["Mask", "Keep"]);

  computer.update.mockResolvedValueOnce({ ok: true, layer: { ...kept, reviewState: "reviewed" } });
  await view.press("Mark as reviewed");
  expect(computer.update).toHaveBeenLastCalledWith({
    file,
    changes: [{ type: "setReviewState", state: "reviewed" }],
  });
  // The last file reviewed leads back to the stop, which now sends.
  expect(view.container.textContent).toContain("Ready to send?");
  expect(view.container.textContent).toContain("letter.txt[reviewed]");
  expect(view.labels()).toEqual(["Close the sheet", "Send"]);
  await view.press("Send");
  expect(await view.decided).toBe(true);
});

it("lets the message go when the sheet is closed, and says so for a file it cannot open", async () => {
  reset();
  computer.found.mockResolvedValue({ ok: false, reason: "unsupported" });
  using view = await mount(
    requestOf({
      items: [{ path: "old.doc", kind: "file" }],
      files: [listed("old.doc", "unreviewed")],
    }),
  );
  await view.press("Review");
  expect(view.container.textContent).toContain(
    "This file could not be opened for review from here. It is checked automatically when the message is sent.",
  );
  expect(computer.update).not.toHaveBeenCalled();
  await view.press("Back to the files");
  expect(view.container.textContent).toContain("Review before sending");

  view.remove();
  expect(await view.decided).toBe(false);
});

it("stops hiding words only after the person confirms, and hides words the check missed", async () => {
  reset();
  const letter = layerOf([value("o1", "ORG", "Acme Trading")]);
  computer.found.mockResolvedValue({ ok: true, name: "letter.txt", layer: letter });
  using view = await mount(
    requestOf({
      items: [{ path: "letter.txt", kind: "file" }],
      files: [listed("letter.txt", "unreviewed", 1)],
    }),
  );
  await view.press("Review");
  const file = { kind: "workspace", projectId: "project-1", path: "letter.txt" };

  // Sending words as written is the person's own decision: nothing is asked of the computer yet.
  await view.press("Never hide in this folder");
  expect(alerts.at(-1)?.title).toBe("Never hide “Acme Trading”?");
  expect(alerts.at(-1)?.message).toContain("in this folder's files");
  expect(computer.rules).not.toHaveBeenCalled();
  const kept = layerOf([{ ...value("o1", "ORG", "Acme Trading"), action: "keep", rule: "keep" }]);
  computer.rules.mockResolvedValue({ ok: true, neverHide: ["Acme Trading"] });
  computer.found.mockResolvedValue({ ok: true, name: "letter.txt", layer: kept });
  await act(async () => alerts.at(-1)?.buttons[1]?.onPress?.());
  expect(computer.rules).toHaveBeenCalledExactlyOnceWith({
    projectId: "project-1",
    change: { type: "neverHide", phrase: "Acme Trading" },
  });
  // The file is read again, and says the words are now sent as written.
  expect(view.container.textContent).toContain(
    "Sent as written: on your list of what is never hidden.",
  );

  // The whole computer's list is a setting: what the computer refuses is said, not passed over.
  computer.found.mockResolvedValue({ ok: true, name: "letter.txt", layer: letter });
  await view.press("Close the sheet");
  await view.press("Review");
  await view.press("Never hide everywhere");
  expect(alerts.at(-1)?.message).toContain("in every chat on this computer");
  computer.changeVault.mockResolvedValue({ ok: false, reason: "sealed" });
  await act(async () => alerts.at(-1)?.buttons[1]?.onPress?.());
  expect(computer.changeVault).toHaveBeenCalledExactlyOnceWith({
    action: "stopMaskingValue",
    value: "Acme Trading",
  });
  expect(view.container.textContent).toContain(
    "This is a value of a sealed file, which is always hidden.",
  );

  // Words the check missed are hidden the way the chat sends everything else.
  const hidden = layerOf([
    value("o1", "ORG", "Acme Trading"),
    value("x1", "OTHER", "Project Falcon"),
  ]);
  computer.update.mockResolvedValueOnce({ ok: true, layer: hidden });
  await view.type("Words to always hide", "  Project Falcon ");
  await view.press("Always hide");
  expect(computer.update).toHaveBeenLastCalledWith({
    file,
    changes: [{ type: "hideValue", phrase: "Project Falcon", action: "mask" }],
  });
  expect(view.container.textContent).toContain("Project Falcon");
});

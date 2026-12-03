import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import type { SealedOutputState } from "../../state/privacy";

// The computer that holds the finished file, the chat's message box, and the phone's share sheet.
const { Slot, computer, navigation, drafts, share } = vi.hoisted(() => ({
  Slot: ({ children }: { children?: ReactNode }) => children,
  computer: {
    allowed: true,
    sealed: vi.fn(),
    output: { kind: "loading" } as SealedOutputState,
  },
  navigation: { navigate: vi.fn(), goBack: vi.fn() },
  drafts: { text: "", append: vi.fn() },
  share: vi.fn(),
}));

vi.mock("react-native", () => ({ ScrollView: Slot, View: Slot }));
vi.mock("@react-navigation/native", () => ({ useNavigation: () => navigation }));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("../../state/entities", () => ({ useThreadShell: () => ({ projectId: "project-1" }) }));
vi.mock("../../state/session", () => ({ useEnvironmentScope: () => computer.allowed }));
vi.mock("../../state/privacy", () => ({
  usePrivacyActions: () => ({ sealed: computer.sealed }),
  useSealedOutput: () => computer.output,
}));
vi.mock("../../state/use-composer-drafts", () => ({
  getComposerDraftSnapshot: () => ({ text: drafts.text }),
  appendComposerDraftText: drafts.append,
}));
vi.mock("./shareTextFile", () => ({ shareTextFile: share }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/SheetHeader", () => ({ SheetHeader: () => null }));
vi.mock("../../components/ui/ScreenContent", () => ({ ScreenContent: Slot }));
// A value of the file is text the person can tap: it is drawn as a button here.
vi.mock("../../components/ui/AppText", () => ({
  AppText: (props: { children?: ReactNode; onPress?: () => void }) =>
    props.onPress === undefined ? (
      props.children
    ) : (
      <button data-value onClick={props.onPress}>
        {props.children}
      </button>
    ),
}));
vi.mock("../../components/ui/Button", () => ({
  Button: (props: { label: string; onPress?: () => void }) => (
    <button onClick={props.onPress}>{props.label}</button>
  ),
}));

import { SealedOutputCard } from "./SealedOutputCard";
import { SealedOutputViewerSheet } from "./SealedOutputViewerSheet";

const environmentId = EnvironmentId.make("computer");
const threadId = ThreadId.make("thread-1");
const projectId = ProjectId.make("project-1");
const draftKey = `${environmentId}:${threadId}`;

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
    labels: () => [...container.querySelectorAll("button")].map((button) => button.textContent),
    [Symbol.dispose]: () => {
      act(() => root.unmount());
      vi.unstubAllGlobals();
    },
  };
};

const reset = () => {
  computer.allowed = true;
  computer.sealed.mockReset();
  computer.output = { kind: "loading" };
  navigation.navigate.mockReset();
  navigation.goBack.mockReset();
  drafts.text = "";
  drafts.append.mockReset();
  share.mockReset();
};

const card = () => (
  <SealedOutputCard environmentId={environmentId} threadId={threadId} name="letter.md" />
);

it("opens, revises and shares a finished file from the reply it was written in", async () => {
  reset();
  using view = await mount(card);
  expect(view.container.textContent).toContain("Finished fileletter.md");
  expect(view.container.textContent).toContain(
    "This file holds the real values. Your AI cannot read it.",
  );

  // Opening names the file; its text is read by the viewer, never carried in the route.
  await view.press("Open");
  expect(navigation.navigate).toHaveBeenCalledExactlyOnceWith("SealedOutputViewer", {
    environmentId,
    projectId,
    name: "letter.md",
    threadId,
  });

  // Revising writes the file's name in the chat's message box, and none of its values.
  await view.press("Revise");
  expect(drafts.append).toHaveBeenLastCalledWith(draftKey, "Revise letter.md: ");
  drafts.text = "Thanks.";
  await view.press("Revise");
  expect(drafts.append).toHaveBeenLastCalledWith(draftKey, "\nRevise letter.md: ");

  // Sharing reads the text from the computer and hands it to the phone's share sheet.
  computer.sealed.mockResolvedValue({ output: "Dear Layla Hassan," });
  share.mockResolvedValue(true);
  await view.press("Share");
  expect(computer.sealed).toHaveBeenCalledExactlyOnceWith({
    action: "output",
    projectId,
    name: "letter.md",
  });
  expect(share).toHaveBeenCalledExactlyOnceWith("letter.md", "Dear Layla Hassan,", "text/markdown");

  // A file the computer no longer stores says so, and nothing is shared.
  computer.sealed.mockResolvedValue({ output: null });
  await view.press("Share");
  expect(view.container.textContent).toContain("This finished file is no longer stored.");
  expect(share).toHaveBeenCalledTimes(1);
});

it("only names a finished file on a device the computer does not trust with real values", async () => {
  reset();
  computer.allowed = false;
  using view = await mount(card);
  expect(view.labels()).toEqual([]);
  expect(view.container.textContent).toContain("Open it in DoeDesk on the computer.");
  expect(computer.sealed).not.toHaveBeenCalled();
});

it("shows a finished file with its values marked, and where the tapped value came from", async () => {
  reset();
  const viewer = () => (
    <SealedOutputViewerSheet
      route={{ params: { environmentId, projectId, name: "letter.md", threadId } }}
    />
  );
  using view = await mount(viewer);
  expect(view.container.textContent).toContain("Loading…");

  computer.output = {
    kind: "shown",
    output: {
      text: "Fee: 4,500 SAR, payable to Layla Hassan.",
      hasTemplate: true,
      provenance: [
        {
          start: 5,
          end: 14,
          written: "4,500 SAR",
          kind: "document",
          handle: "DOC_1",
          documentName: "contract.pdf",
          field: "fee_amount",
          quote: "The fee is 4,500 SAR in total.",
          line: 12,
        },
        // A span whose text is not the value it claims is not marked.
        {
          start: 0,
          end: 3,
          written: "Tax",
          kind: "document",
          handle: "DOC_1",
          documentName: "contract.pdf",
          field: "tax",
        },
      ],
    },
  };
  await view.render();
  const values = () =>
    [...view.container.querySelectorAll("button[data-value]")].map((value) => value.textContent);
  expect(values()).toEqual(["4,500 SAR"]);
  expect(view.container.textContent).toContain("1 verified value");
  expect(view.container.textContent).not.toContain("contract.pdf");

  // The value's source is shown when the person asks about it.
  await view.press("4,500 SAR");
  expect(view.container.textContent).toContain("From sealed file");
  expect(view.container.textContent).toContain("contract.pdf");
  expect(view.container.textContent).toContain("The fee is 4,500 SAR in total.");
  expect(view.container.textContent).toContain("1 / 1");

  share.mockResolvedValue(false);
  await view.press("Share");
  expect(share).toHaveBeenCalledExactlyOnceWith(
    "letter.md",
    "Fee: 4,500 SAR, payable to Layla Hassan.",
    "text/markdown",
  );
  expect(view.container.textContent).toContain("The file could not be shared from this device.");

  await view.press("Revise");
  expect(drafts.append).toHaveBeenCalledExactlyOnceWith(draftKey, "Revise letter.md: ");
  expect(navigation.goBack).toHaveBeenCalledOnce();

  computer.output = { kind: "gone" };
  await view.render();
  expect(view.container.textContent).toContain("This finished file is no longer stored.");
});

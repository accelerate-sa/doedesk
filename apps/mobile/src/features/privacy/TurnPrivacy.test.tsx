import type { ThreadRunPrivacy } from "@t3tools/client-runtime/state/thread-privacy";
import {
  EnvironmentId,
  type PrivacySealedTurn,
  type PrivacyTurnRecord,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

// The computer the chat runs on, as this phone reads it, and where the phone navigates.
const { Slot, computer, navigate } = vi.hoisted(() => ({
  Slot: ({ children }: { children?: ReactNode }) => children,
  computer: {
    turns: [] as Array<ThreadRunPrivacy>,
    allowed: true,
    turnValues: vi.fn(),
    sealedTurn: { kind: "loading" } as
      | { kind: "loading" }
      | { kind: "failed" }
      | { kind: "shown"; turn: PrivacySealedTurn | null },
    sealedTurnAsked: [] as Array<unknown>,
  },
  navigate: vi.fn(),
}));

vi.mock("react-native", () => ({
  ScrollView: Slot,
  View: Slot,
  Pressable: (props: {
    children?: ReactNode;
    onPress?: () => void;
    accessibilityLabel?: string;
  }) => (
    <button data-badge aria-label={props.accessibilityLabel} onClick={props.onPress}>
      {props.children}
    </button>
  ),
}));
vi.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ navigate, goBack: () => {} }),
}));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("../../state/privacy", () => ({
  useThreadRunPrivacy: () => computer.turns,
  usePrivacyActions: () => ({ turnValues: computer.turnValues }),
  useSealedTurn: (...asked: ReadonlyArray<unknown>) => {
    computer.sealedTurnAsked = [...asked];
    return computer.sealedTurn;
  },
}));
vi.mock("../../state/entities", () => ({ useThreadShell: () => ({ projectId: "project-1" }) }));
vi.mock("../../state/session", () => ({ useEnvironmentScope: () => computer.allowed }));
vi.mock("../../components/ui/AppText", () => ({ AppText: Slot }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/SheetHeader", () => ({ SheetHeader: () => null }));
vi.mock("../../components/ui/ScreenContent", () => ({ ScreenContent: Slot }));
vi.mock("../../components/ui/Button", () => ({
  Button: (props: { label: string; onPress?: () => void }) => (
    <button onClick={props.onPress}>{props.label}</button>
  ),
}));

import { TurnPrivacyLine } from "./TurnPrivacyLine";
import { TurnPrivacySheet } from "./TurnPrivacySheet";

const environmentId = EnvironmentId.make("computer");
const threadId = ThreadId.make("thread-1");
const runId = RunId.make("run-1");
const threadRef = { environmentId, threadId };

const masked = (
  fields: Partial<Extract<PrivacyTurnRecord, { state: "masked" }>> = {},
): PrivacyTurnRecord => ({ state: "masked", replaced: [], refused: 0, withheld: 0, ...fields });

const mount = async (ui: () => ReactNode) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  const render = () => act(() => root.render(ui()));
  await render();
  const press = async (label: string) => {
    const button = [...container.querySelectorAll("button")].find(
      (candidate) => candidate.textContent === label || candidate.dataset.badge !== undefined,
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
  computer.turns = [];
  computer.allowed = true;
  computer.turnValues.mockReset();
  computer.sealedTurn = { kind: "loading" };
  computer.sealedTurnAsked = [];
  navigate.mockReset();
};

const line = () => <TurnPrivacyLine threadRef={threadRef} runId={runId} />;
const sheet = () => <TurnPrivacySheet route={{ params: { environmentId, threadId, runId } }} />;

it("shows under a reply what was done for its privacy, and opens the detail", async () => {
  reset();
  using view = await mount(line);
  // A turn the computer recorded nothing for says nothing.
  expect(view.container.textContent).toBe("");

  computer.turns = [
    {
      runId,
      privacy: masked({
        replaced: [
          { kind: "PERSON", count: 2 },
          { kind: "EMAIL", count: 1 },
        ],
        sealedFiles: { asked: ["DOC_1", "DOC_2"], askedCount: 2, clear: 1 },
      }),
    },
  ];
  await view.render();
  expect(view.container.textContent).toBe("De-identified · 32");
  expect(view.container.querySelector("button")?.getAttribute("aria-label")).toBe(
    "3 values de-identified before your AI saw them · 2 sealed files asked",
  );
  await view.press("badge");
  expect(navigate).toHaveBeenCalledExactlyOnceWith("ThreadTurnPrivacy", {
    environmentId,
    threadId,
    runId,
  });

  // A chat sent as written says so, in the chat's own word for it.
  computer.turns = [{ runId, privacy: { state: "unmasked", reason: "chat" } }];
  await view.render();
  expect(view.container.textContent).toBe("Unmasked");

  // A message that could not be checked was held, which the badge counts.
  computer.turns = [{ runId, privacy: masked({ refused: 1 }) }];
  await view.render();
  expect(view.container.textContent).toBe("Held · 1");
});

it("lists what was de-identified by kind, and reads the real values only when asked", async () => {
  reset();
  computer.turns = [
    {
      runId,
      privacy: masked({
        replaced: [
          { kind: "PERSON", count: 1 },
          { kind: "ORG", count: 1 },
        ],
        withheld: 2,
        refused: 1,
      }),
    },
  ];
  using view = await mount(sheet);
  expect(view.container.textContent).toContain("People ⁦1⁩");
  expect(view.container.textContent).toContain("2 images or files withheld");
  expect(view.container.textContent).toContain("1 request not sent");
  // Nothing is read from the computer until the person asks.
  expect(computer.turnValues).not.toHaveBeenCalled();

  computer.turnValues.mockResolvedValue({
    values: [
      { token: "DOE_PERSON_AB12C", kind: "PERSON", value: "Layla Hassan", sealed: false },
      { token: "DOE_ORG_XY34Z", kind: "ORG", value: null, sealed: true },
    ],
  });
  await view.press("Show real values");
  expect(computer.turnValues).toHaveBeenCalledExactlyOnceWith({ runId });
  expect(view.container.textContent).toContain("Layla HassanDOE_PERSON_AB12C");
  // A stand-in the vault no longer holds says so, and a sealed file's value is marked.
  expect(view.container.textContent).toContain("No longer on the computer · Sealed file");
  await view.press("Hide real values");
  expect(view.container.textContent).not.toContain("Layla Hassan");

  // The computer no longer keeps this turn's list.
  computer.turnValues.mockResolvedValue({ values: null });
  await view.press("Show real values");
  expect(view.container.textContent).toContain(
    "This turn's values are no longer kept on the computer.",
  );
});

it("keeps real values and sealed answers from a device the computer does not trust with them", async () => {
  reset();
  computer.allowed = false;
  computer.turns = [
    {
      runId,
      privacy: masked({
        replaced: [{ kind: "PERSON", count: 1 }],
        copy: { files: 4, carried: 2, held: 1 },
        sealedFiles: { asked: ["DOC_1"], askedCount: 3, clear: 2 },
      }),
    },
  ];
  using view = await mount(sheet);
  const text = () => view.container.textContent ?? "";
  expect(text()).toContain("The real values stay on the computer this chat runs on.");
  expect([...view.container.querySelectorAll("button")]).toHaveLength(0);
  expect(text()).toContain("4 files in the copy");
  expect(text()).toContain("1 change held back");
  // Handles and counts are on the turn itself; names and answers are not asked for.
  expect(text()).toContain("DOC_1");
  expect(text()).toContain("And 2 more files.");
  expect(text()).toContain("File names and answers stay on the computer this chat runs on.");
  expect(computer.sealedTurnAsked[0]).toBeNull();

  // A trusted device reads the names and every answer that reached the AI as it is.
  computer.allowed = true;
  computer.sealedTurn = {
    kind: "shown",
    turn: {
      asked: [{ handle: "DOC_1", name: "contract.pdf", label: "DOC_1.pdf" }],
      answers: [
        {
          at: "2026-12-01T10:00:00.000Z",
          handle: "DOC_1",
          document: "contract.pdf",
          asked: "Is the contract signed?",
          kind: "yes",
          value: null,
        },
      ],
    },
  };
  await view.render();
  expect(computer.sealedTurnAsked).toEqual([environmentId, "project-1", runId]);
  expect(text()).toContain("contract.pdf · ⁦DOC_1⁩");
  expect(text()).toContain("Your AI company was told: ⁦DOC_1.pdf⁩");
  expect(text()).toContain("Is the contract signed?Yes");
});

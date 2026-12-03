import { EnvironmentId } from "@t3tools/contracts";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const { Children, mocks } = vi.hoisted(() => ({
  Children: ({ children }: { children?: ReactNode }) => children,
  mocks: {
    action: null as "setUpClaude" | "openAccounts" | null,
    actionInput: null as unknown,
    dispatch: vi.fn(),
    connectionPhase: "connected",
    canManage: true,
    config: { providers: [] },
  },
}));

vi.mock("react-native", () => ({ View: Children }));
vi.mock("@react-navigation/native", () => ({
  StackActions: {
    push: (name: string, params: object) => ({ type: "PUSH", payload: { name, params } }),
  },
  useNavigation: () => ({ dispatch: mocks.dispatch }),
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <p>{children}</p>,
}));
vi.mock("../../components/ui/Button", () => ({
  Button: (props: { label: string; onPress: () => void }) => (
    <button onClick={props.onPress}>{props.label}</button>
  ),
}));
vi.mock("../../state/entities", () => ({ useEnvironmentServerConfig: () => mocks.config }));
vi.mock("../../state/presentation", () => ({
  useEnvironmentPresentation: () => ({
    presentation: { connection: { phase: mocks.connectionPhase } },
  }),
}));
vi.mock("../../state/session", () => ({ useEnvironmentScope: () => mocks.canManage }));
vi.mock("./noAiTool", () => ({
  noAiToolAction: (input: unknown) => {
    mocks.actionInput = input;
    return mocks.action;
  },
}));

import { NoAiToolBanner } from "./NoAiToolBanner";

const environmentId = EnvironmentId.make("office-mac");
let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  root = createRoot(container);
  mocks.action = "setUpClaude";
  mocks.connectionPhase = "connected";
  mocks.canManage = true;
  mocks.dispatch.mockReset();
});

afterEach(() => {
  act(() => root.unmount());
});

describe("NoAiToolBanner", () => {
  it("renders nothing while the computer has an AI tool", () => {
    mocks.action = null;
    act(() => root.render(<NoAiToolBanner environmentId={environmentId} />));

    expect(container.innerHTML).toBe("");
  });

  it("opens that computer's AI accounts from its Set up Claude button", () => {
    act(() => root.render(<NoAiToolBanner environmentId={environmentId} />));

    expect(container.textContent).toContain("Connect an AI tool to start chatting");
    const button = container.querySelector("button")!;
    expect(button.textContent).toBe("Set up Claude");
    act(() => button.click());

    expect(mocks.dispatch).toHaveBeenCalledWith({
      type: "PUSH",
      payload: { name: "SettingsProviderAccounts", params: { environmentId: "office-mac" } },
    });
  });

  it("names the page instead when Claude cannot be set up from here", () => {
    mocks.action = "openAccounts";
    act(() => root.render(<NoAiToolBanner environmentId={environmentId} />));

    expect(container.querySelector("button")!.textContent).toBe("Open AI accounts");
  });

  it("decides from the computer's config, its connection and this session's permission", () => {
    mocks.connectionPhase = "reconnecting";
    mocks.canManage = false;
    act(() => root.render(<NoAiToolBanner environmentId={environmentId} />));

    expect(mocks.actionInput).toEqual({
      config: mocks.config,
      connected: false,
      canManageProviders: false,
    });
  });
});

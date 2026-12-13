import {
  EnvironmentId,
  GENERAL_PROTECTION,
  type PrivacyStatus,
  type PrivacyVault,
  ProjectId,
  type UsageDataStatus,
} from "@t3tools/contracts";
import { act, type ReactNode, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import type { SignInOptions } from "../../state/privacy";

interface AlertButton {
  readonly text: string;
  readonly onPress?: () => void;
}

// Each connected computer as this phone reads it, and what the phone asks of it.
const { Slot, computers, phone, changes, alerts, navigation, row } = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  let count = 0;
  return {
    // The real hooks re-render the component that reads them when a computer's answer changes.
    // These read plain objects, so each render() announces a change to the components holding them.
    changes: {
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => void listeners.delete(listener);
      },
      read: () => count,
      announce: () => {
        count += 1;
        for (const listener of listeners) listener();
      },
    },
    Slot: ({ children }: { children?: ReactNode }) => children,
    computers: {
      targets: [] as Array<{ environmentId: string; label: string; serverConfig: null }>,
      status: {} as Record<string, PrivacyStatus | null>,
      usage: null as UsageDataStatus | null,
      vault: null as PrivacyVault | null,
      vaultAsked: [] as Array<boolean>,
      options: null as SignInOptions | null,
      asked: [] as Array<string>,
      configure: vi.fn(),
      signIn: vi.fn(),
      account: vi.fn(),
      setUsageData: vi.fn(),
      changeVault: vi.fn(),
      setPreference: vi.fn(),
      folderPolicy: vi.fn(),
    },
    phone: { allowed: true },
    alerts: [] as Array<{ title: string; message: string; buttons: ReadonlyArray<AlertButton> }>,
    navigation: { navigate: vi.fn(), goBack: vi.fn() },
    // A list row of any kind: its label is what the person presses.
    row: (props: {
      label: string;
      description?: string;
      selected?: boolean;
      disabled?: boolean;
      onPress: () => void;
    }) => (
      <button
        aria-pressed={props.selected}
        aria-description={props.description}
        disabled={props.disabled}
        onClick={props.onPress}
      >
        {props.label}
      </button>
    ),
  };
});

vi.mock("react-native", () => ({
  ScrollView: Slot,
  View: Slot,
  Pressable: (props: {
    children?: ReactNode;
    onPress?: () => void;
    accessibilityState?: { checked?: boolean };
  }) => (
    <button
      role="checkbox"
      aria-checked={props.accessibilityState?.checked}
      onClick={props.onPress}
    >
      {props.children}
    </button>
  ),
  Alert: {
    alert: (title: string, message: string, buttons: ReadonlyArray<AlertButton>) =>
      alerts.push({ title, message, buttons }),
  },
}));
vi.mock("@react-navigation/native", () => ({
  useNavigation: () => navigation,
  useIsFocused: () => true,
}));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("./settings-environment-filter", () => ({
  useSettingsEnvironmentFilter: () => ({
    availableTargets: computers.targets,
    selectedTargets: computers.targets,
  }),
}));
vi.mock("../../state/entities", () => ({
  useProjects: () => [{ environmentId: "office", id: "project-1", title: "Case files" }],
}));
vi.mock("@effect/atom-react", () => ({ useAtomValue: () => phone.allowed }));
vi.mock("../../state/server", () => ({
  serverEnvironment: { deidentifyPolicy: { permissionAtom: () => null } },
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: () => computers.folderPolicy,
}));
vi.mock("../../state/session", () => ({
  useEnvironmentScope: () => {
    useSyncExternalStore(changes.subscribe, changes.read);
    return phone.allowed;
  },
}));
vi.mock("../../state/privacy", () => ({
  usePrivacyStatus: (environmentId: string) => {
    useSyncExternalStore(changes.subscribe, changes.read);
    return {
      status: computers.status[environmentId] ?? null,
      loading: false,
      error: null,
      refresh: () => {},
    };
  },
  usePrivacyActions: (environmentId: string) => {
    const to =
      (ask: (input: unknown) => unknown) =>
      (input: unknown): unknown => {
        computers.asked.push(environmentId);
        return ask(input);
      };
    return {
      configure: to(computers.configure),
      signIn: to(computers.signIn),
      account: to(computers.account),
      setUsageData: to(computers.setUsageData),
      changeVault: to(computers.changeVault),
      setPreference: to(computers.setPreference),
    };
  },
  useUsageDataStatus: () => {
    useSyncExternalStore(changes.subscribe, changes.read);
    return computers.usage;
  },
  usePrivacyVault: (_environmentId: string, shown: boolean) => {
    computers.vaultAsked.push(shown);
    return { vault: shown ? computers.vault : null, loading: false, failed: false };
  },
  useSignInOptions: () => ({ options: computers.options, refresh: () => {} }),
}));
vi.mock("../../lib/openExternalUrl", () => ({ tryOpenExternalUrl: vi.fn() }));
vi.mock("../privacy/shareTextFile", () => ({ shareTextFile: vi.fn() }));
vi.mock("../../components/EnvironmentMachineSymbol", () => ({
  EnvironmentMachineSymbol: () => null,
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/SheetHeader", () => ({
  SheetHeader: (props: { title: string }) => <h1>{props.title}</h1>,
}));
vi.mock("../../components/ui/ScreenContent", () => ({ ScreenContent: Slot }));
vi.mock("../../components/ui/ScreenScrollView", () => ({ ScreenScrollView: Slot }));
vi.mock("./components/SettingsScreen", () => ({ SettingsScreen: Slot }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: (props: { children?: ReactNode; onPress?: () => void }) =>
    props.onPress === undefined ? (
      props.children
    ) : (
      <button data-link onClick={props.onPress}>
        {props.children}
      </button>
    ),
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
vi.mock("../../components/ui/ListSection", () => ({
  ListSection: (props: { title?: string; footer?: string; children?: ReactNode }) => (
    <section>
      <h3>{props.title}</h3>
      {props.children}
      <p>{props.footer}</p>
    </section>
  ),
}));
vi.mock("../../components/ui/ListChoiceRow", () => ({ ListChoiceRow: row }));
vi.mock("../../components/ui/ListRow", () => ({ ListRow: row }));
vi.mock("../../components/ui/ListActionRow", () => ({ ListActionRow: row }));
vi.mock("../../components/ui/Notice", () => ({
  Notice: (props: { message: string }) => <p role="note">{props.message}</p>,
}));
vi.mock("../../components/ui/EmptyState", () => ({
  EmptyState: (props: { title: string; detail: string }) => (
    <p>
      {props.title}
      {props.detail}
    </p>
  ),
}));
vi.mock("./components/SettingsSwitchRow", () => ({
  SettingsSwitchRow: (props: {
    label: string;
    value: boolean;
    disabled?: boolean;
    onValueChange: (value: boolean) => void;
  }) => (
    <button
      role="switch"
      aria-checked={props.value}
      disabled={props.disabled}
      onClick={() => props.onValueChange(!props.value)}
    >
      {props.label}
    </button>
  ),
}));

import { TermsAcceptanceSheet } from "../privacy/TermsAcceptanceSheet";
import { FolderProtectionSection } from "./FolderProtectionSection";
import { SettingsPrivacyRouteScreen } from "./SettingsPrivacyRouteScreen";

const office = EnvironmentId.make("office");
const home = EnvironmentId.make("home");

const legal = {
  terms: {
    version: "3",
    url: { en: "https://doedesk.com/terms", ar: "https://doedesk.com/ar/terms" },
  },
  privacy: {
    version: "2",
    url: { en: "https://doedesk.com/privacy", ar: "https://doedesk.com/ar/privacy" },
  },
};

const status = (fields: Partial<PrivacyStatus> = {}): PrivacyStatus => ({
  mode: "cloud",
  active: true,
  accountLabel: "+966 5•• ••• 123",
  endpoint: null,
  vaultSize: 2,
  problem: null,
  profileAnswered: true,
  legal,
  ...fields,
});

const mount = async (ui: () => ReactNode) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  const render = () =>
    act(() => {
      changes.announce();
      root.render(ui());
    });
  await render();
  const find = (label: string, nth = 0) => {
    const button = [...container.querySelectorAll("button")].filter(
      (candidate) => candidate.textContent === label,
    )[nth];
    if (button === undefined) throw new Error(`no button "${label}"`);
    return button;
  };
  return {
    container,
    render,
    find,
    press: (label: string, nth = 0) => act(async () => find(label, nth).click()),
    type: async (label: string, text: string) => {
      const input = container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
      if (input === null) throw new Error(`no field "${label}"`);
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
          input,
          text,
        );
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    },
    confirm: () => act(async () => alerts.at(-1)?.buttons[1]?.onPress?.()),
    [Symbol.dispose]: () => {
      act(() => root.unmount());
      vi.unstubAllGlobals();
    },
  };
};

const reset = () => {
  computers.targets = [{ environmentId: office, label: "Office Mac", serverConfig: null }];
  computers.status = { [office]: status() };
  computers.usage = null;
  computers.vault = null;
  computers.vaultAsked = [];
  computers.options = null;
  computers.asked = [];
  for (const ask of [
    computers.configure,
    computers.signIn,
    computers.account,
    computers.setUsageData,
    computers.changeVault,
    computers.setPreference,
  ]) {
    ask.mockReset();
  }
  phone.allowed = true;
  alerts.length = 0;
  navigation.navigate.mockReset();
  navigation.goBack.mockReset();
};

const screen = () => <SettingsPrivacyRouteScreen />;

it("asks for a folder's private terms only when editing and checks the host's answer before closing", async () => {
  reset();
  const projectId = ProjectId.make("project-1");
  const protection = { ...GENERAL_PROTECTION, terms: ["Orchid Run"] };
  const next = {
    ...protection,
    dates: "relative",
    ages: "hide",
    roles: true,
    terms: ["Project Hail"],
  };
  const request = { environmentId: office, input: { projectId, policy: { protection: next } } };
  const ask = computers.folderPolicy;
  ask.mockReset();
  ask
    .mockResolvedValueOnce({ _tag: "Success", value: { protection } })
    .mockResolvedValueOnce({ _tag: "Success", value: {} })
    .mockResolvedValueOnce({ _tag: "Success", value: { protection: next } });
  using screen = await mount(() => (
    <FolderProtectionSection projectId={projectId} environmentId={office} />
  ));
  expect(ask).not.toHaveBeenCalled();
  await screen.press("Change protection");
  expect(ask).toHaveBeenCalledWith({ environmentId: office, input: { projectId } });
  await screen.press("Custom");
  await screen.press("Show days apart");
  await screen.press("Hide ages");
  await screen.press("Job titles and roles");
  await screen.type("Always hide in this folder", "Project Hail");
  await screen.press("Save protection");
  expect(ask).toHaveBeenLastCalledWith(request);
  expect(screen.container.textContent).toContain("did not confirm");
  await screen.press("Save protection");
  expect(ask).toHaveBeenLastCalledWith(request);
  expect(screen.container.querySelector("input")).toBeNull();
  expect(screen.find("Change protection").getAttribute("aria-description")).toBe("Custom");
});

it("shows one computer's privacy at a time, and turns de-identification off only once the person confirms", async () => {
  reset();
  computers.targets.push({ environmentId: home, label: "Home PC", serverConfig: null });
  computers.status[home] = status({ mode: "off", active: false, accountLabel: null });
  using view = await mount(screen);
  // Privacy is a computer's own: with two connected, the person says which.
  expect(view.find("Office Mac").getAttribute("aria-pressed")).toBe("true");
  expect(view.container.textContent).toContain(
    "Personal details are found by DoeDesk Cloud in Saudi Arabia.",
  );
  expect(view.find("Hide personal details").getAttribute("aria-checked")).toBe("true");
  expect(view.container.textContent).toContain("Case files");

  // Turning it off sends every chat as written, so nothing is asked before the person agrees.
  await view.press("Hide personal details");
  expect(alerts.at(-1)?.title).toBe("Turn off de-identification?");
  expect(computers.configure).not.toHaveBeenCalled();
  computers.configure.mockResolvedValue({ ok: true, message: null, status: status() });
  await view.confirm();
  expect(computers.configure).toHaveBeenCalledExactlyOnceWith({ mode: "off" });
  expect(computers.asked).toEqual([office]);

  // The other computer has its own answer, and its own account.
  await view.press("Home PC");
  expect(view.find("Hide personal details").getAttribute("aria-checked")).toBe("false");
  expect(view.container.textContent).toContain("Your messages and files reach the AI as written.");
  expect(view.container.textContent).toContain(
    "Masking is off, so everything in your chats reaches your AI company as written.",
  );

  // A device that may only read is told so, and its switches do nothing.
  phone.allowed = false;
  await view.render();
  expect(view.container.querySelector('[role="note"]')?.textContent).toContain(
    "This device may not change this computer's privacy settings.",
  );
  expect(view.find("Hide personal details").disabled).toBe(true);
});

it("signs a computer in to DoeDesk Cloud with the consent the form showed", async () => {
  reset();
  computers.status[office] = status({ mode: "unconfigured", active: false, accountLabel: null });
  computers.options = { methods: ["phone", "email"], signUpAvailable: true, legal };
  using view = await mount(screen);
  expect(view.container.textContent).toContain("De-identification is not set up");
  await view.type("Mobile number", "+966500000123");

  // A first sign-in creates the account: nothing is sent until the box is ticked.
  await view.press("Agree and send code");
  expect(view.container.textContent).toContain("Tick the box to continue.");
  expect(computers.signIn).not.toHaveBeenCalled();

  const checkbox = view.container.querySelector<HTMLButtonElement>('button[role="checkbox"]');
  await act(async () => checkbox?.click());
  computers.signIn.mockResolvedValue({
    ok: true,
    message: null,
    methods: null,
    requestId: "request-1",
    resendIn: 60,
    signedIn: false,
    status: status({ mode: "unconfigured", active: false }),
  });
  await view.press("Agree and send code");
  // What the person agreed to is what was on screen: these versions, this wording, this language.
  expect(computers.signIn).toHaveBeenCalledExactlyOnceWith({
    step: "phoneStart",
    phone: "+966500000123",
    purpose: "signIn",
    acceptance: {
      termsVersion: "3",
      privacyVersion: "2",
      locale: "en",
      wordingId: "signup-2026-11-19",
    },
  });

  // The code goes to the computer, which holds the sign-in; the phone never does.
  expect(view.container.textContent).toContain("Enter the 6-digit code sent to");
  await view.type("Verification code", "123456");
  expect(computers.signIn).toHaveBeenLastCalledWith({
    step: "phoneVerify",
    requestId: "request-1",
    code: "123456",
  });

  // What DoeDesk Cloud refuses is said in the app's words for its code.
  computers.signIn.mockResolvedValue({
    ok: false,
    message: "rate limited",
    code: "too_many_requests",
    methods: null,
    requestId: null,
    resendIn: null,
    signedIn: false,
    status: status({ mode: "unconfigured", active: false }),
  });
  await view.press("Verify");
  expect(view.container.textContent).toContain(
    "Too many attempts. Wait a few minutes, then try again.",
  );
});

it("reads the real values only when asked, and changes the never-hide list only once confirmed", async () => {
  reset();
  computers.vault = {
    entries: [
      { token: "DOE_PERSON_AB12C", kind: "PERSON", value: "Layla Hassan" },
      { token: "DOE_ORG_XY34Z", kind: "ORG", value: "Project Falcon", pinned: true },
      { token: "DOE_ID_QQ11A", kind: "ID", value: "1098765432", removable: false },
    ],
    unmasked: [{ token: "DOE_ORG_KK22B", kind: "ORG", value: "Riyadh Court" }],
  };
  using view = await mount(screen);
  expect(view.container.textContent).toContain("This computer hides 2 values.");
  // Nothing of the vault is read, or shown, before the person asks to see it.
  expect(computers.vaultAsked.every((shown) => !shown)).toBe(true);
  expect(view.container.textContent).not.toContain("Layla Hassan");

  await view.press("Show real values");
  expect(view.container.textContent).toContain("Layla Hassan");
  expect(view.container.textContent).toContain("Riyadh Court");
  // A sealed file's value can never be sent as written: it offers no way to stop hiding it.
  const neverHide = [...view.container.querySelectorAll("button")].filter(
    (button) => button.textContent === "Never hide",
  );
  expect(neverHide).toHaveLength(1);

  const changed = { ok: true, vault: computers.vault, status: status() };
  computers.changeVault.mockResolvedValue(changed);
  await view.press("Never hide");
  expect(alerts.at(-1)?.title).toBe("Never hide “Layla Hassan”?");
  expect(computers.changeVault).not.toHaveBeenCalled();
  await view.confirm();
  expect(computers.changeVault).toHaveBeenCalledExactlyOnceWith({
    action: "stopMasking",
    token: "DOE_PERSON_AB12C",
  });

  // Hiding again and taking a word off the always-hide list send nothing more: no question.
  await view.press("Hide again");
  expect(computers.changeVault).toHaveBeenLastCalledWith({
    action: "maskAgain",
    token: "DOE_ORG_KK22B",
  });
  await view.press("Stop always hiding");
  expect(computers.changeVault).toHaveBeenLastCalledWith({
    action: "unpin",
    token: "DOE_ORG_XY34Z",
  });

  // The computer refuses what may never be sent as written, and the phone says why.
  await view.type("Words to never hide", " 1098765432 ");
  await view.press("Never hide these words");
  computers.changeVault.mockResolvedValue({ ...changed, ok: false, reason: "fixedFormat" });
  await view.confirm();
  expect(computers.changeVault).toHaveBeenLastCalledWith({
    action: "stopMaskingValue",
    value: "1098765432",
  });
  expect(view.container.textContent).toContain(
    "An ID number, IBAN, phone number, email or the like is always hidden and cannot be put on this list.",
  );

  await view.press("Hide real values");
  expect(view.container.textContent).not.toContain("Layla Hassan");
});

it("records the usage-data choice with the wording shown, and asks an account to accept updated Terms", async () => {
  reset();
  computers.usage = {
    state: "off",
    basis: "ask",
    installId: null,
    sending: false,
    blockedBy: null,
  };
  computers.status[office] = status({
    acceptance: {
      outstanding: true,
      blocked: true,
      termsVersion: "2",
      privacyVersion: "2",
      acceptedAt: "2026-10-01T00:00:00.000Z",
    },
  });
  using view = await mount(screen);
  computers.setUsageData.mockResolvedValue({ ...computers.usage, state: "on_consented" });
  await view.press("Send usage data");
  expect(computers.setUsageData).toHaveBeenCalledExactlyOnceWith({
    action: "choose",
    on: true,
    wordingId: "usage-data-settings-2026-11",
    locale: "en",
  });

  // DoeDesk Cloud refuses the account's requests: the sheet is put up once, and a row leads back.
  expect(navigation.navigate).toHaveBeenCalledExactlyOnceWith("PrivacyTerms", {
    environmentId: office,
  });
  await view.render();
  expect(navigation.navigate).toHaveBeenCalledTimes(1);
  await view.press("Accept the updated Terms of Use");
  expect(navigation.navigate).toHaveBeenCalledTimes(2);

  const sheet = () => <TermsAcceptanceSheet route={{ params: { environmentId: office } }} />;
  using terms = await mount(sheet);
  expect(terms.container.textContent).toContain("Updated Terms of Use");
  expect(terms.container.textContent).toContain(
    "DoeDesk Cloud will not check requests for this account until you accept the current Terms of Use.",
  );
  // Agreeing needs the box: the button does nothing before it is ticked.
  expect(terms.find("Agree and continue").disabled).toBe(true);
  const checkbox = terms.container.querySelector<HTMLButtonElement>('button[role="checkbox"]');
  await act(async () => checkbox?.click());

  // The documents changed under the sheet: the box is empty again, and the person is told.
  computers.account.mockResolvedValue({
    ok: false,
    code: "terms_outdated",
    message: null,
    exported: null,
    deleted: null,
    status: status(),
  });
  await terms.press("Agree and continue");
  expect(computers.account).toHaveBeenCalledExactlyOnceWith({
    action: "accept",
    acceptance: {
      termsVersion: "3",
      privacyVersion: "2",
      locale: "en",
      wordingId: "terms-sheet-2026-11",
    },
  });
  expect(terms.container.textContent).toContain(
    "The Terms of Use were updated while this screen was open.",
  );
  expect(terms.find("Agree and continue").disabled).toBe(true);

  await act(async () => checkbox?.click());
  computers.account.mockResolvedValue({
    ok: true,
    code: null,
    message: null,
    exported: null,
    deleted: null,
    status: status(),
  });
  await terms.press("Agree and continue");
  expect(navigation.goBack).toHaveBeenCalledOnce();

  // A device that may not change settings is told to accept on the computer.
  phone.allowed = false;
  await terms.render();
  expect(terms.container.textContent).toContain(
    "This device may not change this computer's privacy settings.",
  );
  expect(terms.container.querySelector('button[role="checkbox"]')).toBeNull();
});

it("covers a computer's unread graphics only when asked, and says when it could not be reached", async () => {
  reset();
  computers.targets.push({ environmentId: home, label: "Home PC", serverConfig: null });
  computers.status[home] = status({ mode: "off", active: false, accountLabel: null });
  using view = await mount(screen);
  const label = "Cover unreadable graphics and images";
  const toggle = () => view.find(label);
  // Off unless the computer says it is on: a picture's photos stay clear by default.
  expect(toggle().getAttribute("aria-checked")).toBe("false");

  computers.setPreference.mockResolvedValue(status({ coverUnreadMarks: true }));
  await view.press(label);
  expect(computers.setPreference).toHaveBeenCalledExactlyOnceWith({
    kind: "coverUnreadMarks",
    on: true,
  });
  expect(computers.asked).toEqual([office]);

  computers.status[office] = status({ coverUnreadMarks: true });
  await view.render();
  expect(toggle().getAttribute("aria-checked")).toBe("true");
  computers.setPreference.mockResolvedValue(null);
  await view.press(label);
  expect(computers.setPreference).toHaveBeenLastCalledWith({ kind: "coverUnreadMarks", on: false });
  expect(view.container.textContent).toContain("Could not reach DoeDesk on this computer.");

  // A computer that does not de-identify has nothing to cover.
  await view.press("Home PC");
  expect(() => toggle()).toThrow();
});

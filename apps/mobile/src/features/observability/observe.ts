import Constants from "expo-constants";
import { Observe } from "expo-observe";

// Importing expo-observe installs its global JS error handler; reports leave only through the relay.
const relayUrl: unknown = Constants.expoConfig?.extra?.relay?.url;
const appVariant: unknown = Constants.expoConfig?.extra?.appVariant;

export const crashReportingAvailable = typeof relayUrl === "string" && relayUrl.trim() !== "";

interface PromiseRejectionTracker {
  readonly enablePromiseRejectionTracker?: (options: {
    readonly allRejections: boolean;
    readonly onUnhandled: (id: number, rejection: unknown) => void;
  }) => void;
}

// React Native tracks unhandled rejections only in development, for LogBox; Observe has no hook.
if (!__DEV__) {
  const hermes: PromiseRejectionTracker | undefined = Reflect.get(globalThis, "HermesInternal");
  hermes?.enablePromiseRejectionTracker?.({
    allRejections: true,
    onUnhandled: (_id, rejection) => Observe.reportError(rejection),
  });
}

let latestConfiguration = 0;

function configure(dispatchingEnabled: boolean) {
  Observe.configure({
    dispatchingEnabled: crashReportingAvailable && dispatchingEnabled,
    // Opting into crashes does not opt into Observe performance metrics or traces.
    sampleRate: 0,
    errorSampleRate: 1,
    ...(typeof appVariant === "string" ? { environment: appVariant } : {}),
  });
}

export async function setCrashReportsEnabled(enabled: boolean) {
  const configuration = ++latestConfiguration;
  if (enabled && crashReportingAvailable) {
    // Drop queued events while still disabled before a new grant, not on every restart.
    await Observe.dispatchEvents();
    if (configuration !== latestConfiguration) return;
  }
  configure(enabled);
}

// Never inherit an earlier build's implicit opt-in while preferences are loading.
configure(false);
if (crashReportingAvailable) {
  void import("../../persistence/imperative")
    .then(({ loadPreferences }) => loadPreferences())
    .then((preferences) => {
      if (latestConfiguration === 0 && preferences.crashReportsEnabled === true) configure(true);
    })
    .catch(() => console.warn("[observe] could not apply the crash report setting"));
}

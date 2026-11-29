import { DEFAULT_SERVER_SETTINGS, OFFERED_PROVIDER_DRIVERS } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { knownDriverLabels } from "../policy/managedProviders.ts";
import { SCANNED_SOURCES } from "../project/AgentSessionScanner.ts";
import { BUILT_IN_DRIVERS, BUILT_IN_USAGE_DRIVERS, T3_CODE_DRIVERS } from "./builtInDrivers.ts";
import { PROVIDER_DISCOVERY_SPECS } from "./discovery/catalog.ts";
import { deriveProviderInstanceConfigMap } from "./ProviderInstanceRegistryHydration.ts";

const offered: ReadonlyArray<string> = [...OFFERED_PROVIDER_DRIVERS].toSorted();

describe("the AI tools this server offers", () => {
  it("runs the offered drivers, and the ACP Registry driver for the dev replay provider", () => {
    expect(BUILT_IN_DRIVERS.map((driver) => driver.driverKind).toSorted()).toEqual(
      [...offered, "acpRegistry"].toSorted(),
    );
  });

  it("reports a provider by default only for an offered driver", () => {
    const reported = Object.values(deriveProviderInstanceConfigMap(DEFAULT_SERVER_SETTINGS)).map(
      (instance) => instance.driver,
    );
    expect(reported.toSorted()).toEqual(offered);
  });

  it("offers every listed driver, so the list names nothing this build cannot run", () => {
    const shipped = new Set<string>(T3_CODE_DRIVERS.map((driver) => driver.driverKind));
    expect(offered.filter((driver) => !shipped.has(driver))).toEqual([]);
  });

  it("reads usage and history, looks for programs and shows an administrator only offered drivers", () => {
    const listed = [
      ...BUILT_IN_USAGE_DRIVERS.map((driver) => driver.driverKind),
      ...SCANNED_SOURCES,
      ...PROVIDER_DISCOVERY_SPECS.map((spec) => spec.driver),
      ...knownDriverLabels().map(({ driver }) => driver),
    ];
    expect(listed.filter((driver) => !offered.includes(driver))).toEqual([]);
    expect(
      knownDriverLabels()
        .map(({ driver }) => driver)
        .toSorted(),
    ).toEqual(offered);
  });
});

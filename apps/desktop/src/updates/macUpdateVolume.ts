export const DESKTOP_DOWNLOAD_URL = "https://doedesk.com/download";

/** `Contents/Resources` sits two levels inside the `.app` folder. */
export function macAppBundlePath(resourcesPath: string, resolve: (...paths: string[]) => string) {
  return resolve(resourcesPath, "..", "..");
}

/**
 * Squirrel.Mac swaps the app through the user's temp folder. Across volumes that is a copy away,
 * a delete and a copy back, and a refused copy back leaves no app. An unreadable device counts as
 * another volume. Compare with that folder, never `/`: the system volume can be another device.
 */
export function macUpdaterCrossesVolumes(input: {
  readonly platform: NodeJS.Platform;
  readonly appBundleDevice: bigint | undefined;
  readonly stagingDevice: bigint | undefined;
}): boolean {
  if (input.platform !== "darwin") return false;
  return (
    input.appBundleDevice === undefined ||
    input.stagingDevice === undefined ||
    input.appBundleDevice !== input.stagingDevice
  );
}

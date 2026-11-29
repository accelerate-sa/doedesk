import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";

import { macAppBundlePath, macUpdaterCrossesVolumes } from "./macUpdateVolume.ts";

// Devices of the startup disk's data volume, a sealed system volume reported apart from it,
// an external disk and a mounted disk image.
const DATA_VOLUME = 16777234n;
const SYSTEM_VOLUME = 16777229n;
const EXTERNAL_DISK = 16777241n;
const DISK_IMAGE = 16777246n;

describe("macUpdaterCrossesVolumes", () => {
  it("lets an app in /Applications update itself", () => {
    assert.isFalse(
      macUpdaterCrossesVolumes({
        platform: "darwin",
        appBundleDevice: DATA_VOLUME,
        stagingDevice: DATA_VOLUME,
      }),
    );
  });

  it("stops an app on another disk, such as /Volumes/work", () => {
    assert.isTrue(
      macUpdaterCrossesVolumes({
        platform: "darwin",
        appBundleDevice: EXTERNAL_DISK,
        stagingDevice: DATA_VOLUME,
      }),
    );
  });

  it("stops an app opened from a disk image", () => {
    assert.isTrue(
      macUpdaterCrossesVolumes({
        platform: "darwin",
        appBundleDevice: DISK_IMAGE,
        stagingDevice: DATA_VOLUME,
      }),
    );
  });

  it("would misjudge /Applications if it compared with the system volume behind /", () => {
    assert.isTrue(
      macUpdaterCrossesVolumes({
        platform: "darwin",
        appBundleDevice: DATA_VOLUME,
        stagingDevice: SYSTEM_VOLUME,
      }),
    );
  });

  it("stops the update when a volume cannot be read", () => {
    assert.isTrue(
      macUpdaterCrossesVolumes({
        platform: "darwin",
        appBundleDevice: undefined,
        stagingDevice: DATA_VOLUME,
      }),
    );
    assert.isTrue(
      macUpdaterCrossesVolumes({
        platform: "darwin",
        appBundleDevice: DATA_VOLUME,
        stagingDevice: undefined,
      }),
    );
  });

  it("changes nothing on Windows and Linux", () => {
    for (const platform of ["win32", "linux"] as const) {
      assert.isFalse(
        macUpdaterCrossesVolumes({
          platform,
          appBundleDevice: EXTERNAL_DISK,
          stagingDevice: DATA_VOLUME,
        }),
      );
      assert.isFalse(
        macUpdaterCrossesVolumes({
          platform,
          appBundleDevice: undefined,
          stagingDevice: undefined,
        }),
      );
    }
  });
});

describe("macAppBundlePath", () => {
  it.effect("finds the .app folder from its resources folder", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      assert.equal(
        macAppBundlePath("/Volumes/work/DoeDesk.app/Contents/Resources", path.resolve),
        "/Volumes/work/DoeDesk.app",
      );
    }).pipe(Effect.provide(Path.layer)),
  );
});

import { assert, describe, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { beforeEach, vi } from "vite-plus/test";

const {
  appendSwitchMock,
  getSwitchValueMock,
  hasSwitchMock,
  registerSchemesMock,
  setDesktopNameMock,
  mkdirSyncMock,
  writeFileSyncMock,
  copyFileSyncMock,
  execFileSyncMock,
  readFileSyncMock,
  symlinkSyncMock,
} = vi.hoisted(() => ({
  appendSwitchMock: vi.fn(),
  getSwitchValueMock: vi.fn(),
  hasSwitchMock: vi.fn(),
  registerSchemesMock: vi.fn(),
  setDesktopNameMock: vi.fn(),
  mkdirSyncMock: vi.fn(),
  writeFileSyncMock: vi.fn(),
  copyFileSyncMock: vi.fn(),
  execFileSyncMock: vi.fn(),
  readFileSyncMock: vi.fn(),
  symlinkSyncMock: vi.fn(),
}));

vi.mock("electron", () => ({
  app: {
    setDesktopName: setDesktopNameMock,
    getVersion: () => "0.0.37",
    isPackaged: true,
    getAppPath: () => "/tmp/.mount_T3/resources/app.asar",
    commandLine: {
      appendSwitch: appendSwitchMock,
      getSwitchValue: getSwitchValueMock,
      hasSwitch: hasSwitchMock,
    },
  },
  protocol: {
    registerSchemesAsPrivileged: registerSchemesMock,
  },
}));

vi.mock("node:fs", () => ({
  readFileSync: readFileSyncMock,
  existsSync: () => false,
  mkdirSync: mkdirSyncMock,
  writeFileSync: writeFileSyncMock,
  copyFileSync: copyFileSyncMock,
  symlinkSync: symlinkSyncMock,
}));

vi.mock("node:child_process", () => ({
  execFileSync: execFileSyncMock,
}));

import * as DesktopConfig from "./DesktopConfig.ts";
import * as DesktopPreReadyPlatform from "./DesktopPreReadyPlatform.ts";

describe("DesktopPreReadyPlatform", () => {
  beforeEach(() => {
    appendSwitchMock.mockReset();
    getSwitchValueMock.mockReset();
    hasSwitchMock.mockReset();
    registerSchemesMock.mockReset();
    setDesktopNameMock.mockReset();
    mkdirSyncMock.mockReset();
    writeFileSyncMock.mockReset();
    copyFileSyncMock.mockReset();
    execFileSyncMock.mockReset();
    readFileSyncMock.mockReset().mockReturnValue("{}");
    symlinkSyncMock.mockReset();
  });

  it.effect.each([
    { previousEntry: undefined, label: "missing" },
    { previousEntry: 'Exec="/Applications/deleted-previous.AppImage" %U', label: "stale" },
  ])("prepares a $label Linux desktop entry before startup yields", ({ previousEntry }) => {
    vi.stubEnv("VITE_DEV_SERVER_URL", "");
    getSwitchValueMock.mockReturnValue("");
    let desktopName = "t3code.desktop";
    let desktopEntry = previousEntry;
    let iconInstalled = false;
    let handler: string | undefined;
    const iconSource = "/tmp/.mount_T3/resources/app.asar/apps/desktop/prod-resources/icon.png";
    const iconPath = "/xdg/icons/com.doedesk.DoeDesk.desktop.png";
    const iconBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    readFileSyncMock.mockImplementation((path: string) => {
      if (path === iconSource) return iconBytes;
      return "{}";
    });
    setDesktopNameMock.mockImplementation((name: string) => {
      desktopName = name;
    });
    writeFileSyncMock.mockImplementation((path: string, contents: string | Buffer) => {
      if (path === "/xdg/applications/com.doedesk.DoeDesk.desktop") desktopEntry = String(contents);
      if (path === "/xdg/com.doedesk.DoeDesk/open-url") handler = String(contents);
      if (path === iconPath) iconInstalled = Buffer.compare(Buffer.from(contents), iconBytes) === 0;
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const portalIdentity = Promise.resolve().then(() => ({
          desktopName,
          desktopEntry,
          iconInstalled,
          handler,
        }));
        yield* Layer.build(
          DesktopPreReadyPlatform.layer.pipe(
            Layer.provide(Layer.succeed(HostProcess.Platform, "linux")),
            Layer.provide(
              DesktopConfig.layerTest({
                XDG_DATA_HOME: "/xdg",
                APPIMAGE: "/Applications/current.AppImage",
                T3CODE_HOME: " /home/alice/.t3-desktop ",
              }),
            ),
          ),
        );
        const identity = yield* Effect.promise(() => portalIdentity);
        assert.equal(identity.desktopName, "com.doedesk.DoeDesk.desktop");
        assert.include(identity.desktopEntry ?? "", "Exec=/xdg/com.doedesk.DoeDesk/open-url %U");
        assert.include(identity.handler ?? "", "app='/Applications/current.AppImage'");
        assert.include(identity.handler ?? "", "T3CODE_HOME='/home/alice/.t3-desktop'");
        assert.include(identity.desktopEntry ?? "", "Name=DoeDesk (Beta)");
        assert.include(identity.desktopEntry ?? "", "MimeType=x-scheme-handler/doedesk;");
        assert.include(
          identity.desktopEntry ?? "",
          "Icon=/xdg/icons/com.doedesk.DoeDesk.desktop.png",
        );
        assert.equal(
          copyFileSyncMock.mock.calls.length,
          0,
          "icon must not be copied out of the app bundle",
        );
        assert.isTrue(identity.iconInstalled, "icon must be written from the bundled bytes");
      }),
    ).pipe(Effect.ensuring(Effect.sync(() => vi.unstubAllEnvs())));
  });

  it.effect.each([{ relaunchedByUpdater: "true", restored: true }])(
    "restores the versioned AppImage path an update removed (updater relaunch: $relaunchedByUpdater)",
    ({ relaunchedByUpdater, restored }) => {
      vi.stubEnv("VITE_DEV_SERVER_URL", "");
      getSwitchValueMock.mockReturnValue("");
      const entryPath = "/xdg/applications/com.doedesk.DoeDesk.desktop";
      const files = new Map([[entryPath, "Exec=/Applications/DoeDesk-0.1.8-x86_64.AppImage %U\n"]]);
      readFileSyncMock.mockImplementation((path: string) => files.get(path) ?? "{}");
      writeFileSyncMock.mockImplementation((path: string, contents: string | Buffer) => {
        files.set(path, String(contents));
      });

      return Effect.scoped(
        Effect.gen(function* () {
          yield* Layer.build(
            DesktopPreReadyPlatform.layer.pipe(
              Layer.provide(Layer.succeed(HostProcess.Platform, "linux")),
              Layer.provide(
                DesktopConfig.layerTest({
                  XDG_DATA_HOME: "/xdg",
                  APPIMAGE: "/Applications/DoeDesk-x86_64.AppImage",
                  APPIMAGE_SILENT_INSTALL: relaunchedByUpdater,
                }),
              ),
            ),
          );
          assert.deepEqual(
            symlinkSyncMock.mock.calls,
            restored
              ? [["DoeDesk-x86_64.AppImage", "/Applications/DoeDesk-0.1.8-x86_64.AppImage"]]
              : [],
          );
          assert.include(
            files.get("/xdg/com.doedesk.DoeDesk/open-url"),
            "app='/Applications/DoeDesk-x86_64.AppImage'",
          );
        }),
      ).pipe(Effect.ensuring(Effect.sync(() => vi.unstubAllEnvs())));
    },
  );

  it.effect.each([
    { platform: "win32", given: {}, expected: "MediaRouter,DialMediaRouteProvider" },
    {
      platform: "darwin",
      given: { "disable-features": "Vulkan" },
      expected: "Vulkan,MediaRouter,DialMediaRouteProvider",
    },
    {
      platform: "win32",
      given: { "enable-features": "MediaRouter", "disable-features": "DialMediaRouteProvider" },
      expected: undefined,
    },
    {
      platform: "linux",
      given: { "ozone-platform": "wayland", "disable-features": "Vulkan" },
      expected:
        "Vulkan,FontDataServiceLinux,WaylandWpColorManagerV1,MediaRouter,DialMediaRouteProvider",
    },
    {
      platform: "linux",
      given: {
        "ozone-platform": "wayland",
        "enable-features": "MediaRouter,DialMediaRouteProvider",
      },
      expected: "FontDataServiceLinux,WaylandWpColorManagerV1",
    },
    {
      platform: "linux",
      given: { "ozone-platform": "x11" },
      expected: "FontDataServiceLinux,MediaRouter,DialMediaRouteProvider",
    },
  ] as const)(
    "passes one merged --disable-features on $platform given $given",
    ({ platform, given, expected }) => {
      vi.stubEnv("T3CODE_HOME", "/isolated");
      vi.stubEnv("VITE_DEV_SERVER_URL", "");
      vi.stubEnv("XDG_CURRENT_DESKTOP", "Hyprland");
      const commandLine = new Map<string, string>(Object.entries(given));
      hasSwitchMock.mockImplementation((name: string) => commandLine.has(name));
      getSwitchValueMock.mockImplementation((name: string) => commandLine.get(name) ?? "");
      execFileSyncMock.mockReturnValue(
        JSON.stringify({
          version: "0.48.1",
          tag: "v0.48.1",
          commit: "29e2e59fdbab8ed2cc23a20e3c6043d5decb5cdc",
          dirty: false,
        }),
      );

      return Effect.gen(function* () {
        yield* DesktopPreReadyPlatform.make;
        assert.deepEqual(
          appendSwitchMock.mock.calls.filter(([name]) => name === "disable-features"),
          expected === undefined ? [] : [["disable-features", expected]],
        );
      }).pipe(
        Effect.provideService(HostProcess.Platform, platform),
        Effect.ensuring(Effect.sync(() => vi.unstubAllEnvs())),
      );
    },
  );
});

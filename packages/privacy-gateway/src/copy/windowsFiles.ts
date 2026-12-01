import * as NodeChildProcess from "node:child_process";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

// oxlint-disable-next-line t3code/no-global-process-runtime -- Standalone file I/O must use the native filesystem rather than a simulated host.
export const windowsFileSystem = NodeOS.platform() === "win32";

const DEVICE = /^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?: *\.|$)/iu;

export const windowsCopyName = (name: string): string =>
  name.length > 0 &&
  name.length <= 255 &&
  !/["<>:|?*\\/\x00-\x1f]/u.test(name) &&
  !/[. ]$/u.test(name) &&
  !DEVICE.test(name)
    ? name
    : `_${name
        .replace(/["<>:|?*\\/\x00-\x1f]/gu, "_")
        .slice(0, 254)
        .replace(/[. ]+$/u, "")}`;

/**
 * The identity every container the launcher starts holds: Windows derives it from the name
 * `doedeskPrograms` (`native/confine`), the same on every computer.
 */
export const WINDOWS_CONTAINERS_SID =
  "S-1-15-3-1024-1474810816-748114335-1676641767-1582053891-1437249110-589087620-354373040-2775703579";

// The same check as `doedesk-confine ensure-root`, for a checkout that has not built the launcher.
// Create with the private DACL in the same operation as mkdir: a later chmod or ACL
// replacement would leave a public directory between the two operations.
const PRIVATE_DIRECTORY = String.raw`
$ErrorActionPreference = 'Stop'
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
$security = [Security.AccessControl.DirectorySecurity]::new()
$security.SetOwner($sid)
$security.SetAccessRuleProtection($true, $false)
$rule = [Security.AccessControl.FileSystemAccessRule]::new(
  $sid, 'FullControl', 'ContainerInherit, ObjectInherit', 'None', 'Allow'
)
$security.AddAccessRule($rule)
$dir = [IO.DirectoryInfo]::new($env:DOEDESK_ACL_DIRECTORY)
$dir.Create($security)
$dir.Refresh()
if (-not $dir.Exists -or ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint)) { exit 1 }

$actual = $dir.GetAccessControl('Access, Owner')
if (-not $actual.AreAccessRulesProtected -or
    $actual.GetOwner([Security.Principal.SecurityIdentifier]) -ne $sid) { exit 1 }
# The launcher that confines an agent lets its containers see that this folder exists (not list
# or read it): PowerShell looks at every folder on the way to its own. That one entry may stand.
$seen = [Security.Principal.SecurityIdentifier]::new($env:DOEDESK_CONTAINERS_SID)
$rules = @($actual.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]) | Where-Object {
  -not ($_.IdentityReference -eq $seen -and
        $_.AccessControlType -eq 'Allow' -and
        $_.InheritanceFlags -eq 'None' -and
        ([int]$_.FileSystemRights -band (-bnot 0x1000A0)) -eq 0)
})
if ($rules.Count -ne 1 -or
    $rules[0].IdentityReference -ne $sid -or
    $rules[0].FileSystemRights -ne $rule.FileSystemRights -or
    $rules[0].InheritanceFlags -ne $rule.InheritanceFlags -or
    $rules[0].PropagationFlags -ne $rule.PropagationFlags -or
    $rules[0].AccessControlType -ne $rule.AccessControlType) { exit 1 }
`;

/**
 * Makes `root`, open to this Windows account alone, or checks that it already is. `launcher`:
 * `doedesk-confine.exe`, which every install carries; without one, PowerShell does it.
 */
export const ensurePrivateWindowsCopyRoot = (root: string, launcher?: string): void => {
  try {
    if (launcher !== undefined) {
      NodeChildProcess.execFileSync(launcher, ["ensure-root", root], {
        stdio: "ignore",
        timeout: 10_000,
        windowsHide: true,
      });
      return;
    }
    const powershell = NodePath.win32.join(
      process.env.SystemRoot ?? "C:\\Windows",
      "System32",
      "WindowsPowerShell",
      "v1.0",
      "powershell.exe",
    );
    NodeChildProcess.execFileSync(
      powershell,
      [
        "-NoProfile",
        "-NonInteractive",
        "-EncodedCommand",
        Buffer.from(PRIVATE_DIRECTORY, "utf16le").toString("base64"),
      ],
      {
        env: {
          ...process.env,
          DOEDESK_ACL_DIRECTORY: root,
          DOEDESK_CONTAINERS_SID: WINDOWS_CONTAINERS_SID,
        },
        stdio: "ignore",
        timeout: 10_000,
        windowsHide: true,
      },
    );
  } catch {
    throw new Error(
      "DoeDesk could not make a working folder that only your Windows account can access.",
    );
  }
};

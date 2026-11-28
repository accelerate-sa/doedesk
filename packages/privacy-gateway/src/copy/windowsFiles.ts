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
$rules = @($actual.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]))
if ($rules.Count -ne 1 -or
    $rules[0].IdentityReference -ne $sid -or
    $rules[0].FileSystemRights -ne $rule.FileSystemRights -or
    $rules[0].InheritanceFlags -ne $rule.InheritanceFlags -or
    $rules[0].PropagationFlags -ne $rule.PropagationFlags -or
    $rules[0].AccessControlType -ne $rule.AccessControlType) { exit 1 }
`;

export const ensurePrivateWindowsCopyRoot = (root: string): void => {
  const powershell = NodePath.win32.join(
    process.env.SystemRoot ?? "C:\\Windows",
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
  try {
    NodeChildProcess.execFileSync(
      powershell,
      [
        "-NoProfile",
        "-NonInteractive",
        "-EncodedCommand",
        Buffer.from(PRIVATE_DIRECTORY, "utf16le").toString("base64"),
      ],
      {
        env: { ...process.env, DOEDESK_ACL_DIRECTORY: root },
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

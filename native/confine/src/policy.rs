//! What one confined program may reach, as the app wrote it. Everything here is checked before
//! anything is changed on the computer: a policy that is refused starts nothing.

use std::collections::BTreeMap;

use serde::Deserialize;

/// Capabilities the launcher will give a container. Anything else is refused: the local network,
/// the person's libraries and their Windows sign-in are capabilities too.
const CAPABILITIES: &[&str] = &[
    "internetClient",
    "registryRead",
    "lpacCom",
    "lpacInstrumentation",
];

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Policy {
    /// The AppContainer's name. One per chat: a container reads only what is granted to it.
    pub container: String,
    /// Less-privileged: files and registry keys open to every packaged app stay closed.
    #[serde(default = "yes")]
    pub less_privileged: bool,
    #[serde(default)]
    pub capabilities: Vec<String>,
    /// Folders and files the program reads and runs: its own program files.
    #[serde(default)]
    pub read: Vec<String>,
    /// Folders the program reads and writes: the copy, its temp folder, its home.
    #[serde(default)]
    pub write: Vec<String>,
    /// Folders above the granted ones that the program may see exist, and nothing in them.
    /// PowerShell and others look at every folder on the way to their working folder.
    #[serde(default)]
    pub visible: Vec<String>,
    /// The person's own places. No grant may touch one, hold one, or lie in one.
    pub closed: Vec<String>,
    pub cwd: String,
    /// The program's environment. Of the launcher's own, only what `inherits` names is added.
    pub environment: BTreeMap<String, String>,
    /// Variables of the launcher's own environment the program is given too: a name, or the
    /// start of one ended by `*`. The app passes a sign-in this way, so it is in no file.
    #[serde(default)]
    pub inherits: Vec<String>,
    #[serde(default)]
    pub pipes: Vec<PipePolicy>,
    /// The names helper (`names/lib.rs`) to load into the program before it runs, for a program
    /// that asks Windows for the full names of its own files. It must lie among the `read` grants.
    #[serde(default)]
    pub names: Option<String>,
    #[serde(default)]
    pub tokens: Vec<TokenPolicy>,
}

/// A pipe only this container may open, where the launcher asks the app's own token service
/// (outside the container) for a fresh access token and hands back its answer. The program
/// inside gets tokens it can use and never the sign-in that renews them.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TokenPolicy {
    pub name: String,
    /// The app's token service, `\\.\pipe\t3-token-<id>`.
    pub broker: String,
    /// The one request the launcher sends it, a line of JSON naming the sign-in.
    pub request: String,
}

/// The token service's pipe name, without its `\\.\pipe\` prefix, when it is one.
pub fn broker_pipe(broker: &str) -> Result<&str, Refusal> {
    let name = broker
        .strip_prefix("\\\\.\\pipe\\")
        .filter(|name| name.starts_with("t3-token-"))
        .filter(|name| name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-'));
    name.ok_or_else(|| Refusal("the token service must be the app's own pipe".into()))
}

/// A named pipe only this container may open, where the launcher answers for the app's own MCP
/// server. The container has no loopback, and the server's key never enters it.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PipePolicy {
    pub name: String,
    /// The MCP server on this computer, `http://127.0.0.1:<port>/<path>`.
    pub endpoint: String,
    #[serde(default)]
    pub headers: BTreeMap<String, String>,
}

fn yes() -> bool {
    true
}

#[derive(Debug, PartialEq, Eq)]
pub struct Refusal(pub String);

impl std::fmt::Display for Refusal {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.0)
    }
}

fn refuse<T>(message: impl Into<String>) -> Result<T, Refusal> {
    Err(Refusal(message.into()))
}

/// A path on a lettered drive, as its parts in lower case. Windows compares names without case.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DrivePath(Vec<String>);

impl DrivePath {
    /// Refuses whatever could name another place than it spells: a network or device path, a
    /// relative part, a stream, or a name Windows trims.
    pub fn parse(text: &str) -> Result<Self, Refusal> {
        let bytes = text.as_bytes();
        let lettered = bytes.len() >= 3
            && bytes[0].is_ascii_alphabetic()
            && bytes[1] == b':'
            && (bytes[2] == b'\\' || bytes[2] == b'/');
        if !lettered {
            return refuse(format!("not a path on a lettered drive: {text}"));
        }
        let mut parts = vec![text[..1].to_lowercase()];
        for part in text[3..].split(['\\', '/']) {
            if part.is_empty() {
                continue;
            }
            if part == "." || part == ".." {
                return refuse(format!("a relative part in a path: {text}"));
            }
            if part.ends_with('.') || part.ends_with(' ') {
                return refuse(format!("a name Windows would trim: {text}"));
            }
            if part.contains([':', '*', '?', '"', '<', '>', '|', '\0']) {
                return refuse(format!("a name Windows does not allow: {text}"));
            }
            parts.push(part.to_lowercase());
        }
        Ok(Self(parts))
    }

    pub fn is_root(&self) -> bool {
        self.0.len() == 1
    }

    /// True when `self` is `other` or lies inside it.
    pub fn is_within(&self, other: &DrivePath) -> bool {
        self.0.len() >= other.0.len() && self.0[..other.0.len()] == other.0[..]
    }

    /// True when opening `self` would open `other`, or the reverse.
    pub fn overlaps(&self, other: &DrivePath) -> bool {
        self.is_within(other) || other.is_within(self)
    }
}

pub fn container_name(name: &str) -> Result<(), Refusal> {
    let allowed = |c: char| c.is_ascii_alphanumeric() || c == '.' || c == '-';
    if name.is_empty() || name.len() > 64 || !name.chars().all(allowed) {
        return refuse("the container's name must be 1 to 64 letters, digits, dots or dashes");
    }
    Ok(())
}

/// Checks one grant against the closed places, as written or as the file system resolved it.
pub fn check_grant(path: &str, closed: &[DrivePath]) -> Result<DrivePath, Refusal> {
    let parsed = DrivePath::parse(path)?;
    if parsed.is_root() {
        return refuse(format!("a whole drive cannot be granted: {path}"));
    }
    if closed.iter().any(|place| parsed.overlaps(place)) {
        return refuse(format!("a grant touches a place that stays closed: {path}"));
    }
    Ok(parsed)
}

/// The folder the app makes copies in, as `ensure-root` takes it: never a whole drive.
pub fn root_path(path: &str) -> Result<DrivePath, Refusal> {
    let parsed = DrivePath::parse(path)?;
    if parsed.is_root() {
        return refuse(format!(
            "a whole drive cannot be the copies' folder: {path}"
        ));
    }
    Ok(parsed)
}

/// `FILE_ALL_ACCESS`: what the person's account holds on the copies' folder.
pub const FULL_CONTROL: u32 = 0x001F_01FF;
/// `FILE_READ_ATTRIBUTES | FILE_TRAVERSE | SYNCHRONIZE`: what `visible` gives containers.
pub const SEE_ONLY: u32 = 0x0010_00A0;
/// `OBJECT_INHERIT_ACE | CONTAINER_INHERIT_ACE`, and nothing else.
pub const INHERITED_BY_ALL: u8 = 0x1 | 0x2;

/// One entry of a folder's permissions, as Windows stored it.
#[derive(Debug, Clone)]
pub struct Entry {
    /// `ACCESS_ALLOWED_ACE_TYPE`. Any other kind of entry is refused.
    pub allowed: bool,
    pub sid: String,
    pub mask: u32,
    pub flags: u8,
}

/// The copies' folder is the person's alone: theirs, inheriting nothing from above, and open to
/// nobody else. The one other entry that may stand is the launcher's own `visible` grant to the
/// identity every container holds (`programs`): that the folder exists, not what is in it.
pub fn check_private_root(
    owner: &str,
    protected: bool,
    entries: Option<&[Entry]>,
    user: &str,
    programs: &str,
) -> Result<(), Refusal> {
    if owner != user {
        return refuse(format!(
            "the copies' folder belongs to {owner}, not this account"
        ));
    }
    if !protected {
        return refuse("the copies' folder takes permissions from the folder above it");
    }
    let Some(entries) = entries else {
        return refuse("the copies' folder is open to everyone");
    };
    let mut own = 0;
    for entry in entries {
        let mine = entry.allowed
            && entry.sid == user
            && entry.mask == FULL_CONTROL
            && entry.flags == INHERITED_BY_ALL;
        let seen = entry.allowed
            && entry.sid == programs
            && entry.flags == 0
            && entry.mask & !SEE_ONLY == 0;
        if mine {
            own += 1;
        } else if !seen {
            return refuse(format!(
                "the copies' folder has another entry: {} 0x{:08x}",
                entry.sid, entry.mask
            ));
        }
    }
    if own != 1 {
        return refuse("the copies' folder does not give this account full control once");
    }
    Ok(())
}

/// The MCP server's address: on this computer only, so the launcher cannot be turned into a way
/// to another one.
pub fn parse_endpoint(endpoint: &str) -> Result<(u16, String), Refusal> {
    let rest = endpoint
        .strip_prefix("http://127.0.0.1:")
        .or_else(|| endpoint.strip_prefix("http://localhost:"));
    let Some(rest) = rest else {
        return refuse("the MCP server must be at http://127.0.0.1");
    };
    let (port, path) = match rest.find('/') {
        Some(at) => (&rest[..at], &rest[at..]),
        None => (rest, "/"),
    };
    let Ok(port) = port.parse::<u16>() else {
        return refuse("the MCP server's port is not a number");
    };
    if port == 0 || path.contains(['\r', '\n', ' ']) {
        return refuse("the MCP server's address is malformed");
    }
    Ok((port, path.to_owned()))
}

impl Policy {
    pub fn parse(text: &str) -> Result<Self, Refusal> {
        let policy: Policy =
            serde_json::from_str(text).map_err(|cause| Refusal(format!("policy: {cause}")))?;
        policy.check()?;
        Ok(policy)
    }

    pub fn closed_places(&self) -> Result<Vec<DrivePath>, Refusal> {
        self.closed
            .iter()
            .map(|path| DrivePath::parse(path))
            .collect()
    }

    fn check(&self) -> Result<(), Refusal> {
        container_name(&self.container)?;
        for capability in &self.capabilities {
            if !CAPABILITIES.contains(&capability.as_str()) {
                return refuse(format!("capability not allowed: {capability}"));
            }
        }
        if self.closed.is_empty() {
            return refuse("the policy names no closed place: the person's home folder at least");
        }
        let closed = self.closed_places()?;
        if self.write.is_empty() {
            return refuse("the policy grants no folder to work in");
        }
        let mut granted = Vec::new();
        for path in self.read.iter().chain(&self.write) {
            granted.push(check_grant(path, &closed)?);
        }
        for path in &self.visible {
            let seen = check_grant(path, &closed)?;
            // Only a folder that leads to a granted one: seeing is for finding the way there.
            if !granted.iter().any(|grant| grant.is_within(&seen)) {
                return refuse(format!(
                    "a visible folder leads to nothing that is granted: {path}"
                ));
            }
        }
        let cwd = DrivePath::parse(&self.cwd)?;
        if !granted.iter().any(|grant| cwd.is_within(grant)) {
            return refuse("the working folder is not among the granted folders");
        }
        for (name, value) in &self.environment {
            if name.is_empty() || name.contains(['=', '\0']) || value.contains('\0') {
                return refuse(format!("environment variable malformed: {name}"));
            }
        }
        for name in &self.inherits {
            let name = name.strip_suffix('*').unwrap_or(name);
            if name.is_empty() || name.contains(['=', '*', '\0']) {
                return refuse("an inherited variable's name is malformed");
            }
        }
        // Windows needs it to load a program at all, and no default is taken from the launcher.
        if !self
            .environment
            .keys()
            .any(|name| name.eq_ignore_ascii_case("SystemRoot"))
        {
            return refuse("the environment lacks SystemRoot");
        }
        // Measured: without it Windows starts nothing in a container (error 203).
        if !self
            .environment
            .keys()
            .any(|name| name.eq_ignore_ascii_case("LOCALAPPDATA"))
        {
            return refuse("the environment lacks LOCALAPPDATA");
        }
        if let Some(names) = &self.names {
            let helper = DrivePath::parse(names)?;
            let readable = self
                .read
                .iter()
                .filter_map(|path| DrivePath::parse(path).ok())
                .any(|grant| helper.is_within(&grant));
            if !names.to_lowercase().ends_with(".dll") || !readable {
                return refuse("the names helper must be a .dll among the read grants");
            }
        }
        for token in &self.tokens {
            container_name(&token.name)?;
            broker_pipe(&token.broker)?;
            if token.request.len() > 1024 || token.request.contains(['\n', '\r', '\0']) {
                return refuse("a token request is malformed");
            }
        }
        for pipe in &self.pipes {
            container_name(&pipe.name)?;
            parse_endpoint(&pipe.endpoint)?;
            for (name, value) in &pipe.headers {
                if name.is_empty()
                    || name.contains([':', '\r', '\n'])
                    || value.contains(['\r', '\n'])
                {
                    return refuse("an MCP header is malformed");
                }
            }
        }
        Ok(())
    }

    /// The environment block `CreateProcessW` takes: sorted without case, each entry and the
    /// block itself ended by a zero.
    /// The program's variables: the policy's own, and of `own` (the launcher's) those inherited.
    /// A name the policy sets is never taken from the launcher.
    pub fn environment_of(
        &self,
        own: impl Iterator<Item = (String, String)>,
    ) -> BTreeMap<String, String> {
        let mut all = self.environment.clone();
        for (name, value) in own {
            let inherited = self
                .inherits
                .iter()
                .any(|pattern| match pattern.strip_suffix('*') {
                    Some(start) => {
                        name.len() >= start.len() && name[..start.len()].eq_ignore_ascii_case(start)
                    }
                    None => name.eq_ignore_ascii_case(pattern),
                });
            let set = all.keys().any(|known| known.eq_ignore_ascii_case(&name));
            if inherited && !set && !value.contains('\0') {
                all.insert(name, value);
            }
        }
        all
    }

    pub fn environment_block(&self, own: impl Iterator<Item = (String, String)>) -> Vec<u16> {
        let all = self.environment_of(own);
        let mut entries: Vec<(&String, &String)> = all.iter().collect();
        entries.sort_by_key(|(name, _)| name.to_uppercase());
        let mut block = Vec::new();
        for (name, value) in entries {
            block.extend(format!("{name}={value}").encode_utf16());
            block.push(0);
        }
        block.push(0);
        block
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn policy(change: impl FnOnce(&mut serde_json::Value)) -> Result<Policy, Refusal> {
        let mut value = serde_json::json!({
            "container": "doedesk.chat.a1",
            "capabilities": ["internetClient"],
            "read": ["C:\\ProgramData\\DoeDesk\\tools\\claude"],
            "write": ["C:\\ProgramData\\DoeDesk\\copies\\a1\\work", "C:\\ProgramData\\DoeDesk\\copies\\a1\\home"],
            "closed": ["C:\\Users\\Sara", "D:\\Clients\\Case 12"],
            "cwd": "C:\\ProgramData\\DoeDesk\\copies\\a1\\work",
            "environment": { "SystemRoot": "C:\\Windows", "PATH": "C:\\Windows\\System32", "LOCALAPPDATA": "C:\\l" },
        });
        change(&mut value);
        Policy::parse(&value.to_string())
    }

    fn refused(change: impl FnOnce(&mut serde_json::Value)) -> String {
        policy(change).expect_err("the policy should be refused").0
    }

    #[test]
    fn accepts_a_policy_that_grants_only_neutral_folders() {
        let policy = policy(|_| {}).expect("accepted");
        assert!(policy.less_privileged);
        assert_eq!(policy.write.len(), 2);
    }

    #[test]
    fn hands_out_tokens_only_from_the_apps_own_token_service() {
        let token = |broker: &str, request: &str| {
            policy(|value| {
                value["tokens"] = serde_json::json!([
                    { "name": "doedesk-token-1", "broker": broker, "request": request }
                ])
            })
        };
        let request = "{\"version\":1}";
        assert!(token("\\\\.\\pipe\\t3-token-0b1c-22", request).is_ok());
        for broker in [
            "\\\\.\\pipe\\other",
            "\\\\server\\pipe\\t3-token-1",
            "\\\\.\\pipe\\t3-token-1\\..\\x",
            "C:\\t3-token-1",
        ] {
            assert!(token(broker, request).is_err(), "{broker}");
        }
        assert!(token("\\\\.\\pipe\\t3-token-1", "{}\n{}").is_err());
        assert_eq!(broker_pipe("\\\\.\\pipe\\t3-token-ab"), Ok("t3-token-ab"));
    }

    #[test]
    fn takes_a_names_helper_only_from_among_the_read_grants() {
        let helper = "C:\\ProgramData\\DoeDesk\\tools\\claude\\names.dll";
        let accepted = policy(|value| value["names"] = helper.into()).expect("accepted");
        assert_eq!(accepted.names.as_deref(), Some(helper));
        for path in [
            "C:\\ProgramData\\DoeDesk\\copies\\a1\\work\\names.dll",
            "C:\\ProgramData\\DoeDesk\\tools\\claude\\names.exe",
            "names.dll",
        ] {
            assert!(
                refused(|value| value["names"] = path.into()).len() > 0,
                "{path}"
            );
        }
    }

    #[test]
    fn refuses_a_grant_on_the_home_folder_above_it_or_inside_it() {
        for path in [
            "C:\\Users\\Sara",
            "C:\\Users",
            "c:/users/sara/Documents",
            "C:\\USERS\\SARA\\.claude",
        ] {
            let message = refused(|value| value["read"] = serde_json::json!([path]));
            assert!(message.contains("stays closed"), "{path}: {message}");
        }
        let message = refused(|value| value["write"][0] = "D:\\Clients".into());
        assert!(message.contains("stays closed"), "{message}");
    }

    #[test]
    fn refuses_a_whole_drive_a_network_path_and_a_device_path() {
        assert!(
            refused(|value| value["read"] = serde_json::json!(["C:\\"])).contains("whole drive")
        );
        for path in [
            "\\\\server\\share\\x",
            "\\\\?\\C:\\ProgramData\\x",
            "\\\\.\\C:\\x",
            "tools\\claude",
            "C:tools",
        ] {
            let message = refused(|value| value["read"] = serde_json::json!([path]));
            assert!(message.contains("lettered drive"), "{path}: {message}");
        }
    }

    #[test]
    fn refuses_a_path_that_names_another_place_than_it_spells() {
        for path in [
            "C:\\ProgramData\\DoeDesk\\..\\..\\Users\\Sara",
            "C:\\ProgramData\\DoeDesk\\tools.",
            "C:\\ProgramData\\DoeDesk\\tools \\x",
            "C:\\ProgramData\\DoeDesk\\tools:stream",
        ] {
            refused(|value| value["read"] = serde_json::json!([path]));
        }
    }

    #[test]
    fn refuses_a_policy_with_nothing_closed_or_nothing_to_work_in() {
        assert!(
            refused(|value| value["closed"] = serde_json::json!([])).contains("no closed place")
        );
        assert!(refused(|value| value["write"] = serde_json::json!([])).contains("no folder"));
        assert!(
            refused(|value| value
                .as_object_mut()
                .unwrap()
                .remove("closed")
                .map(|_| ())
                .unwrap())
            .contains("closed")
        );
    }

    #[test]
    fn a_visible_folder_must_lead_to_a_grant_and_stay_out_of_closed_places() {
        policy(|value| {
            value["visible"] = serde_json::json!([
                "C:\\ProgramData\\DoeDesk",
                "C:\\ProgramData\\DoeDesk\\copies\\a1"
            ])
        })
        .expect("accepted");
        assert!(
            refused(|value| value["visible"] = serde_json::json!(["C:\\Elsewhere"]))
                .contains("leads to nothing")
        );
        assert!(
            refused(|value| value["visible"] = serde_json::json!(["C:\\Users"]))
                .contains("stays closed")
        );
        assert!(
            refused(|value| value["visible"] = serde_json::json!(["C:\\"])).contains("whole drive")
        );
    }

    #[test]
    fn refuses_a_working_folder_outside_the_grants() {
        let message = refused(|value| value["cwd"] = "C:\\ProgramData\\DoeDesk\\copies".into());
        assert!(message.contains("working folder"), "{message}");
    }

    #[test]
    fn refuses_capabilities_that_open_the_local_network_or_the_persons_libraries() {
        for capability in [
            "privateNetworkClientServer",
            "enterpriseAuthentication",
            "documentsLibrary",
            "internetClientServer",
            "lpacIdentityServices",
        ] {
            let message = refused(|value| value["capabilities"] = serde_json::json!([capability]));
            assert!(message.contains("capability not allowed"), "{message}");
        }
    }

    #[test]
    fn refuses_unknown_keys_and_a_malformed_environment() {
        assert!(refused(|value| value["allowEverything"] = true.into()).contains("unknown field"));
        assert!(refused(|value| value["environment"]["A=B"] = "x".into()).contains("malformed"));
        assert!(
            refused(|value| value["environment"] = serde_json::json!({ "PATH": "x" }))
                .contains("SystemRoot")
        );
    }

    #[test]
    fn refuses_an_mcp_server_that_is_not_on_this_computer() {
        for endpoint in [
            "http://10.0.0.5:80/mcp",
            "https://127.0.0.1:1/mcp",
            "http://127.0.0.1/mcp",
            "http://127.0.0.1:x/mcp",
        ] {
            refused(|value| {
                value["pipes"] =
                    serde_json::json!([{ "name": "doedesk-a1", "endpoint": endpoint }]);
            });
        }
        let accepted = policy(|value| {
            value["pipes"] = serde_json::json!([{
                "name": "doedesk-a1",
                "endpoint": "http://127.0.0.1:3773/mcp",
                "headers": { "Authorization": "Bearer k" },
            }]);
        })
        .expect("accepted");
        assert_eq!(
            parse_endpoint(&accepted.pipes[0].endpoint),
            Ok((3773, "/mcp".to_owned()))
        );
    }

    #[test]
    fn inherits_only_named_variables_and_never_one_the_policy_sets() {
        let policy = policy(|value| {
            value["environment"] = serde_json::json!({ "SystemRoot": "C:\\Windows", "LOCALAPPDATA": "C:\\l", "CLAUDE_CONFIG_DIR": "C:\\chat\\h" });
            value["inherits"] = serde_json::json!(["CLAUDE_*", "ANTHROPIC_API_KEY"]);
        })
        .expect("accepted");
        let own = [
            ("CLAUDE_CODE_OAUTH_TOKEN", "token"),
            ("claude_config_dir", "C:\\Users\\Sara\\.claude"),
            ("ANTHROPIC_API_KEY", "key"),
            ("USERPROFILE", "C:\\Users\\Sara"),
            ("OneDrive", "C:\\Users\\Sara\\OneDrive"),
        ]
        .into_iter()
        .map(|(name, value)| (name.to_owned(), value.to_owned()));
        let all = policy.environment_of(own);
        assert_eq!(
            all.get("CLAUDE_CODE_OAUTH_TOKEN").map(String::as_str),
            Some("token")
        );
        assert_eq!(
            all.get("ANTHROPIC_API_KEY").map(String::as_str),
            Some("key")
        );
        assert_eq!(
            all.get("CLAUDE_CONFIG_DIR").map(String::as_str),
            Some("C:\\chat\\h")
        );
        assert!(!all.contains_key("claude_config_dir"));
        assert!(!all.contains_key("USERPROFILE") && !all.contains_key("OneDrive"));
        assert!(
            refused(|value| value["inherits"] = serde_json::json!(["*"])).contains("malformed")
        );
    }

    const USER: &str = "S-1-5-21-1-2-3-1001";
    const PROGRAMS: &str = "S-1-15-3-1024-1474810816-748114335-1676641767-1582053891-1437249110-589087620-354373040-2775703579";

    fn entry(sid: &str, mask: u32, flags: u8) -> Entry {
        Entry {
            allowed: true,
            sid: sid.into(),
            mask,
            flags,
        }
    }

    fn private(owner: &str, protected: bool, entries: Option<&[Entry]>) -> Result<(), Refusal> {
        check_private_root(owner, protected, entries, USER, PROGRAMS)
    }

    #[test]
    fn takes_the_copies_folder_only_below_a_drive() {
        assert!(root_path("C:\\DoeDesk-0a1b2c3d").is_ok());
        for path in [
            "C:\\",
            "C:/",
            "C:",
            "C:DoeDesk",
            "DoeDesk",
            "\\\\server\\share\\DoeDesk",
            "\\\\?\\C:\\DoeDesk",
            "\\\\.\\C:\\DoeDesk",
            "C:\\DoeDesk\\..\\Users\\Sara",
            "C:\\DoeDesk.",
            "C:\\DoeDesk:stream",
        ] {
            assert!(root_path(path).is_err(), "{path}");
        }
    }

    #[test]
    fn accepts_a_copies_folder_only_the_account_holds() {
        let mine = entry(USER, FULL_CONTROL, INHERITED_BY_ALL);
        assert_eq!(
            private(USER, true, Some(std::slice::from_ref(&mine))),
            Ok(())
        );
        let seen = entry(PROGRAMS, SEE_ONLY, 0);
        assert_eq!(
            private(USER, true, Some(&[mine.clone(), seen.clone()])),
            Ok(())
        );
        let less = entry(PROGRAMS, 0x0000_0020, 0);
        assert_eq!(private(USER, true, Some(&[less, mine])), Ok(()));
    }

    #[test]
    fn refuses_a_copies_folder_another_can_reach() {
        let mine = entry(USER, FULL_CONTROL, INHERITED_BY_ALL);
        assert!(private("S-1-5-32-544", true, Some(std::slice::from_ref(&mine))).is_err());
        assert!(private(USER, false, Some(std::slice::from_ref(&mine))).is_err());
        assert!(private(USER, true, None).is_err());
        assert!(private(USER, true, Some(&[])).is_err());
        assert!(private(USER, true, Some(&[mine.clone(), mine.clone()])).is_err());
        for other in [
            entry("S-1-1-0", 0x0012_00A9, INHERITED_BY_ALL),
            entry("S-1-5-32-545", FULL_CONTROL, INHERITED_BY_ALL),
            entry(PROGRAMS, SEE_ONLY | 0x1, 0),
            entry(PROGRAMS, SEE_ONLY, INHERITED_BY_ALL),
            entry(PROGRAMS, SEE_ONLY, 0x2),
            entry("S-1-15-2-1", SEE_ONLY, 0),
            Entry {
                allowed: false,
                sid: USER.into(),
                mask: FULL_CONTROL,
                flags: INHERITED_BY_ALL,
            },
        ] {
            assert!(
                private(USER, true, Some(&[mine.clone(), other.clone()])).is_err(),
                "{other:?}"
            );
        }
        for changed in [
            entry(USER, 0x0012_019F, INHERITED_BY_ALL),
            entry(USER, FULL_CONTROL, 0x1),
            entry(USER, FULL_CONTROL, INHERITED_BY_ALL | 0x8),
            entry(USER, FULL_CONTROL, INHERITED_BY_ALL | 0x10),
        ] {
            assert!(
                private(USER, true, Some(std::slice::from_ref(&changed))).is_err(),
                "{changed:?}"
            );
        }
    }

    #[test]
    fn writes_the_environment_sorted_and_ended_twice() {
        let policy = policy(|value| {
            value["environment"] =
                serde_json::json!({ "b": "2", "SystemRoot": "C:\\Windows", "A": "1", "LOCALAPPDATA": "C:\\l" });
        })
        .expect("accepted");
        let block = String::from_utf16(&policy.environment_block(std::iter::empty())).unwrap();
        assert_eq!(
            block,
            "A=1\0b=2\0LOCALAPPDATA=C:\\l\0SystemRoot=C:\\Windows\0\0"
        );
    }
}

//! The Windows side: an AppContainer for the chat, grants for exactly the folders the policy
//! names, a job that holds every process the program starts, and the program itself. Each step
//! that fails ends the launcher before the program exists.

use std::ffi::c_void;
use std::io::{Read, Write};
use std::mem::{size_of, zeroed};
use std::ptr::{null, null_mut};

use windows_sys::Win32::Foundation::{
    CloseHandle, ERROR_ALREADY_EXISTS, ERROR_SUCCESS, GENERIC_READ, GENERIC_WRITE, GetLastError,
    HANDLE, HANDLE_FLAG_INHERIT, INVALID_HANDLE_VALUE, LocalFree, SetHandleInformation,
    WAIT_OBJECT_0,
};
use windows_sys::Win32::Security::Authorization::{
    ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW,
    ConvertStringSidToSidW, EXPLICIT_ACCESS_W, GRANT_ACCESS, GetNamedSecurityInfoW,
    GetSecurityInfo, NO_MULTIPLE_TRUSTEE, SDDL_REVISION_1, SE_FILE_OBJECT, SE_WINDOW_OBJECT,
    SetEntriesInAclW, SetNamedSecurityInfoW, SetSecurityInfo, TRUSTEE_IS_SID,
    TRUSTEE_IS_WELL_KNOWN_GROUP, TRUSTEE_W,
};
use windows_sys::Win32::Security::Isolation::{
    CreateAppContainerProfile, DeleteAppContainerProfile, DeriveAppContainerSidFromAppContainerName,
};
use windows_sys::Win32::Security::{
    ACCESS_ALLOWED_ACE, ACE_HEADER, ACL, ACL_SIZE_INFORMATION, AclSizeInformation,
    CONTAINER_INHERIT_ACE, DACL_SECURITY_INFORMATION, DeriveCapabilitySidsFromName, EqualSid,
    GetAce, GetAclInformation, GetSecurityDescriptorControl, GetTokenInformation, INHERIT_ONLY_ACE,
    NO_INHERITANCE, OBJECT_INHERIT_ACE, OWNER_SECURITY_INFORMATION, PSID, SE_DACL_PROTECTED,
    SECURITY_ATTRIBUTES, SECURITY_CAPABILITIES, SID_AND_ATTRIBUTES,
    SUB_CONTAINERS_AND_OBJECTS_INHERIT, TOKEN_QUERY, TOKEN_USER, TokenUser,
};
use windows_sys::Win32::Storage::FileSystem::{
    BY_HANDLE_FILE_INFORMATION, CreateDirectoryW, CreateFileW, DELETE, FILE_ATTRIBUTE_DIRECTORY,
    FILE_ATTRIBUTE_REPARSE_POINT, FILE_DELETE_CHILD, FILE_FLAG_BACKUP_SEMANTICS,
    FILE_FLAG_OPEN_REPARSE_POINT, FILE_GENERIC_EXECUTE, FILE_GENERIC_READ, FILE_GENERIC_WRITE,
    FILE_NAME_NORMALIZED, FILE_READ_ATTRIBUTES, FILE_SHARE_DELETE, FILE_SHARE_READ,
    FILE_SHARE_WRITE, FILE_TRAVERSE, GetFileInformationByHandle, GetFinalPathNameByHandleW,
    OPEN_EXISTING, READ_CONTROL, SYNCHRONIZE, VOLUME_NAME_DOS,
};
use windows_sys::Win32::System::Console::{
    GetStdHandle, STD_ERROR_HANDLE, STD_INPUT_HANDLE, STD_OUTPUT_HANDLE,
};
use windows_sys::Win32::System::JobObjects::{
    CreateJobObjectW, JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION,
    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, JOB_OBJECT_UILIMIT_DISPLAYSETTINGS,
    JOB_OBJECT_UILIMIT_EXITWINDOWS, JOB_OBJECT_UILIMIT_GLOBALATOMS, JOB_OBJECT_UILIMIT_HANDLES,
    JOB_OBJECT_UILIMIT_READCLIPBOARD, JOB_OBJECT_UILIMIT_SYSTEMPARAMETERS,
    JOB_OBJECT_UILIMIT_WRITECLIPBOARD, JOBOBJECT_BASIC_UI_RESTRICTIONS,
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectBasicUIRestrictions,
    JobObjectExtendedLimitInformation, SetInformationJobObject,
};
use windows_sys::Win32::System::StationsAndDesktops::{
    CreateDesktopW, CreateWindowStationW, GetProcessWindowStation, GetUserObjectInformationW,
    OpenWindowStationW, SetProcessWindowStation, UOI_NAME,
};
use windows_sys::Win32::System::Threading::{
    CREATE_SUSPENDED, CREATE_UNICODE_ENVIRONMENT, CreateProcessW, DeleteProcThreadAttributeList,
    EXTENDED_STARTUPINFO_PRESENT, GetCurrentProcess, GetExitCodeProcess, INFINITE,
    InitializeProcThreadAttributeList, LPPROC_THREAD_ATTRIBUTE_LIST, OpenProcessToken,
    PROCESS_INFORMATION, ResumeThread, STARTF_USESTDHANDLES, STARTUPINFOEXW, TerminateProcess,
    UpdateProcThreadAttribute, WaitForSingleObject,
};

use crate::cmdline::command_line;
use crate::policy::{
    DrivePath, Entry, Policy, Refusal, broker_pipe, check_grant, check_private_root,
    parse_endpoint, root_path,
};
use crate::{inject, mcp, null_device, pipe};

// From WinBase.h: the crate does not carry the composed attribute numbers.
const PROC_THREAD_ATTRIBUTE_HANDLE_LIST: usize = 0x0002_0002;
const PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES: usize = 0x0002_0009;
const PROC_THREAD_ATTRIBUTE_JOB_LIST: usize = 0x0002_000D;
const PROC_THREAD_ATTRIBUTE_ALL_APPLICATION_PACKAGES_POLICY: usize = 0x0002_000F;
const PROCESS_CREATION_ALL_APPLICATION_PACKAGES_OPT_OUT: u32 = 1;
// From winnt.h.
const SE_GROUP_ENABLED: u32 = 0x4;

/// Every container the app starts holds this capability, and program folders are granted to it:
/// one entry on a folder serves every chat.
const PROGRAMS_CAPABILITY: &str = "doedeskPrograms";

const READ: u32 = FILE_GENERIC_READ | FILE_GENERIC_EXECUTE;
const WRITE: u32 = READ | FILE_GENERIC_WRITE | DELETE | FILE_DELETE_CHILD;
/// That a folder exists, and the way through it: not its list, not its contents.
const SEE: u32 = FILE_READ_ATTRIBUTES | FILE_TRAVERSE | SYNCHRONIZE;

pub struct Failure {
    pub stage: &'static str,
    pub message: String,
}

fn fail<T>(stage: &'static str, message: impl Into<String>) -> Result<T, Failure> {
    Err(Failure {
        stage,
        message: message.into(),
    })
}

fn last_error() -> String {
    std::io::Error::last_os_error().to_string()
}

pub fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(std::iter::once(0)).collect()
}

pub fn sid_text(sid: PSID) -> String {
    let mut text: *mut u16 = null_mut();
    // SAFETY: `sid` is a valid SID for the launcher's lifetime; the string is freed below.
    unsafe {
        if ConvertSidToStringSidW(sid, &mut text) == 0 {
            return String::new();
        }
        let mut length = 0;
        while *text.add(length) != 0 {
            length += 1;
        }
        let out = String::from_utf16_lossy(std::slice::from_raw_parts(text, length));
        LocalFree(text.cast());
        out
    }
}

/// The container's identity, registered for this Windows account. Measured on Windows 10
/// 19045: a process cannot be started in a container that is only derived from its name
/// (`ERROR_FILE_NOT_FOUND`), so the profile is made, and `remove` takes it away with the chat.
pub fn container_sid(name: &str) -> Result<PSID, Failure> {
    const ALREADY_EXISTS: i32 = 0x8007_00B7_u32 as i32;
    let wide_name = wide(name);
    let display = wide("DoeDesk chat");
    let mut sid: PSID = null_mut();
    // SAFETY: zero-ended strings and an out-pointer to a local; the SID lives as long as the
    // launcher.
    unsafe {
        let made = CreateAppContainerProfile(
            wide_name.as_ptr(),
            display.as_ptr(),
            display.as_ptr(),
            null(),
            0,
            &mut sid,
        );
        if made == ALREADY_EXISTS {
            let derived = DeriveAppContainerSidFromAppContainerName(wide_name.as_ptr(), &mut sid);
            if derived < 0 {
                return fail(
                    "container",
                    format!("the container could not be opened: 0x{derived:08x}"),
                );
            }
        } else if made < 0 {
            return fail(
                "container",
                format!("the container could not be made: 0x{made:08x}"),
            );
        }
    }
    if sid.is_null() {
        return fail("container", "the container has no identity");
    }
    Ok(sid)
}

/// Takes a chat's container away. One that is already gone is no failure.
pub fn remove(name: &str) -> Result<(), Failure> {
    // SAFETY: a zero-ended string.
    let removed = unsafe { DeleteAppContainerProfile(wide(name).as_ptr()) };
    if removed < 0 {
        return fail(
            "container",
            format!("the container could not be removed: 0x{removed:08x}"),
        );
    }
    Ok(())
}

fn capability_sid(name: &str) -> Result<PSID, Failure> {
    if name == "internetClient" {
        let mut sid: PSID = null_mut();
        // SAFETY: a constant, zero-ended SID string; the SID lives as long as the launcher.
        if unsafe { ConvertStringSidToSidW(wide("S-1-15-3-1").as_ptr(), &mut sid) } == 0 {
            return fail("container", format!("internetClient: {}", last_error()));
        }
        return Ok(sid);
    }
    let mut groups: *mut PSID = null_mut();
    let mut group_count = 0;
    let mut sids: *mut PSID = null_mut();
    let mut count = 0;
    // SAFETY: out-pointers to locals; the arrays live as long as the launcher.
    let derived = unsafe {
        DeriveCapabilitySidsFromName(
            wide(name).as_ptr(),
            &mut groups,
            &mut group_count,
            &mut sids,
            &mut count,
        )
    };
    if derived == 0 || count == 0 {
        return fail("container", format!("capability {name}: {}", last_error()));
    }
    // SAFETY: `count` is at least one.
    Ok(unsafe { *sids })
}

/// A path as the file system resolves it, through every link above it. The path itself may not
/// be a link: a grant on one would land wherever it points.
fn resolved(path: &str) -> Result<(String, bool), Failure> {
    // SAFETY: plain Win32 calls on a handle closed before returning.
    unsafe {
        let handle = CreateFileW(
            wide(path).as_ptr(),
            0,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            null(),
            OPEN_EXISTING,
            FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT,
            null_mut(),
        );
        if handle == INVALID_HANDLE_VALUE {
            return fail("grant", format!("{path}: {}", last_error()));
        }
        let mut information: BY_HANDLE_FILE_INFORMATION = zeroed();
        let mut buffer = vec![0u16; 32_768];
        let known = GetFileInformationByHandle(handle, &mut information);
        let length = GetFinalPathNameByHandleW(
            handle,
            buffer.as_mut_ptr(),
            buffer.len() as u32,
            FILE_NAME_NORMALIZED | VOLUME_NAME_DOS,
        ) as usize;
        let error = last_error();
        CloseHandle(handle);
        if known == 0 || length == 0 || length >= buffer.len() {
            return fail("grant", format!("{path}: {error}"));
        }
        if information.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return fail(
                "grant",
                format!("{path} is a link, and a grant would follow it"),
            );
        }
        let full = String::from_utf16_lossy(&buffer[..length]);
        let plain = full.strip_prefix("\\\\?\\").unwrap_or(&full).to_owned();
        Ok((
            plain,
            information.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY != 0,
        ))
    }
}

/// True when the list already allows `sid` this access with this inheritance.
unsafe fn already_granted(dacl: *const ACL, sid: PSID, access: u32, inheritance: u32) -> bool {
    if dacl.is_null() {
        return false;
    }
    // SAFETY: the caller hands a valid ACL; each ACE is read within its own size.
    unsafe {
        let mut size: ACL_SIZE_INFORMATION = zeroed();
        let read = GetAclInformation(
            dacl,
            (&raw mut size).cast(),
            size_of::<ACL_SIZE_INFORMATION>() as u32,
            AclSizeInformation,
        );
        if read == 0 {
            return false;
        }
        for index in 0..size.AceCount {
            let mut ace: *mut c_void = null_mut();
            if GetAce(dacl, index, &mut ace) == 0 {
                continue;
            }
            let header = &*ace.cast::<ACE_HEADER>();
            let flags = u32::from(header.AceFlags);
            // ACCESS_ALLOWED_ACE_TYPE
            if header.AceType != 0 || flags & INHERIT_ONLY_ACE != 0 {
                continue;
            }
            let allowed = &*ace.cast::<ACCESS_ALLOWED_ACE>();
            let holder: PSID = (&raw const allowed.SidStart).cast_mut().cast();
            let inherits = flags & (OBJECT_INHERIT_ACE | CONTAINER_INHERIT_ACE);
            if EqualSid(holder, sid) != 0
                && allowed.Mask & access == access
                && inherits == inheritance
            {
                return true;
            }
        }
        false
    }
}

/// Adds one allow entry for `sid` to a folder or a file, kept by everything inside a folder
/// unless the entry is for the folder alone.
fn grant(path: &str, inherited: bool, sid: PSID, access: u32) -> Result<(), Failure> {
    let name = wide(path);
    let inheritance = if inherited {
        SUB_CONTAINERS_AND_OBJECTS_INHERIT
    } else {
        NO_INHERITANCE
    };
    // SAFETY: Win32 security calls on locals; what they allocate is freed before returning.
    unsafe {
        let mut dacl: *mut ACL = null_mut();
        let mut descriptor: *mut c_void = null_mut();
        let read = GetNamedSecurityInfoW(
            name.as_ptr(),
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION,
            null_mut(),
            null_mut(),
            &mut dacl,
            null_mut(),
            &mut descriptor,
        );
        if read != ERROR_SUCCESS {
            return fail(
                "grant",
                format!("{path}: its permissions could not be read ({read})"),
            );
        }
        if already_granted(dacl, sid, access, inheritance) {
            LocalFree(descriptor);
            return Ok(());
        }
        let entry = EXPLICIT_ACCESS_W {
            grfAccessPermissions: access,
            grfAccessMode: GRANT_ACCESS,
            grfInheritance: inheritance,
            Trustee: TRUSTEE_W {
                pMultipleTrustee: null_mut(),
                MultipleTrusteeOperation: NO_MULTIPLE_TRUSTEE,
                TrusteeForm: TRUSTEE_IS_SID,
                TrusteeType: TRUSTEE_IS_WELL_KNOWN_GROUP,
                ptstrName: sid.cast(),
            },
        };
        let mut updated: *mut ACL = null_mut();
        let merged = SetEntriesInAclW(1, &entry, dacl, &mut updated);
        if merged != ERROR_SUCCESS {
            LocalFree(descriptor);
            return fail(
                "grant",
                format!("{path}: the grant could not be composed ({merged})"),
            );
        }
        let written = SetNamedSecurityInfoW(
            name.as_ptr(),
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION,
            null_mut(),
            null_mut(),
            updated,
            null(),
        );
        LocalFree(updated.cast());
        LocalFree(descriptor);
        if written != ERROR_SUCCESS {
            return fail(
                "grant",
                format!("{path}: the grant could not be written ({written})"),
            );
        }
    }
    Ok(())
}

/// The launcher's own knowledge of the person's places, added to the policy's: a policy that
/// forgot the home folder still cannot grant it.
fn closed_places(policy: &Policy) -> Result<Vec<DrivePath>, Failure> {
    let mut closed = policy.closed_places().map_err(|refusal| Failure {
        stage: "policy",
        message: refusal.0,
    })?;
    for name in [
        "USERPROFILE",
        "OneDrive",
        "OneDriveConsumer",
        "OneDriveCommercial",
    ] {
        if let Ok(value) = std::env::var(name)
            && let Ok(place) = DrivePath::parse(&value)
            && !place.is_root()
        {
            closed.push(place);
        }
    }
    Ok(closed)
}

pub struct Identity {
    pub container: PSID,
    capabilities: Vec<SID_AND_ATTRIBUTES>,
}

/// Makes the container's identity and writes its grants. Nothing is started here.
pub fn prepare(policy: &Policy) -> Result<Identity, Failure> {
    let closed = closed_places(policy)?;
    let container = container_sid(&policy.container)?;
    if std::env::var_os("DOEDESK_CONFINE_TRACE").is_some() {
        eprintln!("doedesk-confine: container {}", sid_text(container));
    }
    let programs = capability_sid(PROGRAMS_CAPABILITY)?;
    let mut capabilities = vec![SID_AND_ATTRIBUTES {
        Sid: programs,
        Attributes: SE_GROUP_ENABLED,
    }];
    for name in &policy.capabilities {
        capabilities.push(SID_AND_ATTRIBUTES {
            Sid: capability_sid(name)?,
            Attributes: SE_GROUP_ENABLED,
        });
    }
    let grants = policy
        .read
        .iter()
        .map(|path| (path, programs, READ, false))
        .chain(
            policy
                .write
                .iter()
                .map(|path| (path, container, WRITE, true)),
        );
    for (path, sid, access, must_be_folder) in grants {
        let (full, directory) = resolved(path)?;
        // Checked again as the file system resolved it: a link above the path, or a short name,
        // could lead into a closed place the spelling does not show.
        check_grant(&full, &closed).map_err(|refusal| Failure {
            stage: "grant",
            message: refusal.0,
        })?;
        if must_be_folder && !directory {
            return fail("grant", format!("{path} is not a folder"));
        }
        grant(&full, directory, sid, access)?;
    }
    for path in &policy.visible {
        let (full, directory) = resolved(path)?;
        check_grant(&full, &closed).map_err(|refusal| Failure {
            stage: "grant",
            message: refusal.0,
        })?;
        if !directory {
            return fail("grant", format!("{path} is not a folder"));
        }
        // To the identity every chat's container holds: one entry, however many chats.
        grant(&full, false, programs, SEE)?;
    }
    Ok(Identity {
        container,
        capabilities,
    })
}

/// A job the whole tree is born in. Closing it, which the launcher's own end does, ends every
/// process in it; none can leave it, and none reaches the clipboard. Desktops may be made on the
/// container's own window station: Antigravity runs each command on one of its own (measured:
/// `CreateDesktop: Access is denied` otherwise).
fn make_job() -> Result<HANDLE, Failure> {
    // SAFETY: Win32 calls on a handle this function owns.
    unsafe {
        let job = CreateJobObjectW(null(), null());
        if job.is_null() {
            return fail("job", last_error());
        }
        let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = zeroed();
        limits.BasicLimitInformation.LimitFlags =
            JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION;
        let limited = SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            (&raw const limits).cast(),
            size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        );
        if limited == 0 {
            return fail("job", last_error());
        }
        let interface = JOBOBJECT_BASIC_UI_RESTRICTIONS {
            UIRestrictionsClass: JOB_OBJECT_UILIMIT_HANDLES
                | JOB_OBJECT_UILIMIT_READCLIPBOARD
                | JOB_OBJECT_UILIMIT_WRITECLIPBOARD
                | JOB_OBJECT_UILIMIT_SYSTEMPARAMETERS
                | JOB_OBJECT_UILIMIT_DISPLAYSETTINGS
                | JOB_OBJECT_UILIMIT_GLOBALATOMS
                | JOB_OBJECT_UILIMIT_EXITWINDOWS,
        };
        let restricted = SetInformationJobObject(
            job,
            JobObjectBasicUIRestrictions,
            (&raw const interface).cast(),
            size_of::<JOBOBJECT_BASIC_UI_RESTRICTIONS>() as u32,
        );
        if restricted == 0 {
            return fail("job", last_error());
        }
        Ok(job)
    }
}

/// The account the launcher runs as, as a SID string.
fn account_sid() -> Result<String, Failure> {
    // SAFETY: the token handle is closed before returning; the buffer outlives its use.
    unsafe {
        let mut token: HANDLE = null_mut();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 {
            return fail("desktop", last_error());
        }
        let mut buffer = vec![0u8; 256];
        let mut length = 0;
        let read = GetTokenInformation(
            token,
            TokenUser,
            buffer.as_mut_ptr().cast(),
            buffer.len() as u32,
            &mut length,
        );
        let error = last_error();
        CloseHandle(token);
        if read == 0 {
            return fail("desktop", error);
        }
        let user = &*buffer.as_ptr().cast::<TOKEN_USER>();
        Ok(sid_text(user.User.Sid))
    }
}

/// Every entry of a folder's permissions; `None` for no list at all, which opens it to everyone.
unsafe fn entries(dacl: *const ACL) -> Option<Vec<Entry>> {
    if dacl.is_null() {
        return None;
    }
    // SAFETY: the caller hands a valid ACL; each ACE is read within its own size.
    unsafe {
        let mut size: ACL_SIZE_INFORMATION = zeroed();
        if GetAclInformation(
            dacl,
            (&raw mut size).cast(),
            size_of::<ACL_SIZE_INFORMATION>() as u32,
            AclSizeInformation,
        ) == 0
        {
            return None;
        }
        let mut all = Vec::new();
        for index in 0..size.AceCount {
            let mut ace: *mut c_void = null_mut();
            if GetAce(dacl, index, &mut ace) == 0 {
                return None;
            }
            let header = &*ace.cast::<ACE_HEADER>();
            // ACCESS_ALLOWED_ACE_TYPE
            if header.AceType != 0 {
                all.push(Entry {
                    allowed: false,
                    sid: String::new(),
                    mask: 0,
                    flags: header.AceFlags,
                });
                continue;
            }
            let allowed = &*ace.cast::<ACCESS_ALLOWED_ACE>();
            all.push(Entry {
                allowed: true,
                sid: sid_text((&raw const allowed.SidStart).cast_mut().cast()),
                mask: allowed.Mask,
                flags: header.AceFlags,
            });
        }
        Some(all)
    }
}

/// `doedesk-confine ensure-root <folder>`: makes the folder copies are made in, open to this
/// account alone from the moment it exists, or checks that the one already there is. A later
/// change of permissions would leave it open between the two steps.
pub fn ensure_root(path: &str) -> Result<(), Failure> {
    let as_root = |refusal: Refusal| Failure {
        stage: "root",
        message: refusal.0,
    };
    let requested = root_path(path).map_err(as_root)?;
    let user = account_sid().map_err(|failure| Failure {
        stage: "root",
        ..failure
    })?;
    let programs = sid_text(capability_sid(PROGRAMS_CAPABILITY)?);
    let text = format!("O:{user}D:P(A;OICI;FA;;;{user})");
    // SAFETY: Win32 calls on locals and on a handle closed before returning; what they allocate
    // is freed before returning.
    unsafe {
        let mut private: *mut c_void = null_mut();
        if ConvertStringSecurityDescriptorToSecurityDescriptorW(
            wide(&text).as_ptr(),
            SDDL_REVISION_1,
            &mut private,
            null_mut(),
        ) == 0
        {
            return fail("root", last_error());
        }
        let attributes = SECURITY_ATTRIBUTES {
            nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: private,
            bInheritHandle: 0,
        };
        // Each missing folder on the way is made as private as the last, as .NET's own does.
        let parts: Vec<&str> = path[3..]
            .split(['\\', '/'])
            .filter(|part| !part.is_empty())
            .collect();
        for depth in 1..=parts.len() {
            let folder = format!("{}\\{}", &path[..2], parts[..depth].join("\\"));
            if CreateDirectoryW(wide(&folder).as_ptr(), &attributes) == 0
                && GetLastError() != ERROR_ALREADY_EXISTS
            {
                let error = last_error();
                LocalFree(private);
                return fail("root", format!("{folder}: {error}"));
            }
        }
        LocalFree(private);

        let handle = CreateFileW(
            wide(path).as_ptr(),
            READ_CONTROL | FILE_READ_ATTRIBUTES,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            null(),
            OPEN_EXISTING,
            FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT,
            null_mut(),
        );
        if handle == INVALID_HANDLE_VALUE {
            return fail("root", format!("{path}: {}", last_error()));
        }
        let checked = check_root_handle(handle, &requested, &user, &programs);
        CloseHandle(handle);
        checked.map_err(|message| Failure {
            stage: "root",
            message: format!("{path}: {message}"),
        })
    }
}

/// The checks of `ensure_root`, all on one open handle: what they look at cannot be swapped
/// between them.
unsafe fn check_root_handle(
    handle: HANDLE,
    requested: &DrivePath,
    user: &str,
    programs: &str,
) -> Result<(), String> {
    // SAFETY: `handle` is open for the call; what Windows allocates is freed before returning.
    unsafe {
        let mut information: BY_HANDLE_FILE_INFORMATION = zeroed();
        if GetFileInformationByHandle(handle, &mut information) == 0 {
            return Err(last_error());
        }
        if information.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err("it is a link".into());
        }
        if information.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY == 0 {
            return Err("it is not a folder".into());
        }
        let mut buffer = vec![0u16; 32_768];
        let length = GetFinalPathNameByHandleW(
            handle,
            buffer.as_mut_ptr(),
            buffer.len() as u32,
            FILE_NAME_NORMALIZED | VOLUME_NAME_DOS,
        ) as usize;
        if length == 0 || length >= buffer.len() {
            return Err(last_error());
        }
        let full = String::from_utf16_lossy(&buffer[..length]);
        let plain = full.strip_prefix("\\\\?\\").unwrap_or(&full);
        // A link above the folder, or a short name, leads somewhere the spelling does not show.
        if DrivePath::parse(plain).as_ref() != Ok(requested) {
            return Err(format!("it is reached as {plain}"));
        }
        let mut owner: PSID = null_mut();
        let mut dacl: *mut ACL = null_mut();
        let mut descriptor: *mut c_void = null_mut();
        let read = GetSecurityInfo(
            handle,
            SE_FILE_OBJECT,
            OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
            &mut owner,
            null_mut(),
            &mut dacl,
            null_mut(),
            &mut descriptor,
        );
        if read != ERROR_SUCCESS {
            return Err(format!("its permissions could not be read ({read})"));
        }
        let mut control = 0;
        let mut revision = 0;
        let controlled = GetSecurityDescriptorControl(descriptor, &mut control, &mut revision);
        let owner = sid_text(owner);
        let found = entries(dacl);
        LocalFree(descriptor);
        if controlled == 0 {
            return Err("its permissions could not be read".into());
        }
        check_private_root(
            &owner,
            control & SE_DACL_PROTECTED != 0,
            found.as_deref(),
            user,
            programs,
        )
        .map_err(|refusal| refusal.0)
    }
}

/// Lets the container onto the launcher's own window station, without its clipboard. Only where
/// the container cannot have a window station of its own.
unsafe fn admit_to_station(station: HANDLE, container: PSID) -> Result<(), Failure> {
    // WINSTA_ENUMDESKTOPS | WINSTA_READATTRIBUTES | WINSTA_ACCESSGLOBALATOMS | WINSTA_ENUMERATE
    // | READ_CONTROL. Not WINSTA_ACCESSCLIPBOARD, not WINSTA_CREATEDESKTOP: here Antigravity cannot
    // run a command on a desktop of its own (measured: with it, the command still does not start).
    const ACCESS: u32 = 0x0001 | 0x0002 | 0x0020 | 0x0100 | 0x0002_0000;
    const WRITE_DAC: u32 = 0x0004_0000;
    // SAFETY: Win32 security calls on handles and locals; allocations are freed below.
    unsafe {
        let mut name = vec![0u16; 256];
        let mut needed = 0;
        if GetUserObjectInformationW(
            station,
            UOI_NAME,
            name.as_mut_ptr().cast(),
            (name.len() * 2) as u32,
            &mut needed,
        ) == 0
        {
            return fail("desktop", last_error());
        }
        let writable = OpenWindowStationW(name.as_ptr(), 0, 0x0002_0000 | WRITE_DAC);
        if writable.is_null() {
            return fail(
                "desktop",
                format!(
                    "the window station's permissions cannot be opened: {}",
                    last_error()
                ),
            );
        }
        let mut dacl: *mut ACL = null_mut();
        let mut descriptor: *mut c_void = null_mut();
        let read = GetSecurityInfo(
            writable,
            SE_WINDOW_OBJECT,
            DACL_SECURITY_INFORMATION,
            null_mut(),
            null_mut(),
            &mut dacl,
            null_mut(),
            &mut descriptor,
        );
        if read != ERROR_SUCCESS {
            return fail(
                "desktop",
                format!("the window station's permissions cannot be read ({read})"),
            );
        }
        let entry = EXPLICIT_ACCESS_W {
            grfAccessPermissions: ACCESS,
            grfAccessMode: GRANT_ACCESS,
            grfInheritance: NO_INHERITANCE,
            Trustee: TRUSTEE_W {
                pMultipleTrustee: null_mut(),
                MultipleTrusteeOperation: NO_MULTIPLE_TRUSTEE,
                TrusteeForm: TRUSTEE_IS_SID,
                TrusteeType: TRUSTEE_IS_WELL_KNOWN_GROUP,
                ptstrName: container.cast(),
            },
        };
        let mut updated: *mut ACL = null_mut();
        let merged = SetEntriesInAclW(1, &entry, dacl, &mut updated);
        let written = if merged == ERROR_SUCCESS {
            SetSecurityInfo(
                writable,
                SE_WINDOW_OBJECT,
                DACL_SECURITY_INFORMATION,
                null_mut(),
                null_mut(),
                updated,
                null(),
            )
        } else {
            merged
        };
        LocalFree(updated.cast());
        LocalFree(descriptor);
        if written != ERROR_SUCCESS {
            return fail(
                "desktop",
                format!("the container cannot be let onto the window station ({written})"),
            );
        }
    }
    Ok(())
}

/// A window station and a desktop of the container's own. The clipboard, the screen and the
/// person's windows belong to the window station they are signed in to, which the container
/// is not on; and a program that needs a desktop to start at all has one, whoever started the
/// launcher. Returns the name `CreateProcessW` takes. The handles stay open with the launcher.
fn make_desktop(container: PSID) -> Result<Vec<u16>, Failure> {
    let text = format!(
        "D:(A;;GA;;;{})(A;;GA;;;{})(A;;GA;;;SY)",
        account_sid()?,
        sid_text(container)
    );
    // SAFETY: Win32 calls on locals. The descriptor and both handles live as long as the
    // launcher: the window station ends with its last handle.
    unsafe {
        let mut descriptor: *mut c_void = null_mut();
        if ConvertStringSecurityDescriptorToSecurityDescriptorW(
            wide(&text).as_ptr(),
            SDDL_REVISION_1,
            &mut descriptor,
            null_mut(),
        ) == 0
        {
            return fail("desktop", last_error());
        }
        let attributes = SECURITY_ATTRIBUTES {
            nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: descriptor,
            bInheritHandle: 0,
        };
        const GENERIC_ALL: u32 = 0x1000_0000;
        let own = GetProcessWindowStation();
        let made = CreateWindowStationW(null(), 0, GENERIC_ALL, &attributes);
        let station_error = last_error();
        // Where a window station cannot be made (a session nobody is signed in to), the desktop
        // is made on the launcher's own: the job still closes the clipboard.
        let station = if made.is_null() { own } else { made };
        if made.is_null() {
            admit_to_station(own, container)?;
        }
        if !made.is_null() && SetProcessWindowStation(made) == 0 {
            return fail(
                "desktop",
                format!("the window station cannot be entered: {}", last_error()),
            );
        }
        let label = format!("doedesk-{}", std::process::id());
        let desktop = CreateDesktopW(
            wide(&label).as_ptr(),
            null(),
            null(),
            0,
            GENERIC_ALL,
            &attributes,
        );
        let error = last_error();
        let returned = made.is_null() || SetProcessWindowStation(own) != 0;
        if desktop.is_null() {
            return fail(
                "desktop",
                format!("no desktop: {error} (window station: {station_error})"),
            );
        }
        if !returned {
            return fail(
                "desktop",
                format!(
                    "the launcher's own window station is lost: {}",
                    last_error()
                ),
            );
        }
        if std::env::var_os("DOEDESK_CONFINE_TRACE").is_some() {
            eprintln!(
                "doedesk-confine: {} window station",
                if made.is_null() {
                    "the launcher's"
                } else {
                    "its own"
                }
            );
        }
        let mut name = vec![0u16; 256];
        let mut needed = 0;
        if GetUserObjectInformationW(
            station,
            UOI_NAME,
            name.as_mut_ptr().cast(),
            (name.len() * 2) as u32,
            &mut needed,
        ) == 0
        {
            return fail(
                "desktop",
                format!("the window station has no name: {}", last_error()),
            );
        }
        let length = name.iter().position(|unit| *unit == 0).unwrap_or(0);
        let mut full: Vec<u16> = name[..length].to_vec();
        full.push(u16::from(b'\\'));
        full.extend(label.encode_utf16());
        full.push(0);
        Ok(full)
    }
}

/// One of the launcher's own standard handles, made inheritable, or the null device.
fn standard_handle(which: u32) -> Result<HANDLE, Failure> {
    // SAFETY: Win32 calls on handles the process owns for its lifetime.
    unsafe {
        let mut handle = GetStdHandle(which);
        if handle.is_null() || handle == INVALID_HANDLE_VALUE {
            let inherit = SECURITY_ATTRIBUTES {
                nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
                lpSecurityDescriptor: null_mut(),
                bInheritHandle: 1,
            };
            handle = CreateFileW(
                wide("NUL").as_ptr(),
                GENERIC_READ | GENERIC_WRITE,
                FILE_SHARE_READ | FILE_SHARE_WRITE,
                &inherit,
                OPEN_EXISTING,
                0,
                null_mut(),
            );
            if handle == INVALID_HANDLE_VALUE {
                return fail("start", format!("no standard handle: {}", last_error()));
            }
        } else if SetHandleInformation(handle, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT) == 0 {
            return fail(
                "start",
                format!("a standard handle cannot be passed on: {}", last_error()),
            );
        }
        Ok(handle)
    }
}

/// Starts the program in the container and the job, waits for it, and returns its exit code.
pub fn run(
    policy: &Policy,
    identity: &Identity,
    program: &str,
    arguments: &[String],
) -> Result<u32, Failure> {
    // Measured: Windows points a container's TEMP, TMP and LOCALAPPDATA at
    // `<LOCALAPPDATA>\Packages\<container>\AC`, whatever the environment says, and does not make
    // the folders when LOCALAPPDATA is not the account's own.
    if let Some((_, local)) = policy
        .environment
        .iter()
        .find(|(name, _)| name.eq_ignore_ascii_case("LOCALAPPDATA"))
    {
        let temp = std::path::Path::new(local)
            .join("Packages")
            .join(&policy.container)
            .join("AC")
            .join("Temp");
        if let Err(cause) = std::fs::create_dir_all(&temp) {
            return fail("start", format!("{}: {cause}", temp.display()));
        }
    }
    // The app's MCP server, answered for on a pipe only this container may open.
    for served in &policy.pipes {
        let (port, path) = parse_endpoint(&served.endpoint).map_err(|refusal| Failure {
            stage: "policy",
            message: refusal.0,
        })?;
        let server = mcp::Server {
            port,
            path,
            headers: served
                .headers
                .iter()
                .map(|(name, value)| (name.clone(), value.clone()))
                .collect(),
        };
        pipe::listen(
            &served.name,
            &account_sid()?,
            &sid_text(identity.container),
            move |reader, writer| {
                mcp::bridge(reader, Box::new(writer), server.clone());
            },
        )
        .map_err(|cause| Failure {
            stage: "pipe",
            message: format!("{}: {cause}", served.name),
        })?;
    }
    // The app's token service, asked by the launcher: the container never holds the sign-in.
    for token in &policy.tokens {
        let broker = broker_pipe(&token.broker)
            .map_err(|refusal| Failure {
                stage: "policy",
                message: refusal.0,
            })?
            .to_owned();
        let request = format!("{}\n", token.request);
        pipe::listen(
            &token.name,
            &account_sid()?,
            &sid_text(identity.container),
            move |_reader, mut writer| {
                let Ok((mut answer, mut ask)) = pipe::call(&broker) else {
                    return;
                };
                if ask.write_all(request.as_bytes()).is_err() {
                    return;
                }
                let mut buffer = [0u8; 16_384];
                let mut total = 0;
                // The service answers one line and closes; a token is never longer than 64 KiB.
                while let Ok(read) = answer.read(&mut buffer) {
                    total += read;
                    if read == 0 || total > 65_536 || writer.write_all(&buffer[..read]).is_err() {
                        return;
                    }
                }
            },
        )
        .map_err(|cause| Failure {
            stage: "pipe",
            message: format!("{}: {cause}", token.name),
        })?;
    }
    let job = make_job()?;
    let account = account_sid()?;
    let null_device = null_device::serve(&account, &sid_text(identity.container))
        .map_err(|cause| cause.to_string())
        .and_then(|target| {
            null_device::DeviceMap::make(&target, &account, &sid_text(identity.container))
        })
        .map_err(|message| Failure {
            stage: "null",
            message,
        })?;
    let mut desktop = make_desktop(identity.container)?;
    let standard = [
        standard_handle(STD_INPUT_HANDLE)?,
        standard_handle(STD_OUTPUT_HANDLE)?,
        standard_handle(STD_ERROR_HANDLE)?,
    ];
    let mut inherited: Vec<HANDLE> = Vec::new();
    for handle in standard {
        if !inherited.contains(&handle) {
            inherited.push(handle);
        }
    }
    let mut capabilities = identity.capabilities.clone();
    let security = SECURITY_CAPABILITIES {
        AppContainerSid: identity.container,
        Capabilities: capabilities.as_mut_ptr(),
        CapabilityCount: capabilities.len() as u32,
        Reserved: 0,
    };
    let opt_out = PROCESS_CREATION_ALL_APPLICATION_PACKAGES_OPT_OUT;
    let jobs = [job];
    let attributes: Vec<(usize, *const c_void, usize)> = [
        Some((
            PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES,
            (&raw const security).cast(),
            size_of::<SECURITY_CAPABILITIES>(),
        )),
        Some((
            PROC_THREAD_ATTRIBUTE_HANDLE_LIST,
            inherited.as_ptr().cast(),
            inherited.len() * size_of::<HANDLE>(),
        )),
        Some((
            PROC_THREAD_ATTRIBUTE_JOB_LIST,
            jobs.as_ptr().cast(),
            size_of::<HANDLE>(),
        )),
        policy.less_privileged.then_some((
            PROC_THREAD_ATTRIBUTE_ALL_APPLICATION_PACKAGES_POLICY,
            (&raw const opt_out).cast(),
            size_of::<u32>(),
        )),
    ]
    .into_iter()
    .flatten()
    .collect();

    let mut command = wide(&command_line(program, arguments));
    let environment = policy.environment_block(std::env::vars());
    // SAFETY: every pointer handed to Windows outlives the call it is handed to; the attribute
    // list is sized by Windows and deleted before returning.
    unsafe {
        let mut size = 0usize;
        InitializeProcThreadAttributeList(null_mut(), attributes.len() as u32, 0, &mut size);
        let mut storage = vec![0u8; size];
        let list: LPPROC_THREAD_ATTRIBUTE_LIST = storage.as_mut_ptr().cast();
        if InitializeProcThreadAttributeList(list, attributes.len() as u32, 0, &mut size) == 0 {
            return fail("start", last_error());
        }
        for (attribute, value, length) in &attributes {
            if UpdateProcThreadAttribute(list, 0, *attribute, *value, *length, null_mut(), null())
                == 0
            {
                let error = last_error();
                DeleteProcThreadAttributeList(list);
                return fail("start", format!("attribute 0x{attribute:x}: {error}"));
            }
        }
        let mut startup: STARTUPINFOEXW = zeroed();
        startup.StartupInfo.cb = size_of::<STARTUPINFOEXW>() as u32;
        startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
        startup.StartupInfo.lpDesktop = desktop.as_mut_ptr();
        startup.StartupInfo.hStdInput = standard[0];
        startup.StartupInfo.hStdOutput = standard[1];
        startup.StartupInfo.hStdError = standard[2];
        startup.lpAttributeList = list;
        let mut process: PROCESS_INFORMATION = zeroed();
        let created = CreateProcessW(
            wide(program).as_ptr(),
            command.as_mut_ptr(),
            null(),
            null(),
            1,
            EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT | CREATE_SUSPENDED,
            environment.as_ptr().cast(),
            wide(&policy.cwd).as_ptr(),
            &startup.StartupInfo,
            &mut process,
        );
        let error = last_error();
        DeleteProcThreadAttributeList(list);
        if created == 0 {
            return fail("start", format!("{program}: {error}"));
        }
        // The program has not run yet: without its null device it is ended, not started.
        let given = null_device
            .give(process.hProcess)
            .and_then(|()| null_device.follow(job));
        if let Err(message) = given {
            TerminateProcess(process.hProcess, 1);
            return fail("null", message);
        }
        if let Some(names) = &policy.names
            && let Err(message) = inject::inject(process.hProcess, &wide(names))
        {
            TerminateProcess(process.hProcess, 1);
            return fail("names", format!("{names}: {message}"));
        }
        ResumeThread(process.hThread);
        CloseHandle(process.hThread);
        let mut code = 1;
        if WaitForSingleObject(process.hProcess, INFINITE) != WAIT_OBJECT_0
            || GetExitCodeProcess(process.hProcess, &mut code) == 0
        {
            code = 1;
        }
        CloseHandle(process.hProcess);
        // Whatever the program left running ends here.
        CloseHandle(job);
        // The container's registration goes with the run. Its grants stay with the folders, and
        // the next run of the chat registers the same identity again.
        let _ = remove(&policy.container);
        Ok(code)
    }
}

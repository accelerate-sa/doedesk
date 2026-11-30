//! The names helper, loaded by the launcher into a program that asks Windows for the full name of
//! a file it has open (`GetFinalPathNameByHandleW`, which Rust's `canonicalize` calls). Windows
//! answers that through its mount manager, which it closes to every AppContainer, so such a
//! program (Codex) cannot even find its own home folder there. Here the same question is
//! answered from the name Windows does give (`\Device\HarddiskVolume1\...`) and the drive letter
//! of the program's own path. It opens nothing the container could not open already.
//!
//! Windows also refuses a container a named pipe in the global namespace (`\\.\pipe\name`),
//! where Codex makes one for each MCP server it starts: the pipes the program makes, and only
//! those, are made in the container's own namespace (`\\.\pipe\LOCAL\name`), open to the
//! program's own account and its container (Codex's own permissions name only the owner, which
//! a container's access check does not accept on its own).

#![cfg_attr(not(windows), allow(dead_code))]

#[cfg(windows)]
#[path = "../inject.rs"]
mod inject;

/// `rest` of an NT name under `device`, as a DOS name on `drive`: `\\?\C:\rest`. Case is ignored
/// in the device, as Windows ignores it.
pub fn dos_name(nt: &[u16], device: &[u16], drive: &[u16]) -> Option<Vec<u16>> {
    if nt.len() <= device.len() || nt[device.len()] != u16::from(b'\\') {
        return None;
    }
    if !equal_ignoring_case(&nt[..device.len()], device) {
        return None;
    }
    let mut name: Vec<u16> = "\\\\?\\".encode_utf16().collect();
    name.extend_from_slice(drive);
    name.extend_from_slice(&nt[device.len()..]);
    Some(name)
}

/// The device of a DOS path's drive, given the NT name Windows gives for that same path:
/// `C:\a\b` and `\Device\HarddiskVolume1\a\b` give `\Device\HarddiskVolume1` and `C:`.
pub fn volume_of(dos: &[u16], nt: &[u16]) -> Option<(Vec<u16>, Vec<u16>)> {
    let prefix: Vec<u16> = "\\\\?\\".encode_utf16().collect();
    let dos = dos.strip_prefix(prefix.as_slice()).unwrap_or(dos);
    let lettered = dos.len() > 3
        && (dos[0] as u8 as char).is_ascii_alphabetic()
        && dos[0] < 128
        && dos[1] == u16::from(b':')
        && dos[2] == u16::from(b'\\');
    if !lettered {
        return None;
    }
    let rest = &dos[2..];
    if nt.len() <= rest.len() || !equal_ignoring_case(&nt[nt.len() - rest.len()..], rest) {
        return None;
    }
    let device = &nt[..nt.len() - rest.len()];
    if device.is_empty() {
        return None;
    }
    Some((device.to_vec(), dos[..2].to_vec()))
}

/// The part after `\\.\pipe\` of a pipe name in the global namespace; none for one already in
/// the container's own (`LOCAL\`) or for any other path.
pub fn global_pipe(name: &[u16]) -> Option<&[u16]> {
    let prefix: Vec<u16> = "\\\\.\\pipe\\".encode_utf16().collect();
    if name.len() <= prefix.len() || !equal_ignoring_case(&name[..prefix.len()], &prefix) {
        return None;
    }
    let rest = &name[prefix.len()..];
    let local: Vec<u16> = "LOCAL\\".encode_utf16().collect();
    if rest.len() >= local.len() && equal_ignoring_case(&rest[..local.len()], &local) {
        return None;
    }
    Some(rest)
}

/// The same pipe in the container's own namespace.
pub fn local_pipe(rest: &[u16]) -> Vec<u16> {
    let mut name: Vec<u16> = "\\\\.\\pipe\\LOCAL\\".encode_utf16().collect();
    name.extend_from_slice(rest);
    name
}

fn equal_ignoring_case(a: &[u16], b: &[u16]) -> bool {
    a.len() == b.len()
        && char::decode_utf16(a.iter().copied())
            .zip(char::decode_utf16(b.iter().copied()))
            .all(|(x, y)| match (x, y) {
                (Ok(x), Ok(y)) => x.to_lowercase().eq(y.to_lowercase()),
                _ => false,
            })
}

#[cfg(windows)]
mod hooks {
    use std::ffi::c_void;
    use std::ptr::{null, null_mut};
    use std::sync::OnceLock;
    use std::sync::atomic::{AtomicUsize, Ordering};

    use windows_sys::Win32::Foundation::{
        CloseHandle, ERROR_ACCESS_DENIED, GetLastError, HANDLE, HMODULE, INVALID_HANDLE_VALUE,
        SetLastError,
    };
    use windows_sys::Win32::Security::Authorization::{
        ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW,
        SDDL_REVISION_1,
    };
    use windows_sys::Win32::Security::{GetTokenInformation, SECURITY_ATTRIBUTES, TOKEN_QUERY};
    use windows_sys::Win32::Storage::FileSystem::{
        CreateFileW, FILE_FLAG_BACKUP_SEMANTICS, FILE_SHARE_DELETE, FILE_SHARE_READ,
        FILE_SHARE_WRITE, OPEN_EXISTING,
    };
    use windows_sys::Win32::System::LibraryLoader::{
        DisableThreadLibraryCalls, GetModuleFileNameW, GetModuleHandleW,
    };
    use windows_sys::Win32::System::Memory::{PAGE_READWRITE, VirtualProtect};
    use windows_sys::Win32::System::Threading::{
        CREATE_SUSPENDED, GetCurrentProcess, IsWow64Process, OpenProcessToken, PROCESS_INFORMATION,
        QueryFullProcessImageNameW, ResumeThread, STARTUPINFOW,
    };
    use windows_sys::core::BOOL;

    const VOLUME_NAME_NT: u32 = 0x2;
    /// `VOLUME_NAME_GUID | VOLUME_NAME_NT | VOLUME_NAME_NONE`: all zero is `VOLUME_NAME_DOS`.
    const VOLUME_KINDS: u32 = 0x7;
    const FILE_NAME_OPENED: u32 = 0x8;

    type FinalPath = unsafe extern "system" fn(HANDLE, *mut u16, u32, u32) -> u32;
    type CreateProcess = unsafe extern "system" fn(
        *const u16,
        *mut u16,
        *const SECURITY_ATTRIBUTES,
        *const SECURITY_ATTRIBUTES,
        BOOL,
        u32,
        *const c_void,
        *const u16,
        *const STARTUPINFOW,
        *mut PROCESS_INFORMATION,
    ) -> BOOL;

    type CreatePipe = unsafe extern "system" fn(
        *const u16,
        u32,
        u32,
        u32,
        u32,
        u32,
        u32,
        *const SECURITY_ATTRIBUTES,
    ) -> HANDLE;
    type CreateFile = unsafe extern "system" fn(
        *const u16,
        u32,
        u32,
        *const SECURITY_ATTRIBUTES,
        u32,
        u32,
        HANDLE,
    ) -> HANDLE;

    static REAL_CREATE_PIPE: AtomicUsize = AtomicUsize::new(0);
    static REAL_CREATE_FILE: AtomicUsize = AtomicUsize::new(0);
    /// Pipes this program made in its own namespace, by the name it gave them, in lower case.
    static MOVED_PIPES: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());
    static REAL_FINAL_PATH: AtomicUsize = AtomicUsize::new(0);
    static REAL_CREATE_PROCESS: AtomicUsize = AtomicUsize::new(0);
    static OWN_PATH: OnceLock<Vec<u16>> = OnceLock::new();
    static VOLUME: OnceLock<Option<(Vec<u16>, Vec<u16>)>> = OnceLock::new();

    fn module_path(module: HMODULE) -> Vec<u16> {
        let mut buffer = vec![0u16; 32_768];
        // SAFETY: the buffer outlives the call and its size is passed.
        let length =
            unsafe { GetModuleFileNameW(module, buffer.as_mut_ptr(), buffer.len() as u32) };
        buffer.truncate(length as usize);
        buffer
    }

    unsafe fn real_final_path() -> FinalPath {
        // SAFETY: set from the import table before any call can reach the hook.
        unsafe { std::mem::transmute::<usize, FinalPath>(REAL_FINAL_PATH.load(Ordering::Acquire)) }
    }

    fn nt_name(handle: HANDLE, opened: u32) -> Option<Vec<u16>> {
        let mut buffer = vec![0u16; 32_768];
        // SAFETY: the buffer outlives the call and its size is passed.
        let length = unsafe {
            real_final_path()(
                handle,
                buffer.as_mut_ptr(),
                buffer.len() as u32,
                opened | VOLUME_NAME_NT,
            )
        } as usize;
        if length == 0 || length >= buffer.len() {
            return None;
        }
        buffer.truncate(length);
        Some(buffer)
    }

    /// The program's own drive and its device, from its own path, which it can always open.
    fn volume() -> Option<&'static (Vec<u16>, Vec<u16>)> {
        VOLUME
            .get_or_init(|| {
                let program = module_path(null_mut());
                let mut zero_ended = program.clone();
                zero_ended.push(0);
                // SAFETY: a zero-ended path; the handle is closed before returning.
                unsafe {
                    let handle = CreateFileW(
                        zero_ended.as_ptr(),
                        0,
                        FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                        null(),
                        OPEN_EXISTING,
                        FILE_FLAG_BACKUP_SEMANTICS,
                        null_mut(),
                    );
                    if handle == INVALID_HANDLE_VALUE {
                        return None;
                    }
                    let nt = nt_name(handle, 0);
                    CloseHandle(handle);
                    super::volume_of(&program, &nt?)
                }
            })
            .as_ref()
    }

    unsafe extern "system" fn final_path(
        handle: HANDLE,
        buffer: *mut u16,
        size: u32,
        flags: u32,
    ) -> u32 {
        // SAFETY: the caller's arguments go to Windows as they came.
        let length = unsafe { real_final_path()(handle, buffer, size, flags) };
        if length != 0 || flags & VOLUME_KINDS != 0 {
            return length;
        }
        // SAFETY: reading the calling thread's last error.
        let error = unsafe { GetLastError() };
        if error != ERROR_ACCESS_DENIED {
            return 0;
        }
        let name = volume().and_then(|(device, drive)| {
            super::dos_name(&nt_name(handle, flags & FILE_NAME_OPENED)?, device, drive)
        });
        let Some(name) = name else {
            // SAFETY: setting the calling thread's last error.
            unsafe { SetLastError(error) };
            return 0;
        };
        // As Windows answers: the length without the zero, or the size needed with it.
        if (size as usize) <= name.len() {
            return name.len() as u32 + 1;
        }
        // SAFETY: the caller's buffer holds `size` characters, more than the name and its zero.
        unsafe {
            std::ptr::copy_nonoverlapping(name.as_ptr(), buffer, name.len());
            *buffer.add(name.len()) = 0;
        }
        name.len() as u32
    }

    unsafe fn zero_ended<'a>(text: *const u16) -> &'a [u16] {
        let mut length = 0;
        // SAFETY: the caller hands a zero-ended string.
        unsafe {
            while *text.add(length) != 0 {
                length += 1;
            }
            std::slice::from_raw_parts(text, length)
        }
    }

    /// The permissions of a moved pipe: the system, the owner, and this program's container.
    fn pipe_security() -> *mut c_void {
        static SECURITY: OnceLock<usize> = OnceLock::new();
        *SECURITY.get_or_init(|| {
            // SAFETY: Win32 calls on this process's own token; the descriptor lives as long as
            // the process.
            unsafe {
                let mut token: HANDLE = null_mut();
                if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 {
                    return 0;
                }
                let mut buffer = vec![0u8; 256];
                let mut length = 0;
                // TokenAppContainerSid
                let read = GetTokenInformation(
                    token,
                    31,
                    buffer.as_mut_ptr().cast(),
                    buffer.len() as u32,
                    &mut length,
                );
                CloseHandle(token);
                let sid = *buffer.as_ptr().cast::<*mut c_void>();
                if read == 0 || sid.is_null() {
                    return 0;
                }
                let mut text: *mut u16 = null_mut();
                if ConvertSidToStringSidW(sid, &mut text) == 0 {
                    return 0;
                }
                let container = String::from_utf16_lossy(zero_ended(text));
                let sddl: Vec<u16> = format!("D:P(A;;GA;;;SY)(A;;GA;;;OW)(A;;GA;;;{container})")
                    .encode_utf16()
                    .chain(std::iter::once(0))
                    .collect();
                let mut descriptor: *mut c_void = null_mut();
                if ConvertStringSecurityDescriptorToSecurityDescriptorW(
                    sddl.as_ptr(),
                    SDDL_REVISION_1,
                    &mut descriptor,
                    null_mut(),
                ) == 0
                {
                    return 0;
                }
                descriptor as usize
            }
        }) as *mut c_void
    }

    unsafe extern "system" fn create_pipe(
        name: *const u16,
        open: u32,
        mode: u32,
        instances: u32,
        out_size: u32,
        in_size: u32,
        timeout: u32,
        attributes: *const SECURITY_ATTRIBUTES,
    ) -> HANDLE {
        // SAFETY: set from the import table before any call can reach the hook; the name is the
        // caller's zero-ended string.
        unsafe {
            let real =
                std::mem::transmute::<usize, CreatePipe>(REAL_CREATE_PIPE.load(Ordering::Acquire));
            let given = if name.is_null() {
                &[][..]
            } else {
                zero_ended(name)
            };
            let Some(rest) = super::global_pipe(given) else {
                return real(
                    name, open, mode, instances, out_size, in_size, timeout, attributes,
                );
            };
            let mut moved = super::local_pipe(rest);
            moved.push(0);
            if let Ok(mut pipes) = MOVED_PIPES.lock() {
                let key = String::from_utf16_lossy(rest).to_lowercase();
                if !pipes.contains(&key) {
                    pipes.push(key);
                }
            }
            let security = pipe_security();
            let own = SECURITY_ATTRIBUTES {
                nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
                lpSecurityDescriptor: security,
                bInheritHandle: if attributes.is_null() {
                    0
                } else {
                    (*attributes).bInheritHandle
                },
            };
            let attributes = if security.is_null() {
                attributes
            } else {
                &raw const own
            };
            real(
                moved.as_ptr(),
                open,
                mode,
                instances,
                out_size,
                in_size,
                timeout,
                attributes,
            )
        }
    }

    unsafe extern "system" fn create_file(
        name: *const u16,
        access: u32,
        share: u32,
        attributes: *const SECURITY_ATTRIBUTES,
        disposition: u32,
        flags: u32,
        template: HANDLE,
    ) -> HANDLE {
        // SAFETY: as `create_pipe`; only a pipe this program moved is opened under its new name.
        unsafe {
            let real =
                std::mem::transmute::<usize, CreateFile>(REAL_CREATE_FILE.load(Ordering::Acquire));
            let given = if name.is_null() {
                &[][..]
            } else {
                zero_ended(name)
            };
            let moved = super::global_pipe(given).filter(|rest| {
                let key = String::from_utf16_lossy(rest).to_lowercase();
                MOVED_PIPES.lock().is_ok_and(|pipes| pipes.contains(&key))
            });
            let Some(rest) = moved else {
                return real(
                    name,
                    access,
                    share,
                    attributes,
                    disposition,
                    flags,
                    template,
                );
            };
            let mut local = super::local_pipe(rest);
            local.push(0);
            real(
                local.as_ptr(),
                access,
                share,
                attributes,
                disposition,
                flags,
                template,
            )
        }
    }

    /// A program the tool starts that is not one of Windows' own, and is 64-bit like the helper.
    fn wants_helper(process: HANDLE) -> bool {
        let mut buffer = vec![0u16; 32_768];
        let mut size = buffer.len() as u32;
        let mut wow = 0;
        // SAFETY: the buffer and the out-values outlive the calls.
        let known = unsafe {
            QueryFullProcessImageNameW(process, 0, buffer.as_mut_ptr(), &mut size) != 0
                && IsWow64Process(process, &mut wow) != 0
        };
        if !known || wow != 0 {
            return false;
        }
        let image = String::from_utf16_lossy(&buffer[..size as usize]).to_lowercase();
        let windows = std::env::var("SystemRoot")
            .unwrap_or_else(|_| "C:\\Windows".into())
            .to_lowercase();
        !image.starts_with(&format!("{windows}\\"))
    }

    unsafe extern "system" fn create_process(
        application: *const u16,
        command: *mut u16,
        process_attributes: *const SECURITY_ATTRIBUTES,
        thread_attributes: *const SECURITY_ATTRIBUTES,
        inherit: BOOL,
        flags: u32,
        environment: *const c_void,
        directory: *const u16,
        startup: *const STARTUPINFOW,
        information: *mut PROCESS_INFORMATION,
    ) -> BOOL {
        // SAFETY: set from the import table before any call can reach the hook; the caller's
        // arguments go to Windows as they came, with the start held until the helper is in.
        unsafe {
            let real = std::mem::transmute::<usize, CreateProcess>(
                REAL_CREATE_PROCESS.load(Ordering::Acquire),
            );
            let created = real(
                application,
                command,
                process_attributes,
                thread_attributes,
                inherit,
                flags | CREATE_SUSPENDED,
                environment,
                directory,
                startup,
                information,
            );
            if created == 0 {
                return created;
            }
            let started = &*information;
            if let Some(own) = OWN_PATH.get()
                && wants_helper(started.hProcess)
            {
                let _ = super::inject::inject(started.hProcess, own);
            }
            if flags & CREATE_SUSPENDED == 0 {
                ResumeThread(started.hThread);
            }
            created
        }
    }

    /// Points the program's own import table at the hooks. Called once, at load.
    unsafe fn patch(module: HMODULE) {
        let base = module as *const u8;
        // SAFETY: the module is a mapped PE image; every offset read is one the format defines.
        unsafe {
            let header = base.add(*(base.add(0x3c) as *const u32) as usize);
            let optional = header.add(24);
            // PE32+ only: the helper is 64-bit and loads only into 64-bit programs.
            if *(optional as *const u16) != 0x20b {
                return;
            }
            let imports = optional.add(112 + 8);
            let rva = *(imports as *const u32) as usize;
            if rva == 0 {
                return;
            }
            let mut descriptor = base.add(rva) as *const u32;
            while *descriptor.add(3) != 0 {
                let names = *descriptor as usize;
                let slots = *descriptor.add(4) as usize;
                let mut name_thunk = base.add(if names == 0 { slots } else { names }) as *const u64;
                let mut slot = base.add(slots) as *mut usize;
                while *name_thunk != 0 {
                    if *name_thunk & (1 << 63) == 0 {
                        let name = std::ffi::CStr::from_ptr(
                            base.add(*name_thunk as usize + 2) as *const core::ffi::c_char
                        );
                        let hook = match name.to_bytes() {
                            b"GetFinalPathNameByHandleW" => {
                                Some((&REAL_FINAL_PATH, final_path as *const () as usize))
                            }
                            b"CreateProcessW" => {
                                Some((&REAL_CREATE_PROCESS, create_process as *const () as usize))
                            }
                            b"CreateNamedPipeW" => {
                                Some((&REAL_CREATE_PIPE, create_pipe as *const () as usize))
                            }
                            b"CreateFileW" => {
                                Some((&REAL_CREATE_FILE, create_file as *const () as usize))
                            }
                            _ => None,
                        };
                        if let Some((real, hook)) = hook {
                            let mut old = 0;
                            if VirtualProtect(
                                slot.cast(),
                                size_of::<usize>(),
                                PAGE_READWRITE,
                                &mut old,
                            ) != 0
                            {
                                let _ = real.compare_exchange(
                                    0,
                                    *slot,
                                    Ordering::AcqRel,
                                    Ordering::Acquire,
                                );
                                *slot = hook;
                                VirtualProtect(slot.cast(), size_of::<usize>(), old, &mut old);
                            }
                        }
                    }
                    name_thunk = name_thunk.add(1);
                    slot = slot.add(1);
                }
                descriptor = descriptor.add(5);
            }
        }
    }

    #[unsafe(no_mangle)]
    pub extern "system" fn DllMain(module: HMODULE, reason: u32, _reserved: *mut c_void) -> BOOL {
        const DLL_PROCESS_ATTACH: u32 = 1;
        if reason == DLL_PROCESS_ATTACH {
            let mut own = module_path(module);
            own.push(0);
            let _ = OWN_PATH.set(own);
            // SAFETY: the module handles are this helper's and the program's own.
            unsafe {
                DisableThreadLibraryCalls(module);
                patch(GetModuleHandleW(null()));
            }
        }
        1
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn w(text: &str) -> Vec<u16> {
        text.encode_utf16().collect()
    }

    #[test]
    fn a_volume_is_read_from_a_path_and_its_nt_name() {
        let (device, drive) = volume_of(
            &w("C:\\DoeDesk-1\\tools\\codex.exe"),
            &w("\\Device\\HarddiskVolume3\\DoeDesk-1\\tools\\codex.exe"),
        )
        .unwrap();
        assert_eq!(device, w("\\Device\\HarddiskVolume3"));
        assert_eq!(drive, w("C:"));
        // A verbatim path, and a name Windows gave in other case.
        assert!(
            volume_of(
                &w("\\\\?\\c:\\A\\b.exe"),
                &w("\\Device\\HarddiskVolume3\\a\\B.EXE")
            )
            .is_some()
        );
    }

    #[test]
    fn a_volume_is_not_guessed() {
        assert_eq!(
            volume_of(
                &w("C:\\a\\b.exe"),
                &w("\\Device\\HarddiskVolume3\\x\\b.exe")
            ),
            None
        );
        assert_eq!(
            volume_of(
                &w("\\\\server\\share\\b.exe"),
                &w("\\Device\\Mup\\server\\share\\b.exe")
            ),
            None
        );
        assert_eq!(volume_of(&w("C:\\a"), &w("\\a")), None);
    }

    #[test]
    fn a_pipe_the_program_makes_moves_to_the_containers_own_namespace() {
        assert_eq!(
            global_pipe(&w("\\\\.\\pipe\\codex-mcp-1")),
            Some(&w("codex-mcp-1")[..])
        );
        assert_eq!(
            global_pipe(&w("\\\\.\\PIPE\\codex-mcp-1")),
            Some(&w("codex-mcp-1")[..])
        );
        assert_eq!(global_pipe(&w("\\\\.\\pipe\\LOCAL\\codex-mcp-1")), None);
        assert_eq!(global_pipe(&w("\\\\.\\pipe\\local\\x")), None);
        assert_eq!(global_pipe(&w("C:\\pipe\\x")), None);
        assert_eq!(global_pipe(&w("\\\\.\\pipe\\")), None);
        assert_eq!(
            local_pipe(&w("codex-mcp-1")),
            w("\\\\.\\pipe\\LOCAL\\codex-mcp-1")
        );
    }

    #[test]
    fn an_nt_name_becomes_a_dos_name_on_its_own_volume_only() {
        let device = w("\\Device\\HarddiskVolume3");
        assert_eq!(
            dos_name(
                &w("\\Device\\HarddiskVolume3\\DoeDesk-1\\c\\work"),
                &device,
                &w("C:")
            ),
            Some(w("\\\\?\\C:\\DoeDesk-1\\c\\work"))
        );
        assert_eq!(
            dos_name(&w("\\Device\\HarddiskVolume30\\x"), &device, &w("C:")),
            None
        );
        assert_eq!(
            dos_name(&w("\\Device\\HarddiskVolume4\\x"), &device, &w("C:")),
            None
        );
        assert_eq!(
            dos_name(&w("\\Device\\HarddiskVolume3"), &device, &w("C:")),
            None
        );
    }
}

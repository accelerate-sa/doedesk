//! Loads the names helper (`names/lib.rs`) into a process that was started suspended, before any
//! of its own code runs. Shared by the launcher, for the program, and by the helper, for what the
//! program starts.

use std::ptr::{null, null_mut};

use windows_sys::Win32::Foundation::{CloseHandle, HANDLE, WAIT_OBJECT_0};
use windows_sys::Win32::System::Diagnostics::Debug::WriteProcessMemory;
use windows_sys::Win32::System::LibraryLoader::{GetModuleHandleW, GetProcAddress};
use windows_sys::Win32::System::Memory::{
    MEM_COMMIT, MEM_RELEASE, MEM_RESERVE, PAGE_READWRITE, VirtualAllocEx, VirtualFreeEx,
};
use windows_sys::Win32::System::Threading::{
    CreateRemoteThread, GetExitCodeThread, LPTHREAD_START_ROUTINE, WaitForSingleObject,
};

/// `dll` is the helper's full path, zero-ended. The process must be able to read it.
pub fn inject(process: HANDLE, dll: &[u16]) -> Result<(), String> {
    let bytes = dll.len() * 2;
    // SAFETY: Win32 calls on a process handle the caller owns; what is allocated in the process is
    // released before returning, and the thread handle is closed.
    unsafe {
        let kernel = GetModuleHandleW("kernel32.dll\0".encode_utf16().collect::<Vec<_>>().as_ptr());
        // kernel32 lies at the same address in every process of a boot.
        let Some(load) = GetProcAddress(kernel, c"LoadLibraryW".as_ptr().cast()) else {
            return Err("LoadLibraryW not found".into());
        };
        let remote = VirtualAllocEx(
            process,
            null(),
            bytes,
            MEM_COMMIT | MEM_RESERVE,
            PAGE_READWRITE,
        );
        if remote.is_null() {
            return Err(format!("memory: {}", std::io::Error::last_os_error()));
        }
        let mut written = 0;
        let result =
            if WriteProcessMemory(process, remote, dll.as_ptr().cast(), bytes, &mut written) == 0 {
                Err(format!("write: {}", std::io::Error::last_os_error()))
            } else {
                let start: LPTHREAD_START_ROUTINE = Some(std::mem::transmute::<
                    unsafe extern "system" fn() -> isize,
                    unsafe extern "system" fn(*mut core::ffi::c_void) -> u32,
                >(load));
                let thread = CreateRemoteThread(process, null(), 0, start, remote, 0, null_mut());
                if thread.is_null() {
                    Err(format!("thread: {}", std::io::Error::last_os_error()))
                } else {
                    let mut code = 0;
                    let done = WaitForSingleObject(thread, 30_000) == WAIT_OBJECT_0
                        && GetExitCodeThread(thread, &mut code) != 0;
                    CloseHandle(thread);
                    // The thread's exit code is the low half of the module's address: zero is a
                    // helper that did not load.
                    if !done {
                        Err("the helper did not load in time".into())
                    } else if code == 0 {
                        Err("the helper did not load".into())
                    } else {
                        Ok(())
                    }
                }
            };
        VirtualFreeEx(process, remote, 0, MEM_RELEASE);
        result
    }
}

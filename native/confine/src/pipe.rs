//! Named pipes between the container and the launcher. A container has no loopback, and a pipe
//! of another program's is closed to it; this one names the container in its permissions.

use std::ffi::c_void;
use std::io::{Read, Write};
use std::mem::{size_of, zeroed};
use std::ptr::{null, null_mut};
use std::sync::Arc;

use windows_sys::Win32::Foundation::{
    CloseHandle, ERROR_BROKEN_PIPE, ERROR_HANDLE_EOF, ERROR_IO_PENDING, ERROR_NO_DATA,
    ERROR_PIPE_BUSY, ERROR_PIPE_CONNECTED, ERROR_PIPE_NOT_CONNECTED, GENERIC_READ, GENERIC_WRITE,
    GetLastError, HANDLE, INVALID_HANDLE_VALUE,
};
use windows_sys::Win32::Security::Authorization::{
    ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1,
};
use windows_sys::Win32::Security::SECURITY_ATTRIBUTES;
use windows_sys::Win32::Storage::FileSystem::{
    CreateFileW, FILE_FLAG_FIRST_PIPE_INSTANCE, FILE_FLAG_OVERLAPPED, OPEN_EXISTING,
    PIPE_ACCESS_DUPLEX, ReadFile, WriteFile,
};
use windows_sys::Win32::System::IO::{GetOverlappedResult, OVERLAPPED};
use windows_sys::Win32::System::Pipes::{
    ConnectNamedPipe, CreateNamedPipeW, PIPE_READMODE_BYTE, PIPE_REJECT_REMOTE_CLIENTS,
    PIPE_TYPE_BYTE, PIPE_UNLIMITED_INSTANCES, PIPE_WAIT, WaitNamedPipeW,
};
use windows_sys::Win32::System::Threading::CreateEventW;

use crate::win::wide;

/// One end of a pipe, opened so that a read and a write can wait at the same time: an ordinary
/// handle would make a write queue behind a read that is waiting for the other side.
struct End(HANDLE);

// SAFETY: a pipe handle may be used from several threads; each operation carries its own event.
unsafe impl Send for End {}
unsafe impl Sync for End {}

impl Drop for End {
    fn drop(&mut self) {
        // SAFETY: the handle is owned by this value.
        unsafe { CloseHandle(self.0) };
    }
}

fn ended(error: u32) -> bool {
    matches!(
        error,
        ERROR_BROKEN_PIPE | ERROR_HANDLE_EOF | ERROR_PIPE_NOT_CONNECTED | ERROR_NO_DATA
    )
}

impl End {
    /// Runs one overlapped operation to its end and returns the bytes it moved.
    fn complete(&self, start: impl FnOnce(*mut OVERLAPPED) -> i32) -> std::io::Result<usize> {
        // SAFETY: the event and the OVERLAPPED outlive the operation, which is awaited here.
        unsafe {
            let event = CreateEventW(null(), 1, 0, null());
            if event.is_null() {
                return Err(std::io::Error::last_os_error());
            }
            let mut overlapped: OVERLAPPED = zeroed();
            overlapped.hEvent = event;
            let mut moved = 0;
            let mut error = 0;
            if start(&mut overlapped) == 0 {
                error = GetLastError();
            }
            if (error == 0 || error == ERROR_IO_PENDING)
                && GetOverlappedResult(self.0, &overlapped, &mut moved, 1) == 0
            {
                error = GetLastError();
            } else if error == ERROR_IO_PENDING {
                error = 0;
            }
            CloseHandle(event);
            match error {
                0 => Ok(moved as usize),
                error if ended(error) => Ok(0),
                error => Err(std::io::Error::from_raw_os_error(error as i32)),
            }
        }
    }
}

pub struct PipeReader(Arc<End>);
pub struct PipeWriter(Arc<End>);

impl Read for PipeReader {
    fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
        let handle = self.0.0;
        let length = buffer.len().min(u32::MAX as usize) as u32;
        // SAFETY: the buffer outlives the operation, which `complete` awaits.
        self.0.complete(|overlapped| unsafe {
            ReadFile(handle, buffer.as_mut_ptr(), length, null_mut(), overlapped)
        })
    }
}

impl Write for PipeWriter {
    fn write(&mut self, buffer: &[u8]) -> std::io::Result<usize> {
        let handle = self.0.0;
        let length = buffer.len().min(u32::MAX as usize) as u32;
        // SAFETY: the buffer outlives the operation, which `complete` awaits.
        let moved = self.0.complete(|overlapped| unsafe {
            WriteFile(handle, buffer.as_ptr(), length, null_mut(), overlapped)
        })?;
        if moved == 0 && !buffer.is_empty() {
            return Err(std::io::ErrorKind::BrokenPipe.into());
        }
        Ok(moved)
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

fn both(end: End) -> (PipeReader, PipeWriter) {
    let end = Arc::new(end);
    (PipeReader(Arc::clone(&end)), PipeWriter(end))
}

fn path(name: &str) -> Vec<u16> {
    wide(&format!("\\\\.\\pipe\\{name}"))
}

/// Read and write, and not the right to add an instance of the pipe: the container may call the
/// launcher, and may not pose as it.
const CALLER: &str = "0x12019b";

struct Listener {
    name: Vec<u16>,
    descriptor: *mut c_void,
}

// SAFETY: the descriptor is never freed and only read.
unsafe impl Send for Listener {}

impl Listener {
    fn instance(&self, first: bool) -> std::io::Result<End> {
        let attributes = SECURITY_ATTRIBUTES {
            nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: self.descriptor,
            bInheritHandle: 0,
        };
        let open = PIPE_ACCESS_DUPLEX
            | FILE_FLAG_OVERLAPPED
            | if first {
                FILE_FLAG_FIRST_PIPE_INSTANCE
            } else {
                0
            };
        // SAFETY: the name is zero-ended and the attributes outlive the call.
        let handle = unsafe {
            CreateNamedPipeW(
                self.name.as_ptr(),
                open,
                PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS,
                PIPE_UNLIMITED_INSTANCES,
                65_536,
                65_536,
                0,
                &attributes,
            )
        };
        if handle == INVALID_HANDLE_VALUE {
            return Err(std::io::Error::last_os_error());
        }
        Ok(End(handle))
    }
}

/// Serves a pipe that the launcher's account and one container may open. The first instance is
/// made here, so a name that is taken, or permissions that cannot be set, stop the launcher
/// before the program starts. Each caller is handed to `serve` on a thread of its own.
pub fn listen(
    name: &str,
    account: &str,
    container: &str,
    serve: impl Fn(PipeReader, PipeWriter) + Send + Sync + 'static,
) -> std::io::Result<()> {
    let text = format!("D:P(A;;GA;;;{account})(A;;GA;;;SY)(A;;{CALLER};;;{container})");
    let mut descriptor: *mut c_void = null_mut();
    // SAFETY: a zero-ended string; the descriptor lives as long as the launcher.
    let converted = unsafe {
        ConvertStringSecurityDescriptorToSecurityDescriptorW(
            wide(&text).as_ptr(),
            SDDL_REVISION_1,
            &mut descriptor,
            null_mut(),
        )
    };
    if converted == 0 {
        return Err(std::io::Error::last_os_error());
    }
    let listener = Listener {
        name: path(name),
        descriptor,
    };
    let mut waiting = listener.instance(true)?;
    let serve = Arc::new(serve);
    std::thread::spawn(move || {
        loop {
            let handle = waiting.0;
            // SAFETY: the handle is a pipe instance this thread owns.
            let connected = waiting.complete(|overlapped| unsafe {
                let connected = ConnectNamedPipe(handle, overlapped);
                // A caller that arrived before the wait began is connected already.
                if connected == 0 && GetLastError() == ERROR_PIPE_CONNECTED {
                    1
                } else {
                    connected
                }
            });
            let Ok(next) = listener.instance(false) else {
                return;
            };
            let caller = std::mem::replace(&mut waiting, next);
            if connected.is_ok() {
                let serve = Arc::clone(&serve);
                std::thread::spawn(move || {
                    let (reader, writer) = both(caller);
                    serve(reader, writer);
                });
            }
        }
    });
    Ok(())
}

/// Opens the launcher's pipe from inside the container.
pub fn call(name: &str) -> std::io::Result<(PipeReader, PipeWriter)> {
    let name = path(name);
    for _ in 0..20 {
        // SAFETY: the name is zero-ended.
        let handle = unsafe {
            CreateFileW(
                name.as_ptr(),
                GENERIC_READ | GENERIC_WRITE,
                0,
                null(),
                OPEN_EXISTING,
                FILE_FLAG_OVERLAPPED,
                null_mut(),
            )
        };
        if handle != INVALID_HANDLE_VALUE {
            return Ok(both(End(handle)));
        }
        let error = std::io::Error::last_os_error();
        if error.raw_os_error() != Some(ERROR_PIPE_BUSY as i32) {
            return Err(error);
        }
        // Every instance is taken for a moment: the launcher makes the next one.
        // SAFETY: the name is zero-ended.
        unsafe { WaitNamedPipeW(name.as_ptr(), 2000) };
    }
    Err(std::io::ErrorKind::TimedOut.into())
}

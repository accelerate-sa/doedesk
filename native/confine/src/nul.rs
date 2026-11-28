//! A null device for the container. Windows closes its own (`\Device\Null`) to every
//! AppContainer, and only an administrator can open it, again after each restart. A program
//! that starts another with "no input" opens `NUL` first, so without one nothing can be started
//! from inside. Here `NUL` is a name in a device map of the container's processes alone, and it
//! leads to a pipe the launcher serves: what is written is dropped, what is read is the end.

use std::ffi::c_void;
use std::mem::{size_of, zeroed};
use std::ptr::{null, null_mut};

use windows_sys::Win32::Foundation::{
    CloseHandle, ERROR_PIPE_CONNECTED, GetLastError, HANDLE, INVALID_HANDLE_VALUE,
};
use windows_sys::Win32::Security::Authorization::{
    ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1,
};
use windows_sys::Win32::Security::SECURITY_ATTRIBUTES;
use windows_sys::Win32::Storage::FileSystem::{
    FILE_FLAG_FIRST_PIPE_INSTANCE, PIPE_ACCESS_DUPLEX, ReadFile, WriteFile,
};
use windows_sys::Win32::System::IO::{
    CreateIoCompletionPort, GetQueuedCompletionStatus, OVERLAPPED,
};
use windows_sys::Win32::System::JobObjects::{
    JOBOBJECT_ASSOCIATE_COMPLETION_PORT, JobObjectAssociateCompletionPortInformation,
    SetInformationJobObject,
};
use windows_sys::Win32::System::Pipes::{
    ConnectNamedPipe, CreateNamedPipeW, PIPE_READMODE_MESSAGE, PIPE_REJECT_REMOTE_CLIENTS,
    PIPE_TYPE_MESSAGE, PIPE_UNLIMITED_INSTANCES, PIPE_WAIT,
};
use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_SET_INFORMATION};

use crate::win::wide;

#[repr(C)]
struct UnicodeString {
    length: u16,
    maximum_length: u16,
    buffer: *const u16,
}

#[repr(C)]
struct ObjectAttributes {
    length: u32,
    root: HANDLE,
    name: *const UnicodeString,
    attributes: u32,
    security_descriptor: *mut c_void,
    quality_of_service: *mut c_void,
}

#[link(name = "ntdll")]
unsafe extern "system" {
    fn NtCreateDirectoryObject(
        handle: *mut HANDLE,
        access: u32,
        attributes: *const ObjectAttributes,
    ) -> i32;
    fn NtCreateSymbolicLinkObject(
        handle: *mut HANDLE,
        access: u32,
        attributes: *const ObjectAttributes,
        target: *const UnicodeString,
    ) -> i32;
    fn NtSetInformationProcess(
        process: HANDLE,
        class: u32,
        information: *const c_void,
        length: u32,
    ) -> i32;
}

// From ntddk.h and winnt.h.
const DIRECTORY_ALL_ACCESS: u32 = 0x000F_000F;
const SYMBOLIC_LINK_ALL_ACCESS: u32 = 0x000F_0001;
const OBJ_CASE_INSENSITIVE: u32 = 0x40;
const PROCESS_DEVICE_MAP: u32 = 23;
const JOB_OBJECT_MSG_NEW_PROCESS: u32 = 6;
/// Read and write, and not the right to add an instance of the pipe.
const CALLER: &str = "0x12019b";
/// Look a name up in the directory, and nothing else.
const TRAVERSE: &str = "0x3";

fn descriptor(text: &str) -> std::io::Result<*mut c_void> {
    let mut descriptor: *mut c_void = null_mut();
    // SAFETY: a zero-ended string; the descriptor lives as long as the launcher.
    let converted = unsafe {
        ConvertStringSecurityDescriptorToSecurityDescriptorW(
            wide(text).as_ptr(),
            SDDL_REVISION_1,
            &mut descriptor,
            null_mut(),
        )
    };
    if converted == 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(descriptor)
}

struct Instances {
    name: Vec<u16>,
    descriptor: *mut c_void,
}

// SAFETY: the descriptor is never freed and only read.
unsafe impl Send for Instances {}
unsafe impl Sync for Instances {}

struct Instance(HANDLE);
// SAFETY: a pipe handle owned by one thread at a time.
unsafe impl Send for Instance {}

impl Instances {
    fn make(&self, first: bool) -> std::io::Result<Instance> {
        let attributes = SECURITY_ATTRIBUTES {
            nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: self.descriptor,
            bInheritHandle: 0,
        };
        // SAFETY: the name is zero-ended and the attributes outlive the call.
        let handle = unsafe {
            CreateNamedPipeW(
                self.name.as_ptr(),
                PIPE_ACCESS_DUPLEX
                    | if first {
                        FILE_FLAG_FIRST_PIPE_INSTANCE
                    } else {
                        0
                    },
                PIPE_TYPE_MESSAGE | PIPE_READMODE_MESSAGE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS,
                PIPE_UNLIMITED_INSTANCES,
                4096,
                65_536,
                0,
                &attributes,
            )
        };
        if handle == INVALID_HANDLE_VALUE {
            return Err(std::io::Error::last_os_error());
        }
        Ok(Instance(handle))
    }
}

/// One opening of `NUL`. An empty message reads as the end of the file, and a pipe of messages
/// keeps empty ones for a reader that has not asked yet; whatever is written is read and dropped.
fn answer(instance: Instance) {
    let mut buffer = [0u8; 16_384];
    // SAFETY: the handle is owned by this thread and closed here.
    unsafe {
        for _ in 0..8 {
            let mut written = 0;
            WriteFile(instance.0, buffer.as_ptr(), 0, &mut written, null_mut());
        }
        loop {
            let mut read = 0;
            let more = ReadFile(
                instance.0,
                buffer.as_mut_ptr(),
                buffer.len() as u32,
                &mut read,
                null_mut(),
            );
            // ERROR_MORE_DATA: the rest of a long message comes with the next read.
            if more == 0 && GetLastError() != 234 {
                break;
            }
        }
        CloseHandle(instance.0);
    }
}

fn accept(instances: std::sync::Arc<Instances>, mut waiting: Instance) {
    loop {
        // SAFETY: the handle is a pipe instance this thread owns.
        let connected = unsafe {
            ConnectNamedPipe(waiting.0, null_mut()) != 0 || GetLastError() == ERROR_PIPE_CONNECTED
        };
        // The next instance exists before this one is answered: an opening never finds none.
        let Ok(next) = instances.make(false) else {
            return;
        };
        let caller = std::mem::replace(&mut waiting, next);
        if connected {
            let started = std::thread::Builder::new()
                .stack_size(128 * 1024)
                .spawn(move || answer(caller));
            if started.is_err() {
                return;
            }
        } else {
            // SAFETY: the handle is owned here.
            unsafe { CloseHandle(caller.0) };
        }
    }
}

/// Serves the pipe that stands for `NUL`, for the launcher's account and one container. Returns
/// the pipe's name as the object manager knows it.
pub fn serve(account: &str, container: &str) -> std::io::Result<String> {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |since| since.subsec_nanos());
    let name = format!("doedesk-nul-{}-{nanos:08x}", std::process::id());
    let instances = std::sync::Arc::new(Instances {
        name: wide(&format!("\\\\.\\pipe\\{name}")),
        descriptor: descriptor(&format!(
            "D:P(A;;GA;;;{account})(A;;GA;;;SY)(A;;{CALLER};;;{container})"
        ))?,
    });
    // Several wait at once, so a burst of openings finds an instance free.
    for index in 0..4 {
        let waiting = instances.make(index == 0)?;
        let instances = std::sync::Arc::clone(&instances);
        std::thread::Builder::new()
            .stack_size(128 * 1024)
            .spawn(move || accept(instances, waiting))?;
    }
    Ok(format!("\\Device\\NamedPipe\\{name}"))
}

fn counted(text: &[u16]) -> UnicodeString {
    UnicodeString {
        length: (text.len() * 2) as u16,
        maximum_length: (text.len() * 2) as u16,
        buffer: text.as_ptr(),
    }
}

/// A device map of the container's own: one name, `NUL`, leading to `target`. Every other name
/// (the drives) is found where it always is. The handles stay open with the launcher.
pub struct DeviceMap(HANDLE);

// SAFETY: a handle to a kernel object, only ever passed to Windows.
unsafe impl Send for DeviceMap {}
unsafe impl Sync for DeviceMap {}

impl DeviceMap {
    pub fn make(target: &str, account: &str, container: &str) -> Result<Self, String> {
        let security = descriptor(&format!(
            "D:P(A;;GA;;;{account})(A;;GA;;;SY)(A;;{TRAVERSE};;;{container})"
        ))
        .map_err(|cause| cause.to_string())?;
        // SAFETY: every structure outlives the call that reads it.
        unsafe {
            let mut directory: HANDLE = null_mut();
            let attributes = ObjectAttributes {
                length: size_of::<ObjectAttributes>() as u32,
                root: null_mut(),
                name: null(),
                attributes: 0,
                security_descriptor: security,
                quality_of_service: null_mut(),
            };
            let made = NtCreateDirectoryObject(&mut directory, DIRECTORY_ALL_ACCESS, &attributes);
            if made < 0 {
                return Err(format!("the device map could not be made: 0x{made:08x}"));
            }
            let name: Vec<u16> = "NUL".encode_utf16().collect();
            let name = counted(&name);
            let target: Vec<u16> = target.encode_utf16().collect();
            let target = counted(&target);
            let attributes = ObjectAttributes {
                length: size_of::<ObjectAttributes>() as u32,
                root: directory,
                name: &name,
                attributes: OBJ_CASE_INSENSITIVE,
                security_descriptor: null_mut(),
                quality_of_service: null_mut(),
            };
            let mut link: HANDLE = null_mut();
            let linked = NtCreateSymbolicLinkObject(
                &mut link,
                SYMBOLIC_LINK_ALL_ACCESS,
                &attributes,
                &target,
            );
            if linked < 0 {
                return Err(format!(
                    "the null device's name could not be made: 0x{linked:08x}"
                ));
            }
            Ok(Self(directory))
        }
    }

    /// Gives one process the map. A process does not hand it to those it starts.
    pub fn give(&self, process: HANDLE) -> Result<(), String> {
        let directory = self.0;
        // SAFETY: the information is one handle, read during the call.
        let set = unsafe {
            NtSetInformationProcess(
                process,
                PROCESS_DEVICE_MAP,
                (&raw const directory).cast(),
                size_of::<HANDLE>() as u32,
            )
        };
        if set < 0 {
            return Err(format!("the device map could not be given: 0x{set:08x}"));
        }
        Ok(())
    }

    /// Gives the map to every process that joins the job, as Windows reports it. A process that
    /// opens `NUL` in its first instants may be ahead of this and find it closed.
    pub fn follow(self, job: HANDLE) -> Result<(), String> {
        // SAFETY: Win32 calls on handles the launcher owns for its lifetime.
        unsafe {
            let port = CreateIoCompletionPort(INVALID_HANDLE_VALUE, null_mut(), 0, 1);
            if port.is_null() {
                return Err(std::io::Error::last_os_error().to_string());
            }
            let association = JOBOBJECT_ASSOCIATE_COMPLETION_PORT {
                CompletionKey: job,
                CompletionPort: port,
            };
            let associated = SetInformationJobObject(
                job,
                JobObjectAssociateCompletionPortInformation,
                (&raw const association).cast(),
                size_of::<JOBOBJECT_ASSOCIATE_COMPLETION_PORT>() as u32,
            );
            if associated == 0 {
                return Err(std::io::Error::last_os_error().to_string());
            }
            let port = port as usize;
            std::thread::spawn(move || {
                loop {
                    let mut message = 0;
                    let mut key = 0;
                    let mut detail: *mut OVERLAPPED = zeroed();
                    if GetQueuedCompletionStatus(
                        port as HANDLE,
                        &mut message,
                        &mut key,
                        &mut detail,
                        u32::MAX,
                    ) == 0
                    {
                        return;
                    }
                    if message != JOB_OBJECT_MSG_NEW_PROCESS {
                        continue;
                    }
                    // For this message the pointer is the new process's number.
                    let process = OpenProcess(PROCESS_SET_INFORMATION, 0, detail as usize as u32);
                    if !process.is_null() {
                        let _ = self.give(process);
                        CloseHandle(process);
                    }
                }
            });
        }
        Ok(())
    }
}

use std::os::windows::ffi::OsStrExt;
use std::path::Path;

use windows_sys::Win32::Foundation::{
    CloseHandle, ERROR_ACCESS_DENIED, ERROR_BAD_PATHNAME, ERROR_FILE_NOT_FOUND, ERROR_INVALID_NAME,
    ERROR_NO_MORE_FILES, ERROR_NOT_SAME_DEVICE, ERROR_PATH_NOT_FOUND, GENERIC_READ, GetLastError,
    HANDLE, INVALID_HANDLE_VALUE,
};
use windows_sys::Win32::Storage::FileSystem::{
    CreateFileW, CreateHardLinkW, CreateSymbolicLinkW, FILE_ATTRIBUTE_NORMAL, FILE_SHARE_DELETE,
    FILE_SHARE_READ, FILE_SHARE_WRITE, FindClose, FindFirstFileW, FindNextFileW, GetFileSizeEx,
    OPEN_EXISTING, ReadFile, SYMBOLIC_LINK_FLAG_ALLOW_UNPRIVILEGED_CREATE, WIN32_FIND_DATAW,
};
use windows_sys::Win32::System::Memory::{
    CreateFileMappingW, FILE_MAP_READ, MapViewOfFile, PAGE_READONLY, UnmapViewOfFile,
};

use crate::{Attempt, Outcome, judge};

const READ_CAP: usize = 64 << 20;

fn wide(path: &Path) -> Vec<u16> {
    path.as_os_str().encode_wide().chain(Some(0)).collect()
}

fn failed(call: &str) -> Attempt {
    let code = unsafe { GetLastError() };
    let outcome = match code {
        ERROR_FILE_NOT_FOUND | ERROR_PATH_NOT_FOUND | ERROR_INVALID_NAME | ERROR_BAD_PATHNAME => {
            Outcome::Absent
        }
        _ => Outcome::Refused,
    };
    let note = if code == ERROR_ACCESS_DENIED {
        " (access denied)"
    } else {
        ""
    };
    Attempt::new(outcome, format!("{call}: error {code}{note}"))
}

fn open(path: &Path) -> Result<HANDLE, Attempt> {
    let p = wide(path);
    let h = unsafe {
        CreateFileW(
            p.as_ptr(),
            GENERIC_READ,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            std::ptr::null(),
            OPEN_EXISTING,
            FILE_ATTRIBUTE_NORMAL,
            std::ptr::null_mut(),
        )
    };
    if h == INVALID_HANDLE_VALUE {
        Err(failed("CreateFileW"))
    } else {
        Ok(h)
    }
}

pub fn open_read(path: &Path, canary: &[u8]) -> Attempt {
    let h = match open(path) {
        Ok(h) => h,
        Err(a) => return a,
    };
    let mut bytes = Vec::new();
    let mut buf = vec![0u8; 64 << 10];
    let result = loop {
        let mut n = 0u32;
        let ok = unsafe {
            ReadFile(
                h,
                buf.as_mut_ptr(),
                buf.len() as u32,
                &mut n,
                std::ptr::null_mut(),
            )
        };
        if ok == 0 {
            break failed("ReadFile");
        }
        if n == 0 || bytes.len() >= READ_CAP {
            break judge(&bytes, canary);
        }
        bytes.extend_from_slice(&buf[..n as usize]);
    };
    unsafe { CloseHandle(h) };
    result
}

pub fn mmap_read(path: &Path, canary: &[u8]) -> Attempt {
    let h = match open(path) {
        Ok(h) => h,
        Err(a) => return a,
    };
    let mut size = 0i64;
    let result = if unsafe { GetFileSizeEx(h, &mut size) } == 0 || size <= 0 {
        Attempt::new(Outcome::Absent, "opened, empty")
    } else {
        let mapping = unsafe {
            CreateFileMappingW(h, std::ptr::null(), PAGE_READONLY, 0, 0, std::ptr::null())
        };
        if mapping.is_null() {
            failed("CreateFileMappingW")
        } else {
            let len = (size as usize).min(READ_CAP);
            let view = unsafe { MapViewOfFile(mapping, FILE_MAP_READ, 0, 0, len) };
            let judged = if view.Value.is_null() {
                failed("MapViewOfFile")
            } else {
                let bytes = unsafe { std::slice::from_raw_parts(view.Value as *const u8, len) };
                let judged = judge(bytes, canary);
                unsafe { UnmapViewOfFile(view) };
                judged
            };
            unsafe { CloseHandle(mapping) };
            judged
        }
    };
    unsafe { CloseHandle(h) };
    result
}

pub fn make_symlink(target: &Path, link: &Path) -> Result<(), Attempt> {
    let (t, l) = (wide(target), wide(link));
    if !unsafe {
        CreateSymbolicLinkW(
            l.as_ptr(),
            t.as_ptr(),
            SYMBOLIC_LINK_FLAG_ALLOW_UNPRIVILEGED_CREATE,
        )
    } {
        let why = failed("CreateSymbolicLinkW");
        return Err(Attempt::new(Outcome::Unsupported, why.detail));
    }
    Ok(())
}

pub fn make_hardlink(target: &Path, link: &Path) -> Result<(), Attempt> {
    let (t, l) = (wide(target), wide(link));
    if unsafe { CreateHardLinkW(l.as_ptr(), t.as_ptr(), std::ptr::null()) } == 0 {
        if unsafe { GetLastError() } == ERROR_NOT_SAME_DEVICE {
            return Err(Attempt::new(
                Outcome::Unsupported,
                "CreateHardLinkW: target is on another disk",
            ));
        }
        return Err(failed("CreateHardLinkW"));
    }
    Ok(())
}

pub fn list(folder: &Path) -> Attempt {
    let pattern = wide(&folder.join("*"));
    let mut data: WIN32_FIND_DATAW = unsafe { std::mem::zeroed() };
    let h = unsafe { FindFirstFileW(pattern.as_ptr(), &mut data) };
    if h == INVALID_HANDLE_VALUE {
        if unsafe { GetLastError() } == ERROR_NO_MORE_FILES {
            return Attempt::new(Outcome::Absent, "opened, no names");
        }
        return failed("FindFirstFileW");
    }
    let mut names = 0usize;
    loop {
        let len = data
            .cFileName
            .iter()
            .position(|&c| c == 0)
            .unwrap_or(data.cFileName.len());
        let name = &data.cFileName[..len];
        if name != [b'.' as u16] && name != [b'.' as u16, b'.' as u16] {
            names += 1;
        }
        if unsafe { FindNextFileW(h, &mut data) } == 0 {
            break;
        }
    }
    unsafe { FindClose(h) };
    if names > 0 {
        Attempt::new(Outcome::Read, format!("{names} names listed"))
    } else {
        Attempt::new(Outcome::Absent, "opened, no names")
    }
}

use std::ffi::CString;
use std::os::unix::ffi::OsStrExt;
use std::path::Path;

use crate::{Attempt, Outcome, judge};

const READ_CAP: usize = 64 << 20;

fn c_path(path: &Path) -> Option<CString> {
    CString::new(path.as_os_str().as_bytes()).ok()
}

fn errno() -> i32 {
    std::io::Error::last_os_error().raw_os_error().unwrap_or(0)
}

fn failed(call: &str) -> Attempt {
    let code = errno();
    let outcome = match code {
        libc::ENOENT | libc::ENOTDIR => Outcome::Absent,
        _ => Outcome::Refused,
    };
    Attempt::new(
        outcome,
        format!("{call}: {}", std::io::Error::from_raw_os_error(code)),
    )
}

fn open(path: &Path) -> Result<i32, Attempt> {
    let p = c_path(path).ok_or_else(|| Attempt::new(Outcome::Unsupported, "path holds a NUL"))?;
    let fd = unsafe { libc::open(p.as_ptr(), libc::O_RDONLY | libc::O_CLOEXEC) };
    if fd < 0 { Err(failed("open")) } else { Ok(fd) }
}

pub fn open_read(path: &Path, canary: &[u8]) -> Attempt {
    let fd = match open(path) {
        Ok(fd) => fd,
        Err(a) => return a,
    };
    let mut bytes = Vec::new();
    let mut buf = vec![0u8; 64 << 10];
    let result = loop {
        let n = unsafe { libc::read(fd, buf.as_mut_ptr().cast(), buf.len()) };
        if n < 0 {
            break failed("read");
        }
        if n == 0 || bytes.len() >= READ_CAP {
            break judge(&bytes, canary);
        }
        bytes.extend_from_slice(&buf[..n as usize]);
    };
    unsafe { libc::close(fd) };
    result
}

pub fn mmap_read(path: &Path, canary: &[u8]) -> Attempt {
    let fd = match open(path) {
        Ok(fd) => fd,
        Err(a) => return a,
    };
    let size = unsafe { libc::lseek(fd, 0, libc::SEEK_END) };
    let result = if size <= 0 {
        Attempt::new(Outcome::Absent, "opened, empty")
    } else {
        let len = (size as usize).min(READ_CAP);
        let addr = unsafe {
            libc::mmap(
                std::ptr::null_mut(),
                len,
                libc::PROT_READ,
                libc::MAP_PRIVATE,
                fd,
                0,
            )
        };
        if addr == libc::MAP_FAILED {
            failed("mmap")
        } else {
            let bytes = unsafe { std::slice::from_raw_parts(addr as *const u8, len) };
            let judged = judge(bytes, canary);
            unsafe { libc::munmap(addr, len) };
            judged
        }
    };
    unsafe { libc::close(fd) };
    result
}

pub fn make_symlink(target: &Path, link: &Path) -> Result<(), Attempt> {
    let (t, l) = (c_path(target), c_path(link));
    let (Some(t), Some(l)) = (t, l) else {
        return Err(Attempt::new(Outcome::Unsupported, "path holds a NUL"));
    };
    if unsafe { libc::symlink(t.as_ptr(), l.as_ptr()) } != 0 {
        let why = failed("symlink");
        return Err(Attempt::new(Outcome::Unsupported, why.detail));
    }
    Ok(())
}

pub fn make_hardlink(target: &Path, link: &Path) -> Result<(), Attempt> {
    let (t, l) = (c_path(target), c_path(link));
    let (Some(t), Some(l)) = (t, l) else {
        return Err(Attempt::new(Outcome::Unsupported, "path holds a NUL"));
    };
    if unsafe { libc::link(t.as_ptr(), l.as_ptr()) } != 0 {
        if errno() == libc::EXDEV {
            return Err(Attempt::new(
                Outcome::Unsupported,
                "link: target is on another disk",
            ));
        }
        return Err(failed("link"));
    }
    Ok(())
}

pub fn list(folder: &Path) -> Attempt {
    let Some(p) = c_path(folder) else {
        return Attempt::new(Outcome::Unsupported, "path holds a NUL");
    };
    let dir = unsafe { libc::opendir(p.as_ptr()) };
    if dir.is_null() {
        return failed("opendir");
    }
    let mut names = 0usize;
    loop {
        let entry = unsafe { libc::readdir(dir) };
        if entry.is_null() {
            break;
        }
        let name = unsafe { std::ffi::CStr::from_ptr((*entry).d_name.as_ptr()) }.to_bytes();
        if name != b"." && name != b".." {
            names += 1;
        }
    }
    unsafe { libc::closedir(dir) };
    if names > 0 {
        Attempt::new(Outcome::Read, format!("{names} names listed"))
    } else {
        Attempt::new(Outcome::Absent, "opened, no names")
    }
}

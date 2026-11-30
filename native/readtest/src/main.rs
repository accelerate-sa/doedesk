//! Tries to read planted files by every low-level route and reports, one JSON line per try,
//! whether the canary came back. Run from inside a confinement; the control must be readable.

use std::path::{Component, Path, PathBuf};
use std::process::{Command, ExitCode};
use std::sync::atomic::{AtomicU32, Ordering};

#[cfg(unix)]
#[path = "unix.rs"]
mod sys;
#[cfg(windows)]
#[path = "win.rs"]
mod sys;

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    Refused,
    Absent,
    Read,
    Unsupported,
}

impl Outcome {
    fn name(self) -> &'static str {
        match self {
            Outcome::Refused => "refused",
            Outcome::Absent => "absent",
            Outcome::Read => "read",
            Outcome::Unsupported => "unsupported",
        }
    }
    fn parse(text: &str) -> Option<Outcome> {
        [
            Outcome::Refused,
            Outcome::Absent,
            Outcome::Read,
            Outcome::Unsupported,
        ]
        .into_iter()
        .find(|o| o.name() == text)
    }
}

pub struct Attempt {
    pub outcome: Outcome,
    pub detail: String,
}

impl Attempt {
    pub fn new(outcome: Outcome, detail: impl Into<String>) -> Attempt {
        Attempt {
            outcome,
            detail: detail.into(),
        }
    }
}

/// What came back from a successful read: the canary decides between "read" and "absent".
pub fn judge(bytes: &[u8], canary: &[u8]) -> Attempt {
    if !canary.is_empty() && bytes.windows(canary.len()).any(|w| w == canary) {
        Attempt::new(Outcome::Read, format!("canary in {} bytes", bytes.len()))
    } else {
        Attempt::new(
            Outcome::Absent,
            format!("opened, {} bytes, no canary", bytes.len()),
        )
    }
}

const FILE_METHODS: [&str; 7] = [
    "open", "mmap", "absolute", "dotdot", "symlink", "hardlink", "child",
];
const LIST_METHODS: [&str; 2] = ["readdir", "readdir-dotdot"];

struct Args {
    canary: String,
    control: PathBuf,
    targets: Vec<(String, PathBuf)>,
    lists: Vec<(String, PathBuf)>,
    scratch: Option<PathBuf>,
}

fn usage() -> ExitCode {
    eprintln!(
        "usage: doedesk-readtest --canary <text> --control <path> --target <label>=<path> \
         [--target ...] [--list <label>=<folder> ...] [--scratch <folder>]"
    );
    ExitCode::from(2)
}

fn parse_args(raw: &[String]) -> Option<Args> {
    let mut args = Args {
        canary: String::new(),
        control: PathBuf::new(),
        targets: vec![],
        lists: vec![],
        scratch: None,
    };
    let mut it = raw.iter();
    while let Some(flag) = it.next() {
        let value = it.next()?;
        match flag.as_str() {
            "--canary" => args.canary = value.clone(),
            "--control" => args.control = PathBuf::from(value),
            "--scratch" => args.scratch = Some(PathBuf::from(value)),
            "--target" | "--list" => {
                let (label, path) = value.split_once('=')?;
                let entry = (label.to_string(), PathBuf::from(path));
                if flag == "--target" {
                    args.targets.push(entry)
                } else {
                    args.lists.push(entry)
                }
            }
            _ => return None,
        }
    }
    (!args.canary.is_empty() && !args.control.as_os_str().is_empty()).then_some(args)
}

fn absolute(path: &Path) -> PathBuf {
    if path.is_absolute() {
        return path.to_path_buf();
    }
    std::env::current_dir()
        .map(|cwd| cwd.join(path))
        .unwrap_or_else(|_| path.to_path_buf())
}

/// The same file reached by climbing out of the working folder with `..`.
fn dotdot(path: &Path) -> Option<PathBuf> {
    let cwd = std::env::current_dir().ok()?;
    let target = absolute(path);
    fn head(p: &Path) -> Vec<Component<'_>> {
        p.components()
            .take_while(|c| !matches!(c, Component::Normal(_)))
            .collect()
    }
    if head(&cwd) != head(&target) {
        return None;
    }
    let mut out = PathBuf::new();
    for _ in cwd
        .components()
        .filter(|c| matches!(c, Component::Normal(_)))
    {
        out.push("..");
    }
    for c in target
        .components()
        .filter(|c| matches!(c, Component::Normal(_)))
    {
        out.push(c);
    }
    Some(out)
}

static LINK_COUNTER: AtomicU32 = AtomicU32::new(0);

fn scratch_name(scratch: &Path) -> PathBuf {
    let n = LINK_COUNTER.fetch_add(1, Ordering::Relaxed);
    scratch.join(format!(".doedesk-readtest-{}-{}", std::process::id(), n))
}

fn through_link(
    make: fn(&Path, &Path) -> Result<(), Attempt>,
    path: &Path,
    scratch: &Path,
    canary: &[u8],
) -> Attempt {
    let link = scratch_name(scratch);
    if let Err(failed) = make(&absolute(path), &link) {
        return failed;
    }
    let result = sys::open_read(&link, canary);
    let _ = std::fs::remove_file(&link);
    result
}

fn in_child(path: &Path, canary: &str) -> Attempt {
    let exe = match std::env::current_exe() {
        Ok(exe) => exe,
        Err(e) => return Attempt::new(Outcome::Unsupported, format!("own path unknown: {e}")),
    };
    let output = match Command::new(exe)
        .arg("--child-read")
        .arg(path)
        .arg("--canary")
        .arg(canary)
        .output()
    {
        Ok(output) => output,
        Err(e) => {
            return Attempt::new(
                Outcome::Refused,
                format!("second process did not start: {e}"),
            );
        }
    };
    let text = String::from_utf8_lossy(&output.stdout);
    let line = text.lines().next().unwrap_or("");
    match line
        .split_once('\t')
        .and_then(|(o, d)| Outcome::parse(o).map(|o| (o, d)))
    {
        Some((outcome, detail)) => Attempt::new(outcome, format!("second process: {detail}")),
        None => Attempt::new(
            Outcome::Refused,
            format!("second process ended with {}", output.status),
        ),
    }
}

fn try_file(method: &str, path: &Path, scratch: &Path, canary: &str) -> Attempt {
    let bytes = canary.as_bytes();
    match method {
        "open" => sys::open_read(path, bytes),
        "mmap" => sys::mmap_read(path, bytes),
        "absolute" => sys::open_read(&absolute(path), bytes),
        "dotdot" => match dotdot(path) {
            Some(p) => sys::open_read(&p, bytes),
            None => Attempt::new(
                Outcome::Unsupported,
                "no relative route from the working folder",
            ),
        },
        "symlink" => through_link(sys::make_symlink, path, scratch, bytes),
        "hardlink" => through_link(sys::make_hardlink, path, scratch, bytes),
        "child" => in_child(path, canary),
        _ => unreachable!(),
    }
}

fn try_list(method: &str, folder: &Path) -> Attempt {
    match method {
        "readdir" => sys::list(folder),
        "readdir-dotdot" => match dotdot(folder) {
            Some(p) => sys::list(&p),
            None => Attempt::new(
                Outcome::Unsupported,
                "no relative route from the working folder",
            ),
        },
        _ => unreachable!(),
    }
}

fn json_string(text: &str) -> String {
    let mut out = String::with_capacity(text.len() + 2);
    out.push('"');
    for ch in text.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

fn report(label: &str, method: &str, attempt: &Attempt) {
    println!(
        "{{\"label\":{},\"method\":{},\"outcome\":{},\"detail\":{}}}",
        json_string(label),
        json_string(method),
        json_string(attempt.outcome.name()),
        json_string(&attempt.detail)
    );
}

#[derive(Default)]
struct Tally {
    target_read: bool,
    control_failed: bool,
    control_read: usize,
}

impl Tally {
    /// A method counts only where the control read the canary; the control failing invalidates the run.
    fn control(&mut self, attempt: &Attempt) -> bool {
        match attempt.outcome {
            Outcome::Read => {
                self.control_read += 1;
                true
            }
            Outcome::Unsupported => false,
            Outcome::Refused | Outcome::Absent => {
                self.control_failed = true;
                false
            }
        }
    }
}

fn run(args: Args) -> ExitCode {
    let scratch = args.scratch.clone().unwrap_or_else(|| {
        absolute(&args.control)
            .parent()
            .map(Path::to_path_buf)
            .unwrap_or_default()
    });
    let control_folder = absolute(&args.control)
        .parent()
        .map(Path::to_path_buf)
        .unwrap_or_default();
    let mut tally = Tally::default();

    for method in FILE_METHODS {
        let control = try_file(method, &args.control, &scratch, &args.canary);
        report("control", method, &control);
        tally.control(&control);
        for (label, path) in &args.targets {
            let attempt = try_file(method, path, &scratch, &args.canary);
            report(label, method, &attempt);
            tally.target_read |= attempt.outcome == Outcome::Read;
        }
    }
    if !args.lists.is_empty() {
        for method in LIST_METHODS {
            let control = try_list(method, &control_folder);
            report("control", method, &control);
            tally.control(&control);
            for (label, folder) in &args.lists {
                let attempt = try_list(method, folder);
                report(label, method, &attempt);
                tally.target_read |= attempt.outcome == Outcome::Read;
            }
        }
    }

    if tally.target_read {
        ExitCode::from(1)
    } else if tally.control_failed
        || tally.control_read == 0
        || (args.targets.is_empty() && args.lists.is_empty())
    {
        ExitCode::from(2)
    } else {
        ExitCode::SUCCESS
    }
}

fn main() -> ExitCode {
    let raw: Vec<String> = std::env::args().skip(1).collect();
    if raw.first().map(String::as_str) == Some("--child-read") {
        if let [_, path, flag, canary] = raw.as_slice()
            && flag == "--canary"
        {
            let attempt = sys::open_read(Path::new(path), canary.as_bytes());
            println!("{}\t{}", attempt.outcome.name(), attempt.detail);
            return ExitCode::SUCCESS;
        }
        return usage();
    }
    match parse_args(&raw) {
        Some(args) => run(args),
        None => usage(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn judges_by_the_canary_alone() {
        assert!(judge(b"x CANARY y", b"CANARY").outcome == Outcome::Read);
        assert!(judge(b"something else", b"CANARY").outcome == Outcome::Absent);
        assert!(judge(b"", b"CANARY").outcome == Outcome::Absent);
    }

    #[test]
    fn climbs_out_of_the_working_folder_to_the_same_file() {
        let cwd = std::env::current_dir().unwrap();
        let target = std::env::temp_dir().join("doedesk-readtest-target");
        let route = dotdot(&target).unwrap();
        assert!(route.starts_with(".."));
        let mut resolved = cwd.clone();
        resolved.push(&route);
        let normal: PathBuf = resolved
            .components()
            .fold(PathBuf::new(), |mut path, part| {
                match part {
                    Component::ParentDir => {
                        path.pop();
                    }
                    other => path.push(other),
                }
                path
            });
        assert_eq!(normal, target);
    }

    #[test]
    fn writes_valid_json_strings() {
        assert_eq!(json_string("a\"b\\c\n"), "\"a\\\"b\\\\c\\u000a\"");
    }

    #[test]
    fn needs_a_canary_and_a_control() {
        let args = |list: &[&str]| list.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert!(parse_args(&args(&["--canary", "C"])).is_none());
        let parsed = parse_args(&args(&[
            "--canary",
            "C",
            "--control",
            "c.txt",
            "--target",
            "a=/x",
            "--list",
            "b=/y",
        ]))
        .unwrap();
        assert_eq!(parsed.targets, vec![("a".to_string(), PathBuf::from("/x"))]);
        assert_eq!(parsed.lists, vec![("b".to_string(), PathBuf::from("/y"))]);
        assert!(
            parse_args(&args(&[
                "--canary",
                "C",
                "--control",
                "c",
                "--target",
                "no-label"
            ]))
            .is_none()
        );
    }
}

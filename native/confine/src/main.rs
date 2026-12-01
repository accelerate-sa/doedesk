//! Starts one program confined to a chat's de-identified copy on Windows.
//!
//! `doedesk-confine run --policy <file | env:NAME> -- <program.exe> [arguments]`
//! `doedesk-confine remove <container>`
//! `doedesk-confine ensure-root <folder>` (the folder copies are made in, open to this account alone)
//! `doedesk-confine mcp <pipe>` (inside the container: relays MCP to the launcher's pipe)
//! `doedesk-confine token <pipe>` (inside the container: prints an access token the launcher got)
//!
//! The program and everything it starts run in an AppContainer that is granted the folders the
//! policy names and nothing else, inside a job that ends with the launcher. The container's
//! registration is removed when the program ends; `remove` is for a launcher that was ended first. Whatever cannot be
//! set up is a refusal: the launcher prints why and exits 125 without starting the program.

// Off Windows only the policy and the argument handling run: the rest is built for its tests.
#![cfg_attr(not(windows), allow(dead_code))]

mod cmdline;
#[cfg(windows)]
mod inject;
mod mcp;
#[cfg(windows)]
mod null_device;
#[cfg(windows)]
mod pipe;
mod policy;
#[cfg(windows)]
mod win;

use std::process::ExitCode;

use policy::Policy;

/// The launcher's own refusal, apart from any exit code of the program.
const REFUSED: u8 = 125;

struct Invocation {
    policy_file: String,
    program: String,
    arguments: Vec<String>,
}

fn parse_arguments(arguments: &[String]) -> Result<Invocation, String> {
    let mut rest = arguments.iter();
    if rest.next().map(String::as_str) != Some("run") {
        return Err(
            "usage: doedesk-confine run --policy <file> -- <program.exe> [arguments]".into(),
        );
    }
    if rest.next().map(String::as_str) != Some("--policy") {
        return Err("--policy <file> comes first".into());
    }
    let policy_file = rest.next().ok_or("--policy needs a file")?.clone();
    if rest.next().map(String::as_str) != Some("--") {
        return Err("the program follows --".into());
    }
    let program = rest.next().ok_or("no program to start")?.clone();
    // A script would be run by an interpreter found on the search path, outside the grants.
    if !program.to_lowercase().ends_with(".exe") {
        return Err(format!("only a program file can be started, not {program}"));
    }
    policy::DrivePath::parse(&program).map_err(|refusal| refusal.0)?;
    Ok(Invocation {
        policy_file,
        program,
        arguments: rest.cloned().collect(),
    })
}

fn refused(stage: &str, message: &str) -> ExitCode {
    let line =
        serde_json::json!({ "doedeskConfine": "refused", "stage": stage, "message": message });
    eprintln!("{line}");
    ExitCode::from(REFUSED)
}

#[cfg(windows)]
fn start(policy: &Policy, invocation: &Invocation) -> ExitCode {
    let started = win::prepare(policy).and_then(|identity| {
        win::run(
            policy,
            &identity,
            &invocation.program,
            &invocation.arguments,
        )
    });
    match started {
        // Windows exit codes are 32 bits; a shell's are 8. One that does not fit is a program
        // Windows itself ended, and is named on standard error.
        Ok(code) if code > 255 => {
            let line =
                serde_json::json!({ "doedeskConfine": "ended", "code": format!("0x{code:08x}") });
            eprintln!("{line}");
            ExitCode::from(1)
        }
        Ok(code) => ExitCode::from(code as u8),
        Err(failure) => refused(failure.stage, &failure.message),
    }
}

#[cfg(not(windows))]
fn start(_policy: &Policy, _invocation: &Invocation) -> ExitCode {
    refused(
        "platform",
        "this launcher confines programs on Windows only",
    )
}

#[cfg(windows)]
fn remove(container: &str) -> ExitCode {
    match win::remove(container) {
        Ok(()) => ExitCode::SUCCESS,
        Err(failure) => refused(failure.stage, &failure.message),
    }
}

#[cfg(not(windows))]
fn remove(_container: &str) -> ExitCode {
    refused(
        "platform",
        "this launcher confines programs on Windows only",
    )
}

#[cfg(windows)]
fn ensure_root(path: &str) -> ExitCode {
    match win::ensure_root(path) {
        Ok(()) => ExitCode::SUCCESS,
        Err(failure) => refused(failure.stage, &failure.message),
    }
}

#[cfg(not(windows))]
fn ensure_root(path: &str) -> ExitCode {
    match policy::root_path(path) {
        Ok(_) => refused(
            "platform",
            "this launcher confines programs on Windows only",
        ),
        Err(refusal) => refused("arguments", &refusal.0),
    }
}

/// Inside the container: the program's MCP messages, passed to the launcher's pipe and back.
/// It knows no address and holds no key.
#[cfg(windows)]
fn relay(name: &str) -> ExitCode {
    let (mut from_launcher, mut to_launcher) = match pipe::call(name) {
        Ok(ends) => ends,
        Err(cause) => return refused("pipe", &cause.to_string()),
    };
    std::thread::spawn(move || {
        let _ = std::io::copy(&mut std::io::stdin().lock(), &mut to_launcher);
        // The program closed its side: there is nothing more to answer.
        std::process::exit(0);
    });
    let mut out = std::io::stdout().lock();
    let mut buffer = [0u8; 16_384];
    loop {
        match std::io::Read::read(&mut from_launcher, &mut buffer) {
            Ok(0) | Err(_) => return ExitCode::SUCCESS,
            Ok(read) => {
                use std::io::Write;
                if out
                    .write_all(&buffer[..read])
                    .and_then(|()| out.flush())
                    .is_err()
                {
                    return ExitCode::SUCCESS;
                }
            }
        }
    }
}

/// Inside the container: an access token from the app's token service, by way of the launcher,
/// printed bare, as a program's token command must print it.
#[cfg(windows)]
fn token(name: &str) -> ExitCode {
    let answer = pipe::call(name).and_then(|(mut from_launcher, _to_launcher)| {
        let mut text = String::new();
        std::io::Read::read_to_string(&mut from_launcher, &mut text).map(|_| text)
    });
    let token = answer.ok().and_then(|text| {
        serde_json::from_str::<serde_json::Value>(text.trim_end())
            .ok()?
            .get("token")?
            .as_str()
            .map(str::to_owned)
    });
    match token {
        Some(token) if !token.is_empty() => {
            print!("{token}");
            ExitCode::SUCCESS
        }
        _ => {
            eprintln!("No access token: sign in again in DoeDesk.");
            ExitCode::from(1)
        }
    }
}

#[cfg(not(windows))]
fn token(_name: &str) -> ExitCode {
    refused(
        "platform",
        "this launcher confines programs on Windows only",
    )
}

#[cfg(not(windows))]
fn relay(_name: &str) -> ExitCode {
    refused(
        "platform",
        "this launcher confines programs on Windows only",
    )
}

fn main() -> ExitCode {
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    if let [command, container] = arguments.as_slice() {
        if command == "ensure-root" {
            return ensure_root(container);
        }
        if command == "mcp" {
            return match policy::container_name(container) {
                Ok(()) => relay(container),
                Err(refusal) => refused("arguments", &refusal.0),
            };
        }
        if command == "token" {
            return match policy::container_name(container) {
                Ok(()) => token(container),
                Err(refusal) => refused("arguments", &refusal.0),
            };
        }
        if command == "remove" {
            return match policy::container_name(container) {
                Ok(()) => remove(container),
                Err(refusal) => refused("arguments", &refusal.0),
            };
        }
    }
    let invocation = match parse_arguments(&arguments) {
        Ok(invocation) => invocation,
        Err(message) => return refused("arguments", &message),
    };
    // `env:NAME`: the policy is a variable of the launcher's own, and so in no file.
    let text = match invocation.policy_file.strip_prefix("env:") {
        Some(name) => match std::env::var(name) {
            Ok(text) => text,
            Err(_) => return refused("policy", &format!("the variable {name} holds no policy")),
        },
        None => match std::fs::read_to_string(&invocation.policy_file) {
            Ok(text) => text,
            Err(cause) => {
                return refused("policy", &format!("{}: {cause}", invocation.policy_file));
            }
        },
    };
    let policy = match Policy::parse(text.trim_start_matches('\u{feff}')) {
        Ok(policy) => policy,
        Err(refusal) => return refused("policy", &refusal.0),
    };
    start(&policy, &invocation)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(arguments: &[&str]) -> Result<Invocation, String> {
        parse_arguments(
            &arguments
                .iter()
                .map(|text| (*text).to_owned())
                .collect::<Vec<_>>(),
        )
    }

    #[test]
    fn reads_the_policy_the_program_and_its_arguments() {
        let invocation = parse(&[
            "run",
            "--policy",
            "p.json",
            "--",
            "C:\\Tools\\claude.exe",
            "--print",
            "--",
            "x",
        ])
        .unwrap();
        assert_eq!(invocation.policy_file, "p.json");
        assert_eq!(invocation.program, "C:\\Tools\\claude.exe");
        assert_eq!(invocation.arguments, ["--print", "--", "x"]);
    }

    #[test]
    fn refuses_a_program_without_a_policy() {
        assert!(parse(&["run", "--", "C:\\Tools\\claude.exe"]).is_err());
        assert!(parse(&["run", "--policy"]).is_err());
        assert!(parse(&["run", "--policy", "p.json", "C:\\Tools\\claude.exe"]).is_err());
        assert!(parse(&["C:\\Tools\\claude.exe"]).is_err());
        assert!(parse(&[]).is_err());
    }

    #[test]
    fn refuses_a_script_and_a_program_found_by_name() {
        assert!(parse(&["run", "--policy", "p.json", "--", "C:\\Tools\\claude.cmd"]).is_err());
        assert!(parse(&["run", "--policy", "p.json", "--", "claude.exe"]).is_err());
        assert!(
            parse(&[
                "run",
                "--policy",
                "p.json",
                "--",
                "\\\\server\\share\\claude.exe"
            ])
            .is_err()
        );
    }
}

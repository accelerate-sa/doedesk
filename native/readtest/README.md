# doedesk-readtest

Tries every low-level route to planted files and prints one JSON line per try. Exit 0: no
target read and the control read; 1: a target was read; 2: the test is invalid.

Build from this folder (`cargo zigbuild` cross-links with zig):

- macOS arm64: `cargo build --release`
- macOS x64: `cargo build --release --target x86_64-apple-darwin`
- Linux x64, static: `cargo zigbuild --release --target x86_64-unknown-linux-musl`
- Windows x64: `cargo zigbuild --release --target x86_64-pc-windows-gnu`

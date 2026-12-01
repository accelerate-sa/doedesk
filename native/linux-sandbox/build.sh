#!/bin/sh
# Builds the sandbox programs DoeDesk carries on Linux, static: bubblewrap (LGPL-2.0-or-later)
# from its pinned upstream source, and DoeDesk's own forwarder (forwarder.c). `build.sh <output
# folder>` on a Linux host with a C compiler, meson, ninja, pkg-config and libcap's static library
# (Ubuntu: libcap-dev).
set -eu
here=$(cd "$(dirname "$0")" && pwd)
out=$(realpath -m "${1:?usage: build.sh <output folder>}")
BWRAP_VERSION=0.11.0
BWRAP_SHA256=988fd6b232dafa04b8b8198723efeaccdb3c6aa9c1c7936219d5791a8b7a8646

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
fetch() {
  curl -fsSL --retry 3 -o "$work/$2" "$1"
  echo "$3  $work/$2" | sha256sum -c - >/dev/null
}
fetch "https://github.com/containers/bubblewrap/releases/download/v$BWRAP_VERSION/bubblewrap-$BWRAP_VERSION.tar.xz" bwrap.tar.xz "$BWRAP_SHA256"

mkdir -p "$out"
rm -f "$out/socat" "$out/socat-COPYING"
(
  cd "$work" && tar xf bwrap.tar.xz && cd "bubblewrap-$BWRAP_VERSION"
  meson setup build --prefer-static -Ddefault_library=static -Dc_link_args=-static \
    -Dman=disabled -Dselinux=disabled -Dtests=false \
    -Dbash_completion=disabled -Dzsh_completion=disabled >/dev/null
  ninja -C build bwrap >/dev/null
  install -m 0755 -s build/bwrap "$out/bwrap"
  install -m 0644 COPYING "$out/bubblewrap-COPYING"
)
cc -O2 -static -Wall -Wextra -Werror -o "$work/doedesk-forwarder" "$here/forwarder.c"
install -m 0755 -s "$work/doedesk-forwarder" "$out/doedesk-forwarder"
cat >"$out/SOURCES.txt" <<SOURCES
bubblewrap $BWRAP_VERSION, LGPL-2.0-or-later: https://github.com/containers/bubblewrap/releases/download/v$BWRAP_VERSION/bubblewrap-$BWRAP_VERSION.tar.xz
Built unmodified, linked statically, by native/linux-sandbox/build.sh in DoeDesk's source.
doedesk-forwarder is DoeDesk's own, built from native/linux-sandbox/forwarder.c.
SOURCES
"$out/bwrap" --version
"$out/doedesk-forwarder" --version

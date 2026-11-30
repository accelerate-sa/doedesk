#!/bin/sh
# Builds the sandbox programs DoeDesk carries on Linux, static, from pinned upstream sources:
# bubblewrap (LGPL-2.0-or-later) and socat (GPL-2.0). `build.sh <output folder>` on a Linux host
# with a C compiler, meson, ninja, pkg-config and libcap's static library (Ubuntu: libcap-dev).
set -eu
out=$(realpath -m "${1:?usage: build.sh <output folder>}")
BWRAP_VERSION=0.11.0
BWRAP_SHA256=988fd6b232dafa04b8b8198723efeaccdb3c6aa9c1c7936219d5791a8b7a8646
SOCAT_VERSION=1.8.0.3
SOCAT_SHA256=a9f9eb6cfb9aa6b1b4b8fe260edbac3f2c743f294db1e362b932eb3feca37ba4

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
fetch() {
  curl -fsSL --retry 3 -o "$work/$2" "$1"
  echo "$3  $work/$2" | sha256sum -c - >/dev/null
}
fetch "https://github.com/containers/bubblewrap/releases/download/v$BWRAP_VERSION/bubblewrap-$BWRAP_VERSION.tar.xz" bwrap.tar.xz "$BWRAP_SHA256"
fetch "http://www.dest-unreach.org/socat/download/socat-$SOCAT_VERSION.tar.gz" socat.tar.gz "$SOCAT_SHA256"

mkdir -p "$out"
(
  cd "$work" && tar xf bwrap.tar.xz && cd "bubblewrap-$BWRAP_VERSION"
  meson setup build --prefer-static -Ddefault_library=static -Dc_link_args=-static \
    -Dman=disabled -Dselinux=disabled -Dtests=false \
    -Dbash_completion=disabled -Dzsh_completion=disabled >/dev/null
  ninja -C build bwrap >/dev/null
  install -m 0755 -s build/bwrap "$out/bwrap"
  install -m 0644 COPYING "$out/bubblewrap-COPYING"
)
(
  cd "$work" && tar xf socat.tar.gz && cd "socat-$SOCAT_VERSION"
  LDFLAGS=-static ./configure --disable-openssl --disable-readline --disable-libwrap >/dev/null
  make socat >/dev/null 2>&1
  install -m 0755 -s socat "$out/socat"
  install -m 0644 COPYING "$out/socat-COPYING"
)
cat >"$out/SOURCES.txt" <<SOURCES
bubblewrap $BWRAP_VERSION, LGPL-2.0-or-later: https://github.com/containers/bubblewrap/releases/download/v$BWRAP_VERSION/bubblewrap-$BWRAP_VERSION.tar.xz
socat $SOCAT_VERSION, GPL-2.0: http://www.dest-unreach.org/socat/download/socat-$SOCAT_VERSION.tar.gz
Built unmodified, linked statically, by native/linux-sandbox/build.sh in DoeDesk's source.
SOURCES
"$out/bwrap" --version
"$out/socat" -V | sed -n 2p

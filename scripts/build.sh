#!/usr/bin/env bash
# Cross-compile TinyVisuals for Move (aarch64 Linux, glibc 2.35) with zig cc and Go, and package it.
#
#   scripts/build.sh     -> build/tinyvisuals/ + build/TinyVisuals.tar.gz
#
# Env overrides: ZIG, GO, TARGET, OPT
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ZIG="${ZIG:-zig}"
# dlopen()ed into a glibc process (Move ships glibc 2.35): target glibc, not musl.
TARGET="${TARGET:-aarch64-linux-gnu.2.35}"
OPT="${OPT:--O2}"
MODULE_ID=tinyvisuals
OUT="$ROOT/build/$MODULE_ID"

command -v "$ZIG" >/dev/null || { echo "zig not found (https://ziglang.org/download/)" >&2; exit 1; }
GO="${GO:-go}"
command -v "$GO" >/dev/null || { [ -x "/c/Program Files/Go/bin/go.exe" ] && GO="/c/Program Files/Go/bin/go.exe"; }
command -v "$GO" >/dev/null || { echo "go not found (https://go.dev/dl/)" >&2; exit 1; }
[ -f "$ROOT/LICENSE" ] || { echo "error: LICENSE is missing (the archive carries the GPL-3.0 text)" >&2; exit 1; }

rm -rf "$OUT"
mkdir -p "$OUT"

# The DSP and the service don't depend on each other: built side by side.
# No -ffast-math: it can pull in libmvec, which the device lacks.
# aubio (third_party/aubio: its tempo tracker, GPL-3.0-or-later) is built as it is, with its own settings, and
# linked in; our files keep the strict ones.
AUBIO="$ROOT/third_party/aubio/src"
AOBJ="$ROOT/build/aubio-$TARGET"
(
    rm -rf "$AOBJ" && mkdir -p "$AOBJ"
    for f in $(cd "$AUBIO" && find . -name '*.c'); do
        o="$AOBJ/$(echo "${f#./}" | tr / _).o"
        "$ZIG" cc -target "$TARGET" $OPT -fPIC -fvisibility=hidden -std=c99 -w -DHAVE_CONFIG_H -I"$AUBIO" -c "$AUBIO/$f" -o "$o" || exit 1
    done
    "$ZIG" cc -target "$TARGET" $OPT -shared -fPIC -fvisibility=hidden \
        -std=c11 -Wall -Wextra -Werror -pedantic \
        -I"$ROOT/src/host" -I"$ROOT/src/dsp" -I"$AUBIO" \
        "$ROOT"/src/dsp/{plugin,analysis,link,tempo}.c "$AOBJ"/*.o \
        -o "$OUT/$MODULE_ID.so" -lm -lpthread
) &
DSP=$!
# The service: one static file, the TV page inside it. module.json names it as the module's service.
(cd "$ROOT/sidecar" && CGO_ENABLED=0 GOOS=linux GOARCH=arm64 "$GO" build -trimpath -ldflags "-s -w" -o "$OUT/tinyvisuals-svc" .) &
SVC=$!
wait $DSP
wait $SVC
chmod 755 "$OUT/$MODULE_ID.so" "$OUT/tinyvisuals-svc"
[ "$(head -c 20 "$OUT/tinyvisuals-svc" | od -An -tx1 -j18 -N2 | tr -d ' ')" = b700 ] || { echo "error: tinyvisuals-svc is not an arm64 program" >&2; exit 1; }
grep -q '"exec": "tinyvisuals-svc"' "$ROOT/module.json" || { echo "error: module.json doesn't name the service" >&2; exit 1; }

# The overtake shim tries the generator entry point first: the DSP must export only the audio FX one, or it
# would be loaded as a generator and never hear the mix (schwung_shim.c).
grep -aq move_audio_fx_init_v2 "$OUT/$MODULE_ID.so" || { echo "error: move_audio_fx_init_v2 not exported" >&2; exit 1; }
if grep -aq move_plugin_init_v2 "$OUT/$MODULE_ID.so"; then echo "error: move_plugin_init_v2 must not be in the DSP" >&2; exit 1; fi
NM=""; for c in llvm-nm nm; do command -v "$c" >/dev/null && { NM="$c"; break; }; done
if [ -n "$NM" ]; then
    "$NM" -D "$OUT/$MODULE_ID.so" | grep -q " T move_audio_fx_init_v2$" || { echo "error: move_audio_fx_init_v2 is not a defined export" >&2; exit 1; }
    if "$NM" -D "$OUT/$MODULE_ID.so" | grep -q libmvec; then echo "error: links libmvec" >&2; exit 1; fi
fi

cp "$ROOT/module.json" "$OUT/module.json"
cp "$ROOT/src/help.json" "$OUT/help.json"
cp "$ROOT/src/ui/ui.js" "$OUT/ui.js"
cp "$ROOT/src/ui/web_ui.html" "$OUT/web_ui.html"
cp "$ROOT/LICENSE" "$OUT/LICENSE"
cp "$ROOT/sidecar/LICENSE-GO.txt" "$OUT/CREDITS.txt"
printf '\n\naubio 0.4.9 (the tempo tracker, built into tinyvisuals.so): Copyright (C) 2003-2018 Paul Brossier and\nothers (third_party/aubio/AUTHORS), GPL-3.0-or-later. https://aubio.org\n' >> "$OUT/CREDITS.txt"
{   printf '\n\nButterchurn 2.6.7 and butterchurn-presets 2.4.7 (the MilkDrop scene; MilkDrop is by Ryan Geiss, each preset by\nthe authors in its name in milk.js). https://github.com/jberg/butterchurn\nMost of the presets are from Cream of the Crop, chosen by ISOSCELES and kept by the projectM project, which takes\nthem to be in the public domain and removes any its author asks it to; so do we.\nhttps://github.com/projectM-visualizer/presets-cream-of-the-crop\n\n'
    cat "$ROOT/sidecar/LICENSE-BUTTERCHURN.txt"; printf '\n\n'; cat "$ROOT/sidecar/LICENSE-GLTRANSITIONS.txt"; } >> "$OUT/CREDITS.txt"

# Archive: the folder inside is the module id (the host needs folder == id).
# The programs go in last with their execute bit, which a build on Windows can't see.
PROGRAMS=("$MODULE_ID"/{tinyvisuals.so,tinyvisuals-svc})
TAR="$ROOT/build/TinyVisuals.tar"
rm -f "$TAR"
tar -C "$ROOT/build" -cf "$TAR" "${PROGRAMS[@]/#/--exclude=}" "$MODULE_ID"
tar -C "$ROOT/build" -rf "$TAR" --mode=755 "${PROGRAMS[@]}"
gzip -nf "$TAR"
echo "built $OUT ($TARGET)"
echo "package build/TinyVisuals.tar.gz"

#!/usr/bin/env bash
# The host-native tests (no Schwung, no device): the C analyser and link, the Go service, the Move UI and
# the TV page. They don't depend on each other and run side by side.
#
#   scripts/test.sh
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$ROOT/build/tests"
mkdir -p "$OUT"

# Only plugin.c may include the Schwung headers.
SCHWUNG_INC='#[[:space:]]*include[[:space:]]*[<"](audio_fx_api|plugin_api|host_api)'
if grep -rEn "$SCHWUNG_INC" "$ROOT/src/dsp" "$ROOT/tests" | grep -v -E '/src/dsp/plugin.c:'; then
    echo "error: a Schwung header is included outside plugin.c" >&2; exit 1
fi

if [ -n "${CC:-}" ]; then CCMD=($CC)
elif command -v zig >/dev/null; then CCMD=(zig cc)
elif command -v cc >/dev/null; then CCMD=(cc)
else echo "no C compiler found (install zig)" >&2; exit 1; fi
LIBS=(-lm -lpthread)
case "$(uname -s)" in MINGW*|MSYS*) LIBS+=(-lws2_32) ;; esac   # link.c's socket

GO="${GO:-go}"
command -v "$GO" >/dev/null || { [ -x "/c/Program Files/Go/bin/go.exe" ] && GO="/c/Program Files/Go/bin/go.exe"; }

AUBIO="$ROOT/third_party/aubio/src"
( mkdir -p "$OUT/aubio" && for f in $(cd "$AUBIO" && find . -name '*.c'); do
      "${CCMD[@]}" -std=c99 -O2 -w -DHAVE_CONFIG_H -I"$AUBIO" -c "$AUBIO/$f" -o "$OUT/aubio/$(echo "${f#./}" | tr / _).o" || exit 1
  done \
  && "${CCMD[@]}" -std=c11 -O1 -g -Wall -Wextra -Werror -pedantic -I"$ROOT/src/dsp" -I"$AUBIO" \
      "$ROOT"/src/dsp/{analysis,link,tempo}.c "$ROOT/tests/test_main.c" "$OUT"/aubio/*.o -o "$OUT/test_runner" "${LIBS[@]}" \
  && "$OUT/test_runner" \
  && "${CCMD[@]}" -std=c11 -O1 -g -Wall -Wextra -I"$ROOT/src/dsp" -I"$ROOT/src/host" -I"$ROOT/src" -I"$AUBIO" \
      "$ROOT"/src/dsp/{analysis,link,tempo}.c "$ROOT/tests/test_plugin.c" "$OUT"/aubio/*.o -o "$OUT/test_plugin" "${LIBS[@]}" \
  && "$OUT/test_plugin" ) > "$OUT/c.log" 2>&1 & C=$!
if command -v "$GO" >/dev/null; then
    (cd "$ROOT/sidecar" && "$GO" vet . && "$GO" test -count=1 .) > "$OUT/go.log" 2>&1 & G=$!
else echo "SKIPPED (go not found)" > "$OUT/go.log"; G=""; fi
if command -v node >/dev/null; then
    node "$ROOT/tests/ui_test.mjs" > "$OUT/ui.log" 2>&1 & U=$!
    node "$ROOT/tests/page_test.mjs" scenes > "$OUT/scenes.log" 2>&1 & S=$!
    { node "$ROOT/tests/mirror_test.mjs" && node "$ROOT/tests/fx_test.mjs" && node "$ROOT/tests/mp4_test.mjs" && node "$ROOT/tests/page_test.mjs" page; } > "$OUT/page.log" 2>&1 & P=$!
    node "$ROOT/tests/remote_test.mjs" > "$OUT/remote.log" 2>&1 & R=$!
    node "$ROOT/tests/milkfast_test.mjs" > "$OUT/milk.log" 2>&1 & M=$!
else echo "SKIPPED (node not found)" | tee "$OUT/ui.log" "$OUT/scenes.log" "$OUT/page.log" "$OUT/milk.log" > "$OUT/remote.log"; U=""; S=""; P=""; R=""; M=""; fi

FAILED=0
wait $C || FAILED=1; echo "== C (analysis, link, tempo)"; cat "$OUT/c.log"
[ -z "$G" ] || wait $G || FAILED=1; echo "== Go (service)"; cat "$OUT/go.log"
[ -z "$U" ] || wait $U || FAILED=1; echo "== JS (Move UI)"; cat "$OUT/ui.log"
[ -z "$S" ] || wait $S || FAILED=1; echo "== JS (TV page: the scenes)"; cat "$OUT/scenes.log"
[ -z "$P" ] || wait $P || FAILED=1; echo "== JS (TV page: the rest)"; cat "$OUT/page.log"
[ -z "$R" ] || wait $R || FAILED=1; echo "== JS (phone page)"; cat "$OUT/remote.log"
[ -z "$M" ] || wait $M || FAILED=1; echo "== JS (MilkDrop engine, quicker)"; cat "$OUT/milk.log"
[ "$FAILED" = 0 ] || { echo "FAILED" >&2; exit 1; }
echo "all passed"

#!/bin/bash
# Build the 16 MB LittleFS sprites image for the 1.75C "sprites" partition
# (boards/175c/partitions.csv, offset 0x410000, size 0x1000000).
#
#   bash tools/make_spritefs.sh [OUT]    # default OUT: web/firmware/sprites.bin
#
# Source files are the committed village packs restored by tools/unpack_bundle.py
# into tools/sdcard/mons (67 files, ~8.8 MB). The image is used for command-line
# flashing (esptool write-flash 0x410000 sprites.bin) and as a CI artifact; the
# web installer's normal path uploads the same packs over USB into the running
# firmware with PUT, which is faster than writing a 16 MB image at 115200 baud.
set -e
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="${1:-$ROOT/web/firmware/sprites.bin}"
SRC="$ROOT/tools/sdcard/mons"
STAGE_ROOT="$ROOT/build/spritefs"
STAGE="$STAGE_ROOT/mons"
PART_CSV="$ROOT/boards/175c/partitions.csv"

if ! ls "$SRC"/*.bin >/dev/null 2>&1; then
  echo "Restoring sprites from web/sprites-*.pak..."
  python3 "$ROOT/tools/unpack_bundle.py" >/dev/null
fi

SIZE="$(python3 - "$PART_CSV" <<'PYEOF'
import sys
for line in open(sys.argv[1]):
    line = line.split('#', 1)[0].strip()
    if not line:
        continue
    f = [x.strip() for x in line.split(',')]
    if f[0] == 'sprites':
        print(int(f[4], 0))
        break
else:
    raise SystemExit('no sprites partition in ' + sys.argv[1])
PYEOF
)"

rm -rf "$STAGE_ROOT"
mkdir -p "$STAGE"
cp "$SRC"/*.bin "$STAGE"/
python3 - "$STAGE" "$SIZE" <<'PYEOF'
import os, sys
stage, size = sys.argv[1], int(sys.argv[2])
files = [f for f in os.listdir(stage) if f.endswith('.bin')]
raw = sum(os.path.getsize(os.path.join(stage, f)) for f in files)
# LittleFS on NOR needs roughly one metadata block per file plus alignment.
estimate = raw + len(files) * 8192
print(f'{len(files)} files, {raw} bytes raw (estimated {estimate} of {size} partition bytes)')
if 'thumbs.bin' not in files:
    raise SystemExit('thumbs.bin missing from the sprite staging directory')
if estimate >= size:
    raise SystemExit('sprites do not fit the LittleFS partition')
PYEOF

MKLITTLEFS="${MKLITTLEFS:-}"
if [ -z "$MKLITTLEFS" ]; then
  for c in \
    "${HOME}/.arduino15/packages/esp32/tools/mklittlefs/"*/mklittlefs \
    "${HOME}/Library/Arduino15/packages/esp32/tools/mklittlefs/"*/mklittlefs \
    "$(command -v mklittlefs || true)"; do
    if [ -n "$c" ] && [ -x "$c" ]; then MKLITTLEFS="$c"; break; fi
  done
fi
if [ -z "$MKLITTLEFS" ] || [ ! -x "$MKLITTLEFS" ]; then
  echo "mklittlefs not found. Install the Arduino ESP32 core or set MKLITTLEFS=/path/to/mklittlefs" >&2
  exit 1
fi

mkdir -p "$(dirname "$OUT")"
"$MKLITTLEFS" -c "$STAGE_ROOT" -b 4096 -p 256 -s "$SIZE" "$OUT"
ACTUAL="$(python3 -c "import os,sys; print(os.path.getsize(sys.argv[1]))" "$OUT")"
[ "$ACTUAL" = "$SIZE" ] || { echo "sprites image is $ACTUAL bytes, expected $SIZE" >&2; exit 1; }
echo "Wrote $OUT ($ACTUAL bytes) -> flash at 0x410000"

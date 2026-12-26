#!/bin/bash
# Compile TamaNaruto for the Waveshare ESP32-S3-Touch-AMOLED-1.75C.
#
#   bash tools/build_175c.sh [OUT_DIR]     # default OUT_DIR: build/175c
#
# The 1.75C needs two things the original 1.75 build does not:
#   - compiler flag -DTAMANARUTO_BOARD_175C=1 (pins, LittleFS sprites, soft RTC)
#   - the 32 MB partition table in boards/175c/partitions.csv (custom scheme)
#
# Needs the same Arduino ESP32 core (3.3.11) and libraries as the normal build.
set -e
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="${1:-$ROOT/build/175c}"
FQBN="esp32:esp32:esp32s3:CDCOnBoot=cdc,FlashSize=32M,PSRAM=opi,PartitionScheme=custom"

if [ -f "$ROOT/partitions.csv" ]; then
  echo "A partitions.csv in the sketch root would override every build; remove it." >&2
  exit 1
fi

SK="$(TAMA_BOARD=175c bash "$ROOT/tools/sketch_dir.sh")"
echo "Compiling TamaNaruto 1.75C (32M, custom partitions)..."
arduino-cli compile --fqbn "$FQBN" \
  --build-property "compiler.cpp.extra_flags=-DTAMANARUTO_BOARD_175C=1" \
  --export-binaries "$SK"

B="$SK/build/esp32.esp32.esp32s3"
mkdir -p "$OUT"
cp "$B/TamaNaruto.ino.bootloader.bin" "$OUT/bootloader.bin"
cp "$B/TamaNaruto.ino.partitions.bin" "$OUT/partitions.bin"
cp "$B/boot_app0.bin"                 "$OUT/boot_app0.bin"
cp "$B/TamaNaruto.ino.bin"            "$OUT/app.bin"
cp "$ROOT/boards/175c/partitions.csv" "$OUT/partitions.csv"

python3 "$ROOT/tools/check_175c_build.py" "$OUT/partitions.bin" "$OUT/app.bin"
echo "OK -> $OUT (app.bin, bootloader.bin, partitions.bin, boot_app0.bin)"

#!/usr/bin/env python3
"""Verify a 1.75C build used the 1.75C partition table and fits its app slot.

    python3 tools/check_175c_build.py <partitions.bin> <app.bin>

The pure Python partition-table parser (and the partition entries) mirror
tools/check_installer.py. Exits non-zero with a clear reason on any mismatch.
"""
import os
import struct
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CSV = os.path.join(ROOT, "boards", "175c", "partitions.csv")
TYPE_BY_NAME = {"app": 0x00, "data": 0x01}
SUBTYPE_BY_NAME = {
    ("app", "factory"): 0x00,
    ("data", "ota"): 0x00,
    ("data", "nvs"): 0x02,
    ("data", "coredump"): 0x03,
    ("data", "spiffs"): 0x82,
}


def read_csv(path):
    out = []
    with open(path) as fh:
        for line in fh:
            line = line.split("#", 1)[0].strip()
            if not line:
                continue
            fields = [f.strip() for f in line.split(",")]
            name, typ, sub, off, size = fields[0], fields[1], fields[2], fields[3], fields[4]
            out.append((name, TYPE_BY_NAME[typ], SUBTYPE_BY_NAME[(typ, sub)], int(off, 0), int(size, 0)))
    return out


def read_bin(path):
    blob = open(path, "rb").read()
    out = []
    for i in range(0, len(blob), 32):
        e = blob[i:i + 32]
        if len(e) < 32 or e[:2] != b"\xAA\x50":
            break
        typ, sub = e[2], e[3]
        off, size = struct.unpack("<II", e[4:12])
        name = e[12:28].rstrip(b"\x00").decode("ascii", "replace")
        out.append((name, typ, sub, off, size))
    return out


def main():
    if len(sys.argv) != 3:
        raise SystemExit(__doc__)
    parts_path, app_path = sys.argv[1], sys.argv[2]
    expected = read_csv(CSV)
    actual = read_bin(parts_path)
    if expected != actual:
        print("FAIL: partitions.bin does not match boards/175c/partitions.csv")
        print("  expected:", expected)
        print("  actual:  ", actual)
        return 1
    by_name = {p[0]: p for p in actual}
    for required in ("nvs", "app0", "sprites"):
        if required not in by_name:
            print(f"FAIL: partition {required!r} missing from the table")
            return 1
    nvs, app0, sprites = by_name["nvs"], by_name["app0"], by_name["sprites"]
    if nvs[3] != 0x9000 or nvs[4] != 0x5000:
        print(f"FAIL: nvs is at 0x{nvs[3]:X}+0x{nvs[4]:X}, expected 0x9000+0x5000")
        return 1
    if sprites[3] != 0x410000 or sprites[4] != 0x1000000:
        print(f"FAIL: sprites is at 0x{sprites[3]:X}+0x{sprites[4]:X}, expected 0x410000+0x1000000")
        return 1
    app_size = os.path.getsize(app_path)
    if app_size > app0[4]:
        print(f"FAIL: app.bin is {app_size} bytes, larger than app0 ({app0[4]} bytes)")
        return 1
    # No partition may overlap nvs or sprites.
    for name, _t, _s, off, size in actual:
        for keep_name in ("nvs", "sprites"):
            keep = by_name[keep_name]
            if name != keep_name and off < keep[3] + keep[4] and keep[3] < off + size:
                print(f"FAIL: partition {name!r} overlaps {keep_name!r}")
                return 1
    print(f"PASS: 1.75C partition table matches boards/175c/partitions.csv; "
          f"app.bin {app_size} / {app0[4]} bytes")
    return 0


if __name__ == "__main__":
    sys.exit(main())

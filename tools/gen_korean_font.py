#!/usr/bin/env python3
"""Generates korean_font_data.h from the Korean text in the firmware.

    python3 tools/gen_korean_font.py

Collects every non-ASCII codepoint that appears in the firmware's Korean
strings (i18n.cpp, move_names.h, items.h, TamaNaruto.ino), renders each one
with Noto Sans KR (Medium) at the four glyph sizes the KoreanCanvas uses
(12 / 16 / 24 / 32 px) and packs the 1-bit bitmaps MSB-first row-major into
korean_font_data.h.

Font source: Noto Sans KR from Google Fonts (SIL Open Font License 1.1,
see tools/korean_font/OFL-NotoSansKR.txt). The TTF is a build-time input
only; it is downloaded into tools/downloads/ (git-ignored) if missing.
"""
import io
import os
import re
import sys
import urllib.request

from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CACHE = os.path.join(ROOT, "tools", "downloads", "korean_font")
FONT_URL = "https://github.com/google/fonts/raw/main/ofl/notosanskr/NotoSansKR%5Bwght%5D.ttf"
WEIGHT = 500  # Medium: holds up at 12 px without filling in counters
SIZES = (12, 16, 24, 32)
THRESHOLD = 96
SOURCES = ("i18n.cpp", "move_names.h", "items.h", "TamaNaruto.ino")


def string_literals(text):
    """Yields the contents of C/C++ string literals, skipping comments and
    character literals (naive regexes trip over '"' in a char constant)."""
    out = []
    i, n = 0, len(text)
    while i < n:
        c = text[i]
        if c == '/' and i + 1 < n and text[i + 1] == '/':
            j = text.find('\n', i)
            i = n if j < 0 else j + 1
        elif c == '/' and i + 1 < n and text[i + 1] == '*':
            j = text.find('*/', i + 2)
            i = n if j < 0 else j + 2
        elif c == "'":
            i += 2
            while i < n and text[i] != "'":
                i += 2 if text[i] == '\\' else 1
            i += 1
        elif c == '"':
            i += 1
            buf = []
            while i < n and text[i] != '"':
                if text[i] == '\\' and i + 1 < n:
                    buf.append(text[i + 1]); i += 2
                else:
                    buf.append(text[i]); i += 1
            i += 1
            out.append("".join(buf))
        else:
            i += 1
    return out


def collect_codepoints():
    """Hangul syllables appearing inside C string literals only (comments are
    not scanned). Anything outside the Hangul block is an error: the Korean
    font only covers syllables, so punctuation must stay ASCII."""
    cps = set()
    stray = set()
    for name in SOURCES:
        path = os.path.join(ROOT, name)
        if not os.path.exists(path):
            continue
        text = open(path, encoding="utf-8").read()
        for lit in string_literals(text):
            for ch in lit:
                if ord(ch) >= 0x80:
                    if 0xAC00 <= ord(ch) <= 0xD7A3:
                        cps.add(ord(ch))
                    else:
                        stray.add(ch)
    if stray:
        sys.exit("non-Hangul non-ASCII character in a string literal: %r" % sorted(stray))
    return sorted(cps)


def static_font():
    os.makedirs(CACHE, exist_ok=True)
    var_path = os.path.join(CACHE, "NotoSansKR-VF.ttf")
    static_path = os.path.join(CACHE, "NotoSansKR-Medium.ttf")
    if not os.path.exists(var_path):
        print("downloading", FONT_URL)
        with urllib.request.urlopen(FONT_URL, timeout=120) as r:
            open(var_path, "wb").write(r.read())
    if not os.path.exists(static_path):
        from fontTools.ttLib import TTFont
        from fontTools.varLib.instancer import instantiateVariableFont
        font = TTFont(var_path)
        inst = instantiateVariableFont(font, {"wght": WEIGHT})
        inst.save(static_path)
    return static_path


def render_glyph(font, ch, px):
    """Returns px*px boolean grid for one codepoint."""
    img = Image.new("L", (px, px), 0)
    draw = ImageDraw.Draw(img)
    l0, t0, r0, b0 = font.getbbox(ch)
    dx = -l0 + (px - (r0 - l0)) // 2
    dy = -t0 + (px - (b0 - t0)) // 2
    draw.text((dx, dy), ch, font=font, fill=255)
    return [[img.getpixel((x, y)) >= THRESHOLD for x in range(px)] for y in range(px)]


def pack(grid, px):
    bits = []
    for y in range(px):
        for x in range(px):
            bits.append(1 if grid[y][x] else 0)
    out = bytearray((len(bits) + 7) // 8)
    for i, b in enumerate(bits):
        if b:
            out[i // 8] |= 0x80 >> (i % 8)
    return bytes(out)


def main():
    cps = collect_codepoints()
    if not cps:
        sys.exit("no non-ASCII codepoints found; nothing to render")
    ttf = static_font()
    fonts = {px: ImageFont.truetype(ttf, px) for px in SIZES}

    tables = {}
    missing = []
    for cp in cps:
        ch = chr(cp)
        grids = {}
        ok = True
        for px in SIZES:
            # Skip codepoints the font has no glyph for (tofu): bbox of
            # .notdef still exists, so render and check for any ink at 32px.
            g = render_glyph(fonts[px], ch, px)
            if px == 32 and not any(any(row) for row in g):
                ok = False
            grids[px] = g
        if not ok:
            missing.append(ch)
            continue
        tables[cp] = {px: pack(grids[px], px) for px in SIZES}
    if missing:
        sys.exit("font has no glyph for: %r" % missing)

    o = io.StringIO()
    o.write("#pragma once\n#include <Arduino.h>\n\n")
    o.write("// GENERATED by tools/gen_korean_font.py - do not edit.\n")
    o.write("// Source font: Noto Sans KR Medium (SIL Open Font License 1.1,\n")
    o.write("// tools/korean_font/OFL-NotoSansKR.txt).\n")
    o.write("// %d codepoints rendered at %s px, 1 bit/pixel, MSB-first row-major.\n" % (len(cps), "/".join(map(str, SIZES))))
    o.write("static constexpr uint16_t KO_GLYPH_COUNT = %d;\n" % len(cps))
    o.write("static const uint32_t KO_CODEPOINTS[KO_GLYPH_COUNT] PROGMEM = {\n")
    for i in range(0, len(cps), 12):
        chunk = cps[i:i + 12]
        o.write("  " + " ".join("0x%04X," % c for c in chunk) + "\n")
    o.write("};\n\n")
    for px in SIZES:
        data = b"".join(tables[cp][px] for cp in cps)
        bpg = px * px // 8
        o.write("static constexpr uint8_t KO_FONT_%d_SIZE = %d;\n" % (px, px))
        o.write("static constexpr uint16_t KO_FONT_%d_BYTES = %d;\n" % (px, bpg))
        o.write("static const uint8_t KO_FONT_%d_BITMAPS[%d] PROGMEM = {\n" % (px, len(data)))
        for i in range(0, len(data), 16):
            o.write("  " + ", ".join("0x%02X" % b for b in data[i:i + 16]) + ",\n")
        o.write("};\n\n")
    out = os.path.join(ROOT, "korean_font_data.h")
    open(out, "w").write(o.getvalue())
    print("wrote %s: %d glyphs, %d bytes of bitmaps" % (
        os.path.basename(out), len(cps), sum(len(tables[c][px]) for c in cps for px in SIZES)))


if __name__ == "__main__":
    main()

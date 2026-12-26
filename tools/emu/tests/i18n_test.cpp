// Checks the positional STRINGS table: a language row with too few entries is
// zero-padded by the compiler with no diagnostic, which silently shifts every
// string after the gap. Also enforces the ASCII-only rule (the bitmap font has
// no glyphs for accents).
#include "Arduino.h"
#include "Preferences.h"
// linked against the same core as every other suite, so it needs the same
// hardware stubs even though it only exercises the string table
#ifndef TAMA_NATIVE_TEST
uint32_t g_seed = 1;
FakeSerial Serial; FakeESP ESP; FakeWire Wire;
volatile int g_touchX = 0, g_touchY = 0;
volatile bool g_touchDown = false;
bool wasPressed = false;
uint32_t millis() { return 0; }
void FakeESP::restart() { exit(0); }
int FakeSerial::available() { return 0; }
String FakeSerial::readStringUntil(char) { return String(""); }
void sfxPlay(uint8_t) {}
#endif
#include "i18n.h"
#include "moves.h"
#include "korean_font_data.h"
#include <cstdio>
#include <cstring>

// STRINGS is file-static, so go through the same accessor the firmware uses.
static const char *LANG[] = { "ES", "EN", "FR", "DE", "IT", "PT", "KO" };

// Hangul syllables are UTF-8 in the Korean row; every one of them must
// exist in the generated bitmap font, otherwise it renders as '?'.
static bool inKoreanFont(uint32_t cp) {
  int lo = 0, hi = (int)KO_GLYPH_COUNT - 1;
  while (lo <= hi) {
    int mid = (lo + hi) / 2;
    uint32_t v = KO_CODEPOINTS[mid];
    if (v == cp) return true;
    if (v < cp) lo = mid + 1; else hi = mid - 1;
  }
  return false;
}

// Returns 0 when the string is renderable: ASCII for the classic 5x7
// font, or Hangul covered by korean_font_data.h for KO.
static int badGlyph(const char *s, bool korean) {
  const unsigned char *p = (const unsigned char *)s;
  while (*p) {
    if (*p < 0x80) { p++; continue; }
    if (!korean) return 1;
    uint32_t cp; int n;
    if ((*p & 0xE0) == 0xC0) { cp = *p & 0x1F; n = 2; }
    else if ((*p & 0xF0) == 0xE0) { cp = *p & 0x0F; n = 3; }
    else if ((*p & 0xF8) == 0xF0) { cp = *p & 0x07; n = 4; }
    else return 1;
    for (int i = 1; i < n; i++) { if ((p[i] & 0xC0) != 0x80) return 1; cp = (cp << 6) | (p[i] & 0x3F); }
    if (!inKoreanFont(cp)) return 1;
    p += n;
  }
  return 0;
}

int main() {
  int bad = 0;
  for (int l = 0; l < LANG_COUNT; l++)
    for (int s = 0; s < STR_COUNT; s++) {
      setLang((Lang)l);
      const char *v = T((StrId)s);
      if (!v) { printf("NULL  %s index %d\n", LANG[l], s); bad++; continue; }
      if (badGlyph(v, l == LANG_KO)) {
        printf("BAD GLYPH  %s index %d: \"%s\"\n", LANG[l], s, v); bad++;
      }
    }
  for (int l = 0; l < LANG_COUNT; l++) {
    int translated = 0;
    setLang((Lang)l);
    for (int move = 0; move < MOVE_COUNT; move++) {
      const char *value = moveName((uint8_t)move);
      if (!value) { printf("NULL MOVE  %s index %d\n", LANG[l], move); bad++; continue; }
      if (badGlyph(value, l == LANG_KO)) {
        printf("BAD GLYPH MOVE  %s index %d: \"%s\"\n", LANG[l], move, value); bad++;
      }
      if (move && strcmp(value, MOVE_TBL[move].name)) translated++;
      if (strlen(value) > 23) { printf("LONG MOVE  %s index %d: \"%s\"\n", LANG[l], move, value); bad++; }
    }
    // EN may differ from the internal <=12-char key: a signature attack shows
    // its full name ("PEPPER BREATH" for PEPPER BRTH). Other languages must
    // still localize the generic attacks rather than fall back wholesale.
    if (l != LANG_EN && !translated) { printf("%s move table silently fell back to English\n", LANG[l]); bad++; }
  }
  static const char *EMBER[LANG_COUNT] = {
    "PATADA", "KICK", "COUP DE PIED", "TRITT", "CALCIO", "CHUTE", "발차기"
  };
  for (int l = 0; l < LANG_COUNT; l++) {
    setLang((Lang)l);
    if (strcmp(moveName(MV_TRITT), EMBER[l])) {
      printf("MOVE ORDER  %s expected %s, got %s\n", LANG[l], EMBER[l], moveName(MV_TRITT));
      bad++;
    }
  }
  printf("%s: %d languages x %d strings + %d x %d move names\n",
         bad ? "FAIL" : "PASS", LANG_COUNT, STR_COUNT, LANG_COUNT, MOVE_COUNT);
  return bad ? 1 : 0;
}

# TamaNaruto

![Firmware](https://img.shields.io/badge/firmware-v1.2.0-E8503A) ![Board](https://img.shields.io/badge/board-1.75C%20(32MB)-2a64c8) ![Code](https://img.shields.io/badge/code-MIT-blue)

Ein **Ninja-Tamagotchi** für das **Waveshare ESP32-S3-Touch-AMOLED-1.75**: rundes 466×466-AMOLED, Touch, Akku, Lautsprecher.
Du ziehst einen Ninja aus Konoha, Suna, Kiri oder Oto groß, gehst auf **Missionen**, wirbst besiegte Ninja an und stellst dich der **Chunin-Prüfung**.

> **Herkunft:** TamaNaruto basiert auf der TamaPoke-Engine (Original von **Quique Tortosa** – [socquique/TamaPoke](https://github.com/socquique/TamaPoke), Forks von [DylanPDao](https://github.com/DylanPDao/TamaPoke) und [eperdeme](https://github.com/eperdeme/TamaPoke)) und deren Digimon-Ableger [TamaDigi](https://github.com/joop0810/TamaDigi). Display, Touch, Sound, Speicherstände, Kampfsystem, Emulator und Web-Installer stammen von dort.
>
> **Nicht-kommerzielles Fan-Projekt.** Der Code steht unter MIT. Naruto, alle Namen und die Pixelgrafiken (aus *Naruto: Ninja Council 1 & 2*, GBA) sind © Masashi Kishimoto / Shueisha / Bandai. Siehe [CREDITS.md](CREDITS.md).

---

## 🥷 1.75C 포팅판 (`fly6420-alt/tamaruto-175c`)

> **대상 기기:** Waveshare **ESP32-S3-Touch-AMOLED-1.75C** (32MB 플래시, microSD 슬롯 없음, PCF85063 RTC 없음). 원본 `joop0810/tamaruto` v1.2.0을 `ccs21/TamaPoke_Piggy_Kor`의 1.75C 이식 방식(내부 LittleFS 스프라이트 저장 + 소프트웨어 RTC + 32MB 파티션)을 참고해 이식했습니다.

### 뭐가 달라졌나

| 항목 | 원본 1.75 | 이 1.75C 빌드 |
|---|---|---|
| LCD 리셋 | GPIO39 | **GPIO1** |
| 터치 리셋 | GPIO40 | **GPIO2** |
| I2S MCLK | GPIO42 | **GPIO16** |
| RTC | PCF85063 (I2C) | **소프트웨어 RTC** (RTC_NOINIT 앵커 + `esp_rtc_get_time_us()`, 리셋·라이트슬립 생존 / 완전 방전 시 시각 소실 → 부팅 후 2026-01-01로 시드, 설정 화면에서 시각 설정) |
| 스프라이트 저장 | microSD | **내부 LittleFS** `sprites` 파티션 (0x410000, 16MB) |
| 플래시 | 16MB | **32MB** (`boards/175c/partitions.csv`: nvs 0x9000 20KB / app0 0x10000 4MB / sprites 0x410000 16MB / coredump 0x1410000) |
| OLED 전원 | AXP2101 BLDO1 3.3V | VCC3V3 직결 — BLDO1 미변경 |
| PWR 버튼 | AXP2101 PEK IRQ | **GPIO3** 감지(HIGH=눌림) + AXP2101 4초 하드웨어 전원차단 유지 |
| UI 언어 | 6개 언어(기본 영어) | **한국어 기본(KO)** + 원본 6개 언어 전환 가능 — Noto Sans KR 1비트 서브셋(301자, 12/16/24/32px) 내장 |

참고: `ccs21/TamaPoke_Piggy_Kor`의 `pin_config.h`는 1.75C의 LCD/터치 리셋을 둘 다 GPIO2로 적고 있으나, Waveshare 공식 1.75C `pin_config.h`·회로도·Zephyr 보드 문서·arduino-esp32 보드 정의·상위 TamaPoke 1.75C 포팅 문서가 모두 LCD_RESET=GPIO1, TP_RESET=GPIO2로 일치하므로 공식 핀을 따랐습니다.

### 굽는 방법

**A. 웹 설치 페이지 (Chrome/Edge, PC 또는 안드로이드 폰):** <https://fly6420-alt.github.io/tamaruto-175c/web/>

1. 보드를 USB-C 데이터 케이블로 연결합니다.
2. **펌웨어 설치** → 포트 선택. 이미 게임을 키운 보드라면 **세이브 백업** 먼저; 업데이트 시 **Erase device**는 체크하지 마세요(세이브는 NVS에 남습니다).
3. 펌웨어 설치가 끝나면 페이지의 **보드 연결**로 다시 연결한 뒤 **마을 팩 동기화**에서 원하는 마을(Konoha/Suna/Kiri/Oto)을 선택해 **선택 항목 설치**. 스프라이트가 USB로 내부 LittleFS(`sprites` 파티션)에 업로드됩니다. microSD는 필요 없습니다.

**B. 파일 직접 굽기 (`esptool`):** Actions 아티팩트 또는 `web/firmware/`에서 파일을 받아 빈 보드에:

```bash
esptool --chip esp32s3 write-flash --flash-mode dio --flash-freq 80m --flash-size 32MB \
  0x0 bootloader.bin 0x8000 partitions.bin 0xe000 boot_app0.bin 0x10000 app.bin 0x410000 sprites.bin
```

한 번에 굽는 빈 보드용 병합 이미지는 `tamanaruto-175c-full.bin`(스프라이트 포함)입니다. **기존 세이브를 지키려면** `0x9000`(NVS)은 쓰지 말고 `0x10000 app.bin`만 쓰거나, 웹 설치 페이지에서 Erase를 풀어 두세요.

**C. 직접 빌드:**

```bash
bash tools/build_175c.sh     # 32M + custom partitions + -DTAMANARUTO_BOARD_175C=1
bash tools/make_spritefs.sh  # web/firmware/sprites.bin (16MB LittleFS)
bash tools/build_web.sh      # 펌웨어 + 매니페스트 + 스프라이트 이미지 + 웹 검사
```

Arduino IDE: ESP32S3 Dev Module, Flash 32MB, PSRAM OPI PSRAM, USB CDC On Boot Enabled, Partition Scheme Custom(`boards/175c/partitions.csv`를 스케치 폴더에 `partitions.csv`로 복사), Extra flags `-DTAMANARUTO_BOARD_175C=1`, 그리고 `sprites.bin`을 0x410000에 별도 기록.

### 용량

- 마을 팩 4개 해제 시: 67개 파일, **8,835,723 바이트 (8.4 MiB)** → 16 MiB LittleFS 파티션에 들어가고 약 7.5 MiB 여유.
- 앱 파티션 4 MB 안에 빌드된 `app.bin`이 들어갑니다: 1,764,144 bytes = 1.68 MiB (`app0` 4,194,304 bytes 대비 약 42%, 한글 폰트 비트맵 75,250 bytes 포함; CI 검증).

### 검증 상태

- ✅ **CI 검증:** 1.75C 펌웨어 컴파일(ESP32 core 3.3.11, Flash 32M/custom partitions), 파티션 테이블 일치·앱 크기 검사, 1.75C 빌드 스크립트, 16MB LittleFS 이미지 생성, 에뮬레이터/네이티브 테스트 스위트(51개 스위트, 한국어 문자열 글리프 커버리지 검사 `i18n_test` 포함), 웹 설치 페이지 검사(check_installer / check_savefile / check_packs).
- ⚠️ **실물 1.75C에서 아직 확인 필요 (보드 도착 후):** ① 화면 방향·터치 좌표(`setMirrorXY(true,true)`), ② ES8311 사운드(I2S MCLK=GPIO16), ③ 소프트웨어 RTC 드리프트와 리셋/완전 방전 후 동작, ④ 배터리 잔량·충전 표시(AXP2101), ⑤ PWR 버튼: 짧게(화면 on/off) / 2.5초 이상 길게(저장 flush) / 4초 하드웨어 전원차단, ⑥ USB 시리얼 `PUT`/`SUM`/`PACKS`로 스프라이트 업로드, ⑦ **한국어 UI 실물 가독성·레이아웃**(12/16/24px 한글 글리프의 줄간격·버튼 폭; 에뮬레이터 픽셀 덤프로만 확인함).

### 한계

- **한국어 UI:** 게임 UI 문자열 233개, 메달 8종, 아이템 12종, 술법 일반 공격 13종, 웹 설치 페이지까지 한국어화했고 기본 언어가 한국어입니다(설정 → 언어에서 원본 6개 언어로 전환 가능). 자유롭게 조합하는 명사 — 닌자/마을 이름(나루토·코노하 등), 속성명(WIND·FIRE...), 아바타 이름, 기술 고유명(라센간 등) — 은 원문 표기를 유지합니다. 한글 폰트는 실제 한국어 문자열에 쓰인 301자만 담은 서브셋이라, 나중에 새 한국어 문구를 추가하면 `python3 tools/gen_korean_font.py`로 폰트를 다시 만들어야 합니다(없는 글자는 `?`로 표시).
- 1.75C에는 PCF85063이 없어 **완전 방전/배터리 분리 후에는 시각이 초기화**됩니다. 원본 코드에 Wi-Fi 시각 동기화 기능이 없어 NTP 동기화는 넣지 않았습니다.
- 원본 1.75 빌드 경로(`TAMANARUTO_BOARD_175C=0`, 기본값)는 유지했습니다. 다만 이 저장소의 웹 설치 페이지·배포물은 1.75C용입니다.

**English (short):** This fork ports TamaNaruto v1.2.0 to the Waveshare ESP32-S3-Touch-AMOLED-1.75C (32 MB flash, no microSD, no PCF85063): official 1.75C pins (LCD_RST GPIO1, TP_RST GPIO2, I2S_MCLK GPIO16), sprites in a 16 MB internal LittleFS `sprites` partition (67 files, 8.84 MB), software RTC retained in RTC no-init memory, PWR key on GPIO3, AXP2101 4 s power-off kept. **Korean UI** is the default language (`LANG_KO`): all 233 UI strings, medals, items, generic move names and the web installer are Korean, rendered with a generated 1-bit Noto Sans KR subset (301 glyphs at 12/16/24/32 px, 75 KB in flash) via `KoreanCanvas` (`korean_gfx.h`); the original six languages remain selectable. CI compiles the 1.75C firmware, checks the partition table and app size, builds the 16 MB LittleFS sprite image, and runs the emulator/native suites (including Korean glyph coverage) and web checks. Physical-board items (panel orientation/touch, audio, soft-RTC drift, battery reading, PWR key, USB sprite upload, Korean text legibility) are untested until a board is on hand.

---

## Bildschirme

Alle Bilder stammen direkt aus dem Emulator (`bash tools/make_screens.sh`) und zeigen genau das, was das Display zeichnet.

| Dein Ninja | Akademie-Rolle | Dorf wählen |
|---|---|---|
| <img src="docs/screens/main.png" width="220"> | <img src="docs/screens/egg.png" width="220"> | <img src="docs/screens/region.png" width="220"> |

| Kampf | Jutsu wählen | Mission | Missionen |
|---|---|---|---|
| <img src="docs/screens/btlmenu.png" width="200"> | <img src="docs/screens/btlmoves.png" width="200"> | <img src="docs/screens/wild.png" width="200"> | <img src="docs/screens/explore.png" width="200"> |

| Chunin-Prüfung | Suna-Prüfung | Sieg | Team wählen |
|---|---|---|---|
| <img src="docs/screens/gympick.png" width="200"> | <img src="docs/screens/gymsj.png" width="200"> | <img src="docs/screens/win.png" width="200"> | <img src="docs/screens/pick.png" width="200"> |

| Bingo-Buch | Konoha | Suna | Box |
|---|---|---|---|
| <img src="docs/screens/dexpick.png" width="200"> | <img src="docs/screens/gallery.png" width="200"> | <img src="docs/screens/gallery2.png" width="200"> | <img src="docs/screens/box.png" width="200"> |

| Sensei-Karte | Siegel | Jutsu | LAN-Kampf |
|---|---|---|---|
| <img src="docs/screens/player.png" width="200"> | <img src="docs/screens/player2.png" width="200"> | <img src="docs/screens/moves.png" width="200"> | <img src="docs/screens/lanready.png" width="200"> |

## Wie das Spiel funktioniert

- **Ränge statt Entwicklung:** Jeder Ninja behält seinen Rang aus der Serie, Naruto ist Genin, Kakashi Jonin, Hiruzen Kage. Niemand verwandelt sich in jemand anderen. Was wächst, ist das Level (eins pro Stunde) und damit die Werte und Jutsu.
- **Akademie-Rolle:** Statt eines Eis wartet eine Schriftrolle. Beim ersten Start wählst du dein Dorf und in Konoha, Suna und Oto einen von drei Genin, z. B. **Naruto, Sasuke oder Sakura**. Spätere Rollen sind Überraschungen: Genin häufig, Chunin selten, Jonin und Kage legendär.
- **Pflege:** Füttern (**Ramen, Dango, Onigiri**), Licht aus, Baden, Training. Nach drei Tagen kann sich dein Ninja verabschieden und kommt ins Team.
- **Missionen:** Die Gegner richten sich nach deinem Level, Genin zuerst, Chunin ab Level 25, Jonin ab 49, Kage ab 61. Schwäch sie und setz eine **Schriftrolle** ein, um sie anzuwerben (Schriftrolle, Silber-, Gold- und Kage-Rolle).
- **Chunin-Prüfung:** je Dorf acht Runden, vier Elite-Kämpfe und ein Finale, auf Leicht und Schwer. Wie in der echten Prüfung treten Ninja aus allen Dörfern an. Für jede Runde gibt es ein **Siegel**.
- **Kampf:** rundenbasiert mit vier Jutsu (Rasengan, Chidori, Kagemane, Hakke 64 …).
  - **Chakra-Naturen:** Katon > Futon > Raiton > Doton > Suiton > Katon (×2 / ×½), Mokuton schlägt Suiton und Doton, Yin und Yang schlagen einander.
  - **Kampfstil:** Taijutsu schlägt Genjutsu, Genjutsu schlägt Ninjutsu, Ninjutsu schlägt Taijutsu (×1,3 / ×0,8).
- **Bingo-Buch:** alle Ninja, die du schon aufgezogen oder getroffen hast.
- **Jedes Dorf hat seine eigene Kulisse:** Konoha mit Hokage-Felsen, Suna mit Kuppelhäusern, Kiri über dem Wasser im Nebel, Oto mit Versteck im dunklen Wald, dazu die Arena der Chunin-Prüfung. Dein Ninja steht in seinem Dorf, ein Kampf findet im Dorf des Gegners statt (in einer ruhigen Version mit weitem Boden, damit die Kämpfer sich abheben), mit eigener Nachtversion und leuchtenden Fenstern.
- **LAN-Kampf** zwischen zwei Geräten per ESP-NOW.

## Die Dörfer

| Dorf | Ninja |
|---|---|
| **Konoha** (16) | Naruto, Sasuke, Sakura, Ino, Shikamaru, Choji, Kiba, Shino, Neji, Rock Lee, Konohamaru, ein Konoha-Chunin, Kakashi, Hiruzen, Tobirama, Hashirama |
| **Suna** (4) | Gaara, Kankuro, Temari, ein Suna-Ninja |
| **Kiri** (3) | Haku, ein Kiri-Ninja, Zabuza |
| **Oto** (10) | Dosu, Zaku, fünf Oto-Ninja, der Oto-Koloss, Kabuto, Orochimaru |

Alles steht in einer Datei: [`tools/game_data.py`](tools/game_data.py) (Kader, Ränge, Naturen, Jutsu, Prüfungen).

## Hardware

- [Waveshare ESP32-S3-Touch-AMOLED-1.75](https://www.waveshare.com/wiki/ESP32-S3-Touch-AMOLED-1.75): die **Standard**- oder **-G**-Version, **nicht „-B“** (Original; dieser Fork baut für die **1.75C**, siehe oben)
- [Waveshare ESP32-S3-Touch-AMOLED-1.75C](https://www.waveshare.com/wiki/ESP32-S3-Touch-AMOLED-1.75C): 32 MB Flash, 8 MB PSRAM, kein microSD-Slot, kein PCF85063 (Software-RTC), 16 MB LittleFS-Sprites im internen Flash
- 466×466 AMOLED (CO5300, QSPI), Touch CST9217, AXP2101 (Akku/PWR), ES8311 (Sound)

## Installation

### Variante A: Web-Installer (empfohlen, nichts installieren)

1. **https://fly6420-alt.github.io/tamaruto-175c/web/** in **Chrome oder Edge** öffnen (Firefox und Safari können kein Web Serial).
2. Board per USB-C anstecken, **Install firmware** klicken und den Port wählen.
3. Weiter unten die **Dorf-Packs** (Sprites) in den internen Flash-Speicher senden (beim 1.75C ist keine microSD nötig): Konoha, Suna, Kiri, Oto, einzeln oder alle.
4. Fertig. Sprache am Gerät: Namen antippen → SETTINGS → Sprachzeile antippen (bis „DE“).

**Eigener Fork:** Repo forken, in `web/editions.json`, `web/index.html` und `web/installer.js` `joop0810` durch deinen GitHub-Namen ersetzen, unter **Settings → Pages → Source** „GitHub Actions“ wählen und auf `main` pushen. Der Workflow kompiliert die Firmware in der Cloud und veröffentlicht deinen eigenen Installer.

### Variante B: `start.bat` (Windows, lokal)

Doppelklick auf **`start.bat`**. Das Skript lädt die zuletzt von GitHub gebaute Firmware (oder nimmt `tamanaruto-firmware.zip` aus dem Download-Ordner, zu finden unter **GitHub → Actions → letzter Lauf → Artifacts**). Danach öffnet es den Installer unter `http://localhost:8765/web/` in Chrome oder Edge. Du brauchst weder Python noch Arduino.

### Variante C: Arduino lokal

- Board: **ESP32S3 Dev Module** · Flash **16MB** · PSRAM **OPI PSRAM** · Partition Scheme **16M Flash (3MB APP/9MB FATFS)** · USB CDC On Boot **Enabled**
- Bibliotheken: GFX Library for Arduino 1.6.7, SensorLib 0.4.1, XPowersLib 0.3.3, ESP32-Core 3.3.11

```bash
FQBN="esp32:esp32:esp32s3:CDCOnBoot=cdc,FlashSize=16M,PSRAM=opi,PartitionScheme=app3M_fat9M_16MB"
arduino-cli compile --fqbn "$FQBN" .
arduino-cli upload -p COM5 --fqbn "$FQBN" .
python3 tools/unpack_bundle.py   # Sprites aus web/sprites-*.pak auspacken
python3 tools/send_sd.py         # und per USB auf die SD schicken
```

## Sprites

Die Ninja stammen aus den Sprite-Blättern von **Naruto: Ninja Council 1 und 2** (Game Boy Advance), wie sie [The Spriters Resource](https://www.spriters-resource.com/game_boy_advance/narutonc/) sammelt (gerippt von Deekman u. a.). Die fertigen Packs liegen in `web/sprites-<dorf>.pak`. Zum Spielen brauchst du die Blätter nicht.

Nur wer die Grafik ändern will, legt die Blätter nach `tools/sprites_src/nc1/` bzw. `nc2/` (Dateiname wie auf der Seite, z. B. `naruto.gif`) und baut neu:

```bash
python3 tools/pack_sprites.py --sheet   # schneidet die Blätter, schreibt tools/sdcard/mons/*.bin
python3 tools/make_thumbs.py            # Bingo-Buch-Miniaturen
python3 tools/pack_bundle.py            # web/sprites-<dorf>.pak für den Installer
```

Die Blätter sind frei angeordnet. `tools/sprites/segment.py` schneidet sie in Einzelbilder, `tools/sprites/picks.json` legt fest, welches Bild Stand, Laufen, Angriff, Treffer, Liegen und Jubel ist. `--sheet` schreibt eine Übersicht nach `tools/sprites/check.png`. Steht in einem Bild eine zweite Figur, die mindestens ein Viertel so groß ist wie die Hauptfigur, bricht der Bau ab und nennt das Bild. Eine Figur, die wirklich aus zweien besteht, bekommt in `picks.json` `"together": true`.

## So spielst du

- **Unten**: Füttern (Ramen/Dango/Onigiri) · Licht/Schlafen · Baden · Training (Boxsack → Stärke, Reaktion → Tempo, Ball → Abwehr, Gedächtnisspiel → Freude)
- **Wischen**: horizontal durch `SENSEI · TEAM · [NINJA] · MISSIONEN · CHUNIN-PRÜFUNG · BINGO-BUCH`, hoch = Statuskarte, runter = zurück, am Rand entlang ziehen = blättern. Ein Wisch zählt ab 60 px in die Hauptrichtung (mindestens 1,4-mal so weit wie quer dazu, unter 1,2 s); einer, der am Rand beginnt und zur Mitte läuft, ist ein Wisch und kein Blättern
- **Name antippen** = Menü (Beutel, Einstellungen, Verabschieden); **Ninja antippen** = streicheln; **3 s halten** = freilassen
- **Nachts** (0–6 Uhr, Bildschirm aus) schläft dein Ninja von selbst. Dafür muss die Uhrzeit in den Einstellungen gestellt sein.
- **PWR kurz** = Bildschirm an/aus, **lang (4 s)** = ausschalten (die Uhr läuft weiter)
- Sprache: Englisch (Standard), **Deutsch**, Spanisch, Französisch, Italienisch, Portugiesisch

## Am PC ausprobieren: Emulator

`tools/emu/` übersetzt die **echte Firmware** in ein Desktop-Programm, nur die Hardware wird nachgebildet.

```bash
sudo apt install libsdl2-dev          # macOS: brew install sdl2
python3 tools/unpack_bundle.py
bash tools/emu/build.sh
tools/emu/tamanaruto-emu --scale 2 --fast 60
```

## Tests

```bash
TAMA_TEST_BACKEND=host bash tools/emu/tests/run.sh         # alle 48 Suiten im Emulator
TAMA_TEST_BACKEND=host bash tools/emu/tests/run.sh ranks   # nur eine
```

Darunter `ranks_test` (feste Ränge, niemand verwandelt sich, ein Genin erreicht trotzdem seinen Abschied, Missionen nach Level), Kampf, Speichern bei Stromausfall, Web-Installer und Touch. GitHub Actions führt sie bei jedem Push aus und kompiliert dabei die echte ESP32-Firmware.

## Serielle Konsole (115200)

`STATS` · `SPEC <dex>` · `LVL <n>` · `TR <atk> <def> <spe>` · `HATCH` · `EGG <dex>` · `VARIANT` · `WILD` · `BATTLE <dex> <lvl>` · `BYE` · `RUN` · `WIPE` · `EXPORT` / `IMPORT` (Spielstand sichern) · `LS` / `PUT` (Sprites: SD-Karte auf der 1.75, LittleFS auf der 1.75C)

## Lizenz

- **Code** (Firmware + Tools): MIT, © 2026 Quique Tortosa und Mitwirkende, Naruto-Umbau © 2026 joop0810. 1.75C-Portierung auf Basis von ccs21/TamaPoke_Piggy_Kor (MIT).
- **Naruto, Namen, Sprites**: © Masashi Kishimoto / Shueisha / Bandai (Spiel: *Naruto: Ninja Council*). Nur private, nicht-kommerzielle Nutzung.
- **Musik, Siegel, Avatare, Dorf- und Kampfhintergründe, UI-Icons**: in diesem Projekt erzeugt (siehe `tools/gen_music.py`, `gen_ladders.py`, `gen_avatars.py`, `draw_villages.py`, `sprites.py`), MIT.

Inoffizielles Fan-Projekt. Nicht mit Shueisha, Bandai, Studio Pierrot oder TV Tokyo verbunden oder von ihnen unterstützt.

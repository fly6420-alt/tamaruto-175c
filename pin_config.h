#pragma once

// Target board selector:
//   0 = Waveshare ESP32-S3-Touch-AMOLED-1.75  (original: 16 MB flash, microSD, PCF85063 RTC)
//   1 = Waveshare ESP32-S3-Touch-AMOLED-1.75C (32 MB flash, no microSD slot, no PCF85063 RTC)
//
// Build the 1.75C with -DTAMANARUTO_BOARD_175C=1 and boards/175c/partitions.csv
// (tools/build_web.sh / tools/build_175c.sh do both).
//
// Pin sources for the 1.75C: Waveshare's official 1.75C pin_config.h and schematic
// (LCD_RESET GPIO1, TP_RESET GPIO2, I2S_MCLK GPIO16). Note that ccs21's
// TamaPoke_Piggy_Kor pin_config.h lists LCD_RESET and TP_RESET both as GPIO2
// (shared reset); the Waveshare schematic, Zephyr board and arduino-esp32 variant
// all put LCD_RESET on GPIO1 and TP_RESET on GPIO2, so the official pins are used.
#ifndef TAMANARUTO_BOARD_175C
#define TAMANARUTO_BOARD_175C 0
#endif

#define XPOWERS_CHIP_AXP2101

// Shared pins: 466x466 CO5300 over QSPI, CST9217 touch + AXP2101 on I2C, ES8311.
#define LCD_SDIO0 4
#define LCD_SDIO1 5
#define LCD_SDIO2 6
#define LCD_SDIO3 7
#define LCD_SCLK 38
#define LCD_CS 12
#define LCD_WIDTH 466
#define LCD_HEIGHT 466

#define IIC_SDA 15
#define IIC_SCL 14
#define TP_INT 11

#define I2S_BCK_IO 9
#define I2S_DI_IO 10
#define I2S_WS_IO 45
#define I2S_DO_IO 8
#define PA 46

#if TAMANARUTO_BOARD_175C
  #define BOARD_NAME "1.75C"
  #define LCD_RESET 1
  #define TP_RESET 2
  #define I2S_MCK_IO 16
  // PWR button: Key2 -> AXP2101 PWRON (4 s hardware power-off) and SYS_OUT -> GPIO3.
  // High while pressed, low while released (10 k pull-up on the board).
  #define PWR_SENSE_PIN 3
  #define PWR_SENSE_PRESSED HIGH
  // No microSD slot: sprites live in the internal "sprites" LittleFS partition.
  #define SPRITE_STORAGE_LITTLEFS 1
  #define SPRITE_PARTITION_LABEL "sprites"
#else
  #define BOARD_NAME "1.75"
  #define LCD_RESET 39
  #define TP_RESET 40
  #define I2S_MCK_IO 42
  // Ranura TF (solo en la 1.75 original)
  #define SDMMC_CLK 2
  #define SDMMC_CMD 1
  #define SDMMC_DATA 3
  #define SDMMC_CS 41
  #define SPRITE_STORAGE_LITTLEFS 0
#endif

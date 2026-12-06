// app_mode — dual firmware personality on one GhostESP image.
//
// One flashed image boots as either "NAVEE Control" or "Wireless Research".
//
// Rule (chosen by Felix): the board ALWAYS powers on into NAVEE. Holding the BOOT
// button (GPIO9) for ~3 s switches to the other personality and reboots into it;
// a normal power cycle returns to NAVEE. This is implemented with RTC memory that
// survives a software reset (esp_restart) but not a power-off, so the switched
// mode lasts until the next power cycle.
//
// Additive, only active when CONFIG_NAVEE_DUAL_MODE=y. On every other GhostESP
// board it compiles to nothing.
#pragma once

#include <stdbool.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef enum {
    APP_MODE_NAVEE = 0,     // default on power-on: scooter control
    APP_MODE_WIRELESS = 1,  // GhostESP-based Wireless Research
} app_mode_t;

app_mode_t app_mode_boot_select(void);
app_mode_t app_mode_current(void);
void app_mode_request_switch(void);
const char *app_mode_name(app_mode_t mode);
void app_mode_start_boot_watcher(void);

#ifdef __cplusplus
}
#endif
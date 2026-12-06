// app_mode — dual firmware personality on one GhostESP image.
//
// One flashed image can boot as either "NAVEE Control" or "Wireless Research".
// The choice is stored in NVS and flipped by holding the BOOT button (GPIO9)
// for ~3 seconds, after which the board reboots into the other personality.
//
// This component is ADDITIVE and only active when CONFIG_NAVEE_DUAL_MODE=y.
// On every other GhostESP board it compiles to nothing, so stock behaviour on
// all existing targets is unchanged.
#pragma once

#include <stdbool.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef enum {
    APP_MODE_NAVEE = 0,     // default on a fresh board: scooter control
    APP_MODE_WIRELESS = 1,  // GhostESP-based Wireless Research
} app_mode_t;

// Read the stored personality (NVS namespace "app", key "mode").
// Returns APP_MODE_NAVEE when nothing is stored yet.
app_mode_t app_mode_get(void);

// Persist a personality without rebooting. Returns true on success.
bool app_mode_set(app_mode_t mode);

// Store the *other* personality and reboot into it. Does not return on success.
void app_mode_request_switch(void);

// Human-readable name for logs / UI.
const char *app_mode_name(app_mode_t mode);

// Start the background task that watches the BOOT button for a long hold and
// then calls app_mode_request_switch(). Short presses are left untouched so
// each personality can keep using them (e.g. NAVEE's screen-view cycle).
// Call once, early in app_main, guarded by CONFIG_NAVEE_DUAL_MODE.
void app_mode_start_boot_watcher(void);

#ifdef __cplusplus
}
#endif
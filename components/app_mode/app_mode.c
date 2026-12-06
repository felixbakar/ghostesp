#include "app_mode.h"

#include "sdkconfig.h"

#if CONFIG_NAVEE_DUAL_MODE

#include "esp_log.h"
#include "esp_system.h"
#include "nvs.h"
#include "nvs_flash.h"
#include "driver/gpio.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

static const char *TAG = "app_mode";

// BOOT button on the Waveshare ESP32-C6-LCD-1.47 is GPIO9 (the strapping pin).
// We only ever READ it after boot, so holding it while running cannot trigger
// ROM download mode — that only happens if it is held across a reset.
#ifndef CONFIG_NAVEE_BOOT_GPIO
#define CONFIG_NAVEE_BOOT_GPIO 9
#endif
#define NAVEE_BOOT_GPIO       ((gpio_num_t)CONFIG_NAVEE_BOOT_GPIO)
#define NAVEE_HOLD_MS         3000   // long-press threshold to switch personality
#define NAVEE_POLL_MS         50
#define NAVEE_ACTIVE_LEVEL    0      // BOOT reads LOW when pressed (pull-up)

#define NVS_NS   "app"
#define NVS_KEY  "mode"

app_mode_t app_mode_get(void) {
    nvs_handle_t h;
    if (nvs_open(NVS_NS, NVS_READONLY, &h) != ESP_OK) {
        return APP_MODE_NAVEE;
    }
    uint8_t v = APP_MODE_NAVEE;
    esp_err_t err = nvs_get_u8(h, NVS_KEY, &v);
    nvs_close(h);
    if (err != ESP_OK) {
        return APP_MODE_NAVEE;
    }
    return (v == APP_MODE_WIRELESS) ? APP_MODE_WIRELESS : APP_MODE_NAVEE;
}

bool app_mode_set(app_mode_t mode) {
    nvs_handle_t h;
    if (nvs_open(NVS_NS, NVS_READWRITE, &h) != ESP_OK) {
        return false;
    }
    esp_err_t err = nvs_set_u8(h, NVS_KEY, (uint8_t)mode);
    if (err == ESP_OK) {
        err = nvs_commit(h);
    }
    nvs_close(h);
    return err == ESP_OK;
}

void app_mode_request_switch(void) {
    app_mode_t next = (app_mode_get() == APP_MODE_NAVEE) ? APP_MODE_WIRELESS
                                                         : APP_MODE_NAVEE;
    ESP_LOGW(TAG, "BOOT held - switching to %s and rebooting", app_mode_name(next));
    if (!app_mode_set(next)) {
        ESP_LOGE(TAG, "failed to persist mode; not rebooting");
        return;
    }
    // Give the log a moment to flush over USB-serial, then restart. The user
    // has to release BOOT to see the new personality, so GPIO9 is high again
    // at the reset and ROM download mode is never entered.
    vTaskDelay(pdMS_TO_TICKS(150));
    esp_restart();
}

const char *app_mode_name(app_mode_t mode) {
    return (mode == APP_MODE_WIRELESS) ? "Wireless Research" : "NAVEE Control";
}

static void boot_watcher_task(void *arg) {
    (void)arg;
    gpio_config_t io = {
        .pin_bit_mask = 1ULL << NAVEE_BOOT_GPIO,
        .mode = GPIO_MODE_INPUT,
        .pull_up_en = GPIO_PULLUP_ENABLE,
        .pull_down_en = GPIO_PULLDOWN_DISABLE,
        .intr_type = GPIO_INTR_DISABLE,
    };
    gpio_config(&io);

    int held_ms = 0;
    bool fired = false;
    for (;;) {
        if (gpio_get_level(NAVEE_BOOT_GPIO) == NAVEE_ACTIVE_LEVEL) {
            held_ms += NAVEE_POLL_MS;
            if (!fired && held_ms >= NAVEE_HOLD_MS) {
                fired = true;            // one switch per press
                app_mode_request_switch();
            }
        } else {
            held_ms = 0;
            fired = false;
        }
        vTaskDelay(pdMS_TO_TICKS(NAVEE_POLL_MS));
    }
}

void app_mode_start_boot_watcher(void) {
    app_mode_t m = app_mode_get();
    ESP_LOGI(TAG, "personality = %s (hold BOOT %d s to switch)",
             app_mode_name(m), NAVEE_HOLD_MS / 1000);
    xTaskCreate(boot_watcher_task, "navee_boot_sw", 2560, NULL, 5, NULL);
}

#endif // CONFIG_NAVEE_DUAL_MODE
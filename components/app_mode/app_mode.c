#include "app_mode.h"

#include "sdkconfig.h"

#if CONFIG_NAVEE_DUAL_MODE

#include "esp_log.h"
#include "esp_system.h"
#include "esp_attr.h"
#include "driver/gpio.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

static const char *TAG = "app_mode";

#ifndef CONFIG_NAVEE_BOOT_GPIO
#define CONFIG_NAVEE_BOOT_GPIO 9
#endif
#define NAVEE_BOOT_GPIO    ((gpio_num_t)CONFIG_NAVEE_BOOT_GPIO)
#define NAVEE_HOLD_MS      3000
#define NAVEE_POLL_MS      50
#define NAVEE_ACTIVE_LEVEL 0

#define RTC_MAGIC 0x6E56456Eu
static RTC_NOINIT_ATTR uint32_t s_rtc_magic;
static RTC_NOINIT_ATTR uint32_t s_rtc_mode;

static app_mode_t s_current = APP_MODE_NAVEE;

app_mode_t app_mode_boot_select(void) {
    esp_reset_reason_t r = esp_reset_reason();
    if (r == ESP_RST_SW && s_rtc_magic == RTC_MAGIC && s_rtc_mode == APP_MODE_WIRELESS) {
        s_current = APP_MODE_WIRELESS;
    } else {
        s_current = APP_MODE_NAVEE;
        s_rtc_magic = RTC_MAGIC;
        s_rtc_mode = APP_MODE_NAVEE;
    }
    ESP_LOGI(TAG, "boot personality = %s", app_mode_name(s_current));
    return s_current;
}

app_mode_t app_mode_current(void) { return s_current; }

const char *app_mode_name(app_mode_t mode) {
    return (mode == APP_MODE_WIRELESS) ? "Wireless Research" : "NAVEE Control";
}

void app_mode_request_switch(void) {
    app_mode_t next = (s_current == APP_MODE_NAVEE) ? APP_MODE_WIRELESS : APP_MODE_NAVEE;
    ESP_LOGW(TAG, "BOOT held - switching to %s and rebooting", app_mode_name(next));
    s_rtc_magic = RTC_MAGIC;
    s_rtc_mode = next;
    vTaskDelay(pdMS_TO_TICKS(150));
    esp_restart();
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
                fired = true;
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
    ESP_LOGI(TAG, "running as %s (hold BOOT %d s to switch)", app_mode_name(s_current), NAVEE_HOLD_MS / 1000);
    xTaskCreate(boot_watcher_task, "navee_boot_sw", 2560, NULL, 5, NULL);
}

#endif // CONFIG_NAVEE_DUAL_MODE
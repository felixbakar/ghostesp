#include "navee_pairing.h"

#include <string.h>
#include <stdlib.h>
#include "esp_random.h"
#include "esp_log.h"
#include "nvs.h"

static const char *TAG = "navee_pair";
#define NVS_NS  "navee"
#define NVS_KEY "trust"

// Alphabet without easily-confused characters (no 0/o, 1/l/i) — same as NAVEE.
static const char ALPHABET[] = "abcdefghjkmnpqrstuvwxyz23456789";   // 31 chars

static char s_code[NAVEE_PAIR_CODE_LEN + 1];
static char s_tokens[NAVEE_MAX_TRUSTED][NAVEE_PAIR_TOKEN_LEN + 1];
static size_t s_count;

static void make_password(char *out, size_t len) {
    size_t alpha = sizeof(ALPHABET) - 1;
    for (size_t i = 0; i < len; i++) out[i] = ALPHABET[esp_random() % alpha];
    out[len] = '\0';
}

static void load(void) {
    s_count = 0;
    nvs_handle_t h;
    if (nvs_open(NVS_NS, NVS_READONLY, &h) != ESP_OK) return;
    // Stored as a ';'-joined string of tokens.
    size_t sz = 0;
    if (nvs_get_str(h, NVS_KEY, NULL, &sz) == ESP_OK && sz > 0 && sz < 512) {
        char *buf = malloc(sz);
        if (buf && nvs_get_str(h, NVS_KEY, buf, &sz) == ESP_OK) {
            char *save = NULL;
            for (char *part = strtok_r(buf, ";", &save); part && s_count < NAVEE_MAX_TRUSTED;
                 part = strtok_r(NULL, ";", &save)) {
                if (part[0] == '\0') continue;
                strncpy(s_tokens[s_count], part, NAVEE_PAIR_TOKEN_LEN);
                s_tokens[s_count][NAVEE_PAIR_TOKEN_LEN] = '\0';
                s_count++;
            }
        }
        free(buf);
    }
    nvs_close(h);
}

static void save(void) {
    char joined[NAVEE_MAX_TRUSTED * (NAVEE_PAIR_TOKEN_LEN + 1) + 1];
    joined[0] = '\0';
    for (size_t i = 0; i < s_count; i++) {
        if (i) strncat(joined, ";", sizeof(joined) - strlen(joined) - 1);
        strncat(joined, s_tokens[i], sizeof(joined) - strlen(joined) - 1);
    }
    nvs_handle_t h;
    if (nvs_open(NVS_NS, NVS_READWRITE, &h) != ESP_OK) {
        ESP_LOGE(TAG, "NVS open failed - paired phones will not be remembered");
        return;
    }
    if (nvs_set_str(h, NVS_KEY, joined) == ESP_OK) nvs_commit(h);
    nvs_close(h);
}

void navee_pairing_begin(void) {
    make_password(s_code, NAVEE_PAIR_CODE_LEN);
    load();
    ESP_LOGI(TAG, "pairing code '%s' (shown on screen too) - %u phone(s) remembered",
             s_code, (unsigned)s_count);
}

const char *navee_pairing_code(void) { return s_code; }
size_t navee_pairing_trusted_count(void) { return s_count; }

bool navee_pairing_is_trusted(const char *token) {
    if (!token || token[0] == '\0') return false;
    for (size_t i = 0; i < s_count; i++) if (strcmp(s_tokens[i], token) == 0) return true;
    return false;
}

bool navee_pairing_trust(char *out, size_t out_cap) {
    if (!out || out_cap <= NAVEE_PAIR_TOKEN_LEN) return false;
    char token[NAVEE_PAIR_TOKEN_LEN + 1];
    make_password(token, NAVEE_PAIR_TOKEN_LEN);
    if (s_count >= NAVEE_MAX_TRUSTED) {
        // evict oldest
        memmove(&s_tokens[0], &s_tokens[1], (NAVEE_MAX_TRUSTED - 1) * sizeof(s_tokens[0]));
        s_count = NAVEE_MAX_TRUSTED - 1;
    }
    strcpy(s_tokens[s_count], token);
    s_count++;
    save();
    strcpy(out, token);
    return true;
}

void navee_pairing_forget_all(void) {
    s_count = 0;
    save();
}
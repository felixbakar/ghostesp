#include "navee_mode.h"
#include "navee_cmd.h"
#include "navee_pairing.h"
#include "app_mode.h"

#include <string.h>
#include <stdlib.h>
#include <stdio.h>

#include "esp_log.h"
#include "esp_system.h"
#include "esp_mac.h"
#include "esp_random.h"
#include "esp_timer.h"
#include "esp_wifi.h"
#include "esp_event.h"
#include "esp_netif.h"
#include "nvs.h"
#include "nvs_flash.h"
#include "esp_http_server.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "lwip/sockets.h"   // close() for the WS socket

static const char *TAG = "navee";

#define NAVEE_FW_VERSION "0.2.0-shell"
#define NAVEE_BOARD_NAME "waveshare-esp32-c6-lcd-1.47"
#define NAVEE_HTTP_PORT  80
#define NAVEE_WS_PORT    81
#define NAVEE_MAX_CLIENTS 3
#define NAVEE_CMD_MIN_INTERVAL_MS 2000

// ----- embedded web assets (see CMakeLists EMBED_FILES) -----
#define EMBED(name) \
    extern const uint8_t name##_start[] asm("_binary_" #name "_start"); \
    extern const uint8_t name##_end[]   asm("_binary_" #name "_end")
EMBED(index_html);
EMBED(style_css);
EMBED(app_js);
EMBED(core_js);
EMBED(sim_js);
EMBED(views_js);
EMBED(console_js);
EMBED(transport_js);
EMBED(favicon_png);
EMBED(apple_touch_icon_png);

typedef struct { const char *uri; const uint8_t *start; const uint8_t *end; const char *ctype; } asset_t;
static const asset_t s_assets[] = {
    { "/",                             index_html_start,       index_html_end,       "text/html" },
    { "/style.css",                    style_css_start,        style_css_end,        "text/css" },
    { "/js/app.js",                    app_js_start,           app_js_end,           "text/javascript" },
    { "/js/core.js",                   core_js_start,          core_js_end,          "text/javascript" },
    { "/js/sim.js",                    sim_js_start,           sim_js_end,           "text/javascript" },
    { "/js/views.js",                  views_js_start,         views_js_end,         "text/javascript" },
    { "/js/console.js",                console_js_start,       console_js_end,       "text/javascript" },
    { "/js/transport.js",              transport_js_start,     transport_js_end,     "text/javascript" },
    { "/favicon.png",                  favicon_png_start,      favicon_png_end,      "image/png" },
    { "/favicon.ico",                  favicon_png_start,      favicon_png_end,      "image/png" },
    { "/apple-touch-icon.png",         apple_touch_icon_png_start, apple_touch_icon_png_end, "image/png" },
    { "/apple-touch-icon-precomposed.png", apple_touch_icon_png_start, apple_touch_icon_png_end, "image/png" },
};

// ----- WebSocket client table -----
typedef struct {
    int fd;            // -1 = free
    bool authed;
    uint32_t win_start_ms;
    uint8_t count;
    uint8_t strikes;
} ws_client_t;

static httpd_handle_t s_http = NULL;   // port 80
static httpd_handle_t s_ws = NULL;     // port 81
static ws_client_t s_clients[NAVEE_MAX_CLIENTS];
static uint32_t s_last_cmd_ms = 0;
static char s_ssid[33];

static uint32_t now_ms(void) { return (uint32_t)(esp_timer_get_time() / 1000); }

static void json_escape(const char *in, char *out, size_t cap) {
    size_t o = 0;
    for (size_t i = 0; in[i] && o + 2 < cap; i++) {
        char c = in[i];
        if (c == '"' || c == '\\') { out[o++] = '\\'; out[o++] = c; }
        else if ((uint8_t)c < 0x20) out[o++] = ' ';
        else out[o++] = c;
    }
    out[o] = '\0';
}

// ---------------- Wi-Fi AP ----------------
static const char PW_ALPHABET[] = "abcdefghjkmnpqrstuvwxyz23456789";

static void make_ap_password(char *out, size_t len) {
    size_t a = sizeof(PW_ALPHABET) - 1;
    for (size_t i = 0; i < len; i++) out[i] = PW_ALPHABET[esp_random() % a];
    out[len] = '\0';
}

static void load_ap_password(char *out, size_t cap) {
    nvs_handle_t h;
    size_t sz = cap;
    out[0] = '\0';
    if (nvs_open("navee", NVS_READWRITE, &h) == ESP_OK) {
        if (nvs_get_str(h, "appass", out, &sz) != ESP_OK || strlen(out) < 8) {
            make_ap_password(out, 12);
            nvs_set_str(h, "appass", out);
            nvs_commit(h);
            ESP_LOGI(TAG, "first boot: new unique Wi-Fi password created");
        }
        nvs_close(h);
    } else {
        make_ap_password(out, 12);
        ESP_LOGE(TAG, "NVS open failed - Wi-Fi password not saved, new one each boot");
    }
}

static void wifi_ap_start(void) {
    ESP_ERROR_CHECK(esp_netif_init());
    ESP_ERROR_CHECK(esp_event_loop_create_default());
    esp_netif_create_default_wifi_ap();

    wifi_init_config_t cfg = WIFI_INIT_CONFIG_DEFAULT();
    ESP_ERROR_CHECK(esp_wifi_init(&cfg));

    uint8_t mac[6] = {0};
    esp_read_mac(mac, ESP_MAC_WIFI_SOFTAP);
    snprintf(s_ssid, sizeof(s_ssid), "NAVEE-Control-%02X%02X", mac[4], mac[5]);

    char pass[33];
    load_ap_password(pass, sizeof(pass));

    wifi_config_t wc = {0};
    strncpy((char *)wc.ap.ssid, s_ssid, sizeof(wc.ap.ssid) - 1);
    wc.ap.ssid_len = strlen(s_ssid);
    strncpy((char *)wc.ap.password, pass, sizeof(wc.ap.password) - 1);
    wc.ap.channel = 1;
    wc.ap.max_connection = 4;
    wc.ap.authmode = (strlen(pass) >= 8) ? WIFI_AUTH_WPA2_PSK : WIFI_AUTH_OPEN;

    ESP_ERROR_CHECK(esp_wifi_set_mode(WIFI_MODE_AP));
    ESP_ERROR_CHECK(esp_wifi_set_config(WIFI_IF_AP, &wc));
    ESP_ERROR_CHECK(esp_wifi_start());

    ESP_LOGI(TAG, "AP up: SSID '%s'  password '%s'  http://192.168.4.1", s_ssid, pass);
}

// ---------------- HTTP file server (port 80) ----------------
static esp_err_t asset_handler(httpd_req_t *req) {
    const asset_t *a = (const asset_t *)req->user_ctx;
    httpd_resp_set_type(req, a->ctype);
    httpd_resp_set_hdr(req, "Cache-Control", "no-cache");
    return httpd_resp_send(req, (const char *)a->start, a->end - a->start);
}

static void http_start(void) {
    httpd_config_t cfg = HTTPD_DEFAULT_CONFIG();
    cfg.server_port = NAVEE_HTTP_PORT;
    cfg.ctrl_port = 32770;
    cfg.max_uri_handlers = sizeof(s_assets) / sizeof(s_assets[0]) + 2;
    cfg.max_open_sockets = 4;   // keep LWIP socket use low (WS server needs some too)
    cfg.lru_purge_enable = true;
    if (httpd_start(&s_http, &cfg) != ESP_OK) { ESP_LOGE(TAG, "HTTP server failed"); return; }
    for (size_t i = 0; i < sizeof(s_assets) / sizeof(s_assets[0]); i++) {
        httpd_uri_t u = {
            .uri = s_assets[i].uri, .method = HTTP_GET,
            .handler = asset_handler, .user_ctx = (void *)&s_assets[i],
        };
        httpd_register_uri_handler(s_http, &u);
    }
    ESP_LOGI(TAG, "HTTP server on port %d", NAVEE_HTTP_PORT);
}

// ---------------- WebSocket server (port 81) ----------------
static ws_client_t *client_by_fd(int fd) {
    for (int i = 0; i < NAVEE_MAX_CLIENTS; i++) if (s_clients[i].fd == fd) return &s_clients[i];
    return NULL;
}
static ws_client_t *client_alloc(int fd) {
    for (int i = 0; i < NAVEE_MAX_CLIENTS; i++) if (s_clients[i].fd < 0) {
        memset(&s_clients[i], 0, sizeof(s_clients[i]));
        s_clients[i].fd = fd;
        return &s_clients[i];
    }
    return NULL;
}

// async text send
typedef struct { httpd_handle_t hd; int fd; char *text; } send_arg_t;
static void send_async_cb(void *arg) {
    send_arg_t *s = (send_arg_t *)arg;
    httpd_ws_frame_t f = { .type = HTTPD_WS_TYPE_TEXT, .payload = (uint8_t *)s->text, .len = strlen(s->text) };
    httpd_ws_send_frame_async(s->hd, s->fd, &f);
    free(s->text);
    free(s);
}
static void ws_send(int fd, const char *text) {
    if (!s_ws || fd < 0) return;
    send_arg_t *s = malloc(sizeof(*s));
    if (!s) return;
    s->hd = s_ws; s->fd = fd; s->text = strdup(text);
    if (!s->text) { free(s); return; }
    if (httpd_queue_work(s_ws, send_async_cb, s) != ESP_OK) { free(s->text); free(s); }
}
static void ws_broadcast_authed(const char *text) {
    for (int i = 0; i < NAVEE_MAX_CLIENTS; i++) if (s_clients[i].fd >= 0 && s_clients[i].authed) ws_send(s_clients[i].fd, text);
}

static void send_hello(int fd) {
    char esc[72], buf[256];
    json_escape(s_ssid, esc, sizeof(esc));
    // mode "hw" + caps ["cmd"] so the home page shows lock/unlock/cruise. BLE is
    // stubbed in step 2, so pressing them returns a log, not a real write.
    snprintf(buf, sizeof(buf),
             "{\"t\":\"hello\",\"mode\":\"hw\",\"board\":\"%s\",\"fw\":\"%s\",\"ssid\":\"%s\",\"caps\":[\"cmd\"]}",
             NAVEE_BOARD_NAME, NAVEE_FW_VERSION, esc);
    ws_send(fd, buf);
}
static void send_conn_idle(int fd) { ws_send(fd, "{\"t\":\"conn\",\"state\":\"idle\"}"); }
static void send_auth(int fd, bool ok, const char *token, const char *reason) {
    char buf[128];
    int p = snprintf(buf, sizeof(buf), "{\"t\":\"auth\",\"ok\":%s", ok ? "true" : "false");
    if (token && token[0]) p += snprintf(buf + p, sizeof(buf) - p, ",\"token\":\"%s\"", token);
    if (reason) p += snprintf(buf + p, sizeof(buf) - p, ",\"reason\":\"%s\"", reason);
    snprintf(buf + p, sizeof(buf) - p, "}");
    ws_send(fd, buf);
}
static void send_log(int fd, const char *level, const char *msg) {
    char esc[256], buf[320];
    json_escape(msg, esc, sizeof(esc));
    snprintf(buf, sizeof(buf), "{\"t\":\"log\",\"level\":\"%s\",\"msg\":\"%s\"}", level, esc);
    ws_send(fd, buf);
}

// returns false when the message is invalid (caller issues a strike)
static bool handle_command(ws_client_t *cl, const uint8_t *data, size_t len) {
    navee_cmd_t c; const char *err = NULL;
    if (!navee_cmd_parse(data, len, &c, &err)) { ESP_LOGW(TAG, "invalid message: %s", err); return false; }
    err = navee_cmd_validate(&c);
    if (err) { ESP_LOGW(TAG, "invalid command: %s", err); return false; }

    if (strcmp(c.op, "pair") == 0) {
        if (strcmp(c.code, navee_pairing_code()) != 0) {
            send_auth(cl->fd, false, NULL, "code");
            return false;   // wrong code counts as a strike (limits guessing)
        }
        char token[NAVEE_PAIR_TOKEN_LEN + 1];
        navee_pairing_trust(token, sizeof(token));
        cl->authed = true;
        send_auth(cl->fd, true, token, NULL);
        send_conn_idle(cl->fd);
        return true;
    }
    if (strcmp(c.op, "auth") == 0) {
        bool ok = navee_pairing_is_trusted(c.token);
        cl->authed = ok;
        send_auth(cl->fd, ok, NULL, ok ? NULL : "token");
        if (ok) send_conn_idle(cl->fd);
        return true;
    }
    if (strcmp(c.op, "forgetAll") == 0) {
        if (!cl->authed) return true;
        navee_pairing_forget_all();
        for (int i = 0; i < NAVEE_MAX_CLIENTS; i++) s_clients[i].authed = false;
        send_auth(cl->fd, false, NULL, "forgot");
        return true;
    }
    if (!cl->authed) return true;   // unpaired: ignore quietly (no strike)

    // Bluetooth operations are stubbed in step 2.
    if (strcmp(c.op, "connect") == 0 || strcmp(c.op, "scan") == 0 ||
        strcmp(c.op, "disconnect") == 0 || strcmp(c.op, "read") == 0 ||
        strcmp(c.op, "sub") == 0 || strcmp(c.op, "readAll") == 0 || strcmp(c.op, "write") == 0) {
        send_log(cl->fd, "warn", "Bluetooth is added in step 3 - nothing was done");
        return true;
    }
    if (strcmp(c.op, "lock") == 0 || strcmp(c.op, "unlock") == 0 ||
        strcmp(c.op, "cruiseOn") == 0 || strcmp(c.op, "cruiseOff") == 0) {
        uint32_t t = now_ms();
        if (s_last_cmd_ms && t - s_last_cmd_ms < NAVEE_CMD_MIN_INTERVAL_MS) {
            send_log(cl->fd, "warn", "too fast - wait 2 seconds between commands");
            return true;
        }
        s_last_cmd_ms = t;
        send_log(cl->fd, "warn", "Bluetooth is added in step 3 - command not sent yet");
        return true;
    }
    return true;
}

static esp_err_t ws_handler(httpd_req_t *req) {
    int fd = httpd_req_to_sockfd(req);
    if (req->method == HTTP_GET) {
        // WebSocket handshake. Register the client and greet it.
        ws_client_t *cl = client_alloc(fd);
        if (!cl) { ESP_LOGW(TAG, "too many WS clients - rejecting fd %d", fd); return ESP_FAIL; }
        ESP_LOGI(TAG, "WS client connected (fd %d)", fd);
        send_hello(fd);
        return ESP_OK;
    }

    ws_client_t *cl = client_by_fd(fd);
    if (!cl) { cl = client_alloc(fd); if (cl) send_hello(fd); }
    if (!cl) return ESP_FAIL;

    // message-rate guard: 10/s
    uint32_t t = now_ms();
    if (cl->count == 0 || (uint32_t)(t - cl->win_start_ms) >= 1000) { cl->win_start_ms = t; cl->count = 0; }
    bool over_rate = (cl->count >= 10);
    cl->count++;

    httpd_ws_frame_t frame = {0};
    frame.type = HTTPD_WS_TYPE_TEXT;
    esp_err_t r = httpd_ws_recv_frame(req, &frame, 0);   // get length
    if (r != ESP_OK) return r;
    if (frame.len == 0) return ESP_OK;
    if (frame.len > 512 || over_rate) {
        if (++cl->strikes >= 5) { ESP_LOGW(TAG, "fd %d kicked (too many bad msgs)", fd); return ESP_FAIL; }
        return ESP_OK;
    }
    uint8_t *buf = calloc(1, frame.len + 1);
    if (!buf) return ESP_ERR_NO_MEM;
    frame.payload = buf;
    r = httpd_ws_recv_frame(req, &frame, frame.len);
    if (r == ESP_OK && frame.type == HTTPD_WS_TYPE_TEXT) {
        if (!handle_command(cl, buf, frame.len)) {
            if (++cl->strikes >= 5) { free(buf); ESP_LOGW(TAG, "fd %d kicked", fd); return ESP_FAIL; }
        }
    }
    free(buf);
    return ESP_OK;
}

// socket close hook: free the client slot
static void on_sock_close(httpd_handle_t hd, int sockfd) {
    (void)hd;
    ws_client_t *cl = client_by_fd(sockfd);
    if (cl) { cl->fd = -1; cl->authed = false; ESP_LOGI(TAG, "WS client disconnected (fd %d)", sockfd); }
    close(sockfd);
}

static void ws_start(void) {
    for (int i = 0; i < NAVEE_MAX_CLIENTS; i++) s_clients[i].fd = -1;
    httpd_config_t cfg = HTTPD_DEFAULT_CONFIG();
    cfg.server_port = NAVEE_WS_PORT;
    cfg.ctrl_port = 32771;
    cfg.max_open_sockets = NAVEE_MAX_CLIENTS + 1;
    cfg.close_fn = on_sock_close;
    cfg.lru_purge_enable = true;
    if (httpd_start(&s_ws, &cfg) != ESP_OK) { ESP_LOGE(TAG, "WS server failed"); return; }
    httpd_uri_t u = { .uri = "/", .method = HTTP_GET, .handler = ws_handler, .user_ctx = NULL, .is_websocket = true };
    httpd_register_uri_handler(s_ws, &u);
    ESP_LOGI(TAG, "WebSocket server on port %d", NAVEE_WS_PORT);
}

// ---------------- entry ----------------
void navee_mode_run(void) {
    ESP_LOGI(TAG, "NAVEE Control %s on %s", NAVEE_FW_VERSION, NAVEE_BOARD_NAME);

    esp_err_t nv = nvs_flash_init();
    if (nv == ESP_ERR_NVS_NO_FREE_PAGES || nv == ESP_ERR_NVS_NEW_VERSION_FOUND) {
        ESP_ERROR_CHECK(nvs_flash_erase());
        ESP_ERROR_CHECK(nvs_flash_init());
    }

    wifi_ap_start();
    navee_pairing_begin();
    http_start();
    ws_start();
    app_mode_start_boot_watcher();   // hold BOOT 3 s -> switch to Wireless Research

    ESP_LOGI(TAG, "ready - join Wi-Fi '%s' and open http://192.168.4.1", s_ssid);

    uint32_t last = 0;
    for (;;) {
        vTaskDelay(pdMS_TO_TICKS(1000));
        uint32_t t = now_ms();
        if (t - last > 10000) {
            last = t;
            ESP_LOGI(TAG, "uptime %u s  free %u B  pairing code '%s'",
                     (unsigned)(t / 1000), (unsigned)esp_get_free_heap_size(), navee_pairing_code());
        }
    }
}
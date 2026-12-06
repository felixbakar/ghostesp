idf_component_register(
    SRCS
        "navee_mode.c"
        "navee_cmd.c"
        "navee_pairing.c"
    INCLUDE_DIRS "include"
    REQUIRES
        app_mode
        nvs_flash
        esp_wifi
        esp_netif
        esp_event
        esp_http_server
        esp_timer
        esp_hw_support
        driver
        lwip
    EMBED_FILES
        "index.html"
        "style.css"
        "app.js"
        "core.js"
        "sim.js"
        "views.js"
        "console.js"
        "transport.js"
        
)
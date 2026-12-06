idf_component_register(
    SRCS "app_mode.c"
    INCLUDE_DIRS "include"
    REQUIRES nvs_flash driver esp_system
)
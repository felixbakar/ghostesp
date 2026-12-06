#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#ifdef __cplusplus
extern "C" {
#endif

enum {
    NAVEE_F_OP    = 1,
    NAVEE_F_SVC   = 2,
    NAVEE_F_CHR   = 4,
    NAVEE_F_HEX   = 8,
    NAVEE_F_NORSP = 16,
    NAVEE_F_CODE  = 32,
    NAVEE_F_TOKEN = 64,
};

typedef struct {
    char op[65];
    char svc[65];
    char chr[65];
    char hex[65];
    char code[65];
    char token[65];
    bool noRsp;
    uint16_t seen;
} navee_cmd_t;

bool navee_cmd_parse(const uint8_t *p, size_t n, navee_cmd_t *c, const char **err);
const char *navee_cmd_validate(const navee_cmd_t *c);

#ifdef __cplusplus
}
#endif
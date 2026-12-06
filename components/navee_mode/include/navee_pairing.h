#pragma once
#include <stdbool.h>
#include <stddef.h>
#ifdef __cplusplus
extern "C" {
#endif

#define NAVEE_PAIR_CODE_LEN   6
#define NAVEE_PAIR_TOKEN_LEN  24
#define NAVEE_MAX_TRUSTED     5

void navee_pairing_begin(void);
const char *navee_pairing_code(void);
size_t navee_pairing_trusted_count(void);
bool navee_pairing_is_trusted(const char *token);
bool navee_pairing_trust(char *out, size_t out_cap);
void navee_pairing_forget_all(void);

#ifdef __cplusplus
}
#endif
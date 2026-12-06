#include "navee_cmd.h"

#include <string.h>

// Helper: copy a parsed string value into a fixed field, enforcing the 64-char cap.
// Returns false if too long.
static bool store(char *dst, size_t cap, const char *src, size_t len) {
    if (len >= cap) return false;
    memcpy(dst, src, len);
    dst[len] = '\0';
    return true;
}

bool navee_cmd_parse(const uint8_t *p, size_t n, navee_cmd_t *c, const char **err) {
    *err = NULL;
    memset(c, 0, sizeof(*c));
    if (!p || n == 0) { *err = "empty message"; return false; }
    if (n > 512)      { *err = "message too long"; return false; }

    size_t i = 0;
    #define WS() do { while (i < n && (p[i]==' '||p[i]=='\t'||p[i]=='\r'||p[i]=='\n')) i++; } while (0)

    // Parse a JSON string starting at p[i]=='"'. Writes start/len of the inner text.
    // Enforces: no escapes, ASCII 0x20-0x7E, <= 64 chars.
    #define STR(outp, outlen) do {                                            \
        if (i >= n || p[i] != '"') { *err = "expected a string"; return false; } \
        i++; (outp) = (const char*)&p[i]; (outlen) = 0;                       \
        for (;;) {                                                            \
            if (i >= n) { *err = "unterminated string"; return false; }       \
            uint8_t ch = p[i++];                                              \
            if (ch == '"') break;                                             \
            if (ch == '\\') { *err = "escape characters are not supported"; return false; } \
            if (ch < 0x20 || ch > 0x7E) { *err = "invalid character in string"; return false; } \
            if ((outlen) >= 64) { *err = "string too long"; return false; }   \
            (outlen)++;                                                       \
        }                                                                     \
    } while (0)

    WS();
    if (i >= n || p[i] != '{') { *err = "must be an object"; return false; }
    i++;
    bool first = true;
    for (;;) {
        WS();
        if (i >= n) { *err = "unterminated object"; return false; }
        if (first && p[i] == '}') { i++; break; }   // empty object (rejected later: op missing)
        first = false;

        const char *k; size_t klen;
        STR(k, klen);
        WS();
        if (i >= n || p[i] != ':') { *err = "expected ':'"; return false; }
        i++; WS();

        uint16_t bit = 0; char *target = NULL; size_t tcap = 0; bool isBool = false;
        if      (klen == 2 && memcmp(k, "op", 2)    == 0) { bit = NAVEE_F_OP;    target = c->op;    tcap = sizeof(c->op); }
        else if (klen == 3 && memcmp(k, "svc", 3)   == 0) { bit = NAVEE_F_SVC;   target = c->svc;   tcap = sizeof(c->svc); }
        else if (klen == 3 && memcmp(k, "chr", 3)   == 0) { bit = NAVEE_F_CHR;   target = c->chr;   tcap = sizeof(c->chr); }
        else if (klen == 3 && memcmp(k, "hex", 3)   == 0) { bit = NAVEE_F_HEX;   target = c->hex;   tcap = sizeof(c->hex); }
        else if (klen == 4 && memcmp(k, "code", 4)  == 0) { bit = NAVEE_F_CODE;  target = c->code;  tcap = sizeof(c->code); }
        else if (klen == 5 && memcmp(k, "token", 5) == 0) { bit = NAVEE_F_TOKEN; target = c->token; tcap = sizeof(c->token); }
        else if (klen == 5 && memcmp(k, "noRsp", 5) == 0) { bit = NAVEE_F_NORSP; isBool = true; }
        else { *err = "unknown key"; return false; }

        if (c->seen & bit) { *err = "duplicate key"; return false; }
        c->seen |= bit;

        if (isBool) {
            // match true/false and require a delimiter after
            const char *w; size_t wl;
            if (i + 4 <= n && memcmp(&p[i], "true", 4) == 0)  { w = "true"; wl = 4; }
            else if (i + 5 <= n && memcmp(&p[i], "false", 5) == 0) { w = "false"; wl = 5; }
            else { *err = "noRsp must be true/false"; return false; }
            size_t e = i + wl;
            if (e < n && !(p[e]==' '||p[e]=='\t'||p[e]=='\r'||p[e]=='\n'||p[e]==','||p[e]=='}')) { *err = "noRsp must be true/false"; return false; }
            c->noRsp = (wl == 4);
            i = e;
        } else {
            if (i >= n || p[i] != '"') { *err = "wrong value type (string expected)"; return false; }
            const char *v; size_t vl;
            STR(v, vl);
            if (!store(target, tcap, v, vl)) { *err = "string too long"; return false; }
        }

        WS();
        if (i >= n) { *err = "unterminated object"; return false; }
        if (p[i] == ',') { i++; continue; }
        if (p[i] == '}') { i++; break; }
        *err = "expected ',' or '}'"; return false;
    }
    WS();
    if (i != n) { *err = "trailing text after object"; return false; }
    return true;

    #undef WS
    #undef STR
}

static bool is_hex(const char *s) {
    for (; *s; s++) {
        char c = *s;
        if (!((c>='0'&&c<='9')||(c>='a'&&c<='f')||(c>='A'&&c<='F'))) return false;
    }
    return true;
}
static bool is_uuid(const char *s) {
    size_t len = strlen(s);
    if (len < 4 || len > 36) return false;
    for (size_t i = 0; i < len; i++) {
        char c = s[i];
        if (!((c>='0'&&c<='9')||(c>='a'&&c<='f')||(c>='A'&&c<='F')||c=='-')) return false;
    }
    return true;
}
static bool streq(const char *a, const char *b) { return strcmp(a, b) == 0; }

const char *navee_cmd_validate(const navee_cmd_t *c) {
    if (!(c->seen & NAVEE_F_OP)) return "op missing";
    uint16_t allowed, required;
    const char *op = c->op;
    if (streq(op,"connect")||streq(op,"scan")||streq(op,"disconnect")||streq(op,"forgetAll")) { allowed = 0; required = 0; }
    else if (streq(op,"lock")||streq(op,"unlock")||streq(op,"cruiseOn")||streq(op,"cruiseOff")||streq(op,"readAll")) { allowed = 0; required = 0; }
    else if (streq(op,"read")||streq(op,"sub"))  { allowed = NAVEE_F_SVC|NAVEE_F_CHR; required = NAVEE_F_CHR; }
    else if (streq(op,"write")) { allowed = NAVEE_F_SVC|NAVEE_F_CHR|NAVEE_F_HEX|NAVEE_F_NORSP; required = NAVEE_F_CHR|NAVEE_F_HEX; }
    else if (streq(op,"pair"))  { allowed = NAVEE_F_CODE;  required = NAVEE_F_CODE; }
    else if (streq(op,"auth"))  { allowed = NAVEE_F_TOKEN; required = NAVEE_F_TOKEN; }
    else return "unknown op";

    if (c->seen & ~(uint16_t)(NAVEE_F_OP | allowed)) return "field not allowed for this op";
    if ((c->seen & required) != required) return "required field missing";
    if ((c->seen & NAVEE_F_SVC) && !is_uuid(c->svc)) return "invalid svc";
    if ((c->seen & NAVEE_F_CHR) && !is_uuid(c->chr)) return "invalid chr";
    if (c->seen & NAVEE_F_HEX) {
        size_t hl = strlen(c->hex);
        if (hl == 0 || (hl % 2) != 0 || hl > 40 || !is_hex(c->hex)) return "invalid hex (even length, max 20 bytes)";
    }
    if ((c->seen & NAVEE_F_CODE) && strlen(c->code) == 0) return "code must not be empty";
    if ((c->seen & NAVEE_F_TOKEN) && strlen(c->token) == 0) return "token must not be empty";
    return NULL;
}
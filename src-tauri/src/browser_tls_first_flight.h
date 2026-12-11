#ifndef TD_TLS_FIRST_FLIGHT_H
#define TD_TLS_FIRST_FLIGHT_H
#include <stddef.h>
#include <stdint.h>

// Independent implementation; split only a complete initial plaintext ClientHello.
// Return 0 for more bytes, 1 for unchanged forwarding, 2 for two valid TLS records.
// The caller preserves any bytes after the first record verbatim.
static inline size_t td_tls_u16(const uint8_t *p) {
    return ((size_t)p[0] << 8) | p[1];
}
static inline int td_tls_first_flight(const uint8_t *p, size_t n, size_t *record, size_t *split) {
    *record = *split = 0;
    if (!n) return 0;
    if (p[0] != 22) return 1;
    if (n < 5) return 0;
    if (p[1] != 3 || p[2] > 3) return 1;
    size_t len = td_tls_u16(p + 3);
    if (len < 4 || len > 16384) return 1;
    if (n < 5 + len) return 0;
    size_t end = 5 + len;
    if (p[5] != 1) return 1;
    size_t msg = ((size_t)p[6] << 16) | ((size_t)p[7] << 8) | p[8];
    if (msg != len - 4 || msg < 38) return 1;
    size_t i = 9 + 34; // legacy version and random
    if (i >= end) return 1;
    size_t k = p[i++];
    if (k > 32 || k > end - i) return 1;
    i += k;
    if (end - i < 2) return 1;
    k = td_tls_u16(p + i); i += 2;
    if (!k || k % 2 || k > end - i) return 1;
    i += k;
    if (i >= end) return 1;
    k = p[i++];
    if (!k || k > end - i) return 1;
    i += k;
    if (end - i < 2) return 1;
    k = td_tls_u16(p + i); i += 2;
    if (k != end - i) return 1;
    while (end - i >= 4) {
        size_t type = td_tls_u16(p + i), size = td_tls_u16(p + i + 2);
        i += 4;
        if (size > end - i) return 1;
        if (type == 0 && size >= 5) {
            size_t list = td_tls_u16(p + i);
            size_t name = td_tls_u16(p + i + 3);
            if (list != size - 2 || p[i + 2] != 0 || name != size - 5 || name < 2 || name > 253) return 1;
            for (size_t j = 0; j < name; j++) {
                uint8_t c = p[i + 5 + j];
                if (!((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '.' || c == '-')) return 1;
            }
            *record = end;
            *split = i + 5 + name / 2; // absolute position, inside the SNI
            return 2;
        }
        i += size;
    }
    return 1;
}
#endif

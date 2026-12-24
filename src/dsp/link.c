/* Copyright (c) 2026 Mathew Taylor — Licensed under GPL-3.0-only */
#if defined(__linux__) && !defined(_GNU_SOURCE)
#define _GNU_SOURCE            /* sched_setaffinity */
#endif
#include "link.h"

#include <pthread.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#ifdef _WIN32
#include <winsock2.h>
#include <afunix.h>
#include <windows.h>
typedef SOCKET sock_t;
#define NO_SOCK INVALID_SOCKET
#else
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <sched.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <unistd.h>
typedef int sock_t;
#define NO_SOCK (-1)
#endif

#define RETRY_MS 1000
#define WAVE_FRAMES 1400       /* frames between two waves: 32 a second */
#define OUT_CAP  (64 * 1024)
#define OUT_FULL (48 * 1024)   /* over this unsent, frames wait: the other end is slow */

typedef struct { int kind; uint64_t n; char text[LK_TEXT]; } lk_msg;

struct lk_link {
    char path[108];
    char session[24];
    /* audio -> link: the latest frame (seqlock) and a ring of messages */
    _Atomic uint32_t fseq;
    lk_frame frame;
    lk_msg ring[LK_RING];
    _Atomic uint32_t rw, rr;
    /* link -> audio: the info text (seqlock) */
    _Atomic uint32_t iseq;
    char info[LK_INFO];
    _Atomic int info_n;
    _Atomic int listen;        /* 1: the line input, not the mix */
    /* link thread */
    tp_t *tp;
    tp_state heard;
    int wave;                  /* the service wants the sound itself (the MilkDrop scene) */
    uint64_t wave_n;           /* the last one sent */
    pthread_t th;
    int th_on;
    _Atomic int quit;
    uint64_t sent_n;
    char out[OUT_CAP];
    size_t out_n;
};

/* ---------------------------------------------------------------- audio thread */
void lk_publish(lk_link *l, const lk_frame *f)
{
    if (!l) return;
    const uint32_t q = atomic_load_explicit(&l->fseq, memory_order_relaxed);
    atomic_store_explicit(&l->fseq, q + 1, memory_order_relaxed);
    atomic_thread_fence(memory_order_release);
    l->frame = *f;
    atomic_store_explicit(&l->fseq, q + 2, memory_order_release);
}

uint32_t lk_ctl_id(const char *v)
{
    uint32_t best = 0;
    if (!v) return 0;
    for (const char *p = v; *p;) {
        uint32_t id = 0;
        int digits = 0;
        while (*p >= '0' && *p <= '9' && digits < 9) { id = id * 10u + (uint32_t)(*p - '0'); p++; digits++; }
        if (*p == ':' && digits && id > best) best = id;
        while (*p && *p != ';') p++;
        if (*p == ';') p++;
    }
    return best;
}

int lk_push(lk_link *l, int kind, const char *text, uint64_t n)
{
    if (!l || !text) return 0;
    const uint32_t w = atomic_load_explicit(&l->rw, memory_order_relaxed);
    if (w - atomic_load_explicit(&l->rr, memory_order_acquire) >= LK_RING) return 0;
    lk_msg *m = &l->ring[w % LK_RING];
    m->kind = kind;
    m->n = n;
    size_t i = 0;
    for (; i + 1 < sizeof(m->text) && text[i]; i++) m->text[i] = text[i];
    m->text[i] = '\0';
    atomic_store_explicit(&l->rw, w + 1, memory_order_release);
    return 1;
}

int lk_info(lk_link *l, char *buf, int len)
{
    if (!l || !buf || len <= 0) return -1;
    for (int tries = 0; tries < 2; tries++) {
        const uint32_t a = atomic_load_explicit(&l->iseq, memory_order_acquire);
        if (a & 1u) continue;
        int n = atomic_load_explicit(&l->info_n, memory_order_relaxed);
        if (n > len - 1) n = len - 1;
        if (n < 0) n = 0;
        memcpy(buf, l->info, (size_t)n);
        atomic_thread_fence(memory_order_acquire);
        if (atomic_load_explicit(&l->iseq, memory_order_relaxed) == a) {
            buf[n] = '\0';
            return n;
        }
    }
    return -1;
}

/* ---------------------------------------------------------------- link thread */
int lk_pop(lk_link *l, int *kind, char *text, uint64_t *n)
{
    const uint32_t r = atomic_load_explicit(&l->rr, memory_order_relaxed);
    if (r == atomic_load_explicit(&l->rw, memory_order_acquire)) return 0;
    const lk_msg *m = &l->ring[r % LK_RING];
    *kind = m->kind;
    *n = m->n;
    memcpy(text, m->text, LK_TEXT);
    text[LK_TEXT - 1] = '\0';
    atomic_store_explicit(&l->rr, r + 1, memory_order_release);
    return 1;
}

int lk_read_frame(lk_link *l, lk_frame *f)
{
    const uint32_t a = atomic_load_explicit(&l->fseq, memory_order_acquire);
    if (a & 1u) return 0;
    *f = l->frame;
    atomic_thread_fence(memory_order_acquire);
    return atomic_load_explicit(&l->fseq, memory_order_relaxed) == a;
}

static int dbint(float v) { return v <= -120.0f ? -120 : v >= 0.0f ? 0 : (int)(v - 0.5f); }
static int byte255(float v) { return v <= 0.0f ? 0 : v >= 1.0f ? 255 : (int)(v * 255.0f + 0.5f); }

size_t lk_frame_json(const lk_frame *f, char *out, size_t cap)
{
    const int n = snprintf(out, cap, "{\"ev\":\"f\",\"n\":%llu,\"b\":%d,\"m\":%d,\"h\":%d,\"k\":%u,\"o\":%d,\"s\":%u,\"lb\":%d,\"lm\":%d,\"lh\":%d,\"bp\":%.4f,\"bpm\":%.2f,\"tn\":%llu,\"tb\":%.3f,\"tc\":%.2f,\"us\":%u}\n",
                           (unsigned long long)f->n, byte255(f->level[0]), byte255(f->level[1]), byte255(f->level[2]),
                           (unsigned)f->kicks, byte255(f->onset), (unsigned)f->hits, dbint(f->db[0]), dbint(f->db[1]), dbint(f->db[2]), f->beat < 0.0 ? -1.0 : f->beat, (double)f->bpm,
                           (unsigned long long)f->heard.beat_n, (double)f->heard.bpm, (double)f->heard.conf, (unsigned)f->cost_us);
    return n < 0 || (size_t)n >= cap ? 0 : (size_t)n;
}

size_t lk_wave_json(const uint8_t *w, uint64_t n, char *out, size_t cap)
{
    static const char B[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    const int head = snprintf(out, cap, "{\"ev\":\"w\",\"n\":%llu,\"v\":\"", (unsigned long long)n);
    if (head < 0 || (size_t)head + (TP_WAVE + 2) / 3 * 4 + 4 > cap) return 0;
    char *o = out + head;
    for (int i = 0; i < TP_WAVE; i += 3) {
        const int left = TP_WAVE - i;
        const uint32_t v = (uint32_t)w[i] << 16 | (left > 1 ? (uint32_t)w[i + 1] << 8 : 0u) | (left > 2 ? (uint32_t)w[i + 2] : 0u);
        *o++ = B[v >> 18];
        *o++ = B[v >> 12 & 63u];
        *o++ = left > 1 ? B[v >> 6 & 63u] : '=';
        *o++ = left > 2 ? B[v & 63u] : '=';
    }
    memcpy(o, "\"}\n", 4);
    return (size_t)(o - out) + 3;
}

int lk_wave_on(const lk_link *l) { return l && l->wave; }
int lk_listen(const lk_link *l) { return l ? atomic_load_explicit(&((lk_link *)(uintptr_t)l)->listen, memory_order_relaxed) : 0; }

/* text as a JSON string's inside: quotes, backslashes and controls escaped */
static size_t js_put(char *o, size_t cap, const char *s)
{
    size_t n = 0;
    for (; *s; s++) {
        const unsigned char c = (unsigned char)*s;
        char e[8];
        size_t en;
        if (c == '"' || c == '\\') { e[0] = '\\'; e[1] = (char)c; en = 2; }
        else if (c < 0x20) en = (size_t)snprintf(e, sizeof(e), "\\u%04x", c);
        else { e[0] = (char)c; en = 1; }
        if (n + en + 1 > cap) break;
        memcpy(o + n, e, en);
        n += en;
    }
    if (cap) o[n] = '\0';
    return n;
}

size_t lk_ctl_json(int kind, const char *text, uint64_t n, char *out, size_t cap)
{
    char e[LK_TEXT * 6 + 1];
    js_put(e, sizeof(e), text);
    const int w = kind == LK_CAST ? snprintf(out, cap, "{\"ev\":\"cast\",\"v\":\"%s\"}\n", e)
                                  : snprintf(out, cap, "{\"ev\":\"ctl\",\"n\":%llu,\"v\":\"%s\"}\n", (unsigned long long)n, e);
    return w < 0 || (size_t)w >= cap ? 0 : (size_t)w;
}

static int hex4(const char *p, unsigned *v)
{
    *v = 0;
    for (int i = 0; i < 4; i++) {
        const char c = p[i];
        const int d = c >= '0' && c <= '9' ? c - '0' : c >= 'a' && c <= 'f' ? c - 'a' + 10 : c >= 'A' && c <= 'F' ? c - 'A' + 10 : -1;
        if (d < 0) return 0;
        *v = *v * 16 + (unsigned)d;
    }
    return 1;
}

/* one JSON string at p (its opening quote), decoded into out; anything but ASCII becomes '?' (the OLED's font is
 * ASCII). Cut at cap. Returns what follows, or NULL. */
static const char *js_string(const char *p, char *out, size_t cap)
{
    size_t n = 0;
    if (*p++ != '"') return NULL;
    while (*p && *p != '"') {
        unsigned v = (unsigned char)*p;
        if (*p == '\\') {
            p++;
            switch (*p) {
            case 'n': case 't': case 'r': case 'b': case 'f': v = ' '; p++; break;
            case '"': case '\\': case '/': v = (unsigned char)*p++; break;
            case 'u':
                if (!hex4(p + 1, &v)) return NULL;
                p += 5;
                break;
            default: return NULL;
            }
        } else {
            if (v >= 0x80) while (((unsigned char)p[1] & 0xC0) == 0x80) p++;    /* the rest of a UTF-8 character */
            p++;
        }
        if (v < 0x20) v = ' ';
        if (v >= 0x7F) v = '?';
        if (n + 1 < cap) out[n++] = (char)v;
    }
    if (*p != '"') return NULL;
    out[n] = '\0';
    return p + 1;
}

static const char *ws(const char *p) { while (*p == ' ' || *p == '\t') p++; return p; }

/* the value of key in a flat JSON object, as text; 0 if it isn't there or the line isn't one */
static int js_get(const char *line, const char *key, char *out, size_t cap)
{
    out[0] = '\0';
    const char *p = ws(line);
    if (*p++ != '{') return 0;
    for (;;) {
        char k[16], skip[LK_LINE];
        p = ws(p);
        if (*p == '}') return 0;
        p = js_string(p, k, sizeof(k));
        if (!p || *(p = ws(p)) != ':') return 0;
        p = ws(p + 1);
        const int hit = !strcmp(k, key);
        char *to = hit ? out : skip;
        const size_t room = hit ? cap : sizeof(skip);
        if (*p == '"') { if (!(p = js_string(p, to, room))) return 0; }
        else {
            size_t n = 0;
            while (*p && *p != ',' && *p != '}' && *p != ' ') {
                if (*p == '{' || *p == '[') return 0;
                if (n + 1 < room) to[n++] = *p;
                p++;
            }
            if (!n) return 0;
            to[n] = '\0';
        }
        if (hit) return 1;
        p = ws(p);
        if (*p++ != ',') return 0;
    }
}

void lk_feed(lk_link *l, const char *line)
{
    char cmd[16], val[LK_INFO];
    if (!js_get(line, "cmd", cmd, sizeof(cmd)) || !js_get(line, "val", val, sizeof(val))) return;
    if (!strcmp(cmd, "wave")) { l->wave = val[0] == '1'; return; }
    if (!strcmp(cmd, "listen")) { atomic_store_explicit(&l->listen, val[0] == '1', memory_order_relaxed); return; }
    if (strcmp(cmd, "info") != 0) return;
    const uint32_t q = atomic_load_explicit(&l->iseq, memory_order_relaxed);
    atomic_store_explicit(&l->iseq, q + 1, memory_order_relaxed);
    atomic_thread_fence(memory_order_release);
    const size_t n = strlen(val);
    memcpy(l->info, val, n);
    atomic_store_explicit(&l->info_n, (int)n, memory_order_relaxed);
    atomic_store_explicit(&l->iseq, q + 2, memory_order_release);
}

static void out_add(lk_link *l, const char *s, size_t n)
{
    if (n && l->out_n + n <= sizeof(l->out)) {
        memcpy(l->out + l->out_n, s, n);
        l->out_n += n;
    }
}

/* what is due now, appended to out */
static void collect(lk_link *l)
{
    char t[LK_TEXT * 6 + 128];
    int kind;
    uint64_t n;
    char text[LK_TEXT];
    while (l->out_n < OUT_FULL && lk_pop(l, &kind, text, &n)) out_add(l, t, lk_ctl_json(kind, text, n, t, sizeof(t)));
    lk_frame f;
    if (l->out_n < OUT_FULL && lk_read_frame(l, &f) && f.n != l->sent_n) {
        l->sent_n = f.n;
        f.heard = l->heard;
        out_add(l, t, lk_frame_json(&f, t, sizeof(t)));
        if (l->wave && f.n - l->wave_n >= WAVE_FRAMES) {
            uint8_t w[TP_WAVE];
            char j[TP_WAVE / 3 * 4 + 64];
            const uint64_t at = tp_wave(l->tp, w);
            l->wave_n = f.n;
            if (at) out_add(l, j, lk_wave_json(w, at, j, sizeof(j)));
        }
    }
}

static void out_sent(lk_link *l, size_t n)
{
    if (n >= l->out_n) { l->out_n = 0; return; }
    memmove(l->out, l->out + n, l->out_n - n);
    l->out_n -= n;
}

/* ---------------------------------------------------------------- the socket */
static void nap(int ms)
{
#ifdef _WIN32
    Sleep((DWORD)ms);
#else
    struct timespec ts = { ms / 1000, (long)(ms % 1000) * 1000000L };
    nanosleep(&ts, NULL);
#endif
}

static void sock_close(sock_t s)
{
#ifdef _WIN32
    closesocket(s);
#else
    close(s);
#endif
}

static int would_block(void)
{
#ifdef _WIN32
    return WSAGetLastError() == WSAEWOULDBLOCK;
#else
    return errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR;
#endif
}

static sock_t sock_open(const char *path)
{
    struct sockaddr_un a;
    memset(&a, 0, sizeof(a));
    a.sun_family = AF_UNIX;
    snprintf(a.sun_path, sizeof(a.sun_path), "%s", path);
    sock_t s = socket(AF_UNIX, SOCK_STREAM, 0);
    if (s == NO_SOCK) return s;
#ifdef _WIN32
    if (connect(s, (struct sockaddr *)&a, (int)sizeof(a)) != 0) { sock_close(s); return NO_SOCK; }
    u_long on = 1;
    ioctlsocket(s, (long)FIONBIO, &on);
#else
    /* close-on-exec: the host starts other programs. Non-blocking first: a listener with a full backlog can't hold us. */
    fcntl(s, F_SETFD, FD_CLOEXEC);
    fcntl(s, F_SETFL, fcntl(s, F_GETFL) | O_NONBLOCK);
    if (connect(s, (struct sockaddr *)&a, (socklen_t)sizeof(a)) != 0) { sock_close(s); return NO_SOCK; }
#endif
    return s;
}

static void *link_main(void *arg)
{
    lk_link *l = arg;
    sock_t s = NO_SOCK;
    char in[LK_LINE];
    size_t in_n = 0;
    int skip = 0;
#ifdef __linux__
    /* Off the realtime class and off core 3 (the SPI audio core), first thing. */
    struct sched_param sp = { .sched_priority = 0 };
    sched_setscheduler(0, SCHED_OTHER, &sp);
    cpu_set_t set;
    CPU_ZERO(&set);
    CPU_SET(0, &set); CPU_SET(1, &set); CPU_SET(2, &set);
    sched_setaffinity(0, sizeof(set), &set);
#endif
#ifdef _WIN32
    WSADATA wd;
    WSAStartup(MAKEWORD(2, 2), &wd);
#endif
    while (!atomic_load_explicit(&l->quit, memory_order_acquire)) {
        tp_run(l->tp, &l->heard);             /* the music's beat: aubio, on what the audio thread has put by */
        if (s == NO_SOCK) {
            s = sock_open(l->path);
            if (s == NO_SOCK) {
                for (int w = 0; w < RETRY_MS && !atomic_load_explicit(&l->quit, memory_order_acquire); w += 50) { nap(50); tp_run(l->tp, &l->heard); }
                continue;
            }
            in_n = 0;
            skip = 0;
            l->out_n = 0;
            l->wave = 0;                      /* the service asks again */
            char t[96];
            const int n = snprintf(t, sizeof(t), "{\"ev\":\"hello\",\"session\":\"%s\"}\n", l->session);
            if (n > 0) out_add(l, t, (size_t)n);
        }
        int dead = 0;
        collect(l);
        while (!dead && l->out_n) {
#ifdef _WIN32
            const long w = send(s, l->out, (int)l->out_n, 0);
#else
            const long w = (long)send(s, l->out, l->out_n, MSG_NOSIGNAL);    /* never SIGPIPE: it would end Move */
#endif
            if (w <= 0) { dead = !would_block(); break; }
            out_sent(l, (size_t)w);
        }
#ifdef _WIN32
        WSAPOLLFD pf = { .fd = s, .events = (SHORT)(POLLRDNORM | (l->out_n ? POLLWRNORM : 0)) };
        if (!dead) WSAPoll(&pf, 1, LK_FRAME_MS);
#else
        struct pollfd pf = { .fd = s, .events = (short)(POLLIN | (l->out_n ? POLLOUT : 0)) };
        if (!dead) poll(&pf, 1, LK_FRAME_MS);
#endif
        for (int reads = 0; !dead && reads < 16; reads++) {
            char chunk[2048];
            const long r = (long)recv(s, chunk, sizeof(chunk), 0);
            if (r == 0) { dead = 1; break; }
            if (r < 0) { dead = !would_block(); break; }
            for (long i = 0; i < r; i++) {
                if (chunk[i] == '\n') {
                    in[in_n] = '\0';
                    if (!skip && in_n) lk_feed(l, in);
                    in_n = 0;
                    skip = 0;
                } else if (in_n + 1 < sizeof(in)) in[in_n++] = chunk[i];
                else skip = 1;
            }
        }
        if (dead) { sock_close(s); s = NO_SOCK; nap(100); }
    }
    if (s != NO_SOCK) sock_close(s);
#ifdef _WIN32
    WSACleanup();
#endif
    return NULL;
}

/* ---------------------------------------------------------------- life */
lk_link *lk_new(const char *path)
{
    lk_link *l = calloc(1, sizeof(*l));
    if (!l) return NULL;
    const char *env = getenv("TINYVISUALS_SOCK");
    snprintf(l->path, sizeof(l->path), "%s", env && env[0] ? env : path);
    /* one per time the module is opened: the service tells a new session from its own restart by it */
    struct timespec ts;
    timespec_get(&ts, TIME_UTC);
    snprintf(l->session, sizeof(l->session), "%08lx%08lx", (unsigned long)ts.tv_sec & 0xFFFFFFFFul,
             (unsigned long)(((uint64_t)ts.tv_nsec ^ (uint64_t)(uintptr_t)l) & 0xFFFFFFFFul));
    return l;
}

void lk_tempo(lk_link *l, tp_t *t) { if (l) l->tp = t; }

int lk_start(lk_link *l)
{
    if (!l || pthread_create(&l->th, NULL, link_main, l) != 0) return -1;
    l->th_on = 1;
    return 0;
}

void lk_free(lk_link *l)
{
    if (!l) return;
    atomic_store_explicit(&l->quit, 1, memory_order_release);
    if (l->th_on) pthread_join(l->th, NULL);
    free(l);
}

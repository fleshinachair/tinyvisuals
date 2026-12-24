/* Copyright (c) 2026 Mathew Taylor — Licensed under GPL-3.0-only */
/*
 * The link to the service (sidecar/): a Unix socket, newline-delimited JSON both ways. The service listens on
 * LK_SOCKET and always runs; we connect while the module is loaded and try again every second when it isn't
 * there. The same pattern as TinyKaraoke's link.c, cut down.
 *
 * THREADS
 *   Audio thread: lk_publish, lk_push, lk_info. No allocation, locks or I/O.
 *   Link thread:  the socket; reads the frame (seqlock) and the ring; writes the info text (seqlock).
 *
 * FROM US   hello {session}
 *           f {n, b, m, h, k, o, s, lb, lm, lh, bp, bpm, tn, tb, tc, us}   at most every LK_FRAME_MS: n = frames heard (the audio clock),
 *                                                b/m/h = levels 0-255, k = kicks so far, o = onset 0-255,
 *                                                bp = beats since Move's Start (-1 stopped), bpm,
 *                                                tn/tb/tc = the music's own last beat (frames, 0 none), its tempo
 *                                                (0 not sure) and aubio's confidence (tempo.h)
 *           ctl {n, v}    what ui.js asked for, as text (`burst 3 1 100`, `delay 10`, `flash`, `move 4 1`)
 *           w {n, v}      only while wave is on, about 30 a second: the last TP_WAVE samples (tp_wave), base64, up to frame n
 *           cast {v}      find | start:<n> | stop
 * TO US     wave {val}    1 on, 0 off (off again when the service goes)
 *           listen {val}  what to listen to: 0 the Move's mix, 1 its line input (plugin.c jack); it stays when the service goes
 *           info {val}    one line of text the service made for ui.js (it reads it as get_param("info"))
 */
#ifndef TINYVISUALS_LINK_H
#define TINYVISUALS_LINK_H

#include <stddef.h>
#include <stdint.h>

#include "tempo.h"

#define LK_SOCKET   "/tmp/tinyvisuals.sock"   /* or $TINYVISUALS_SOCK */
#define LK_RING     64
#define LK_TEXT     256                       /* a control line: ui.js resends what wasn't seen, so it can be long */
#define LK_INFO     768
#define LK_LINE     2048                      /* longest line to us; a longer one is thrown away */
#define LK_FRAME_MS 10

enum { LK_CTL = 1, LK_CAST };

typedef struct {
    uint64_t n;
    float    level[3];      /* 0..1 */
    float    onset;         /* 0..1 */
    uint32_t kicks;
    uint32_t hits;          /* the middle band's hits so far (analysis.h) */
    float    db[3];         /* each band's power, dB of full scale */
    double   beat;          /* beats since Start, < 0: stopped */
    float    bpm;
    uint32_t cost_us;       /* our slowest block lately */
    tp_state heard;         /* the music's own beat (tempo.h): the link thread fills it in */
} lk_frame;

typedef struct lk_link lk_link;

lk_link *lk_new(const char *path);
void     lk_tempo(lk_link *l, tp_t *t);  /* before lk_start: the link thread runs the tempo tracker */
int      lk_start(lk_link *l);           /* the thread; 0 = running */
void     lk_free(lk_link *l);            /* stops and joins it */

/* audio thread */
void lk_publish(lk_link *l, const lk_frame *f);
int  lk_push(lk_link *l, int kind, const char *text, uint64_t n);   /* 0: the ring is full */
int  lk_info(lk_link *l, char *buf, int len);                       /* bytes, or -1 (being written: ask again) */
int  lk_listen(const lk_link *l);                                   /* what the service wants heard: 1 the line input */

/* The highest id in a control line, "id:command;id:command;..." (0 if none). Audio thread safe.
 *
 * The overtake set_param is fire-and-forget through one shared slot, and a write can overwrite one the shim
 * hasn't taken yet. So ui.js numbers its commands and sends every one not seen yet; it learns what was seen
 * from this id (plugin.c returns it in "meter"), and the service drops ids it has done already. */
uint32_t lk_ctl_id(const char *line);

/* the link thread's parts, for the tests */
int    lk_pop(lk_link *l, int *kind, char *text, uint64_t *n);
int    lk_read_frame(lk_link *l, lk_frame *f);                      /* 0: torn, try again */
size_t lk_frame_json(const lk_frame *f, char *out, size_t cap);
size_t lk_wave_json(const uint8_t *w, uint64_t n, char *out, size_t cap);     /* w: TP_WAVE bytes */
int    lk_wave_on(const lk_link *l);
size_t lk_ctl_json(int kind, const char *text, uint64_t n, char *out, size_t cap);
void   lk_feed(lk_link *l, const char *line);

#endif

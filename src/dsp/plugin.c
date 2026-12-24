/* Copyright (c) 2026 Mathew Taylor — Licensed under GPL-3.0-only */
/*
 * TinyVisuals' DSP: the only file with Schwung headers.
 *
 * The overtake shim loads this as an AUDIO FX (move_audio_fx_init_v2), and because module.json declares
 * capabilities.end_of_chain it runs on the final mix, Move's own tracks and Schwung's slots together
 * (schwung_shim.c, "End-of-chain overtake FX"). It must NOT also export move_plugin_init_v2: the shim tries
 * the generator first and would never ask for the FX (scripts/build.sh checks).
 *
 * process_block listens and leaves the audio as it is. Every entry point runs on the SPI audio thread, except
 * create_instance / destroy_instance, which the shim runs on its worker (load and free are queued there).
 */
#if defined(__linux__) && !defined(_GNU_SOURCE)
#define _GNU_SOURCE
#endif
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#include "audio_fx_api_v2.h"
#include "analysis.h"
#include "link.h"
#include "tempo.h"

#define COST_HOLD_BLOCKS 1378      /* ~4 s: how long the slowest block is remembered */

typedef struct {
    vis_an an;
    lk_link *lk;
    tp_t *tp;                      /* the music's own beat (aubio): written here, run on the link thread */
    uint32_t cost_max, cost_shown;
    int cost_age;
    int from_jack;                 /* the last block was the line input's */
    uint32_t ctl_seen;             /* the highest control id seen: ui.js reads it back in "meter" */
} inst_t;

static const host_api_v1_t *g_host;

static uint64_t now_us(void)
{
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);      /* vDSO: no syscall */
    return (uint64_t)t.tv_sec * 1000000u + (uint64_t)t.tv_nsec / 1000u;
}

static void *create_instance(const char *module_dir, const char *config_json)
{
    (void)module_dir;
    (void)config_json;
    inst_t *s = calloc(1, sizeof(*s));
    if (!s) return NULL;
    const double sr = g_host && g_host->sample_rate > 0 ? (double)g_host->sample_rate : 44100.0;
    vis_init(&s->an, sr);
    s->tp = tp_new(sr);
    s->lk = lk_new(LK_SOCKET);
    lk_tempo(s->lk, s->tp);
    if (s->lk) lk_start(s->lk);
    return s;
}

static void destroy_instance(void *instance)
{
    inst_t *s = instance;
    if (!s) return;
    lk_free(s->lk);                /* (joins the link thread, which runs the tempo tracker: then it can go) */
    tp_free(s->tp);
    free(s);
}

/* The Move's input as it comes in: its line input, or its microphone with nothing plugged in there. The shim puts
 * it back in the mailbox before each block (schwung_shim.c, "Restore raw hardware audio_in": from Schwung 1.10),
 * but writes the mix over it after that while its own "resample bridge" is on: ui.js says so. NULL: a host without. */
static const int16_t *jack(int frames)
{
    if (!g_host || !g_host->mapped_memory || g_host->audio_in_offset <= 0 || frames > g_host->frames_per_block) return NULL;
    return (const int16_t *)(const void *)(g_host->mapped_memory + g_host->audio_in_offset);
}

static void process_block(void *instance, int16_t *audio_inout, int frames)
{
    inst_t *s = instance;
    if (!s || !audio_inout || frames <= 0) return;
    const uint64_t t0 = now_us();
    const int16_t *in = lk_listen(s->lk) ? jack(frames) : NULL;     /* heard only: what goes out stays the mix */
    if (!!in != s->from_jack) {
        s->from_jack = !!in;
        vis_source(&s->an, in ? VIS_FLOOR_IN : VIS_FLOOR);
    }
    if (!in) in = audio_inout;
    vis_block(&s->an, in, frames);
    tp_write(s->tp, in, frames, s->an.frames);            /* a copy for the tempo tracker: nothing else here */

    lk_frame f;
    f.n = s->an.frames;
    f.level[0] = s->an.level[0];
    f.level[1] = s->an.level[1];
    f.level[2] = s->an.level[2];
    f.onset = s->an.onset;
    f.kicks = s->an.kicks;
    f.hits = s->an.hits;
    f.db[0] = s->an.db[0];
    f.db[1] = s->an.db[1];
    f.db[2] = s->an.db[2];
    /* both appended to the host API over time: an older host leaves them NULL */
    f.beat = g_host && g_host->get_beat_position ? g_host->get_beat_position() : -1.0;
    f.bpm = g_host && g_host->get_bpm ? g_host->get_bpm() : 0.0f;
    f.cost_us = s->cost_shown;
    lk_publish(s->lk, &f);

    const uint32_t us = (uint32_t)(now_us() - t0);
    if (us > s->cost_max) s->cost_max = us;
    if (++s->cost_age >= COST_HOLD_BLOCKS) {
        s->cost_shown = s->cost_max;
        s->cost_max = 0;
        s->cost_age = 0;
    } else if (s->cost_max > s->cost_shown) s->cost_shown = s->cost_max;
}

static void set_param(void *instance, const char *key, const char *val)
{
    inst_t *s = instance;
    if (!s || !key || !val) return;
    if (!strcmp(key, "ctl")) {
        const uint32_t id = lk_ctl_id(val);
        /* ui.js numbers its commands and sends again those not seen (link.h); it reads this back in "meter".
         * With the ring full the line is not seen, and comes again. */
        if (lk_push(s->lk, LK_CTL, val, s->an.frames) && id) s->ctl_seen = id;
    }
    else if (!strcmp(key, "cast")) lk_push(s->lk, LK_CAST, val, s->an.frames);
}

static int get_param(void *instance, const char *key, char *buf, int buf_len)
{
    inst_t *s = instance;
    if (!s || !key || !buf || buf_len <= 0) return -1;
    if (!strcmp(key, "meter")) {
        /* levels 0-255 x3, kicks, onset 0-255, beats (-1 stopped), bpm, slowest block us, control id seen */
        const double bp = g_host && g_host->get_beat_position ? g_host->get_beat_position() : -1.0;
        const double bpm = g_host && g_host->get_bpm ? (double)g_host->get_bpm() : 0.0;
        const int n = snprintf(buf, (size_t)buf_len, "%d %d %d %u %d %.3f %.2f %u %u",
                               (int)(s->an.level[0] * 255.0f), (int)(s->an.level[1] * 255.0f), (int)(s->an.level[2] * 255.0f),
                               (unsigned)s->an.kicks, (int)(s->an.onset * 255.0f), bp < 0.0 ? -1.0 : bp, bpm,
                               (unsigned)s->cost_shown, (unsigned)s->ctl_seen);
        return n < 0 || n >= buf_len ? -1 : n;
    }
    if (!strcmp(key, "info")) return lk_info(s->lk, buf, buf_len);
    if (!strcmp(key, "state")) { buf[0] = '\0'; return 0; }     /* nothing to save: "none", not "no answer" */
    if (!strcmp(key, "module_id")) {                             /* Schwung Manager's Remote UI: this tool's web_ui.html */
        const int n = snprintf(buf, (size_t)buf_len, "tinyvisuals");
        return n < 0 || n >= buf_len ? -1 : n;
    }
    return -1;
}

static audio_fx_api_v2_t g_api = {
    .api_version = AUDIO_FX_API_VERSION_2,
    .create_instance = create_instance,
    .destroy_instance = destroy_instance,
    .process_block = process_block,
    .set_param = set_param,
    .get_param = get_param,
    .on_midi = NULL,
};

__attribute__((visibility("default"))) audio_fx_api_v2_t *move_audio_fx_init_v2(const host_api_v1_t *host)
{
    g_host = host;
    return &g_api;
}

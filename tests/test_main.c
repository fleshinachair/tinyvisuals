/* Copyright (c) 2026 Mathew Taylor — Licensed under GPL-3.0-only */
/*
 * Host-native tests of the DSP's parts that don't need Schwung: the analyser (analysis.c), the link's
 * pieces (link.c) without its thread or socket, and the tempo tracker (tempo.c, aubio).
 */
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "analysis.h"
#include "link.h"
#include "tempo.h"

#ifndef M_PI
#define M_PI 3.14159265358979323846
#endif

static int failures;
#define CHECK(c, ...) do { if (!(c)) { failures++; printf("FAIL %s:%d: ", __FILE__, __LINE__); printf(__VA_ARGS__); printf("\n"); } } while (0)

#define SR 44100
#define BLOCK 128

static unsigned rng = 12345;
static double noise(void) { rng = rng * 1103515245u + 12345u; return ((double)((rng >> 8) & 0xFFFF) / 32768.0) - 1.0; }

static int16_t s16(double x) { x *= 32767.0; return (int16_t)(x > 32767 ? 32767 : x < -32768 ? -32768 : x); }

/* Kicks: a 60 Hz thump (50 ms decay) every 500 ms from 250 ms, with hi-hats (10 ms of noise) between, and a
 * quiet 1 kHz pad under it all. Every kick is found, within 20 ms of where it starts; no hi-hat is one. */
static void test_kicks(void)
{
    static vis_an a;
    vis_init(&a, SR);
    const int total = 4 * SR, nk = 8;
    int16_t buf[2 * BLOCK];
    double found[32];
    int nf = 0;
    uint32_t kicks = a.kicks;
    for (int at = 0; at < total; at += BLOCK) {
        for (int i = 0; i < BLOCK; i++) {
            const double t = (double)(at + i) / SR;
            double x = 0.05 * sin(2 * M_PI * 1000 * t);
            const double tk = fmod(t - 0.25 + 10, 0.5);
            if (t >= 0.25) x += 0.5 * exp(-tk / 0.05) * sin(2 * M_PI * 60 * tk);
            if (fmod(t + 10, 0.25) < 0.01 && fmod(t, 0.5) < 0.25) x += 0.15 * noise();   /* hats between kicks */
            buf[2 * i] = buf[2 * i + 1] = s16(x);
        }
        vis_block(&a, buf, BLOCK);
        if (a.kicks != kicks) {
            if (nf < 32) found[nf++] = (double)(at + BLOCK) / SR;
            kicks = a.kicks;
        }
    }
    CHECK(nf == nk, "kicks found %d, want %d", nf, nk);
    for (int i = 0; i < nf && i < nk; i++) {
        const double want = 0.25 + 0.5 * i, late = found[i] - want;
        CHECK(late >= 0 && late < 0.020, "kick %d found at %.4f s, it starts at %.3f s", i, found[i], want);
    }
    const int blocks = (total + BLOCK - 1) / BLOCK;
    CHECK(a.frames == (uint64_t)blocks * BLOCK, "frames %llu", (unsigned long long)a.frames);
}

/* Hits: a snare roll (a 900 Hz crack with noise, 20 ms decay) in 8ths, then 16ths, then 32nds at 120 bpm, over
 * kicks on the beat: each hit counts (within one), and the kicks alone don't. */
static void test_hits(void)
{
    static vis_an a;
    vis_init(&a, SR);
    int16_t buf[2 * BLOCK];
    const double gaps[3] = { 0.25, 0.125, 0.0625 };
    int counts[4] = { 0 };
    uint32_t hits = a.hits;
    for (int at = 0; at < 8 * SR; at += BLOCK) {
        const double t0 = (double)at / SR;
        const int part = t0 < 2 ? 0 : t0 < 4 ? 1 : t0 < 6 ? 2 : 3;     /* the last 2 s: the kicks alone */
        for (int i = 0; i < BLOCK; i++) {
            const double t = (double)(at + i) / SR, tk = fmod(t + 10, 0.5);
            double x = 0.5 * exp(-tk / 0.05) * sin(2 * M_PI * 60 * tk);
            if (part < 3 && t >= 0.3) {
                const double th = fmod(t - 0.3 + 10, gaps[part]);
                x += exp(-th / 0.02) * (0.25 * sin(2 * M_PI * 900 * th) + 0.1 * noise());
            }
            buf[2 * i] = buf[2 * i + 1] = s16(x);
        }
        vis_block(&a, buf, BLOCK);
        counts[part] += (int)(a.hits - hits);
        hits = a.hits;
    }
    /* 8ths from 0.3 s: 7 in the first 2 s; then 16 and 32 */
    CHECK(abs(counts[0] - 7) <= 1, "8ths: %d hits, want 7", counts[0]);
    CHECK(abs(counts[1] - 16) <= 1, "16ths: %d hits, want 16", counts[1]);
    CHECK(abs(counts[2] - 32) <= 2, "32nds: %d hits, want 32", counts[2]);
    CHECK(counts[3] <= 1, "kicks alone: %d hits", counts[3]);
    CHECK(a.db[0] < 0 && a.db[0] > -80 && a.db[2] < a.db[0], "the bands in dB (the bass between two kicks): %.1f %.1f", a.db[0], a.db[2]);
}

/* An input's hiss (-80 dB): nothing, where the mix's own rules would scale it up to full; then a tune in it, heard
 * at once, though what played before was far louder; and the counts go on. */
static void test_source(void)
{
    static vis_an a;
    int16_t buf[2 * BLOCK];
    float hiss[2] = { 0, 0 };
    for (int in = 0; in < 2; in++) {
        vis_init(&a, SR);
        for (int at = 0; at < 2 * SR; at += BLOCK) {
            for (int i = 0; i < BLOCK; i++) buf[2 * i] = buf[2 * i + 1] = s16(0.9 * sin(2 * M_PI * 60 * (double)(at + i) / SR));
            vis_block(&a, buf, BLOCK);
        }
        const uint64_t n = a.frames;
        if (in) vis_source(&a, VIS_FLOOR_IN);
        const uint32_t k = a.kicks, h = a.hits;
        for (int at = 0; at < 60 * SR; at += BLOCK) {
            for (int i = 0; i < BLOCK; i++) buf[2 * i] = buf[2 * i + 1] = (int16_t)(noise() > 0 ? 2 : -2);
            vis_block(&a, buf, BLOCK);
        }
        for (int b = 0; b < 3; b++) if (a.level[b] > hiss[in]) hiss[in] = a.level[b];
        CHECK(a.frames > n, "the count goes on");
        if (in) CHECK(a.kicks == k && a.hits == h, "no kicks or hits in hiss: %u %u", a.kicks - k, a.hits - h);
    }
    CHECK(hiss[1] < 0.05f && hiss[0] > 0.25f, "hiss reads %.2f as an input, %.2f as the mix", hiss[1], hiss[0]);
    vis_source(&a, VIS_FLOOR_IN);
    for (int at = 0; at < SR; at += BLOCK) {
        for (int i = 0; i < BLOCK; i++) buf[2 * i] = buf[2 * i + 1] = s16(0.03 * sin(2 * M_PI * 60 * (double)(at + i) / SR));
        vis_block(&a, buf, BLOCK);
    }
    CHECK(a.level[0] > 0.9f, "a quiet tune after a loud one, a second in: %.2f", a.level[0]);
}

/* One tone: the band it is in reads near the top, the others near nothing. */
static void tone_levels(double hz, float lv[3])
{
    static vis_an a;
    vis_init(&a, SR);
    int16_t buf[2 * BLOCK];
    for (int at = 0; at < SR; at += BLOCK) {
        for (int i = 0; i < BLOCK; i++) buf[2 * i] = buf[2 * i + 1] = s16(0.3 * sin(2 * M_PI * hz * (double)(at + i) / SR));
        vis_block(&a, buf, BLOCK);
    }
    memcpy(lv, a.level, sizeof(a.level));
}

static void test_bands(void)
{
    static const double hz[3] = { 60, 700, 8000 };
    for (int b = 0; b < 3; b++) {
        float lv[3];
        tone_levels(hz[b], lv);
        for (int o = 0; o < 3; o++) {
            if (o == b) CHECK(lv[o] > 0.85f, "%.0f Hz: its band %d reads %.2f", hz[b], o, lv[o]);
            else CHECK(lv[o] < 0.25f, "%.0f Hz: band %d reads %.2f", hz[b], o, lv[o]);
        }
    }
    /* silence reads 0 everywhere, and is not a kick */
    static vis_an a;
    vis_init(&a, SR);
    int16_t z[2 * BLOCK] = { 0 };
    for (int i = 0; i < 200; i++) vis_block(&a, z, BLOCK);
    CHECK(a.level[0] == 0 && a.level[1] == 0 && a.level[2] == 0 && a.kicks == 0, "silence: %.2f %.2f %.2f, %u kicks",
          a.level[0], a.level[1], a.level[2], (unsigned)a.kicks);
}

/* the same tune quieter (Move's volume knob): the level hardly moves once the reference has followed it down */
static void test_volume(void)
{
    static vis_an a;
    vis_init(&a, SR);
    int16_t buf[2 * BLOCK];
    double amp = 0.5;
    float loud = 0;
    const int quieter = 10 * SR / BLOCK;
    for (int k = 0, at = 0; at < 40 * SR; k++, at += BLOCK) {
        if (k == quieter) { loud = a.level[0]; amp = 0.5 / 8; }             /* -18 dB */
        for (int i = 0; i < BLOCK; i++) buf[2 * i] = buf[2 * i + 1] = s16(amp * sin(2 * M_PI * 60 * (double)(at + i) / SR));
        vis_block(&a, buf, BLOCK);
    }
    CHECK(loud > 0.9f && fabsf(a.level[0] - loud) < 0.1f, "after -18 dB and 30 s the bass reads %.2f, it read %.2f", a.level[0], loud);
}

static void test_link(void)
{
    lk_link *l = lk_new("unused.sock");                                     /* no thread: nothing is opened */
    CHECK(l != NULL, "lk_new");
    if (!l) return;

    lk_frame f = { .n = 441, .level = { 1.0f, 0.5f, 0.0f }, .onset = 0.25f, .kicks = 3, .hits = 9, .db = { -6.4f, -20.0f, -200.0f }, .beat = 4.5, .bpm = 120, .cost_us = 37 }, g;
    lk_publish(l, &f);
    CHECK(lk_read_frame(l, &g) && g.n == 441 && g.kicks == 3 && g.beat == 4.5, "the frame read back");
    char t[2048];
    lk_frame_json(&g, t, sizeof(t));
    CHECK(strstr(t, "\"ev\":\"f\"") && strstr(t, "\"n\":441") && strstr(t, "\"b\":255") && strstr(t, "\"k\":3")
          && strstr(t, "\"bpm\":120") && t[strlen(t) - 1] == '\n', "frame json: %s", t);
    CHECK(strstr(t, "\"s\":9") && strstr(t, "\"lb\":-6,") && strstr(t, "\"lm\":-20,") && strstr(t, "\"lh\":-120,"), "frame json, hits and dB: %s", t);

    /* the ring: in order, a long line cut, full at LK_RING */
    char text[LK_TEXT];
    int kind;
    uint64_t n;
    CHECK(lk_push(l, LK_CTL, "1:burst 7 3 100", 99), "push");
    CHECK(lk_push(l, LK_CAST, "find", 100), "push");
    CHECK(lk_pop(l, &kind, text, &n) && kind == LK_CTL && n == 99 && !strcmp(text, "1:burst 7 3 100"), "pop 1: %s", text);
    CHECK(lk_pop(l, &kind, text, &n) && kind == LK_CAST && !strcmp(text, "find"), "pop 2: %s", text);
    CHECK(!lk_pop(l, &kind, text, &n), "empty");
    char longer[400];
    memset(longer, 'x', sizeof(longer) - 1);
    longer[sizeof(longer) - 1] = '\0';
    lk_push(l, LK_CTL, longer, 0);
    CHECK(lk_pop(l, &kind, text, &n) && strlen(text) == LK_TEXT - 1, "a long line cut to %d", (int)strlen(text));
    int pushed = 0;
    while (pushed < 1000 && lk_push(l, LK_CTL, "x", 0)) pushed++;
    CHECK(pushed == LK_RING, "the ring took %d, holds %d", pushed, LK_RING);
    while (lk_pop(l, &kind, text, &n)) {}

    lk_ctl_json(LK_CTL, "say \"hi\"\\", 7, t, sizeof(t));
    CHECK(!strcmp(t, "{\"ev\":\"ctl\",\"n\":7,\"v\":\"say \\\"hi\\\"\\\\\"}\n"), "ctl json: %s", t);
    lk_ctl_json(LK_CAST, "start:2", 0, t, sizeof(t));
    CHECK(!strcmp(t, "{\"ev\":\"cast\",\"v\":\"start:2\"}\n"), "cast json: %s", t);

    /* the info line from the service; not ASCII becomes '?'; anything else is ignored */
    char info[LK_INFO];
    CHECK(lk_info(l, info, sizeof(info)) == 0, "no info yet");
    lk_feed(l, "{\"cmd\":\"info\",\"val\":\"4|Living Room \\u00e9|http://x|GL2|200|0|0|0.5|A;B\"}");
    const int got = lk_info(l, info, sizeof(info));
    CHECK(got > 0 && !strncmp(info, "4|Living Room ?|http://x|GL2|200|0|0|0.5|A;B", (size_t)got), "info: %.*s", got, info);
    CHECK(!lk_wave_on(l), "no waves until asked");
    lk_feed(l, "{\"cmd\":\"wave\",\"val\":\"1\"}");
    CHECK(lk_wave_on(l), "waves on");
    lk_feed(l, "{\"cmd\":\"wave\",\"val\":\"0\"}");
    CHECK(!lk_wave_on(l), "waves off");
    CHECK(!lk_listen(l) && !lk_listen(NULL), "the mix, until told");
    lk_feed(l, "{\"cmd\":\"listen\",\"val\":\"1\"}");
    CHECK(lk_listen(l), "the line input");
    lk_feed(l, "{\"cmd\":\"listen\",\"val\":\"0\"}");
    CHECK(!lk_listen(l), "the mix again");
    uint8_t w[TP_WAVE];
    for (int i = 0; i < TP_WAVE; i++) w[i] = (uint8_t)i;
    char wj[TP_WAVE / 3 * 4 + 64];
    const size_t wn = lk_wave_json(w, 12345, wj, sizeof(wj));
    /* 1024 bytes are 1368 characters, the last two padding; 00 01 02 is AAEC, and the last byte, ff, is /w== */
    CHECK(wn == strlen("{\"ev\":\"w\",\"n\":12345,\"v\":\"\"}\n") + 1368 && strlen(wj) == wn && !strncmp(wj, "{\"ev\":\"w\",\"n\":12345,\"v\":\"AAEC", 29)
          && !strcmp(wj + wn - 7, "/w==\"}\n"), "wave json (%d): %.40s ... %s", (int)wn, wj, wj + (wn > 12 ? wn - 12 : 0));
    CHECK(lk_wave_json(w, 1, wj, 100) == 0, "no room for a wave: none");
    lk_feed(l, "{\"cmd\":\"other\",\"val\":\"nope\"}");
    lk_feed(l, "not json");
    CHECK(lk_info(l, info, sizeof(info)) == got, "info kept");
    char small[8];
    CHECK(lk_info(l, small, sizeof(small)) < (int)sizeof(small), "a small buffer is not overrun");

    /* control ids */
    CHECK(lk_ctl_id("5:burst 1 2 3;6:delay 10;7:flash") == 7, "ids");
    CHECK(lk_ctl_id("9:a;3:b") == 9, "the highest, not the last");
    CHECK(lk_ctl_id("burst 1 2 3") == 0 && lk_ctl_id("") == 0 && lk_ctl_id(":x;12x:y") == 0, "no ids");
    CHECK(lk_ctl_id("999999999:x") == 999999999u && lk_ctl_id("1234567890:x") == 0, "too long an id is none");

    lk_free(l);
}

/* A beat at `bpm`: a kick on each beat, a hat on the off-beat, a snare on 2 and 4, fed in blocks as the shim
 * does, read now and then as the link thread does. */
static double tune(double t, double per)
{
    const double b = fmod(t, per), h = fmod(t + per / 2, per), s = fmod(t + per, 2 * per);
    double x = 0.6 * exp(-b / 0.06) * sin(2 * M_PI * (50 + 80 * exp(-b / 0.02)) * b);
    x += 0.12 * exp(-h / 0.015) * noise();
    if (s < per) x += 0.25 * exp(-s / 0.05) * (0.6 * noise() + 0.4 * sin(2 * M_PI * 200 * s));
    return x;
}

static tp_state tempo_run(tp_t *tp, double bpm, uint64_t *n, double secs, int read_every)
{
    int16_t buf[2 * BLOCK];
    tp_state st = { 0 };
    const double per = 60.0 / bpm;
    for (int k = 0; *n < (uint64_t)(secs * SR); k++) {
        for (int i = 0; i < BLOCK; i++) buf[2 * i] = buf[2 * i + 1] = s16(tune((double)(*n + (uint64_t)i) / SR, per));
        *n += BLOCK;
        tp_write(tp, buf, BLOCK, *n);
        if (read_every && k % read_every == 0) tp_run(tp, &st);
    }
    tp_run(tp, &st);
    return st;
}

static void test_tempo(void)
{
    const double bpms[] = { 92, 120, 128 };
    for (int j = 0; j < 3; j++) {
        tp_t *tp = tp_new(SR);
        CHECK(tp != NULL, "tp_new");
        if (!tp) return;
        uint64_t n = 0;
        tp_state st = tempo_run(tp, bpms[j], &n, 20, 8);
        const double per = 60.0 * SR / bpms[j];
        double off = fmod((double)st.beat_n, per);
        if (off > per / 2) off -= per;
        CHECK(fabs(st.bpm - bpms[j]) < 0.3, "%.0f bpm heard as %.2f (beats %u)", bpms[j], st.bpm, st.beats);
        CHECK(fabs(off) < 0.03 * SR, "%.0f bpm: the last beat is %.1f ms off the kick", bpms[j], 1000 * off / SR);
        CHECK(st.beat_n <= n && n - st.beat_n < (uint64_t)(2 * per), "%.0f bpm: the last beat is recent", bpms[j]);
        if (j == 1) {
            /* the link thread stalls for 2 s (more than the ring holds): it picks up from what's there */
            const uint32_t beats = st.beats;
            tempo_run(tp, bpms[j], &n, 22, 0);
            st = tempo_run(tp, bpms[j], &n, 34, 8);
            off = fmod((double)st.beat_n, per);
            if (off > per / 2) off -= per;
            CHECK(st.beats > beats + 10 && fabs(st.bpm - bpms[j]) < 0.3 && fabs(off) < 0.03 * SR,
                  "after a stall: %.2f bpm, %.1f ms off, %u beats", st.bpm, 1000 * off / SR, st.beats - beats);
        }
        tp_free(tp);
    }
    /* the sound itself: none until there is enough, then the last samples, a quiet tune turned up to most of the
     * range (never over it) and silence left flat */
    tp_t *q = tp_new(SR);
    if (q) {
        uint8_t w[TP_WAVE];
        int16_t b[2 * BLOCK];
        uint64_t n = 0;
        CHECK(tp_wave(q, w) == 0, "no wave yet");
        for (int k = 0; k < 10 * SR / BLOCK; k++) {
            for (int i = 0; i < BLOCK; i++) b[2 * i] = b[2 * i + 1] = s16(0.08 * sin(2 * M_PI * 220 * (double)(n + (uint64_t)i) / SR));
            n += BLOCK;
            tp_write(q, b, BLOCK, n);
            if (k % 11 == 0) tp_wave(q, w);
        }
        int lo = 255, hi = 0;
        CHECK(tp_wave(q, w) == n, "the wave ends at the last frame");
        for (int i = 0; i < TP_WAVE; i++) { if (w[i] < lo) lo = w[i]; if (w[i] > hi) hi = w[i]; }
        CHECK(lo >= 10 && lo < 25 && hi > 231 && hi <= 245, "a quiet tune turned up: %d..%d", lo, hi);
        const double want = 128 + 0.9 * 127 * sin(2 * M_PI * 220 * (double)(n - TP_WAVE + 300) / SR);
        CHECK(fabs(w[300] - want) < 3, "in order: %d, want %.0f", w[300], want);
        memset(b, 0, sizeof(b));
        for (int k = 0; k < SR / BLOCK; k++) { n += BLOCK; tp_write(q, b, BLOCK, n); }
        tp_wave(q, w);
        CHECK(w[0] == 128 && w[TP_WAVE - 1] == 128, "silence is flat: %d %d", w[0], w[TP_WAVE - 1]);
        tp_free(q);
    }
    CHECK(tp_wave(NULL, NULL) == 0, "no tracker, no wave");
    tp_state z;
    tp_run(NULL, &z);
    CHECK(z.bpm == 0 && z.beats == 0, "no tracker, no tempo");
}

int main(void)
{
    test_kicks();
    test_hits();
    test_bands();
    test_volume();
    test_source();
    test_link();
    test_tempo();
    if (failures) { printf("%d FAILED\n", failures); return 1; }
    printf("analysis, link, tempo: ok\n");
    return 0;
}

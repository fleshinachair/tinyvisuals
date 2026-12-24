/* Copyright (c) 2026 Mathew Taylor — Licensed under GPL-3.0-only */
#include "analysis.h"

#include <math.h>
#include <string.h>

#ifndef M_PI
#define M_PI 3.14159265358979323846
#endif

/* RBJ cookbook, Q = 1/sqrt(2): a Butterworth section. Two in a row make a Linkwitz-Riley 4th order. */
static void bq_set(vis_bq *q, double sr, double fc, int high)
{
    const double w = 2.0 * M_PI * fc / sr, c = cos(w), al = sin(w) / (2.0 * 0.7071067811865476);
    const double a0 = 1.0 + al;
    const double k = high ? (1.0 + c) / 2.0 : (1.0 - c) / 2.0;
    q->b0 = k / a0;
    q->b1 = (high ? -2.0 * k : 2.0 * k) / a0;
    q->b2 = k / a0;
    q->a1 = -2.0 * c / a0;
    q->a2 = (1.0 - al) / a0;
    q->z1 = q->z2 = 0.0;
}

static inline double bq(vis_bq *q, double x)
{
    const double y = q->b0 * x + q->z1;
    q->z1 = q->b1 * x - q->a1 * y + q->z2;
    q->z2 = q->b2 * x - q->a2 * y;
    return y;
}

void vis_init(vis_an *a, double sr)
{
    memset(a, 0, sizeof(*a));
    a->sr = sr > 0 ? sr : 44100.0;
    for (int i = 0; i < 2; i++) {
        bq_set(&a->lo[i], a->sr, 180.0, 0);
        bq_set(&a->mid_hp[i], a->sr, 180.0, 1);
        bq_set(&a->mid_lp[i], a->sr, 2500.0, 0);
        bq_set(&a->hi[i], a->sr, 2500.0, 1);
    }
    a->a_env = 1.0 - exp(-1.0 / (0.010 * a->sr));
    a->a_kick = 1.0 - exp(-1.0 / (0.008 * a->sr));
    a->a_hit = 1.0 - exp(-1.0 / (0.004 * a->sr));
    a->hit_hold_frames = (int)(VIS_HIT_HOLD_MS * 0.001 * a->sr);
    a->hold_frames = (int)(VIS_HOLD_MS * 0.001 * a->sr);
    for (int b = 0; b < 3; b++) a->db[b] = -120.0f;
    vis_source(a, VIS_FLOOR);
}

void vis_source(vis_an *a, float floor)
{
    a->floor = floor;
    for (int b = 0; b < 3; b++) a->ref[b] = floor + VIS_RANGE;
    a->slow_db = a->hit_slow_db = VIS_FLOOR;                /* (the next block sets them) */
    a->armed = a->hit_armed = 1;
    a->hold = a->hit_hold = (int)(VIS_SETTLE_MS * 0.001 * a->sr);
}

static float db(double p) { return p > 1e-12 ? 10.0f * (float)log10(p) : -120.0f; }

void vis_block(vis_an *a, const int16_t *lr, int frames)
{
    if (!lr || frames <= 0) return;
    const double ae = a->a_env, ak = a->a_kick, ah = a->a_hit;
    double e0 = a->env[0], e1 = a->env[1], e2 = a->env[2], ek = a->kick_env, eh = a->hit_env;
    for (int i = 0; i < frames; i++) {
        /* a whisper of offset: an IIR fading out to nothing would end in denormals */
        const double x = ((double)lr[2 * i] + (double)lr[2 * i + 1]) * (0.5 / 32768.0) + 1e-18;
        const double lo = bq(&a->lo[1], bq(&a->lo[0], x));
        const double mi = bq(&a->mid_lp[1], bq(&a->mid_lp[0], bq(&a->mid_hp[1], bq(&a->mid_hp[0], x))));
        const double hi = bq(&a->hi[1], bq(&a->hi[0], x));
        e0 += ae * (lo * lo - e0);
        e1 += ae * (mi * mi - e1);
        e2 += ae * (hi * hi - e2);
        ek += ak * (lo * lo - ek);
        eh += ah * (mi * mi - eh);
    }
    a->env[0] = e0; a->env[1] = e1; a->env[2] = e2; a->kick_env = ek; a->hit_env = eh;
    a->frames += (uint64_t)frames;

    const float sec = (float)frames / (float)a->sr;
    float d[3], top = a->floor + VIS_RANGE;
    for (int b = 0; b < 3; b++) {
        /* 2x: a sine's mean square is half its peak's square, so full scale reads 0 dB */
        d[b] = db(2.0 * a->env[b]);
        a->db[b] = d[b];
        float r = a->ref[b] - VIS_REF_FALL * sec;
        if (d[b] > r) r = d[b];
        if (r < a->floor + VIS_RANGE) r = a->floor + VIS_RANGE;
        a->ref[b] = r;
        if (r > top) top = r;
    }
    for (int b = 0; b < 3; b++) {
        if (a->ref[b] < top - VIS_SPREAD) a->ref[b] = top - VIS_SPREAD;
        const float l = (d[b] - (a->ref[b] - VIS_RANGE)) / VIS_RANGE;
        a->level[b] = l < 0.0f ? 0.0f : l > 1.0f ? 1.0f : l;
    }

    /* kicks */
    const float k = db(2.0 * a->kick_env);
    if (a->slow_db <= VIS_FLOOR) a->slow_db = k;                        /* the first block */
    const float rise = k - a->slow_db;
    a->slow_db += (1.0f - expf(-sec / 0.200f)) * (k - a->slow_db);
    float o = (rise - VIS_REARM_DB) / 12.0f;
    a->onset = o < 0.0f ? 0.0f : o > 1.0f ? 1.0f : o;
    if (a->hold > 0) a->hold -= frames;
    if (rise < VIS_REARM_DB) a->armed = 1;
    if (a->armed && a->hold <= 0 && rise >= VIS_KICK_DB && k > a->ref[0] - 30.0f && k > a->floor) {
        a->kicks++;
        a->armed = 0;
        a->hold = a->hold_frames;
    }

    /* hits: the same on the middle band, faster */
    const float h = db(2.0 * a->hit_env);
    if (a->hit_slow_db <= VIS_FLOOR) a->hit_slow_db = h;
    const float hr = h - a->hit_slow_db;
    a->hit_slow_db += (1.0f - expf(-sec / 0.100f)) * (h - a->hit_slow_db);
    if (a->hit_hold > 0) a->hit_hold -= frames;
    if (hr < VIS_REARM_DB) a->hit_armed = 1;
    if (a->hit_armed && a->hit_hold <= 0 && hr >= VIS_HIT_DB && h > a->ref[1] - 30.0f && h > a->floor) {
        a->hits++;
        a->hit_armed = 0;
        a->hit_hold = a->hit_hold_frames;
    }
}

/* Copyright (c) 2026 Mathew Taylor — Licensed under GPL-3.0-only */
#include "tempo.h"

#include <math.h>
#include <stdatomic.h>
#include <stdlib.h>
#include <string.h>

#include "types.h"
#include "fvec.h"
#include "tempo/tempo.h"

/* the frames a block still being written may reach past w: the ring's slack for it */
#define TP_SLACK 2048

struct tp {
    double sr;
    /* audio -> link: samples, by the absolute frame each is (frame & (TP_RING - 1)) */
    float ring[TP_RING];
    _Atomic uint64_t w;          /* frames written: the next is frame w */
    /* link thread */
    uint64_t r;                  /* the next frame to read */
    uint64_t fed0;               /* the frame aubio's first sample was */
    uint64_t fed;                /* samples aubio has had */
    aubio_tempo_t *at;
    fvec_t *in, *out;
    uint64_t times[TP_BEATS];    /* the last beats, frames */
    int nt;
    tp_state st;
    float gain;                  /* tp_wave's */
};

#define WAVE_GAIN_MAX 16.0f      /* +24 dB: silence and its noise stay small */

tp_t *tp_new(double sr)
{
    tp_t *t = calloc(1, sizeof(*t));
    if (!t) return NULL;
    t->sr = sr > 0 ? sr : 44100.0;
    t->at = new_aubio_tempo("default", TP_WIN, TP_HOP, (uint_t)(t->sr + 0.5));
    t->in = new_fvec(TP_HOP);
    t->out = new_fvec(2);
    if (!t->at || !t->in || !t->out) { tp_free(t); return NULL; }
    return t;
}

void tp_free(tp_t *t)
{
    if (!t) return;
    if (t->at) del_aubio_tempo(t->at);
    if (t->in) del_fvec(t->in);
    if (t->out) del_fvec(t->out);
    free(t);
}

void tp_write(tp_t *t, const int16_t *lr, int frames, uint64_t n_end)
{
    if (!t || !lr || frames <= 0) return;
    const uint64_t n0 = n_end - (uint64_t)frames;
    for (int i = 0; i < frames; i++)
        t->ring[(n0 + (uint64_t)i) & (TP_RING - 1)] = (float)((int)lr[2 * i] + (int)lr[2 * i + 1]) * (1.0f / 65536.0f);
    atomic_store_explicit(&t->w, n_end, memory_order_release);
}

/* the tempo from the last beats: the slope through them (least squares), over the run of beats at about the
 * same spacing as the last (a missed or extra beat ends the run); 0 with fewer than five */
static float beats_bpm(const tp_t *t)
{
    const int n = t->nt < TP_BEATS ? t->nt : TP_BEATS;
    if (n < 5) return 0.0f;
    const uint64_t *b = t->times;          /* oldest first, n of them */
    const double last = (double)(b[n - 1] - b[n - 2]);
    int k = 2;
    while (k < n) {
        const double d = (double)(b[n - k] - b[n - k - 1]);
        if (fabs(d - last) > 0.12 * last) break;
        k++;
    }
    if (k < 5) return 0.0f;
    double sx = 0, sy = 0, sxx = 0, sxy = 0;
    const double y0 = (double)b[n - k];
    for (int i = 0; i < k; i++) {
        const double y = (double)b[n - k + i] - y0;
        sx += i; sy += y; sxx += (double)i * i; sxy += i * y;
    }
    const double slope = (k * sxy - sx * sy) / (k * sxx - sx * sx);
    return slope > 0 ? (float)(60.0 * t->sr / slope) : 0.0f;
}

void tp_run(tp_t *t, tp_state *out)
{
    if (!t) { if (out) memset(out, 0, sizeof(*out)); return; }
    for (;;) {
        const uint64_t w = atomic_load_explicit(&t->w, memory_order_acquire);
        if (w - t->r > TP_RING - TP_SLACK) {       /* fell behind (or the start): from what's still there */
            t->r = w > TP_HOP * 4 ? w - TP_HOP * 4 : 0;
            t->fed0 = t->r - t->fed;               /* aubio's sample count goes on: its frame moves */
            t->nt = 0;                             /* the beats before the gap are on another count */
        }
        if (w - t->r < TP_HOP) break;
        const uint64_t r0 = t->r;
        for (int i = 0; i < TP_HOP; i++) t->in->data[i] = t->ring[(r0 + (uint64_t)i) & (TP_RING - 1)];
        if (atomic_load_explicit(&t->w, memory_order_acquire) - r0 > TP_RING - TP_SLACK) continue;   /* written over meanwhile */
        t->r = r0 + TP_HOP;
        aubio_tempo_do(t->at, t->in, t->out);
        t->fed += TP_HOP;
        if (t->out->data[0] != 0) {
            /* aubio counts in 32 bits: its beat as an offset from now, so the count can wrap (27 h) */
            const int32_t back = (int32_t)((uint32_t)t->fed - (uint32_t)aubio_tempo_get_last(t->at));
            const uint64_t at = t->fed0 + t->fed - (uint64_t)(int64_t)back;
            if (t->nt == TP_BEATS) memmove(t->times, t->times + 1, sizeof(t->times[0]) * (TP_BEATS - 1));
            else t->nt++;
            t->times[t->nt - 1] = at;
            t->st.beat_n = at;
            t->st.beats++;
            t->st.bpm = beats_bpm(t);
            t->st.conf = aubio_tempo_get_confidence(t->at);
        }
    }
    if (out) *out = t->st;
}

uint64_t tp_wave(tp_t *t, uint8_t out[TP_WAVE])
{
    if (!t) return 0;
    const uint64_t w = atomic_load_explicit(&t->w, memory_order_acquire);
    if (w < TP_WAVE) return 0;
    float x[TP_WAVE], peak = 0.0f;
    for (int i = 0; i < TP_WAVE; i++) {
        x[i] = t->ring[(w - TP_WAVE + (uint64_t)i) & (TP_RING - 1)];
        if (fabsf(x[i]) > peak) peak = fabsf(x[i]);
    }
    /* down at once so it never clips, up 1% a call (some 7 s from full scale to WAVE_GAIN_MAX at 30 a second) */
    if (t->gain <= 0.0f) t->gain = 1.0f;
    t->gain *= 1.01f;
    if (t->gain > WAVE_GAIN_MAX) t->gain = WAVE_GAIN_MAX;
    if (peak * t->gain > 0.9f) t->gain = 0.9f / peak;
    for (int i = 0; i < TP_WAVE; i++) out[i] = (uint8_t)(int)(128.5f + 127.0f * t->gain * x[i]);
    return w;
}

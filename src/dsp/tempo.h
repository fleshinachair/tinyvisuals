/* Copyright (c) 2026 Mathew Taylor — Licensed under GPL-3.0-only */
/*
 * The beat of the music itself, heard: aubio's tempo tracker (third_party/aubio, GPL-3.0-or-later) on the Move's
 * whole mix. Move's own transport says where its beats are while it plays; this is for everything else (Move
 * stopped and someone playing pads, or a tune through it).
 *
 * THREADS
 *   Audio thread: tp_write only. A mono copy of the block into a ring (lock-free, one writer, one reader).
 *   Link thread:  tp_run. aubio, 256 samples at a time (it allocates nothing there), and the tempo from its beats.
 *   tp_new / tp_free: the shim's worker (create_instance / destroy_instance), with the link thread not running.
 *
 * aubio's own bpm moves in steps of its hop (a beat ~1% at 120 bpm); the tempo here is the slope of the last
 * beats' times instead, which is as exact as they are. aubio likes 60-130ish: at 140 it may count half time
 * (the service doubles it when Move's tempo says so).
 */
#ifndef TINYVISUALS_TEMPO_H
#define TINYVISUALS_TEMPO_H

#include <stdint.h>

#define TP_RING  32768           /* samples (~0.7 s): the link thread comes every ~10 ms */
#define TP_HOP   256
#define TP_WIN   1024
#define TP_BEATS 16              /* beats the tempo is worked out over */
#define TP_WAVE  1024            /* samples of tp_wave */

typedef struct tp tp_t;

typedef struct {
    uint64_t beat_n;             /* the last beat, in frames heard (the audio clock); 0: none yet */
    float    bpm;                /* from the last beats' times; 0: not sure yet */
    float    conf;               /* aubio's confidence */
    uint32_t beats;              /* beats so far */
} tp_state;

tp_t *tp_new(double sr);
void  tp_free(tp_t *t);

/* audio thread: lr stereo interleaved int16, frames long; n_end = frames heard after this block */
void tp_write(tp_t *t, const int16_t *lr, int frames, uint64_t n_end);

/* link thread: what has come in since, through aubio; the state now */
void tp_run(tp_t *t, tp_state *out);

/* link thread: the last TP_WAVE samples heard, as bytes round 128 (a browser's getByteTimeDomainData), turned up
 * towards full scale so a quiet song draws as a loud one does. The frame after the last of them; 0: not that
 * many yet. For the MilkDrop scene, which draws the sound itself (sidecar/web/milk.js). */
uint64_t tp_wave(tp_t *t, uint8_t out[TP_WAVE]);

#endif

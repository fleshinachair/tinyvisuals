/* Copyright (c) 2026 Mathew Taylor — Licensed under GPL-3.0-only */
/*
 * What the visuals hear: three bands of the Move's whole mix and the kicks in the lowest one.
 *
 * Bass < 180 Hz < middle < 2.5 kHz < top, split with Linkwitz-Riley 4th-order filters (two Butterworth biquads
 * each), as TinyKaraoke's viz.c does, but block by block on the audio thread. Each band's power is followed
 * per sample (one-pole on the square, ~10 ms) and read once a block as dB.
 *
 * Levels are scaled to the music itself: each band has a reference that jumps up to its loudest and sinks
 * VIS_REF_FALL dB a second, and the level is 0 at VIS_RANGE dB under it, 1 at it. The signal we get follows
 * Move's volume knob (the end-of-chain FX sits after master volume), and this takes that out too. No band's
 * reference sinks more than VIS_SPREAD dB under the loudest band's: a band with nothing in it but what leaks
 * through the filters from the others (40 dB down or more) must read nothing, not full.
 *
 * vis_source: the sound comes from somewhere else now (the line input instead of the mix). The references start
 * afresh, and nothing under its floor counts: the mix is silent when nothing plays, an input never quite is, and
 * its hiss scaled up to full would keep the picture dancing to nothing.
 *
 * A kick: the bass envelope (~8 ms) rises VIS_KICK_DB over its own slow average (~200 ms) while the bass is
 * within 30 dB of its reference (and not in the first VIS_SETTLE_MS); it re-arms once it is back under VIS_REARM_DB, and never twice in VIS_HOLD_MS.
 *
 * A hit (a snare, a clap, a tom: what a drum roll is made of): the same on the middle band, faster (~4 ms over
 * ~100 ms, VIS_HIT_DB, VIS_HIT_HOLD_MS apart at least, so 32nds at 180 bpm still count). The service counts
 * them per beat: a roll is hits coming closer together (sidecar/moment.go).
 *
 * db: each band's power in dB of full scale, as it is (not scaled to the music): the service compares the
 * sections of a track with it (a breakdown, a build, the drop).
 *
 * Audio thread only, after vis_init: no allocation, no locks, no I/O; one log10 per band a block.
 */
#ifndef TINYVISUALS_ANALYSIS_H
#define TINYVISUALS_ANALYSIS_H

#include <stdint.h>

#define VIS_RANGE     24.0f     /* dB from nothing to full */
#define VIS_SPREAD    18.0f     /* dB a band's reference may sit under the loudest band's */
#define VIS_REF_FALL  1.5f      /* dB a second the reference sinks */
#define VIS_FLOOR    -90.0f     /* dB: nothing under this counts */
#define VIS_FLOOR_IN -64.0f     /* the same for an input: its hiss, or a quiet room (the microphone read -53 dB at its peaks) */
#define VIS_KICK_DB    6.0f
#define VIS_REARM_DB   3.0f
#define VIS_HOLD_MS  100.0f
#define VIS_SETTLE_MS 200.0f    /* no kick this soon after starting: the slow average starts from one block */
#define VIS_HIT_DB     6.0f
#define VIS_HIT_HOLD_MS 40.0f

typedef struct { double b0, b1, b2, a1, a2, z1, z2; } vis_bq;

typedef struct {
    double sr;
    vis_bq lo[2], mid_hp[2], mid_lp[2], hi[2];
    double env[3];             /* power per band, followed per sample */
    double kick_env;           /* the bass power, faster */
    double hit_env;            /* the middle band's power, fastest */
    double a_env, a_kick, a_hit; /* their one-pole weights */
    float  slow_db;            /* the bass's slow average, dB */
    float  a_slow;             /* its weight per block */
    float  floor;              /* dB: VIS_FLOOR, or vis_source's */
    float  ref[3];             /* each band's reference, dB */
    float  level[3];           /* 0..1 */
    float  onset;              /* 0..1: how hard the bass is rising now */
    uint32_t kicks;            /* kicks so far */
    int    armed;
    int    hold;               /* frames before another kick may count */
    int    hold_frames;
    float  hit_slow_db;        /* the middle band's slow average, dB */
    uint32_t hits;             /* hits so far (the middle band) */
    int    hit_armed, hit_hold, hit_hold_frames;
    float  db[3];              /* each band's power, dB of full scale (VIS_FLOOR and under: nothing) */
    uint64_t frames;           /* frames heard */
} vis_an;

void vis_init(vis_an *a, double sr);
void vis_source(vis_an *a, float floor);   /* audio thread: another sound from here on; the counts go on */
/* lr: stereo interleaved int16, frames long. Never changes it. */
void vis_block(vis_an *a, const int16_t *lr, int frames);

#endif

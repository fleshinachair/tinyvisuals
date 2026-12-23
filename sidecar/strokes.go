// Copyright (c) 2026 Mathew Taylor — Licensed under GPL-3.0-only

package main

// The Virtual VJ's own pad playing: a finger's strokes, across, round the middle, a small circle, a zigzag or a wave
// (scattered taps looked random, and hardly show in MilkDrop). The scenes that take the pads as fingers (MilkDrop, Ink)
// get the stroke itself, the others a hit on each beat of its way. It is worked out here, a bar ahead, so the TV's pages
// and the Move's own pads (its lights) follow the same one.

import (
	"fmt"
	"math"
	"strings"
)

const (
	inkScene    = 23
	strokePts   = 17     // points of a stroke, evenly in time
	handsOff    = 4000.0 // ms after the player last touched a hit pad in which the show leaves the pads to them
	playSlots   = 64     // the plan for the Move counts time in these parts of a bar
	playMaxPads = 64     // entries in it
)

func touchScene(n int) bool { return n == milkScene || n == inkScene }

// newStroke is a finger's way over the picture from (x, y) (0..1, down), and how many beats it takes; never the same
// kind twice running. s.mu is held.
func (s *server) newStroke(x, y float64) ([][2]float64, float64) {
	sh := &s.show
	kind := sh.rng.Intn(5)
	if kind == sh.strokeKind {
		kind = (kind + 1) % 5
	}
	sh.strokeKind = kind
	dir, tx, ty := 1.0, 0.92, 0.15+0.7*sh.rng.Float64()
	if sh.rng.Intn(2) == 0 {
		dir = -1
	}
	if x >= 0.5 {
		tx = 0.08
	}
	in := func(v, lo, hi float64) float64 { return math.Max(lo, math.Min(hi, v)) }
	pts := make([][2]float64, strokePts)
	for i := range pts {
		u := float64(i) / (strokePts - 1)
		e := u * u * (3 - 2*u)
		px, py := x+(tx-x)*e, y+(ty-y)*e
		switch kind {
		case 1: // round the middle
			r := math.Max(0.25, math.Hypot(x-0.5, y-0.5))
			w := math.Atan2(y-0.5, x-0.5) + dir*3.6*e
			px, py = 0.5+r*math.Cos(w), 0.5+r*math.Sin(w)
		case 2: // a small circle, one and a quarter times round
			w := dir * 7.85 * e
			px, py = in(x, 0.2, 0.8)+0.11*math.Cos(w), in(y, 0.28, 0.72)+0.2*math.Sin(w)
		case 3: // a zigzag
			_, f := math.Modf(e*2.5 + 0.25)
			py = y + (0.5-y)*0.5 + 0.28*dir*(1-4*math.Abs(f-0.5))
		case 4: // a wave
			py = 0.5 + (y-0.5)*(1-e) + 0.3*dir*math.Sin(e*2*math.Pi*1.25)
		}
		pts[i] = [2]float64{math.Round(1000*in(px, 0.04, 0.96)) / 1000, math.Round(1000*in(py, 0.06, 0.94)) / 1000}
	}
	return pts, [...]float64{1.2, 1.8, 1.6, 2, 2}[kind]
}

// strokeGap: beats from one stroke's start to the next at least, by vhits: light is about one in two bars, medium one a
// bar, full one after the other
var strokeGap = [...]float64{8, 8, 4, 0}

// strokePlan puts one of the show's hits, at time at on (x, y), as a stroke, if a finger is free: one at a time (two in
// the busy shows when it plays its fullest, a beat apart), then a rest (strokeGap). ok: it is. s.mu is held.
func (s *server) strokePlan(p showPreset, at, x, y, beatMs float64) (path [][2]float64, ms float64, ok bool) {
	sh, l := &s.show, &s.set.Look
	fingers := 1
	if p.busy && l.VHits >= 3 {
		fingers = 2
	}
	f := -1
	for i := 0; i < fingers; i++ {
		if at >= sh.strokeTo[i] {
			f = i
			break
		}
	}
	if f < 0 || at-sh.strokeAt < beatMs*0.99 {
		return nil, 0, false
	}
	path, beats := s.newStroke(x, y)
	switch {
	case p.gentle:
		beats *= 1.6
	case !p.busy:
		beats *= 1.2
	}
	ms = beats * beatMs
	if sh.strokeBy > 0 && at+ms > sh.strokeBy {
		return nil, 0, false
	}
	sh.strokeAt = at
	sh.strokeTo[f] = at + math.Max(ms, strokeGap[max(0, min(l.VHits, 3))]*beatMs)
	return path, ms, true
}

// playPlan is the coming bar's pads for the Move to light as the show plays them: a number that counts the plans, the
// Move's beat the bar starts on (-1: its transport is stopped), how long until then and how long the bar is (ms), then
// each pad: when (in 64ths of the bar) and which (0-31 from bottom left), two hex digits each. ui.js pollInfo reads it.
type playPlan struct {
	n   int
	b   strings.Builder
	was int
}

func (q *playPlan) add(ms, barMs, x, y float64) {
	slot := int(math.Round(ms / barMs * playSlots))
	pad := (3-max(0, min(3, int(y*4))))*8 + max(0, min(7, int(x*8)))
	if slot < 0 || slot > 255 || q.n >= playMaxPads || q.was == pad+1 {
		return
	}
	q.was = pad + 1
	q.n++
	fmt.Fprintf(&q.b, "%02x%02x", slot, pad)
}

func (q *playPlan) stroke(ms, barMs, dur float64, path [][2]float64) {
	q.was = 0
	for i, p := range path {
		q.add(ms+dur*float64(i)/float64(len(path)-1), barMs, p[0], p[1])
	}
	q.was = 0
}

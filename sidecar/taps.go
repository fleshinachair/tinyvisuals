// Copyright (c) 2026 Mathew Taylor — Licensed under GPL-3.0-only

package main

// The Virtual VJ's taps: some MilkDrop presets answer a touch all over the picture (it blooms, or comes back round the
// pattern), measured one by one (scripts/milkconv/taps.mjs; `t` in web/milk.js). While one of those is on, the show's
// playing is now and then a bar or two of taps in time with the music instead of a stroke (strokes.go): on pads, so the
// Move's lights show them too, and mostly mirrored about the middle.

import (
	"math"
	"sync"
)

// tapMilk: the presets that answer a tap
var tapMilk = sync.OnceValue(func() map[string]bool {
	ids := map[string]bool{}
	for _, m := range milkPack().list {
		if m.Taps == 1 {
			ids[m.ID] = true
		}
	}
	return ids
})

// How the taps go: each beat's are...
const (
	tapPair   = iota // two, mirrored left and right, in a new place each time
	tapCross         // two, opposite each other through the middle
	tapFour          // four at once, a step further out each time (or in)
	tapRound         // one, at each of the four corners in turn
	tapRandom        // one, anywhere but near the last
	tapKinds
)

// by vhits: the chance that a bar with no taps has some after it, how many bars they last, and how many are left alone after
var (
	tapChance = [...]float64{0, 0.2, 0.3, 0.4}
	tapBars   = [...]int64{0, 1, 2, 2}
	tapRest   = [...]int64{0, 6, 4, 3}
)

// tapPads is where the k-th beat's taps land: pads, a column and a row (0 the bottom) each. s.mu is held.
func (sh *showState) tapPads(k int) [][2]int {
	c, r := sh.tapC, sh.tapR
	switch sh.tapKind {
	case tapFour:
		c = (sh.tapC + sh.tapDir*k%3 + 3) % 3 // columns 0-2 with 7-5, not the two in the middle: four, not a blot
		return [][2]int{{c, r}, {7 - c, r}, {c, 3 - r}, {7 - c, 3 - r}}
	case tapRound:
		at := [4][2]int{{c, r}, {7 - c, r}, {7 - c, 3 - r}, {c, 3 - r}}
		return at[((sh.tapDir*k)%4+4)%4 : ((sh.tapDir*k)%4+4)%4+1]
	}
	wide := 4
	if sh.tapKind == tapRandom {
		wide = 8
	}
	for i := 0; i < 20 && math.Hypot(float64(c-sh.tapC), 1.5*float64(r-sh.tapR)) < 1.5; i++ {
		c, r = sh.rng.Intn(wide), sh.rng.Intn(4)
	}
	sh.tapC, sh.tapR = c, r
	switch sh.tapKind {
	case tapPair:
		return [][2]int{{c, r}, {7 - c, r}}
	case tapCross:
		return [][2]int{{c, r}, {7 - c, 3 - r}}
	}
	return [][2]int{{c, r}}
}

// showTaps plays bar n (from at, on our clock) as taps, if it is one for them: every beat, every other one in a gentle
// show or when it plays lightly, and the last beat of a run doubled in a busy one at its fullest. It says whether it
// did; the plan gets them for the Move's lights. s.mu is held.
func (s *server) showTaps(p showPreset, n int64, at, barMs float64, plan *playPlan) bool {
	l, sh := &s.set.Look, &s.show
	v := max(0, min(l.VHits, 3))
	sh.strokeBy = 0
	if l.visible() != milkScene || !tapMilk()[s.milkNow] {
		sh.tapFrom, sh.tapTo = 0, 0
		return false
	}
	if n < sh.tapFrom-1 { // the beats were counted afresh
		sh.tapFrom, sh.tapTo = n, n
	}
	if n < sh.tapFrom || n >= sh.tapTo {
		// the next bar begins some: chosen now, so this bar's strokes are over by then
		if n+1 < sh.tapTo+tapRest[v] || sh.rng.Float64() >= tapChance[v]*(0.5+0.5*float64(l.Energy)/100) {
			return false
		}
		kind := sh.rng.Intn(tapKinds)
		if kind == sh.tapKind {
			kind = (kind + 1) % tapKinds
		}
		sh.tapKind, sh.tapFrom, sh.tapTo = kind, n+1, n+1+tapBars[v]
		sh.tapC, sh.tapR, sh.tapDir = sh.rng.Intn(3), sh.rng.Intn(4), 1-2*sh.rng.Intn(2)
		sh.strokeBy = at + barMs
		return false
	}
	beats := max(1, s.bar)
	beatMs, step := barMs/float64(beats), 1
	if p.gentle || v == 1 {
		step = 2
	}
	run := s.beats().Run
	play := func(b float64) {
		k := int(n-sh.tapFrom)*beats + int(math.Ceil(b))
		vel := p.velLo + (p.velHi-p.velLo)*2/3
		if b == 0 {
			vel = min(127, vel+15)
		}
		beat := -1.0
		if run {
			beat = float64(n*int64(beats)) + b
		}
		spots := sh.tapPads(k / step)
		if len(spots) == 4 { // softer: together they are as much light (measured so, taps.mjs)
			vel = max(1, vel*3/5)
		}
		for _, q := range spots {
			ev := visEvent{ID: s.eseq + 1, Kind: "burst", X: (float64(q[0]) + 0.5) / 8, Y: 1 - (float64(q[1])+0.5)/4, Vel: vel, At: at + b*beatMs, Beat: beat, Tap: true}
			plan.was = 0
			plan.add(b*beatMs, barMs, ev.X, ev.Y)
			s.events[s.eseq%eventRing] = ev
			s.eseq++
		}
	}
	for b := 0; b < beats; b += step {
		play(float64(b))
	}
	if p.busy && v == 3 && n == sh.tapTo-1 {
		play(float64(beats) - 0.5)
	}
	plan.was = 0
	sh.strokeAt = at + barMs - beatMs
	for i := range sh.strokeTo {
		sh.strokeTo[i] = math.Max(sh.strokeTo[i], at+barMs)
	}
	return true
}

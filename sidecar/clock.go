// Copyright (c) 2026 Mathew Taylor — Licensed under GPL-3.0-only
package main

import "math"

// Time, three ways:
//
//   - the module counts audio frames (n, 44.1 kHz) since it was opened;
//   - this process has its own clock, ms since it started (s.now()): every time the pages see is on it;
//   - Move's transport counts beats since Start (bp), from its own MIDI clock.
//
// dspClock maps n to our clock. A frame line arrives some time after the frames were heard (the link thread
// looks every 10 ms, then the socket), never before, so the smallest (arrival - n/sr) over the last few
// seconds is the best guess at the offset. A window rather than all time: the Move's audio clock and its
// system clock drift apart a little, and a module opened again starts n from 0.

const (
	sampleRate  = 44100.0
	clockSlots  = 6    // one-second slots of the window
	gridJumpMs  = 40.0 // a beat grid further off than this is a new one (Start, a tempo change), not jitter
	gridSmooth  = 0.15 // otherwise each frame moves it this much of the way
	stoppedBeat = -1.0
)

type dspClock struct {
	slot   [clockSlots]float64 // the smallest offset seen in each second, ms
	second [clockSlots]int64   // which second each slot is
	last   float64             // the latest offset, for when every slot is old
	ok     bool
}

// add takes a frame count and when its line arrived.
func (c *dspClock) add(n uint64, arrived float64) {
	o := arrived - float64(n)*1000.0/sampleRate
	sec := int64(math.Floor(arrived / 1000.0))
	c.last = o
	if !c.ok { // the first: every slot starts from it, so the window has no stale zeros
		for j := range c.slot {
			c.slot[j], c.second[j] = o, sec
		}
		c.ok = true
		return
	}
	i := int(((sec % clockSlots) + clockSlots) % clockSlots)
	if c.second[i] != sec {
		c.slot[i], c.second[i] = o, sec
	} else if o < c.slot[i] {
		c.slot[i] = o
	}
}

// offset is the current guess: ms on our clock at frame 0.
func (c *dspClock) offset(now float64) float64 {
	sec := int64(math.Floor(now / 1000.0))
	best := math.Inf(1)
	for i := range c.slot {
		if sec-c.second[i] < clockSlots && c.slot[i] < best {
			best = c.slot[i]
		}
	}
	if math.IsInf(best, 1) {
		return c.last
	}
	return best
}

// at is when frame n was heard, on our clock.
func (c *dspClock) at(n uint64, now float64) float64 {
	return c.offset(now) + float64(n)*1000.0/sampleRate
}

func (c *dspClock) reset() { *c = dspClock{} }

// beatGrid is Move's transport on our clock: beat b falls at b0 + b*60000/bpm.
type beatGrid struct {
	Run bool    `json:"run"`
	B0  float64 `json:"b0"`  // ms on our clock of beat 0 (Start)
	BPM float64 `json:"bpm"` // also while stopped: the last tempo
}

// update takes a frame's beat position (bp < 0: stopped) and tempo at time t; it says whether the grid moved
// enough for the pages to be told.
func (g *beatGrid) update(bp, bpm, t float64) bool {
	was := *g
	if bpm > 0 {
		g.BPM = bpm
	}
	if bp < 0 || g.BPM <= 0 {
		g.Run = false
		return was.Run
	}
	b0 := t - bp*60000.0/g.BPM
	if !g.Run || math.Abs(b0-g.B0) > gridJumpMs {
		g.B0 = b0
	} else {
		g.B0 += gridSmooth * (b0 - g.B0)
	}
	g.Run = true
	return !was.Run || math.Abs(g.B0-was.B0) > 2 || math.Abs(g.BPM-was.BPM) > 0.05
}

func (g *beatGrid) beatAt(t float64) float64 {
	if !g.Run || g.BPM <= 0 {
		return stoppedBeat
	}
	return (t - g.B0) * g.BPM / 60000.0
}

func (g *beatGrid) timeOf(b float64) float64 { return g.B0 + b*60000.0/g.BPM }

// target is when a hit asked for at now should land: the next multiple of q beats at least lead ms away, or
// now + lead with the transport stopped. It returns the time and the beat (-1 stopped).
func (g *beatGrid) target(now, lead, q float64) (float64, float64) {
	if !g.Run || g.BPM <= 0 || q <= 0 {
		return now + lead, stoppedBeat
	}
	b := math.Ceil(g.beatAt(now+lead)/q-1e-9) * q
	return g.timeOf(b), b
}

// The beat heard in the music, for while Move's transport is stopped: the module's tempo tracker (aubio, in
// tempo.c) gives each beat it finds (its frame) and the tempo through the last few. The grid counts beats on from
// the first, in phase with the beats it hears, each one moving it part of the way. Its beat 0 is not a downbeat:
// nothing heard says where the bar starts.
const (
	heardStaleMs = 4000.0 // no beat for this long: the music stopped, or has no clear beat
	heardJumpMs  = 60.0   // a beat further off than this is a new phase, not jitter
	heardSmooth  = 0.3
	heardLo      = 80.0 // a tempo heard is put in this octave (aubio often hears 140 as 70)...
	heardHi      = 160.0
	heardMatch   = 0.04 // ...unless it is Move's own tempo, or double or half, within this much
)

type heardGrid struct {
	beatGrid
	n    uint64  // the frame of the last beat taken
	last float64 // when it was, on our clock
}

// heardTempo puts a tempo heard in one octave: Move's own tempo's if it is that tempo, double or half; else 80-160.
func heardTempo(bpm, move float64) float64 {
	if bpm <= 0 {
		return 0
	}
	if move > 0 {
		for _, f := range []float64{1, 2, 0.5} {
			if math.Abs(bpm*f-move) <= heardMatch*move {
				return bpm * f
			}
		}
	}
	for bpm < heardLo {
		bpm *= 2
	}
	for bpm >= heardHi {
		bpm /= 2
	}
	return bpm
}

// update takes a frame's last beat (frame n, heard at t on our clock) and the tempo through the last beats (0: not
// steady), with Move's tempo setting, at now; it says whether the grid changed enough for the pages to be told.
func (h *heardGrid) update(n uint64, bpm float64, t, move, now float64) bool {
	was := h.beatGrid
	if n != 0 && n != h.n && bpm > 0 {
		h.n, h.last = n, t
		bpm = heardTempo(bpm, move)
		per := 60000.0 / bpm
		if !h.Run {
			h.beatGrid = beatGrid{Run: true, B0: t, BPM: bpm}
			return true
		}
		k := math.Round(h.beatAt(t))
		err := t - h.timeOf(k) // how far this beat is from where the grid had it
		if math.Abs(err) > heardJumpMs {
			h.B0, h.BPM = t-k*per, bpm
		} else {
			h.B0, h.BPM = h.timeOf(k)+heardSmooth*err-k*per, bpm
		}
		b := math.Round(h.beatAt(now))
		return math.Abs(h.timeOf(b)-was.timeOf(b)) > 2 || math.Abs(h.BPM-was.BPM) > 0.05
	}
	if h.Run && now-h.last > heardStaleMs {
		h.Run = false
		return true
	}
	return false
}

// Copyright (c) 2026 Mathew Taylor — Licensed under GPL-3.0-only
package main

import (
	"math"
	"strings"
	"testing"
)

func TestHeardTempoOctave(t *testing.T) {
	for _, c := range []struct{ bpm, move, want float64 }{
		{70, 0, 140},   // aubio's half time
		{174, 0, 87},   // drum and bass: half time is all it can tell
		{128, 0, 128},  // as it is
		{70, 140, 140}, // Move's tempo: that octave
		{128, 64, 64},
		{91.5, 90, 91.5}, // near enough to Move's, kept as heard
		{100, 140, 100},  // not Move's: as heard
		{0, 120, 0},
	} {
		if got := heardTempo(c.bpm, c.move); math.Abs(got-c.want) > 1e-9 {
			t.Errorf("heardTempo(%v, %v) = %v, want %v", c.bpm, c.move, got, c.want)
		}
	}
}

func TestHeardGrid(t *testing.T) {
	var h heardGrid
	per := 60000.0 / 128
	n := uint64(0)
	beat := func(i int, jitter float64) bool { // beat i heard, its line arriving 30 ms later
		at := 5000 + float64(i)*per + jitter
		n += 20672 // the frames between beats, near enough: only that it moves matters
		return h.update(n, 128.02, at, 120, at+30)
	}
	if !beat(0, 0) || !h.Run {
		t.Fatal("the first beat starts the grid")
	}
	for i := 1; i < 40; i++ {
		beat(i, []float64{4, -3, 6, -5}[i%4])
	}
	near(t, "bpm", h.BPM, 128.02, 1e-9)
	b := h.beatAt(5000 + 40*per)
	if math.Abs(b-math.Round(b)) > 0.02 || math.Round(b) != 40 {
		t.Errorf("beat 40 is at %.3f on the grid", b)
	}
	// the same beat again changes nothing; a frame with no steady tempo neither
	was := h.beatGrid
	if h.update(n, 128.02, 99999, 120, 5000+40*per) || h.update(n+1, 0, 99999, 120, 5000+40*per) || h.beatGrid != was {
		t.Error("nothing new: the grid stays")
	}
	// the phase moves (another song): the grid goes with it at once, counting on
	at := 5000 + 40*per + 200
	n += 20672
	if !h.update(n, 128.02, at, 120, at+30) {
		t.Error("a new phase is news")
	}
	near(t, "re-phased", h.beatAt(at), math.Round(h.beatAt(at)), 1e-6)
	if k := math.Round(h.beatAt(at)); k != 40 && k != 41 {
		t.Errorf("the count goes on: beat %v", k)
	}
	// no beat for 4 s: gone
	if h.update(n, 128.02, at, 120, at+heardStaleMs-10) || !h.Run {
		t.Error("not stale yet")
	}
	if !h.update(n, 128.02, at, 120, at+heardStaleMs+10) || h.Run {
		t.Error("stale: stopped, and the pages are told")
	}
}

// While Move is stopped the heard beat is the beat: pads land on it and the pages get it; Move's transport wins.
func TestHeardBeatIsTheBeat(t *testing.T) {
	s := newServer(t.TempDir())
	s.clock.ok = true
	s.set.Quant = 1
	s.set.LeadMs = 0
	s.mu.Lock()
	defer s.mu.Unlock()
	s.grid = beatGrid{BPM: 120}
	s.heard = heardGrid{beatGrid: beatGrid{Run: true, B0: 1000, BPM: 100}, last: 1000}
	bpm := func() string { return strings.Split(strings.Split(s.infoBody(), "|")[9], ",")[37] }
	if got := bpm(); got != "100" {
		t.Errorf("the Move is told the tempo heard: %s", got)
	}
	defer func() {
		if got := bpm(); got != "0" {
			t.Errorf("not while its own transport runs: %s", got)
		}
	}()
	s.control("burst 1 1 100", 2100, 2100)
	e := s.events[(s.eseq-1)%eventRing]
	near(t, "on the heard beat", e.At, 2200, 1e-6) // 100 bpm from 1000: beats at 1600, 2200
	near(t, "its number", e.Beat, 2, 1e-9)
	if v := string(s.viewState()); !strings.Contains(v, `"heard":{"run":true,"b0":1000,"bpm":100}`) {
		t.Errorf("the pages get it: %s", v)
	}
	s.grid = beatGrid{Run: true, B0: 0, BPM: 120}
	s.control("burst 1 1 100", 2100, 2100)
	e = s.events[(s.eseq-1)%eventRing]
	near(t, "Move's beat", e.At, 2500, 1e-6)
}

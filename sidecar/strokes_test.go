// Copyright (c) 2026 Mathew Taylor — Licensed under GPL-3.0-only

package main

import (
	"math"
	"strconv"
	"strings"
	"testing"
)

// In MilkDrop and Ink the show's playing is a finger's strokes, on the beat, one at a time (two in a busy show), and
// the Move gets the same way over its own pads; not while the player's hands are on them.
func TestShowStrokes(t *testing.T) {
	for _, c := range []struct{ show, fingers int }{{2, 1}, {3, 2}, {5, 1}} {
		s := padServer(t)
		s.show.rng.Seed(5)
		s.mu.Lock()
		s.padAuto = true
		s.set.Look = look{A: milkScene, B: 0, Energy: 80, VHits: 3, Show: c.show}
		var ends []float64
		kinds, plans, last := map[string]bool{}, 0, uint64(0)
		for n := int64(0); n < 60; n++ {
			at := 1000 + 2000*float64(n)
			was := s.play
			s.showHits(shows[c.show-1], n, at, 2000)
			var pads []string
			for ; last < s.eseq; last++ {
				e := s.events[last%eventRing]
				if len(e.Path) != strokePts || e.Len < 400 || e.Len > 4000 || e.Kind != "burst" {
					t.Fatalf("show %d: a stroke: %+v", c.show, e)
				}
				busy := 0
				for _, x := range ends {
					if x > e.At {
						busy++
					}
				}
				if busy >= c.fingers {
					t.Fatalf("show %d: more than %d fingers at %.0f", c.show, c.fingers, e.At)
				}
				ends = append(ends, e.At+e.Len)
				for i, p := range e.Path {
					if p[0] < 0.03 || p[0] > 0.97 || p[1] < 0.05 || p[1] > 0.95 || i > 0 && math.Hypot(p[0]-e.Path[i-1][0], p[1]-e.Path[i-1][1]) > 0.35 {
						t.Fatalf("show %d: off the picture, or a jump: %v", c.show, e.Path)
					}
				}
				kinds[strconv.Itoa(s.show.strokeKind)] = true
				first := e.Path[0]
				pads = append(pads, strconv.Itoa((3-int(first[1]*4))*8+int(first[0]*8)))
			}
			if len(pads) == 0 {
				continue
			}
			plans++
			f := strings.Split(s.play, ",")
			if s.play == was || len(f) != 5 || f[0] != strconv.Itoa(plans) || f[1] != strconv.FormatInt(4*n, 10) || f[3] != "2000" || len(f[4])%4 != 0 || len(f[4]) < 8 || len(f[4]) > 4*playMaxPads {
				t.Fatalf("show %d: the plan for the Move: %q", c.show, s.play)
			}
			if p, _ := strconv.ParseInt(f[4][2:4], 16, 32); strconv.FormatInt(p, 10) != pads[0] {
				t.Errorf("show %d: it starts on the stroke's own pad: %s, not %s", c.show, f[4], pads[0])
			}
		}
		if plans < 8 || len(kinds) < 3 {
			t.Errorf("show %d: %d bars played, %d kinds of stroke", c.show, plans, len(kinds))
		}
		if b := s.infoBody(); !strings.HasSuffix(b, "|"+s.play) || len(b) > infoMax {
			t.Errorf("the Move is told: %s", b)
		}
		// a hand on the pads: the show leaves them
		s.control("burst 3 1 90 1", s.now(), s.now())
		before := s.eseq
		s.showHits(shows[c.show-1], 100, 201000, 2000)
		if s.eseq != before {
			t.Error("the show plays over the player")
		}
		s.mu.Unlock()
	}
}

// How much it plays: light is a stroke in two bars or so, medium one a bar, whatever the show; and in a scene without
// fingers, a stroke is a hit on each of its beats, along it.
func TestShowStrokeRate(t *testing.T) {
	for _, show := range []int{1, 2, 3, 4} {
		for vhits, most := range map[int]int{1: 50, 2: 100} {
			s := padServer(t)
			s.show.rng.Seed(7)
			s.mu.Lock()
			s.padAuto = true
			s.set.Look = look{A: 0, B: 1, Energy: 100, VHits: vhits, Show: show}
			strokes, last, first, next := 0, uint64(0), 0, -1.0
			for n := int64(0); n < 100; n++ {
				s.showHits(shows[show-1], n, 1000+2000*float64(n), 2000)
				for ; last < s.eseq; last++ {
					e := s.events[last%eventRing]
					if e.Path != nil {
						t.Fatalf("show %d: a stroke in a scene without fingers", show)
					}
					if e.At != next { // (not a beat after the last: a new one)
						strokes++
						first = e.Vel
					} else if e.Vel >= first && first > 1 {
						t.Fatalf("show %d: a stroke's later hits are softer: %d, %d", show, first, e.Vel)
					}
					next = e.At + 500
				}
			}
			s.mu.Unlock()
			if strokes > most || strokes < most/3 {
				t.Errorf("show %d, vhits %d: %d strokes in 100 bars, at most %d", show, vhits, strokes, most)
			}
		}
	}
}

// the colour jumps far enough to see, inside the show's limits
func TestHueJump(t *testing.T) {
	s := padServer(t)
	for _, p := range shows {
		s.show.hueF = float64(p.hueLo)
		for i := 0; i < 50; i++ {
			was, span := s.show.hueF, float64(p.hueHi-p.hueLo)
			s.show.hueJump(p)
			if d := math.Abs(s.show.hueF - was); d < 0.2*span || s.show.hueF < float64(p.hueLo) || s.show.hueF > float64(p.hueHi) {
				t.Fatalf("%s: %.1f to %.1f", p.name, was, s.show.hueF)
			}
		}
	}
}

// Copyright (c) 2026 Mathew Taylor — Licensed under GPL-3.0-only

package main

import (
	"math"
	"strings"
	"testing"
)

func tapServer(t *testing.T, show, vhits int) *server {
	s := padServer(t)
	s.show.rng.Seed(int64(10*show + vhits))
	s.padAuto = true
	s.set.Look = look{A: milkScene, B: 0, Energy: 80, VHits: vhits, Show: show}
	for id := range tapMilk() {
		s.milkNow = id
		break
	}
	return s
}

// In a MilkDrop preset that answers a tap, the show's playing is now and then taps: on the beat, on pads (so the Move's
// lights show where), mirrored in most ways of going; and strokes still come between.
func TestShowTaps(t *testing.T) {
	if n := len(tapMilk()); n < 100 || n > 600 {
		t.Fatalf("%d presets answer a tap", n)
	}
	for show := 1; show <= len(shows); show++ {
		for vhits := 1; vhits <= 3; vhits++ {
			s := tapServer(t, show, vhits)
			p, last, tapped, strokes, most, kinds := shows[show-1], uint64(0), 0, 0, 0, map[int]int{}
			for n := int64(0); n < 400; n++ {
				at := 1000 + 2000*float64(n)
				s.showHits(p, n, at, 2000)
				spots, was := map[float64][]visEvent{}, 0
				for ; last < s.eseq; last++ {
					e := s.events[last%eventRing]
					if !e.Tap {
						strokes++
						continue
					}
					was++
					b := (e.At - at) / 500
					if e.Path != nil || b < 0 || b >= 4 || math.Abs(2*b-math.Round(2*b)) > 1e-9 || b != math.Round(b) && !(p.busy && vhits == 3 && b == 3.5) ||
						e.Beat != float64(4*n)+b || e.Vel < 1 || e.Vel > 127 {
						t.Fatalf("show %d: a tap: %+v, on beat %.2f of the bar", show, e, b)
					}
					if (p.gentle || vhits == 1) && int(b)%2 == 1 {
						t.Fatalf("show %d, vhits %d: a tap on beat %.0f: every other one", show, vhits, b)
					}
					if c, r := e.X*8-0.5, e.Y*4-0.5; c != math.Round(c) || r != math.Round(r) || c < 0 || c > 7 || r < 0 || r > 3 {
						t.Fatalf("not on a pad: %+v", e)
					}
					spots[b] = append(spots[b], e)
				}
				if was == 0 {
					continue
				}
				tapped++
				kinds[s.show.tapKind]++
				most = max(most, was)
				want := map[int]int{tapPair: 2, tapCross: 2, tapFour: 4, tapRound: 1, tapRandom: 1}[s.show.tapKind]
				for b, l := range spots {
					if len(l) != want {
						t.Fatalf("show %d: %d taps at once, not %d", show, len(l), want)
					}
					if len(l) > 1 && math.Abs(l[0].X+l[1].X-1) > 1e-9 {
						t.Fatalf("show %d: not mirrored on beat %.1f: %+v", show, b, l)
					}
				}
				if f := strings.Split(s.play, ","); len(f) != 5 || len(f[4]) != 4*was {
					t.Fatalf("show %d: the Move lights each: %q, %d taps", show, s.play, was)
				}
			}
			if lo, hi := []int{0, 12, 40, 60}[vhits], []int{0, 60, 140, 200}[vhits]; tapped < lo || tapped > hi {
				t.Errorf("show %d, vhits %d: taps in %d of 400 bars (%d to %d)", show, vhits, tapped, lo, hi)
			}
			if strokes < 40 || most > 20 || vhits > 1 && len(kinds) != tapKinds {
				t.Errorf("show %d, vhits %d: %d strokes too, %d taps in a bar, ways: %v", show, vhits, strokes, most, kinds)
			}
		}
	}
}

// Not in a preset that doesn't answer, nor another scene, nor while the player's hands are on the pads.
func TestShowTapsOnlyWhereTheyShow(t *testing.T) {
	taps := func(set func(*server)) int {
		s := tapServer(t, 3, 3)
		set(s)
		n := 0
		for i, last := int64(0), uint64(0); i < 100; i++ {
			s.showHits(shows[2], i, 1000+2000*float64(i), 2000)
			for ; last < s.eseq; last++ {
				if s.events[last%eventRing].Tap {
					n++
				}
			}
		}
		return n
	}
	if n := taps(func(s *server) {}); n == 0 {
		t.Error("no taps at all")
	}
	for name, set := range map[string]func(*server){
		"a preset that doesn't answer": func(s *server) { s.milkNow = "5d3aa0" },
		"no preset":                    func(s *server) { s.milkNow = "" },
		"Ink":                          func(s *server) { s.set.Look.A = inkScene },
		"the pads in another mode":     func(s *server) { s.padAuto = false },
		"not playing the pads":         func(s *server) { s.set.Look.VHits = 0 },
	} {
		if n := taps(set); n != 0 {
			t.Errorf("%s: %d taps", name, n)
		}
	}
}

// Copyright (c) 2026 Mathew Taylor — Licensed under GPL-3.0-only

package main

import (
	"slices"
	"strconv"
	"strings"
	"testing"
)

// the MilkDrop presets: one picked brings the scene in, marks are kept, a look remembers its preset, the knob lets go
func TestMilk(t *testing.T) {
	s := padServer(t)
	s.mu.Lock()
	defer s.mu.Unlock()
	s.control("milk 0a1b2c", 2100, 2100)
	if l := s.set.Look; s.set.Milk != "0a1b2c" || l.B != milkScene || l.Auto == nil {
		t.Fatalf("picked: %q, the scene comes in: %+v", s.set.Milk, l)
	}
	s.control("milk ffffff", 6000, 6000)
	if l := s.set.Look; s.set.Milk != "ffffff" || l.visible() != milkScene || l.A != 0 {
		t.Fatalf("the next, on the same deck: %q %+v", s.set.Milk, l)
	}
	for _, bad := range []string{"milk ../../x", "milk 0A1B2C", "milkmark zz 1", "milk"} {
		s.control(bad, 6000, 6000)
	}
	if s.set.Milk != "ffffff" || len(s.set.MilkKeep)+len(s.set.MilkBin) != 0 {
		t.Errorf("not an id: %q %v %v", s.set.Milk, s.set.MilkKeep, s.set.MilkBin)
	}
	s.control("milkmark ffffff 1", 6000, 6000)
	s.control("milkmark 0a1b2c -1", 6000, 6000)
	s.control("milkmark 0a1b2c -1", 6000, 6000)
	if !slices.Equal(s.set.MilkKeep, []string{"ffffff"}) || !slices.Equal(s.set.MilkBin, []string{"0a1b2c"}) {
		t.Errorf("kept %v binned %v", s.set.MilkKeep, s.set.MilkBin)
	}
	s.control("milkmark ffffff -1", 6000, 6000) // a change of mind
	s.control("milkmark 0a1b2c 0", 6000, 6000)
	if len(s.set.MilkKeep) != 0 || !slices.Equal(s.set.MilkBin, []string{"ffffff"}) {
		t.Errorf("kept %v binned %v", s.set.MilkKeep, s.set.MilkBin)
	}

	s.control("snap save 2", 6000, 6000)
	s.control("set param 40", 6100, 6100)
	if s.set.Milk != "" {
		t.Error("the scene knob picks now")
	}
	s.control("snap load 2", 6200, 6200)
	if s.set.Milk != "ffffff" || s.set.Look.Param != 0 {
		t.Errorf("the look has its preset: %q", s.set.Milk)
	}
	s.control("milk -", 6300, 6300)
	if s.set.Milk != "" || s.milkSkip != 1 {
		t.Error("any: another, now")
	}
	s.set.Look.Show, s.set.Milk = 1, "ffffff"
	s.control("milk -", 6400, 6400)
	if s.set.Milk != "" || s.milkSkip != 1 {
		t.Error("with a show on: let go, and the show changes it in its own time")
	}
	s.set.Look.Show = 0
	s.milkShown("abcdef")
	if f := strings.Split(strings.Split(s.infoBody(), "|")[9], ","); f[len(f)-1] != strconv.Itoa(0xabcdef) {
		t.Errorf("the Move is told which shows: %v", f)
	}
	if v := string(s.viewState()); !strings.Contains(v, `"milkNow":"abcdef"`) || !strings.Contains(v, `"milkBin":["ffffff"]`) {
		t.Errorf("the phone page is told: %s", v)
	}
	s.milkShown("<b>")
	if s.milkNow != "" {
		t.Error("not an id")
	}
}

// MilkDrop is most of a show on a TV that can draw it, none of it on one that can't; and a slow one gives it up
func TestShowsUseMilkDrop(t *testing.T) {
	share := func(ready bool) float64 {
		n, on := 0, 0
		for show := 1; show <= len(shows); show++ {
			r := newShowRun(t, show, 128, true)
			r.s.set.Look.A = 0
			r.s.milkGL = ready
			r.play(1800000)
			for _, l := range r.looks {
				n++
				if l.visible() == milkScene {
					on++
				}
			}
		}
		return float64(on) / float64(n)
	}
	if x := share(false); x != 0 {
		t.Errorf("no WebGL2: %.2f of it", x)
	}
	if x := share(true); x < 0.55 || x > 0.85 {
		t.Errorf("%.2f of the shows is MilkDrop", x)
	}
}

func TestMilkSlow(t *testing.T) {
	s := padServer(t)
	good, bad := probeReport{GL2: true, FPS: 30, Milk: "0a1b2c"}, probeReport{GL2: true, FPS: 12, Milk: "0a1b2c"}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.set.Look.A, s.set.Look.XF, s.set.Look.Kal = milkScene, 0, 0
	if s.milkReady(1000) {
		t.Error("nothing known of the TV yet")
	}
	s.milkProbe(good, 1000)
	if !s.milkReady(1000) {
		t.Error("a TV that can")
	}
	for range 3 {
		s.milkProbe(bad, 2000)
	}
	s.milkProbe(good, 2000) // a slow moment
	for range 3 {
		s.milkProbe(bad, 3000)
	}
	if !s.milkReady(3000) {
		t.Error("given up too soon")
	}
	s.set.Look.XF, s.set.Look.B = 100, 19
	for range 9 {
		s.milkProbe(bad, 3000)
	}
	if !s.milkReady(3000) {
		t.Error("blamed for the scene in front of it")
	}
	s.set.Look.XF = 0
	s.milkProbe(bad, 3000)
	if s.milkReady(3001) || !s.milkReady(3000+milkAgain) {
		t.Error("slow: not for a while, then again")
	}
	s.milkProbe(probeReport{GL2: true, FPS: 12}, 3000+milkAgain) // slow, but not with MilkDrop on
	if s.milkLow != 0 {
		t.Error("another scene's slowness")
	}
}

// its pad while it is on: another preset, and one held is let go
func TestMilkNext(t *testing.T) {
	s := padServer(t)
	s.mu.Lock()
	defer s.mu.Unlock()
	s.control("launch 22", 2000, 2000)
	if s.set.Look.visible() != milkScene || s.milkSkip != 0 {
		t.Fatalf("it comes in: %+v", s.set.Look)
	}
	s.set.Milk = "0a1b2c"
	s.control("launch 22", 60000, 60000)
	if s.milkSkip != 1 || s.set.Milk != "" || s.set.Look.visible() != milkScene {
		t.Errorf("another: %d %q", s.milkSkip, s.set.Milk)
	}
}

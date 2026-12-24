// Copyright (c) 2026 Mathew Taylor — Licensed under GPL-3.0-only
package main

import (
	"math"
	"strings"
	"testing"
)

func padServer(t *testing.T) *server {
	s := newServer(t.TempDir())
	s.titleURL = func(string) string { return "http://127.0.0.1:1/" } // a saved link's title: refused at once, not asked of YouTube
	s.clock.ok = true
	s.grid = beatGrid{Run: true, B0: 1000, BPM: 120} // bar lines every 2000 ms from 1000
	s.set.Look = look{A: 0, B: 1, Energy: 60, Trails: 30, VHits: 2}
	return s
}

// a scene pad brings the scene in on the other deck on the next bar; one pressed during a fade takes the fade's
// place; one already on show does nothing
func TestLaunch(t *testing.T) {
	s := padServer(t)
	s.mu.Lock()
	defer s.mu.Unlock()
	s.control("launch 5", 2100, 2100)
	l := s.set.Look
	if l.B != 5 || l.A != 0 || l.XF != 100 || l.Auto == nil || l.Auto.To != 1 || math.Abs(l.Auto.Start-3000) > 1e-6 {
		t.Fatalf("launch 5: %+v auto %+v", l, l.Auto)
	}
	start := *l.Auto
	s.control("launch 7", 2300, 2300) // before the fade has finished: the new one takes its place
	if l = s.set.Look; l.B != 7 || l.A != 0 || *l.Auto != start || l.XF != 100 {
		t.Errorf("launch 7 during the fade: %+v", l)
	}
	s.control("launch 7", 6000, 6000) // it is on show
	if *s.set.Look.Auto != start {
		t.Error("launching the scene on show started a fade")
	}
	s.control("launch 2", 6100, 6100) // 3000..5000 was the fade, over: A is the other deck now
	if l = s.set.Look; l.A != 2 || l.B != 7 || l.XF != 0 || l.Auto.To != 0 || l.Auto.Start <= 6100 {
		t.Errorf("launch 2: %+v auto %+v", l, l.Auto)
	}
	// the show leaves the scene knobs alone for a while after a pad
	if !s.show.held(6200, "a", "b", "xf") || s.show.held(6100+showHold+1, "a") {
		t.Error("a scene pad should hold the scene knobs")
	}
	s.control("launch 99", 20000, 20000)
	if l := s.set.Look; l.A != 2 && l.B != maxScenes-1 {
		t.Errorf("launch 99: %+v", l)
	}
}

func TestCut(t *testing.T) {
	s := padServer(t)
	s.mu.Lock()
	defer s.mu.Unlock()
	s.control("auto", 2100, 2100)
	s.control("cut", 2200, 2200)
	if l := s.set.Look; l.XF != 0 || l.Auto != nil {
		t.Errorf("cut: %+v", l)
	}
	s.control("cut", 2300, 2300)
	if s.set.Look.XF != 100 {
		t.Error("cut again")
	}
}

func TestSnaps(t *testing.T) {
	s := padServer(t)
	s.mu.Lock()
	defer s.mu.Unlock()
	s.control("set a 4", 2000, 2000)
	s.control("set mode 6", 2000, 2000)
	s.control("set hue 30", 2000, 2000)
	s.control("set trails 80", 2000, 2000)
	s.control("set kal 3", 2000, 2000)
	s.control("snap save 3", 2000, 2000)
	if s.savedMask() != 1<<3 || s.set.Snaps[3].Scene != 4 || s.set.Snaps[3].Mode != 6 {
		t.Fatalf("saved %+v mask %b", s.set.Snaps[3], s.savedMask())
	}
	s.control("set mode 0", 2100, 2100)
	s.control("set kal 0", 2100, 2100)
	s.control("snap load 3", 2200, 2200) // a look that was never saved does nothing: 5 is empty
	s.control("snap load 5", 2200, 2200)
	if s.set.Look.Mode != 6 || s.set.Look.Kal != 3 || s.set.Look.Hue != 30 || s.set.Look.Trails != 80 {
		t.Errorf("load: %+v", s.set.Look)
	}
	s.control("set a 8", 9000, 9000) // another scene on show: loading brings 4 back in on the next bar
	s.control("snap load 3", 9100, 9100)
	if l := s.set.Look; l.B != 4 || l.Auto == nil || l.Auto.To != 1 || l.XF != 100 {
		t.Errorf("load brings the scene in: %+v auto %+v", l, l.Auto)
	}
	// saved looks survive a clean; nonsense in the file is clamped
	s.set.Snaps[0] = snap{Set: true, Scene: 99, Mode: 99, Kal: -4, Hue: 400, Energy: -1, Trails: 101, Param: 700}
	s.set = s.set.clean()
	if k := s.set.Snaps[0]; k.Scene != maxScenes-1 || k.Mode != mergeModes-1 || k.Kal != 0 || k.Hue != 100 || k.Energy != 0 || k.Trails != 100 || k.Param != 100 || !k.Set {
		t.Errorf("clean: %+v", k)
	}
}

func TestFX(t *testing.T) {
	s := padServer(t)
	s.mu.Lock()
	defer s.mu.Unlock()
	s.control("fx black 1", 1000, 1000)
	s.control("fx strobe 1", 1000, 1000)
	s.control("fx nonsense 1", 1000, 1000)
	if !s.fx.Black || !s.fx.Strobe || s.fx.Freeze {
		t.Fatalf("fx %+v", s.fx)
	}
	s.control("fx black 0", 2000, 2000)
	if s.fx.Black || !s.fx.Strobe {
		t.Errorf("released: %+v", s.fx)
	}
	s.fxExpire(1000 + fxMax - 1) // the release of a hold that got lost: it ends by itself, fxMax after the press
	if !s.fx.Strobe {
		t.Error("ended too soon")
	}
	s.fxExpire(1000 + fxMax + 1)
	if s.fx != (fxState{}) {
		t.Errorf("a lost release left %+v", s.fx)
	}
	if string(s.viewState()) == "" || !contains2(string(s.viewState()), `"fx":{"black":false,"strobe":false,"freeze":false,"only":false,"held":[0,0,0,0,0,0,0,0]}`) {
		t.Errorf("state %s", s.viewState())
	}
}

// a tap on a hold pad (on and off a few ms apart) still shows for fxMin; a second press keeps it going
// The Move's lamps: the holds, whoever has them, and whether a page still says it shows the picture.
func TestLamps(t *testing.T) {
	s := padServer(t)
	s.mu.Lock()
	defer s.mu.Unlock()
	fx := func() string {
		return strings.Split(strings.Split(s.infoBody(), "|")[9], ",")[27]
	}
	if fx() != "0" {
		t.Error("nothing held:", fx())
	}
	s.control("fx strobe 1", 1000, 1000)
	s.control("fx freeze 1", 1000, 1000)
	if fx() != "6" {
		t.Error("strobe and freeze:", fx())
	}
	s.control("fx strobe 0", 3000, 3000)
	s.control("fx black 1", 3000, 3000)
	if fx() != "5" {
		t.Error("black and freeze:", fx())
	}
	s.fxExpire(3001 + fxMax)
	if fx() != "0" {
		t.Error("a lost release:", fx())
	}
	s.probe, s.probeAt = "GL2 60fps", 5000
	if s.pageGone(5000 + probeGone); s.probe == "" {
		t.Error("three reports missed: it may still come")
	}
	if s.pageGone(5001 + probeGone); s.probe != "" {
		t.Error("the page is gone")
	}
}

func TestFXTap(t *testing.T) {
	s := padServer(t)
	s.mu.Lock()
	defer s.mu.Unlock()
	s.control("fx black 1", 5000, 5000)
	s.control("fx black 0", 5030, 5030)
	if !s.fx.Black {
		t.Fatal("a tap showed nothing")
	}
	s.fxExpire(5000 + fxMin - 1)
	if !s.fx.Black {
		t.Error("ended too soon")
	}
	s.fxExpire(5000 + fxMin)
	if s.fx.Black {
		t.Error("a tap should end after fxMin")
	}
	s.control("fx strobe 1", 9000, 9000) // let go early, pressed again before it ends: it stays on until the next let go
	s.control("fx strobe 0", 9010, 9010)
	s.control("fx strobe 1", 9100, 9100)
	s.fxExpire(9000 + fxMin + 50)
	if !s.fx.Strobe {
		t.Error("a second press should cancel the pending end")
	}
	s.control("fx strobe 0", 12000, 12000)
	if s.fx.Strobe {
		t.Error("a long hold ends when let go")
	}
}

func contains2(s, sub string) bool {
	for i := 0; i+len(sub) <= len(s); i++ {
		if s[i:i+len(sub)] == sub {
			return true
		}
	}
	return false
}

// the shows play the pads: nothing at 0, more at 3 than at 1, on the 16ths of the coming bar, in their own pattern
func TestShowPlaysPads(t *testing.T) {
	count := func(show, vhits int, auto bool) (n int, steps map[int]int, e []visEvent) {
		s := padServer(t)
		s.show.rng.Seed(3)
		s.mu.Lock()
		defer s.mu.Unlock()
		s.control("move 4 0 "+map[bool]string{false: "0", true: "1"}[auto], 1000, 1000)
		s.set.Look.VHits = vhits
		s.control("show "+string(rune('0'+show)), 1000, 1000)
		s.set.Look.VHits = vhits
		steps = map[int]int{}
		for now := 1000.0; now < 1000+60000; now += 100 {
			s.showTick(now)
		}
		for i := uint64(0); i < min(s.eseq, eventRing); i++ {
			ev := s.events[(s.eseq-1-i)%eventRing]
			e = append(e, ev)
		}
		return int(s.eseq), steps, e
	}
	if n, _, _ := count(3, 0, true); n != 0 {
		t.Errorf("vhits 0 still played %d pads", n)
	}
	if n, _, _ := count(3, 3, false); n != 0 {
		t.Errorf("a show played %d pads with the Move's pads not in Virtual VJ mode", n)
	}
	lo, _, _ := count(3, 1, true)
	hi, _, evs := count(3, 3, true)
	if lo < 20 || hi < lo*3/2 {
		t.Errorf("rave: %d hits at vhits 1, %d at 3", lo, hi)
	}
	for _, ev := range evs {
		step := (ev.At - 1000) / (2000.0 / 16) // 120 bpm, 4 beats: a bar is 2000 ms
		if math.Abs(step-math.Round(step)) > 1e-6 || ev.Vel < 1 || ev.Vel > 127 || ev.X <= 0 || ev.X >= 1 || ev.Y <= 0 || ev.Y >= 1 || ev.Kind != "burst" || ev.Beat < 0 {
			t.Fatalf("event %+v (16th %.3f)", ev, step)
		}
	}
	// techno plays off the beat: only on the 16ths its pattern has
	_, _, tech := count(1, 3, true)
	if len(tech) < 10 {
		t.Fatalf("techno played %d pads", len(tech))
	}
	for _, ev := range tech {
		step := int(math.Round((ev.At - 1000) / (2000.0 / 16)))
		if step%4 == 0 || step%4 == 1 {
			t.Fatalf("techno on 16th %d", step)
		}
	}
	// no show: no pads
	if n, _, _ := count(0, 3, true); n != 0 {
		t.Errorf("no show played %d pads", n)
	}
}

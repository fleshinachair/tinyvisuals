// Copyright (c) 2026 Mathew Taylor — Licensed under GPL-3.0-only

package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// Lined up, a scene changes nothing on the TV until Fade (on the next bar) or Cut (now) brings it in.
func TestCueScene(t *testing.T) {
	s := padServer(t)
	s.mu.Lock()
	defer s.mu.Unlock()
	was := s.set.Look
	s.control("cue scene 5", 2100, 2100)
	if s.cue == nil || s.cue.Scene != 5 || s.set.Look != was {
		t.Fatalf("lined up: %+v, the TV as it was: %+v", s.cue, s.set.Look)
	}
	if v := string(s.viewState()); !strings.Contains(v, `"cue":{"scene":5,"milk":""}`) {
		t.Errorf("the phone is told: %s", v)
	}
	if f := strings.Split(strings.Split(s.infoBody(), "|")[9], ","); f[25] != "5" || f[26] != "-1" {
		t.Errorf("the Move is told: %v", f)
	}
	for _, bad := range []string{"cue scene 21", "cue scene 99", "cue scene -1", "cue milk ../x", "cue kind nonsense", "cue", "cue scene"} {
		s.control(bad, 2100, 2100)
		if s.cue == nil || s.cue.Scene != 5 {
			t.Fatalf("%s: %+v", bad, s.cue)
		}
	}
	s.control("auto 3", 2100, 2100)
	if l := s.set.Look; s.cue != nil || l.B != 5 || l.Auto == nil || l.Auto.Start != 3000 || l.Auto.To != 1 || l.Auto.How != 2 {
		t.Errorf("Fade: in from the next bar, with the change picked: %+v %+v", l, l.Auto)
	}
	s.control("cue scene 7", 6000, 6000)
	s.control("cut", 6000, 6000)
	if l := s.set.Look; s.cue != nil || l.visible() != 7 || l.Auto != nil {
		t.Errorf("Cut: now: %+v", l)
	}
	x := s.set.Look.XF
	s.control("cut", 6100, 6100)
	if s.set.Look.XF != 100-x {
		t.Error("with nothing lined up Cut swaps the decks, as ever")
	}
	s.control("cue scene 3", 7000, 7000)
	s.control("cue off", 7000, 7000)
	if s.cue != nil || !strings.Contains(string(s.viewState()), `"cue":null`) {
		t.Error("dropped")
	}
	// one forgotten goes by itself, but not while a phone shows it
	s.control("cue scene 3", 7000, 7000)
	s.cuePages = 1
	s.cueTick(7000 + 2*cueKeep)
	s.cuePages = 0
	s.cueTick(7000 + 2.5*cueKeep)
	if s.cue == nil {
		t.Error("it was on the phone until now")
	}
	s.cueTick(7000 + 3.5*cueKeep)
	if s.cue != nil {
		t.Error("forgotten: it goes")
	}
}

// A preset: over another scene it comes in as a scene does, over another preset on the bar line.
func TestCueMilk(t *testing.T) {
	s := padServer(t)
	s.mu.Lock()
	defer s.mu.Unlock()
	s.control("cue milk dd3387", 2100, 2100)
	if s.cue == nil || s.cue.Scene != milkScene || s.cue.Milk != "dd3387" || s.set.Milk != "" {
		t.Fatalf("%+v, picked %q", s.cue, s.set.Milk)
	}
	s.control("auto", 2100, 2100)
	if l := s.set.Look; s.cue != nil || s.set.Milk != "dd3387" || l.B != milkScene || l.Auto == nil {
		t.Errorf("over a scene: %q %+v", s.set.Milk, l)
	}
	seen := map[string]bool{}
	for i := 0; i < 10; i++ {
		s.control("cue kind particles", 9000, 9000)
		if id := s.cue.Milk; milkKindOf(id) != 5 || seen[id] {
			t.Fatalf("%d: %s, kind %d, seen %v", i, id, milkKindOf(id), seen[id])
		}
		seen[s.cue.Milk] = true
	}
	s.control("cue kind next", 9000, 9000)
	id := s.cue.Milk
	if milkKindOf(id) != 5 || s.set.Milk != "dd3387" {
		t.Errorf("next is of the kind lined up: %s; the TV's stays: %s", id, s.set.Milk)
	}
	s.control("auto", 9100, 9100) // bar lines at 9000, 11000; the lead 200
	s.cueTick(10900)
	if s.cue == nil || s.set.Milk != "dd3387" {
		t.Error("not before the bar line")
	}
	s.cueTick(10990)
	if s.set.Milk != id || s.milkWas[len(s.milkWas)-1] != id || s.cue == nil || s.cue.Milk != "dd3387" {
		t.Errorf("on the bar line: %q, cue %+v", s.set.Milk, s.cue)
	}
	s.control("cue kind any", 12000, 12000)
	id = s.cue.Milk
	s.control("cut", 12000, 12000)
	if s.set.Milk != id || s.milkHow != -1 || s.set.Look.visible() != milkScene {
		t.Error("Cut: now, on the same deck")
	}
}

// Cutting between two presets: the one that leaves the TV is lined up again, so Cut (or Fade) goes to and fro.
func TestCueToAndFro(t *testing.T) {
	s := padServer(t)
	s.mu.Lock()
	defer s.mu.Unlock()
	s.set.Look = look{A: milkScene, B: 0}
	x, y := "dd3387", s.chooseMilk(5)
	s.control("milk "+x, 2000, 2000)
	s.control("cue milk "+y, 2100, 2100)
	n := 0
	for now := 2200.0; now < 3000; now += 100 {
		s.control("cut", now, now)
		s.cueTick(now + 50)
		on, off := y, x
		if n++; n%2 == 0 {
			on, off = x, y
		}
		if s.set.Milk != on || s.cue == nil || s.cue.Milk != off || s.milkHow != -1 {
			t.Fatalf("cut %d: %q on, %+v lined up", n, s.set.Milk, s.cue)
		}
	}
	if v := string(s.viewState()); !strings.Contains(v, `"milkHow":-1`) {
		t.Error("the TV isn't told it is a cut")
	}
	if len(s.milkWas) != 2 {
		t.Errorf("Back goes through what has played, not each cut: %v", s.milkWas)
	}
	was := s.set.Milk
	s.control("auto 4", 4000, 4000) // bar lines at 3000, 5000; the change picked is kept for it
	s.cueTick(4500)
	if s.set.Milk != was {
		t.Error("Fade: not before the bar line")
	}
	s.cueTick(4990)
	if s.set.Milk == was || s.cue == nil || s.cue.Milk != was || s.milkHow != 4 {
		t.Errorf("Fade: %q, how %d, %+v", s.set.Milk, s.milkHow, s.cue)
	}
	// another preset, or another scene, and the one waiting is dropped: Cut is the decks' again
	s.control("milkgo particles", 5000, 5000)
	s.cueTick(5010)
	if s.cue != nil || s.milkHow != 0 {
		t.Errorf("another preset picked: %+v", s.cue)
	}
	s.control("cut", 5100, 5100)
	if s.set.Look.visible() != 0 {
		t.Error("then Cut goes to the other deck")
	}
	s.control("cut", 5200, 5200)
	s.control("cue milk "+x, 5300, 5300)
	s.control("cut", 5400, 5400)
	s.set.Look.XF = 100
	s.cueTick(5500)
	if s.cue != nil {
		t.Error("another scene on the TV")
	}
}

// MilkDrop on both decks: Cut and Fade are between the last two presets, with nothing lined up first.
func TestCutBothMilk(t *testing.T) {
	s := padServer(t)
	s.mu.Lock()
	defer s.mu.Unlock()
	s.set.Look = look{A: milkScene, B: milkScene}
	s.control("milk dd3387", 2000, 2000)
	s.control("cut", 2100, 2100)
	y := s.set.Milk
	if y == "dd3387" || y == "" || s.set.Look.XF != 0 {
		t.Fatalf("only one has played: another: %q %+v", y, s.set.Look)
	}
	s.control("cue off", 2200, 2200)
	s.control("cut", 2300, 2300)
	if s.set.Milk != "dd3387" {
		t.Errorf("back to the one before: %q", s.set.Milk)
	}
	s.control("cut", 2400, 2400)
	if s.set.Milk != y {
		t.Errorf("and forth: %q", s.set.Milk)
	}
}

// The phone's preview counts as one while it is open, and the module sends the sound for it when it needs it.
func TestCuePage(t *testing.T) {
	s := padServer(t)
	srv := httptest.NewServer(s.handler())
	defer srv.Close()
	pages := func(want int) bool {
		for i := 0; i < 100; i++ {
			s.mu.Lock()
			n := s.cuePages
			s.mu.Unlock()
			if n == want {
				return true
			}
			time.Sleep(10 * time.Millisecond)
		}
		return false
	}
	r, err := http.Get(srv.URL + "/api/events?cue=1")
	if err != nil {
		t.Fatal(err)
	}
	if !pages(1) {
		t.Error("not counted")
	}
	s.mu.Lock()
	s.control("cue scene 3", 2100, 2100)
	s.askWave()
	a := s.waveOn
	s.control("cue milk dd3387", 2100, 2100)
	s.askWave()
	b := s.waveOn
	s.mu.Unlock()
	if a || !b {
		t.Errorf("the sound is asked for: %v for a scene, %v for a preset", a, b)
	}
	r.Body.Close()
	if !pages(0) {
		t.Error("closed, and still counted")
	}
}

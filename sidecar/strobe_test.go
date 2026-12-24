// Copyright (c) 2026 Mathew Taylor — Licensed under GPL-3.0-only

package main

import (
	"encoding/json"
	"strings"
	"testing"
)

// The strobe's settings: nothing faster than 3 a second without the player's yes, which no flashing takes back.
func TestStrobe(t *testing.T) {
	s := padServer(t)
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.set.Strobe != defaultStrobe || s.set.Strobe.Fast || s.set.Strobe.Rate != strobeSafe {
		t.Fatalf("locked in a new install: %+v", s.set.Strobe)
	}
	do := func(cmds ...string) strobeSet {
		for _, c := range cmds {
			s.control("strobe "+c, 1000, 1000)
		}
		return s.set.Strobe
	}
	if b := do("rate 6", "rate 7", "level 80"); b.Rate != strobeSafe || b.Level != 80 {
		t.Errorf("no speeds before the yes; how bright, yes: %+v", b)
	}
	if b := do("fast 1"); !b.Fast || b.Rate != strobeFirst {
		t.Errorf("unlocked: 8th triplets first: %+v", b)
	}
	if b := do("rate 6", "hz 125", "fast 1"); b.Rate != 6 || b.Hz != 125 {
		t.Errorf("after it: %+v", b)
	}
	b := do("rate 9", "hz 900", "colour 99", "shape 9", "pattern 9", "length 99", "level 3", "nonsense 4", "rate")
	if b != (strobeSet{Rate: strobeHz, Hz: hzMax, Colour: strobeColours - 1, Shape: strobeShapes - 1, Pattern: strobePats - 1, Length: 70, Level: 10, Fast: true}) {
		t.Errorf("each to its end: %+v", b)
	}
	if f := strings.Split(strings.Split(s.infoBody(), "|")[9], ","); len(f) != 30+milkPads || strings.Join(f[28:36], ",") != "7,250,7,5,3,70,10,1" {
		t.Errorf("the Move is told: %v", f)
	}
	var st struct{ Strobe strobeSet }
	if err := json.Unmarshal(s.viewState(), &st); err != nil || st.Strobe != b {
		t.Errorf("and the pages: %v %+v", err, st.Strobe)
	}
	if b = do("fast 0"); b.Fast || b.Rate != strobeSafe {
		t.Errorf("locked again: %+v", b)
	}
	do("fast 1", "rate 5")
	s.control("noflash 1", 2000, 2000)
	if b = do("fast 1", "rate 5"); b.Fast || b.Rate != strobeSafe {
		t.Errorf("no flashing takes the yes back, and takes no other: %+v", b)
	}
	s.control("noflash 0", 3000, 3000)
	if s.set.Strobe.Fast {
		t.Error("it has to be asked for again")
	}
}

// The strobe alone, no visuals: a hold like the others, for the fast one only.
func TestStrobeAlone(t *testing.T) {
	s := padServer(t)
	s.mu.Lock()
	defer s.mu.Unlock()
	is := func(what string, strobe, only bool) {
		t.Helper()
		if s.fx.Strobe != strobe || s.fx.Only != only || strings.Contains(string(s.viewState()), `"only":true`) != only {
			t.Errorf("%s: strobe %v, alone %v", what, s.fx.Strobe, s.fx.Only)
		}
	}
	s.control("fx strobe 2", 1000, 1000)
	is("locked: the plain one", true, false)
	s.control("fx strobe 0", 2000, 2000)
	s.control("strobe fast 1", 2000, 2000)
	s.control("fx strobe 2", 3000, 3000)
	is("held", true, true)
	s.control("fx strobe 1", 3500, 3500)
	is("the visuals back", true, false)
	s.control("fx strobe 2", 4000, 4000)
	s.control("fx strobe 0", 5000, 5000)
	is("let go", false, false)
	s.control("fx strobe 2", 6000, 6000)
	s.control("fx strobe 0", 6050, 6050)
	is("a flick still shows", true, true)
	s.fxExpire(6000 + fxMin)
	is("and is over", false, false)
	s.control("fx strobe 2", 7000, 7000)
	s.fxExpire(7001 + fxMax)
	is("a lost release", false, false)
	s.control("fx strobe 2", 30000, 30000)
	s.control("noflash 1", 30100, 30100)
	is("no flashing", false, false)
}

// Settings from before it, or put together by hand.
func TestStrobeSettings(t *testing.T) {
	c := defaultSettings
	if err := json.Unmarshal([]byte(`{"strobe": 6, "strobe_level": 40}`), &c); err != nil || c.clean().Strobe != defaultStrobe {
		t.Errorf("the numbers a build before this one kept: %v %+v", err, c.Strobe)
	}
	c = defaultSettings
	if err := json.Unmarshal([]byte(`{"no_flash": true, "strobe_set": {"rate": 6, "hz": 250, "fast": true}}`), &c); err != nil {
		t.Fatal(err)
	}
	if b := c.clean().Strobe; b.Fast || b.Rate != strobeSafe {
		t.Errorf("no flashing wins: %+v", b)
	}
}

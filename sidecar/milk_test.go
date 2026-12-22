// Copyright (c) 2026 Mathew Taylor — Licensed under GPL-3.0-only

package main

import (
	"slices"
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
	if s.set.Milk != "" {
		t.Error("in turn again")
	}
	s.milkShown("abcdef")
	if v := string(s.viewState()); !strings.Contains(v, `"milkNow":"abcdef"`) || !strings.Contains(v, `"milkBin":["ffffff"]`) {
		t.Errorf("the phone page is told: %s", v)
	}
	s.milkShown("<b>")
	if s.milkNow != "" {
		t.Error("not an id")
	}
}

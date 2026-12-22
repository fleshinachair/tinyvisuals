// Copyright (c) 2026 Mathew Taylor — Licensed under GPL-3.0-only

package main

// The MilkDrop scene's presets. The TV page has them (web/milk.js) and plays them in turn; this keeps the one the
// player picked, and what they thought of each as they went through them on the phone page: kept or binned. Known
// here only by their ids: the names are the pages'.

import (
	"regexp"
	"slices"
)

const maxMilk = 500 // ids in each list

var milkID = regexp.MustCompile(`^[0-9a-f]{6}$`)

func (c *settings) cleanMilk() {
	if !milkID.MatchString(c.Milk) {
		c.Milk = ""
	}
	seen := map[string]bool{}
	list := func(l []string) []string {
		out := []string{}
		for _, id := range l {
			if milkID.MatchString(id) && !seen[id] && len(out) < maxMilk {
				seen[id] = true
				out = append(out, id)
			}
		}
		return out
	}
	c.MilkBin = list(c.MilkBin)
	c.MilkKeep = list(c.MilkKeep)
	for i := range c.Snaps {
		if !milkID.MatchString(c.Snaps[i].Milk) {
			c.Snaps[i].Milk = ""
		}
	}
}

// pickMilk plays a preset ("-": in turn again), and brings its scene in on the next bar if it isn't on. s.mu is held.
func (s *server) pickMilk(id string, t, now float64) {
	if id == "-" {
		s.set.Milk = ""
		s.set.Look.Param = 0 // the knob would pick one
		s.settingsChanged()
		return
	}
	if !milkID.MatchString(id) {
		return
	}
	s.set.Milk = id
	if l := &s.set.Look; l.visible() != milkScene {
		s.launch(milkScene, t, now)
	} else {
		s.touch("a", now) // the player's: a show leaves the scenes alone a while
	}
	s.settingsChanged()
}

// markMilk: a preset kept (1), binned (-1), or neither (0). s.mu is held.
func (s *server) markMilk(id string, mark int) {
	if !milkID.MatchString(id) {
		return
	}
	is := func(x string) bool { return x == id }
	c := &s.set
	c.MilkKeep, c.MilkBin = slices.DeleteFunc(c.MilkKeep, is), slices.DeleteFunc(c.MilkBin, is)
	switch {
	case mark > 0 && len(c.MilkKeep) < maxMilk:
		c.MilkKeep = append(c.MilkKeep, id)
	case mark < 0 && len(c.MilkBin) < maxMilk:
		c.MilkBin = append(c.MilkBin, id)
	}
	s.settingsChanged()
}

// milkShown: the TV says which preset it shows. s.mu is held.
func (s *server) milkShown(id string) {
	if !milkID.MatchString(id) {
		id = ""
	}
	if id != s.milkNow {
		s.milkNow = id
		s.changed()
	}
}

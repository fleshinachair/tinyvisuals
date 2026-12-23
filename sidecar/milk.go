// Copyright (c) 2026 Mathew Taylor — Licensed under GPL-3.0-only

package main

// The MilkDrop scene's presets. The TV page has them (web/milk.js) and plays them in turn for a show; this keeps the one the
// player picked, and what they thought of each as they went through them on the phone page: kept or binned. Known
// here only by their ids: the names are the pages'.

import (
	"log"
	"regexp"
	"slices"
	"strconv"
)

const (
	maxMilk   = 500       // ids in each list
	milkSlowN = 4         // probes in a row under milkFPS, with the scene on: this TV is too slow for it...
	milkFPS   = 20.0      //
	milkAgain = 1800000.0 // ...for half an hour (ms); then it may try again
)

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

// milkNumber is a preset's id as a number, for the Move's look field; -1 for none.
func milkNumber(id string) int {
	if !milkID.MatchString(id) {
		return -1
	}
	n, _ := strconv.ParseInt(id, 16, 32)
	return int(n)
}

// pickMilk plays a preset ("-": any; with no show on, another one, now, which stays), and brings its scene in on the next bar if it isn't on. s.mu is held.
func (s *server) pickMilk(id string, t, now float64) {
	if id == "-" {
		s.set.Milk = ""
		s.set.Look.Param = 0 // the knob would pick one
		if s.set.Look.Show == 0 {
			s.nextMilk(t, now)
			return
		}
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

// nextMilk plays another preset now, by the page's own choice, or brings the scene in if it isn't on. s.mu is held.
func (s *server) nextMilk(t, now float64) {
	s.set.Milk = ""
	if s.set.Look.visible() != milkScene {
		s.launch(milkScene, t, now)
	} else {
		s.milkSkip++
		s.touch("a", now)
	}
	s.settingsChanged()
}

// milkProbe: what the page on the TV says of itself. The shows only use MilkDrop on a TV that can draw it (WebGL2),
// and give it up for a while when it can't keep up: only while it is the picture, as the page says its preset with it on
// the hidden deck too, or both decks drawn (a spliced mirror). s.mu is held.
func (s *server) milkProbe(p probeReport, now float64) {
	s.milkGL = p.GL2
	switch {
	case p.Milk == "" || p.FPS >= milkFPS:
		s.milkLow = 0
	case s.set.Look.visible() != milkScene || s.set.Look.Kal > 4: // another scene's slowness, or it can't be told
	case s.milkLow+1 >= milkSlowN:
		s.milkLow, s.milkOffTo = 0, now+milkAgain
		log.Printf("MilkDrop is slow on this TV (%.0f fps): the shows leave it out for a while", p.FPS)
	default:
		s.milkLow++
	}
}

// milkReady: a show may use MilkDrop. s.mu is held.
func (s *server) milkReady(now float64) bool { return s.milkGL && now >= s.milkOffTo }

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

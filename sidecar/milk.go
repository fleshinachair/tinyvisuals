// Copyright (c) 2026 Mathew Taylor — Licensed under GPL-3.0-only

package main

// The MilkDrop scene's presets. The TV page has them (web/milk.js) and plays them in turn for a show; this keeps the one the
// player picked, the ones they kept (their favourites, on the phone page), the ones on the Move's own pads, and which came before which, for its Back and Next. Known here by their ids: the names are the pages'.

import (
	"bytes"
	"encoding/json"
	"log"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
)

const (
	maxMilk   = 2000      // ids in each list
	milkSlowN = 4         // probes in a row under milkFPS, with the scene on: this TV is too slow for it...
	milkFPS   = 20.0      //
	milkAgain = 1800000.0 // ...for half an hour (ms); then it may try again
	milkPads  = 8         // presets on the Move's pads
	milkPast  = 400       // how many of those that played it remembers
)

var (
	milkID   = regexp.MustCompile(`^[0-9a-f]{6}$`)
	milkKind = regexp.MustCompile(`^[a-z]{1,20}$`) // "keep", or a kind as the pages know them (web/milk.js)
)

// milkPack is the list the TV page picks by (scripts/milk.mjs makes it): the kinds, and each preset's id and marks.
var milkPack = sync.OnceValue(func() (p struct {
	kinds []string
	list  []struct {
		ID      string `json:"id"`
		Kind    int    `json:"k"`
		Flicker int    `json:"f"` // all its light flickers
		Taps    int    `json:"t"` // it answers a tap (taps.go)
	}
}) {
	b, _ := webFiles.ReadFile("web/milk.js")
	for name, v := range map[string]any{"self.TVMilkKinds = ": &p.kinds, "self.TVMilk = ": &p.list} {
		_, js, _ := bytes.Cut(b, []byte(name))
		if err := json.NewDecoder(bytes.NewReader(js)).Decode(v); err != nil {
			log.Printf("the MilkDrop presets' list: %v", err)
		}
	}
	return p
})

func (c *settings) cleanMilk() {
	if !milkID.MatchString(c.Milk) {
		c.Milk = ""
	}
	keep := []string{}
	for _, id := range c.MilkKeep {
		if milkID.MatchString(id) && !slices.Contains(keep, id) && len(keep) < maxMilk {
			keep = append(keep, id)
		}
	}
	c.MilkKeep = keep
	if !milkKind.MatchString(c.MilkFrom) {
		c.MilkFrom = ""
	}
	c.MilkPads = slices.Grow(c.MilkPads, milkPads)[:milkPads]
	for i, id := range c.MilkPads {
		if !milkID.MatchString(id) {
			c.MilkPads[i] = ""
		}
	}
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
	s.milkHow = 0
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
	s.milkPlayed(id)
	if l := &s.set.Look; l.visible() != milkScene {
		s.launch(milkScene, t, now)
	} else {
		s.touch("a", now) // the player's: a show leaves the scenes alone a while
	}
	s.settingsChanged()
}

// milkPlayed notes the preset that plays now, after the one before it; going back and picking then starts a new way on,
// as a browser's Back does. s.mu is held.
func (s *server) milkPlayed(id string) {
	if len(s.milkWas) > 0 && s.milkWas[s.milkAt] == id {
		return
	}
	if len(s.milkWas) > 0 {
		s.milkWas = s.milkWas[:s.milkAt+1]
	}
	s.milkWas = append(s.milkWas, id)
	if n := len(s.milkWas) - milkPast; n > 0 {
		s.milkWas = slices.Delete(s.milkWas, 0, n)
	}
	s.milkAt = len(s.milkWas) - 1
}

// milkOn is the preset that plays, or will: the one picked, else what the TV says it shows; "" none. s.mu is held.
func (s *server) milkOn() string {
	if s.set.Milk != "" {
		return s.set.Milk
	}
	return s.milkNow
}

// goMilk is the Move's MilkDrop pads: "back" and "next" through what has played (past the last, next is another of the
// same kind), a kind (in small letters) for another of it, "any" for one of any. Not one that played
// lately, nor with no flashing on one that flickers. s.mu is held.
func (s *server) goMilk(what string, t, now float64) {
	kind, ok := -1, true
	switch what {
	case "back":
		if s.milkAt > 0 {
			s.milkAt--
			s.pickMilk(s.milkWas[s.milkAt], t, now)
		}
		return
	case "next":
		if s.milkAt+1 < len(s.milkWas) {
			s.milkAt++
			s.pickMilk(s.milkWas[s.milkAt], t, now)
			return
		}
		kind = milkKindOf(s.milkOn())
	default:
		kind, ok = milkKindNamed(what)
	}
	if ok {
		s.pickMilk(s.chooseMilk(kind), t, now)
	}
}

// milkKindOf is a preset's kind, by its number; -1 not known.
func milkKindOf(id string) int {
	for _, m := range milkPack().list {
		if m.ID == id {
			return m.Kind
		}
	}
	return -1
}

// milkKindNamed is the number of a kind given in small letters, -1 for "any"; false: there is no such kind.
func milkKindNamed(name string) (int, bool) {
	k := slices.IndexFunc(milkPack().kinds, func(k string) bool { return strings.ToLower(k) == name })
	return k, k >= 0 || name == "any"
}

// chooseMilk is a preset of a kind (-1 any), by chance: goMilk's rules. s.mu is held.
func (s *server) chooseMilk(kind int) string {
	var ids []string
	for _, m := range milkPack().list {
		if (kind < 0 || m.Kind == kind) && !(s.set.NoFlash && m.Flicker == 1) {
			ids = append(ids, m.ID)
		}
	}
	// the last of them that played or were lined up, up to half of them, wait their turn
	wait := len(ids) / 2
	for _, was := range [][]string{s.cued, s.milkWas} {
		for i := len(was) - 1; i >= 0 && wait > 0; i-- {
			if j := slices.Index(ids, was[i]); j >= 0 {
				ids = slices.Delete(ids, j, j+1)
				wait--
			}
		}
	}
	if len(ids) == 0 {
		return ""
	}
	return ids[s.show.rng.Intn(len(ids))]
}

// milkPad is one of the player's own presets on the Move's pads: saved (the one that plays, kept too), or played. s.mu is held.
func (s *server) milkPad(n int, save bool, t, now float64) {
	if n < 0 || n >= milkPads {
		return
	}
	if !save {
		s.pickMilk(s.set.MilkPads[n], t, now)
	} else if id := s.milkOn(); milkID.MatchString(id) {
		s.set.MilkPads[n] = id
		s.markMilk(id, true)
	}
}

// milkPadNumbers are the pads' presets for the Move's look field, each after a comma.
func (s *server) milkPadNumbers() string {
	var b strings.Builder
	for _, id := range s.set.MilkPads {
		b.WriteString("," + strconv.Itoa(milkNumber(id)))
	}
	return b.String()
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

// markMilk: a preset kept, or not. s.mu is held.
func (s *server) markMilk(id string, keep bool) {
	if !milkID.MatchString(id) {
		return
	}
	c := &s.set
	c.MilkKeep = slices.DeleteFunc(c.MilkKeep, func(x string) bool { return x == id })
	if keep && len(c.MilkKeep) < maxMilk {
		c.MilkKeep = append(c.MilkKeep, id)
	}
	s.settingsChanged()
}

// milkFrom: which presets play when none is picked: "keep" the kept ones, a kind only those, "all". s.mu is held.
func (s *server) milkFrom(from string) {
	if from == "all" || !milkKind.MatchString(from) {
		from = ""
	}
	s.set.MilkFrom = from
	s.settingsChanged()
}

// milkShown: the TV says which preset it shows. s.mu is held.
func (s *server) milkShown(id string) {
	if !milkID.MatchString(id) {
		id = ""
	}
	if id != "" && (s.set.Milk == "" || s.set.Milk == id) { // (another: the old one still, until the one picked is ready)
		s.milkPlayed(id)
	}
	if id != s.milkNow {
		s.milkNow = id
		s.changed()
	}
}

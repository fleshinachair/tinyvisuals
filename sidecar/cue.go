// Copyright (c) 2026 Mathew Taylor — Licensed under GPL-3.0-only

package main

// The cue: a scene or a MilkDrop preset lined up, as a DJ's headphones have the next record. Only the phone page shows it
// (a small TV page of its own: web/viz.js CUE), until Fade or Cut, on the Move or the phone, puts it on the TV. The
// phone picks with "cue scene" and "cue milk", the Move with Shift and a pad.

import (
	"math"
	"slices"
	"strconv"
)

const (
	cueKeep  = 600000.0 // ms it waits with no phone showing it: one forgotten doesn't come in much later
	cueAhead = 40.0     // ms before the bar line a preset is changed, for the way to the TV
)

type cueState struct {
	Scene int     `json:"scene"`
	Milk  string  `json:"milk"` // the preset, if the scene is MilkDrop
	since float64 // when it was picked
	at    float64 // when it goes on, a preset over another waiting for its bar line; 0 not yet asked for
	how   int     // and the change picked for it (fadeAs), 0 none
	over  string  // the preset that took its place on the TV, when it was lined up for that (cueOver); "" the player picked it
}

// cueUp lines a scene up, in place of what was. Not Web Video: another site's player isn't ours to show twice. s.mu is held.
func (s *server) cueUp(scene int, milk string, now float64) {
	if scene < 0 || scene >= maxScenes || scene == ytScene || scene == milkScene && !milkID.MatchString(milk) {
		return
	}
	if scene == milkScene {
		if s.cued = append(s.cued, milk); len(s.cued) > milkPast {
			s.cued = slices.Delete(s.cued, 0, len(s.cued)-milkPast)
		}
	} else {
		milk = ""
	}
	s.cue = &cueState{Scene: scene, Milk: milk, since: now}
	s.sendInfo()
	s.changed()
}

// cueKind lines up another preset of a kind (as goMilk has them: "any", or "next": the kind of the one lined up, or of
// the one on the TV). s.mu is held.
func (s *server) cueKind(what string, now float64) {
	kind, ok := -1, true
	switch {
	case what == "next" && s.cue != nil && s.cue.Milk != "":
		kind = milkKindOf(s.cue.Milk)
	case what == "next":
		kind = milkKindOf(s.milkOn())
	default:
		kind, ok = milkKindNamed(what)
	}
	if ok {
		s.cueUp(milkScene, s.chooseMilk(kind), now)
	}
}

func (s *server) cueOff() {
	if s.cue != nil {
		s.cue = nil
		s.sendInfo()
		s.changed()
	}
}

// cuePlay puts what is lined up on the TV: at once (cut), or from the next bar line, drawn as how says (fadeAs). It says
// whether there was any. s.mu is held.
func (s *server) cuePlay(cut bool, how int, t, now float64) bool {
	c, l := s.cue, &s.set.Look
	if c == nil && l.A == milkScene && l.B == milkScene { // MilkDrop on both decks: the two are the last two presets
		c = s.cueOther(now)
		s.cue = c
	}
	if c == nil {
		return false
	}
	if c.Milk != "" && l.visible() == milkScene { // one preset over another: the page changes them (scenes.js milkTurnTo)
		if cut {
			s.cueOver(c, -1, t, now)
			return true
		}
		if how > 0 {
			c.how = min(how, changeKinds)
		}
		if c.at == 0 {
			g := s.beats()
			start, _ := g.target(t, float64(s.set.LeadMs), float64(max(1, s.bar)))
			c.at = math.Max(now, start-float64(s.set.DelayMs)-cueAhead)
		}
		return true
	}
	s.cue = nil
	if c.Milk != "" {
		s.set.Milk = c.Milk
		s.milkPlayed(c.Milk)
	}
	if !cut {
		s.launchAs(c.Scene, how, t, now)
		return true
	}
	for _, k := range []string{"a", "b", "xf"} {
		s.touch(k, now)
	}
	if l.visible() != c.Scene {
		if l.Auto = nil; l.XF >= 50 {
			l.A, l.XF = c.Scene, 0
		} else {
			l.B, l.XF = c.Scene, 100
		}
	}
	return true
}

// cueOver puts a preset on over the one that plays, and lines that one up: Cut or Fade again and they change places, as a
// vision mixer's two rows do. how is the page's (milkHow). s.mu is held.
func (s *server) cueOver(c *cueState, how int, t, now float64) {
	was := s.milkOn()
	for _, i := range []int{s.milkAt - 1, s.milkAt + 1} { // to and fro along what has played, not on and on
		if i >= 0 && i < len(s.milkWas) && s.milkWas[i] == c.Milk {
			s.milkAt = i
			break
		}
	}
	s.pickMilk(c.Milk, t, now)
	s.milkHow = how
	s.cue = nil
	if milkID.MatchString(was) && was != c.Milk {
		s.cue = &cueState{Scene: milkScene, Milk: was, since: now, over: c.Milk}
	}
	s.sendInfo()
}

// cueOther is the preset that played before this one, or if there was none, another. s.mu is held.
func (s *server) cueOther(now float64) *cueState {
	on, id := s.milkOn(), ""
	if i := s.milkAt - 1; i >= 0 && i < len(s.milkWas) && s.milkWas[i] != on {
		id = s.milkWas[i]
	} else {
		id = s.chooseMilk(-1)
	}
	if !milkID.MatchString(id) || id == on {
		return nil
	}
	return &cueState{Scene: milkScene, Milk: id, since: now}
}

// cueTick puts a preset on whose bar line has come, and drops a cue long forgotten, or one lined up for a preset that has
// left the TV. s.mu is held.
func (s *server) cueTick(now float64) {
	c := s.cue
	switch {
	case c == nil:
	case c.at > 0 && now >= c.at:
		s.cueOver(c, c.how, now, now)
	case c.over != "" && (s.set.Look.visible() != milkScene || s.milkOn() != c.over):
		s.cueOff()
	case c.at == 0 && s.cuePages == 0 && now-c.since > cueKeep:
		s.cueOff()
	case s.cuePages > 0:
		c.since = now
	}
}

// cueNumbers is the cue for the Move's look field: the scene and the preset, each after a comma, -1 none.
func (s *server) cueNumbers() string {
	if s.cue == nil {
		return ",-1,-1"
	}
	return "," + strconv.Itoa(s.cue.Scene) + "," + strconv.Itoa(milkNumber(s.cue.Milk))
}

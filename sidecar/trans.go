// Copyright (c) 2026 Mathew Taylor — Licensed under GPL-3.0-only

package main

// How one scene gives way to the next during a fade (web/fx.js draws them, in this order): 0 is the merge knob's
// own way. The trans setting: 0 picks to suit the music, 1 always the merge knob's, 2.. always that change.
const (
	chMerge = iota
	chZoom
	chMelt
	chBlinds
	chCircle
	chPush
	chGlitch
	chPixels
	chInk
	chTiles
	changeKinds
)

// what the player's own fades take their pick of, without a show: by the energy knob
var (
	softChanges = []int{chMerge, chInk, chInk, chMelt, chCircle}
	anyChanges  = []int{chZoom, chMelt, chBlinds, chCircle, chPush, chPixels, chInk, chTiles}
	hardChanges = []int{chGlitch, chGlitch, chPush, chZoom, chPixels, chBlinds}
)

// change picks how the next fade is drawn, seldom the same twice running. s.mu is held.
func (s *server) change() int {
	if s.set.Trans > 0 {
		return s.set.Trans - 1
	}
	l := &s.set.Look
	from := anyChanges
	switch {
	case l.Show > 0 && l.Show <= len(shows):
		from = shows[l.Show-1].changes
		if s.moment.state == momBreak { // a breakdown: nothing sharp
			from = softChanges
		}
	case l.Energy < 35:
		from = softChanges
	case l.Energy > 80:
		from = hardChanges
	}
	pick := from[s.show.rng.Intn(len(from))]
	if pick == s.lastChange {
		pick = from[s.show.rng.Intn(len(from))]
	}
	s.lastChange = pick
	return pick
}

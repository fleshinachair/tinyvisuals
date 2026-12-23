// Copyright (c) 2026 Mathew Taylor — Licensed under GPL-3.0-only

package main

import "slices"

// How one scene gives way to the next during a fade (web/fx.js draws them, in this order, the last ones from web/glt.js): 0 is the merge knob's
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
	// the ones drawn on the GPU (web/glt.js, from scripts/changes.json); the page has one of the above for a TV that can't
	chWarp
	chSmear
	chBurn
	chPlasma
	chDrop
	chRipple
	chBlobs
	chMorph
	chHexagons
	chLava
	chMarble
	chKaleido
	chWaves
	chCymatics
	chHoneycomb
	chMosaic
	chPinwheel
	chDots
	chSpiral
	chSwirl
	chTunnel
	chTwist
	chCube
	chBall
	chLoops
	chDoors
	chRings
	chSlit
	chRip
	chSaw
	chWind
	chShards
	chEqualiser
	chTVOff
	chBlackHole
	chSqueeze
	chStar
	chStripes
	chCheckers
	chMoire
	chSpeed
	changeKinds
)

// by how they feel, for the lists below
var (
	flowing = []int{chWarp, chSmear, chPlasma, chDrop, chRipple, chBlobs, chMorph, chLava, chMarble, chKaleido} // one picture runs into the other
	shapely = []int{chBurn, chHexagons, chWaves, chCymatics, chHoneycomb, chMosaic, chPinwheel, chDots, chSpiral, chSwirl, chTunnel, chTwist, chCube, chBall, chLoops, chDoors, chRings, chEqualiser, chStar}
	sharp   = []int{chSlit, chRip, chSaw, chWind, chShards, chTVOff, chBlackHole, chSqueeze, chStripes, chCheckers, chMoire, chSpeed}
)

// what the player's own fades take their pick of, without a show: by the energy knob
var (
	softChanges = append([]int{chMerge, chInk, chMelt, chCircle}, flowing...)
	anyChanges  = slices.Concat([]int{chZoom, chMelt, chBlinds, chCircle, chPush, chPixels, chInk, chTiles}, flowing, shapely)
	hardChanges = slices.Concat([]int{chGlitch, chGlitch, chPush, chZoom, chPixels, chBlinds}, sharp, shapely)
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

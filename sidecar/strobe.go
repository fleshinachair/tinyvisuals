// Copyright (c) 2026 Mathew Taylor — Licensed under GPL-3.0-only

package main

import "fmt"

// strobeSet is how the held strobe flashes (the Move's Strobe pads, the phone page's card; web/viz.js draws it).
//
// It is locked in a new install: white, on the beat, never over 3 flashes a second, and only Level counts. Fast, the
// player's yes to a warning, unlocks the rest: up to a club strobe's 25, which takes in the 10 to 25 a second most
// likely to set off a seizure. No flashing locks it again. The Virtual VJ presses it as it is set, a bar at most and
// seldom (viz.js burst); locked, the shows' own strobes are the plain ones.
type strobeSet struct {
	Rate    int  `json:"rate"`    // strobeSafe: the beat, 3 a second at most; 1-6 notes, quarters to 32nds (viz.js STROBE_FAST); strobeHz: Hz
	Hz      int  `json:"hz"`      // for strobeHz: tenths of a flash a second, whatever the beat is
	Colour  int  `json:"colour"`  // viz.js STROBE_COLOURS, the last one another colour each flash
	Shape   int  `json:"shape"`   // all of the picture, its halves in turn, squares in turn, the negative, the picture in black and white, stop motion (stills in the dark)
	Pattern int  `json:"pattern"` // steady, bursts (a beat on, a beat off), a build (faster and faster), random
	Length  int  `json:"length"`  // of a flash, in % of the time from one to the next
	Level   int  `json:"level"`   // how bright, in %
	Fast    bool `json:"fast"`
}

const (
	strobeSafe    = 0
	strobeFirst   = 3 // 8th triplets, when it is unlocked
	strobeHz      = 7
	strobeColours = 8
	strobeShapes  = 6
	strobePats    = 4
	hzMin         = 10
	hzMax         = 250
)

var defaultStrobe = strobeSet{Hz: 100, Length: 35, Level: 100}

func (b strobeSet) clean() strobeSet {
	in := func(v, lo, hi int) int { return max(lo, min(v, hi)) }
	b.Rate = in(b.Rate, strobeSafe, strobeHz)
	if !b.Fast {
		b.Rate = strobeSafe
	}
	b.Hz = in(b.Hz, hzMin, hzMax)
	b.Colour, b.Shape, b.Pattern = in(b.Colour, 0, strobeColours-1), in(b.Shape, 0, strobeShapes-1), in(b.Pattern, 0, strobePats-1)
	b.Length, b.Level = in(b.Length, 5, 70), in(b.Level, 10, 100)
	return b
}

// setStrobe changes one of them: "strobe <what> <n>". s.mu is held.
func (s *server) setStrobe(what string, n int) {
	b := &s.set.Strobe
	switch what {
	case "fast":
		if n == 1 && s.set.NoFlash {
			return
		}
		if n == 1 && !b.Fast {
			b.Rate = strobeFirst
		}
		b.Fast = n == 1
	case "rate":
		b.Rate = n
	case "hz":
		b.Hz = n
	case "colour":
		b.Colour = n
	case "shape":
		b.Shape = n
	case "pattern":
		b.Pattern = n
	case "length":
		b.Length = n
	case "level":
		b.Level = n
	default:
		return
	}
	*b = b.clean()
	s.settingsChanged()
}

// strobeNumbers is the same for the Move, at the end of the info string's look field (ui.js pollInfo).
func (s *server) strobeNumbers() string {
	b, fast := s.set.Strobe, 0
	if b.Fast {
		fast = 1
	}
	return fmt.Sprintf(",%d,%d,%d,%d,%d,%d,%d,%d", b.Rate, b.Hz, b.Colour, b.Shape, b.Pattern, b.Length, b.Level, fast)
}

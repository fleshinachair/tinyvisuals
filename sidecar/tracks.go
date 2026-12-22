// Copyright (c) 2026 Mathew Taylor — Licensed under GPL-3.0-only

package main

// Move's four tracks, for the picture to follow (web/viz.js "Following Move's tracks"): how loud each is set (its
// fader, its mute and the solos), its colour, which is selected, and the set's key. ui.js reads them from Schwung's
// host_get_move_info(), parked or not, and sends them when they change. Settings only: not each track's sound.

import "strconv"

type trackView struct {
	Lv   [4]int `json:"lv"`   // 0 (muted, or another is soloed) .. 100 (the fader at 0 dB)
	Col  [4]int `json:"col"`  // Move's palette index, -1 not known
	Sel  int    `json:"sel"`  // the selected track 0-3, -1 not known
	Root int    `json:"root"` // the key's root, 0 C .. 11 B, -1 not known
}

const (
	followOff    = iota
	followTracks // the picture leans to the selected (or the soloed) track's colour
	followKey    // to a colour for the key
)

// takeTracks: tracks <level> <colour> (four times) <selected> <root>. s.mu is held.
func (s *server) takeTracks(f []string) {
	if len(f) != 10 {
		return
	}
	var n [10]int
	for i, x := range f {
		v, err := strconv.Atoi(x)
		if err != nil {
			return
		}
		n[i] = v
	}
	v := &trackView{Sel: max(-1, min(n[8], 3)), Root: max(-1, min(n[9], 11))}
	for i := range v.Lv {
		v.Lv[i], v.Col[i] = max(0, min(n[2*i], 100)), max(-1, min(n[2*i+1], 255))
	}
	if s.tracks == nil || *s.tracks != *v {
		s.tracks = v
		if s.set.Follow != followOff {
			s.changed()
		}
	}
}

// Copyright (c) 2026 Mathew Taylor — Licensed under GPL-3.0-only

package main

import (
	"strings"
	"testing"
)

func TestTracksAndFollow(t *testing.T) {
	s := padServer(t)
	s.mu.Lock()
	defer s.mu.Unlock()
	rev := s.stateRev
	s.control("tracks 100 14 0 3 25 -1 100 26 1 9", 2000, 2000)
	if s.stateRev != rev {
		t.Error("not followed: the pages needn't hear of it")
	}
	s.control("follow 1", 2000, 2000)
	if v := string(s.viewState()); !strings.Contains(v, `"follow":1`) || !strings.Contains(v, `"tracks":{"lv":[100,0,25,100],"col":[14,3,-1,26],"sel":1,"root":9}`) {
		t.Errorf("the pages are told: %s", v)
	}
	rev = s.stateRev
	s.control("tracks 100 14 0 3 25 -1 100 26 1 9", 2000, 2000)
	if s.stateRev != rev {
		t.Error("the same again is no news")
	}
	s.control("tracks 999 9999 0 3 25 -9 100 26 7 44", 2000, 2000)
	if s.stateRev == rev || s.tracks.Lv[0] != 100 || s.tracks.Col[0] != 255 || s.tracks.Col[2] != -1 || s.tracks.Sel != 3 || s.tracks.Root != 11 {
		t.Errorf("kept in range: %+v", s.tracks)
	}
	was := *s.tracks
	for _, bad := range []string{"tracks", "tracks 1 2 3", "tracks a b c d e f g h i j"} {
		s.control(bad, 2000, 2000)
	}
	if *s.tracks != was {
		t.Errorf("nonsense taken: %+v", s.tracks)
	}
	s.control("follow 9", 2000, 2000)
	if s.set.Follow != followKey {
		t.Errorf("follow %d", s.set.Follow)
	}
}

func TestNoFlash(t *testing.T) {
	s := padServer(t)
	s.mu.Lock()
	defer s.mu.Unlock()
	s.control("fx strobe 1", 2000, 2000)
	s.control("noflash 1", 2100, 2100)
	if s.fx.Strobe || !s.set.NoFlash {
		t.Error("a strobe held as it goes on stops at once")
	}
	s.control("fx strobe 1", 3000, 3000)
	s.control("fx black 1", 3000, 3000)
	if s.fx.Strobe || !s.fx.Black {
		t.Errorf("no strobe from the pad; the blackout still works: %+v", s.fx)
	}
	if f := strings.Split(strings.Split(s.infoBody(), "|")[9], ","); len(f) != 29+milkPads || f[12] != "1" || f[13] != "0" {
		t.Errorf("the Move is told: %v", f)
	}
	s.control("noflash 0", 4000, 4000)
	s.control("fx strobe 1", 4000, 4000)
	if !s.fx.Strobe {
		t.Error("off: the pad strobes again")
	}
}

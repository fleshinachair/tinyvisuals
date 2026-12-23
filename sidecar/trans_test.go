// Copyright (c) 2026 Mathew Taylor — Licensed under GPL-3.0-only

package main

import (
	"fmt"
	"os"
	"regexp"
	"slices"
	"strings"
	"testing"
)

// the changes are in web/fx.js's order
func TestChangesMatchThePage(t *testing.T) {
	b, err := os.ReadFile("web/fx.js")
	if err != nil {
		t.Fatal(err)
	}
	src := string(b)
	src = src[strings.Index(src, "var CHANGES"):strings.Index(src, "self.TVChanges")]
	var names []string
	for _, m := range regexp.MustCompile(`(?m)^    \{ name: "([^"]+)"`).FindAllStringSubmatch(src, -1) {
		names = append(names, m[1])
	}
	if want := []string{"Zoom", "Melt", "Blinds", "Circle", "Push", "Glitch", "Pixels", "Ink", "Tiles"}; !slices.Equal(names, want) || len(want)+1 != chWarp {
		t.Errorf("fx.js has %v", names)
	}
	if b, err = os.ReadFile("web/glt.js"); err != nil {
		t.Fatal(err)
	}
	at := map[string]int{"Warp": chWarp, "Kaleido": chKaleido, "Waves": chWaves, "Dots": chDots, "Rings": chRings, "Slit": chSlit, "Black hole": chBlackHole, "Star": chStar, "Speed": chSpeed}
	list := regexp.MustCompile(`(?m)^\{"name":"([^"]+)"`).FindAllStringSubmatch(string(b), -1)
	for i, m := range list {
		if n, ok := at[m[1]]; ok && n != chWarp+i {
			t.Errorf("%s is %d in glt.js, %d here", m[1], chWarp+i, n)
		}
		delete(at, m[1])
	}
	if len(at) != 0 || chWarp+len(list) != changeKinds {
		t.Errorf("glt.js has %d, not in it: %v", len(list), at)
	}
	if all := slices.Concat(flowing, shapely, sharp); len(all) != len(list) || len(all) != len(slices.Compact(slices.Sorted(slices.Values(all)))) {
		t.Errorf("each in one of the three lists: %d of %d", len(all), len(list))
	}
	for _, p := range shows {
		if len(p.changes) == 0 {
			t.Errorf("%s has no changes", p.name)
		}
		if p.gentle && slices.ContainsFunc(p.changes, func(c int) bool { return c == chGlitch || c == chPush || slices.Contains(sharp, c) }) {
			t.Errorf("%s is gentle", p.name)
		}
	}
}

// The Fade pad held, and a change picked: that one; on a fade still waiting, instead of its own; on one under way, after it.
func TestFadeAs(t *testing.T) {
	s := padServer(t)
	s.mu.Lock()
	defer s.mu.Unlock()
	s.control("trans 6", 2000, 2000)
	s.control(fmt.Sprintf("auto %d", chCube+1), 2100, 2100)
	u := s.set.Look.Auto
	if u == nil || u.How != chCube || u.Rev || u.To != 1 || u.Start <= 2100 {
		t.Fatalf("the one picked, not the setting's: %+v", u)
	}
	first := *u
	s.control(fmt.Sprintf("auto %d", chSwirl+1), 2110, 2110)
	if u := s.set.Look.Auto; u.How != chSwirl || u.To != 1 || u.Start != first.Start || u.Rev {
		t.Errorf("another, still in time: %+v", u)
	}
	mid, end := first.Start+first.Len/2, first.Start+first.Len
	s.control(fmt.Sprintf("auto %d", chBurn+1), mid, mid)
	s.fadeNext(mid + 100)
	if u := s.set.Look.Auto; u.How != chSwirl || u.To != 1 {
		t.Errorf("one under way goes on: %+v", u)
	}
	s.fadeNext(end + 50)
	if u := s.set.Look.Auto; u.How != chBurn || u.From != 1 || u.To != 0 || u.Start < end+50 || s.nextFade != 0 {
		t.Errorf("then the next, back to the other side: %+v", u)
	}
	at := s.set.Look.Auto.Start + 100
	s.control(fmt.Sprintf("auto %d", chCube+1), at, at)
	s.control("cut", at+50, at+50)
	s.fadeNext(at + 60)
	if s.set.Look.Auto != nil || s.nextFade != 0 {
		t.Errorf("a cut drops it: %+v %d", s.set.Look.Auto, s.nextFade)
	}
	s.control("auto 999", at+100, at+100)
	if u := s.set.Look.Auto; u.How != changeKinds-1 {
		t.Errorf("kept in range: %+v", u)
	}
	s.control("set xf 40", 90000, 90000)
	s.control(fmt.Sprintf("auto %d", chCube+1), 90100, 90100)
	if u := s.set.Look.Auto; u.How != chMerge {
		t.Errorf("from part way, the merge's: %+v", u)
	}
	s.control(fmt.Sprintf("auto %d", chCube+1), 90110, 90110)
	if u := s.set.Look.Auto; u.How != chMerge || u.From != 0.4 {
		t.Errorf("and still: %+v", u)
	}
}

func TestChange(t *testing.T) {
	s := padServer(t)
	s.mu.Lock()
	defer s.mu.Unlock()
	s.control("trans 6", 2000, 2000) // always Push
	s.control("launch 5", 2100, 2100)
	if u := s.set.Look.Auto; u == nil || u.How != chPush || u.Rev {
		t.Fatalf("the one picked: %+v", u)
	}
	s.control("auto", 3500, 3500) // turned back a quarter of the way: the same change, going back
	if u := s.set.Look.Auto; u.How != chPush || !u.Rev || u.To != 0 {
		t.Errorf("back: %+v", u)
	}
	s.control("set xf 40", 9000, 9000)
	s.control("auto", 9100, 9100)
	if u := s.set.Look.Auto; u.How != chMerge {
		t.Errorf("from part way only the merge can go on: %+v", u)
	}
	s.control("trans 1", 20000, 20000)
	s.control("auto", 20000, 20000)
	if u := s.set.Look.Auto; u.How != chMerge {
		t.Errorf("the merge knob's: %+v", u)
	}
	s.control("trans 99", 20000, 20000)
	if s.set.Trans != changeKinds {
		t.Errorf("kept in range: %d", s.set.Trans)
	}
	s.control("trans 0", 20000, 20000)
	pick := func() map[int]bool {
		m := map[int]bool{}
		for range 300 {
			m[s.change()] = true
		}
		return m
	}
	for n, p := range shows {
		s.set.Look.Show = n + 1
		for how := range pick() {
			if !slices.Contains(p.changes, how) {
				t.Errorf("%s: %d", p.name, how)
			}
		}
	}
	s.set.Look.Show, s.moment.state = 1, momBreak
	if m := pick(); m[chGlitch] || m[chPush] {
		t.Errorf("a breakdown is soft: %v", m)
	}
	s.set.Look.Show, s.set.Look.Energy = 0, 60
	if m := pick(); m[chGlitch] || len(m) < 5 {
		t.Errorf("no show: %v", m)
	}
}

func TestEffectPads(t *testing.T) {
	s := padServer(t)
	s.mu.Lock()
	defer s.mu.Unlock()
	s.control("pfx 2 3", 2000, 2000)
	s.control("pfx 7 1", 2000, 2000)
	if s.fx.Held != [effects]int{0, 0, 3, 0, 0, 0, 0, 1} || !strings.Contains(string(s.viewState()), `"held":[0,0,3,0,0,0,0,1]`) {
		t.Fatalf("held: %+v", s.fx)
	}
	s.control("pfx 2 0", 2100, 2100) // a tap: it shows for a moment
	s.fxExpire(2200)
	if s.fx.Held[2] != 3 {
		t.Error("a tap is seen")
	}
	s.fxExpire(2450)
	if s.fx.Held[2] != 0 || s.fx.Held[7] != 1 {
		t.Errorf("then it goes, the other stays: %+v", s.fx)
	}
	for _, bad := range []string{"pfx", "pfx 1", "pfx 8 1", "pfx -1 2"} {
		s.control(bad, 3000, 3000)
	}
	s.control("pfx 0 9", 3000, 3000)
	if s.fx.Held != [effects]int{3, 0, 0, 0, 0, 0, 0, 1} {
		t.Errorf("in range: %+v", s.fx)
	}
	s.fxExpire(3000 + fxMax + 1)
	if s.fx.Held != [effects]int{} {
		t.Error("a lost release ends by itself")
	}
}

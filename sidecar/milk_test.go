// Copyright (c) 2026 Mathew Taylor — Licensed under GPL-3.0-only

package main

import (
	"encoding/json"
	"net/http/httptest"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"testing"
)

// the MilkDrop presets: one picked brings the scene in, marks are kept, a look remembers its preset, the knob lets go
func TestMilk(t *testing.T) {
	s := padServer(t)
	s.mu.Lock()
	defer s.mu.Unlock()
	s.control("milk 0a1b2c", 2100, 2100)
	if l := s.set.Look; s.set.Milk != "0a1b2c" || l.B != milkScene || l.Auto == nil {
		t.Fatalf("picked: %q, the scene comes in: %+v", s.set.Milk, l)
	}
	s.control("milk ffffff", 6000, 6000)
	if l := s.set.Look; s.set.Milk != "ffffff" || l.visible() != milkScene || l.A != 0 {
		t.Fatalf("the next, on the same deck: %q %+v", s.set.Milk, l)
	}
	for _, bad := range []string{"milk ../../x", "milk 0A1B2C", "milkmark zz 1", "milk"} {
		s.control(bad, 6000, 6000)
	}
	if s.set.Milk != "ffffff" || len(s.set.MilkKeep) != 0 {
		t.Errorf("not an id: %q %v", s.set.Milk, s.set.MilkKeep)
	}
	s.control("milkmark ffffff 1", 6000, 6000)
	s.control("milkmark 0a1b2c 1", 6000, 6000)
	s.control("milkmark 0a1b2c 1", 6000, 6000)
	if !slices.Equal(s.set.MilkKeep, []string{"ffffff", "0a1b2c"}) {
		t.Errorf("kept %v", s.set.MilkKeep)
	}
	s.control("milkmark 0a1b2c 0", 6000, 6000) // a change of mind
	if !slices.Equal(s.set.MilkKeep, []string{"ffffff"}) {
		t.Errorf("kept %v", s.set.MilkKeep)
	}

	s.control("snap save 2", 6000, 6000)
	s.control("set param 40", 6100, 6100)
	if s.set.Milk != "" {
		t.Error("the scene knob picks now")
	}
	s.control("snap load 2", 6200, 6200)
	if s.set.Milk != "ffffff" || s.set.Look.Param != 0 {
		t.Errorf("the look has its preset: %q", s.set.Milk)
	}
	s.control("milk -", 6300, 6300)
	if s.set.Milk != "" || s.milkSkip != 1 {
		t.Error("any: another, now")
	}
	s.set.Look.Show, s.set.Milk = 1, "ffffff"
	s.control("milk -", 6400, 6400)
	if s.set.Milk != "" || s.milkSkip != 1 {
		t.Error("with a show on: let go, and the show changes it in its own time")
	}
	s.set.Look.Show = 0
	s.milkShown("abcdef")
	if f := strings.Split(strings.Split(s.infoBody(), "|")[9], ","); len(f) != 20+milkPads || f[16] != strconv.Itoa(0xabcdef) {
		t.Errorf("the Move is told which shows: %v", f)
	}
	if v := string(s.viewState()); !strings.Contains(v, `"milkNow":"abcdef"`) || !strings.Contains(v, `"milkKeep":["ffffff"]`) {
		t.Errorf("the phone page is told: %s", v)
	}
	s.milkShown("<b>")
	if s.milkNow != "" {
		t.Error("not an id")
	}
	for _, x := range [][2]string{{"keep", "keep"}, {"fractal", "fractal"}, {"all", ""}, {"keep", "keep"}, {"../x", ""}} {
		s.control("milkfrom "+x[0], 6500, 6500)
		if s.set.MilkFrom != x[1] {
			t.Errorf("milkfrom %s: %q", x[0], s.set.MilkFrom)
		}
	}
}

// the Move's MilkDrop pads: another of a kind, back and next through what played, and the player's own
func TestMilkPads(t *testing.T) {
	s := padServer(t)
	s.mu.Lock()
	defer s.mu.Unlock()
	p, kindOf, flickers := milkPack(), map[string]string{}, map[string]bool{}
	for _, m := range p.list {
		kindOf[m.ID], flickers[m.ID] = strings.ToLower(p.kinds[m.Kind]), m.Flicker == 1
	}
	if len(p.kinds) != 10 || len(kindOf) != 888 {
		t.Fatalf("%v, %d presets", p.kinds, len(kindOf))
	}
	now, do := 2100.0, func(cmd string) string {
		s.control(cmd, 2100, 2100)
		return s.set.Milk
	}
	s.control("milkgo back", now, now) // nothing played yet
	s.control("milkpad save 0", now, now)
	if s.set.Milk != "" || s.set.MilkPads[0] != "" || s.set.Look.Auto != nil {
		t.Errorf("nothing to go back to or save: %q %v", s.set.Milk, s.set.MilkPads)
	}
	// a kind: another of it each time, none twice before half of them have played; the scene comes in
	s.set.NoFlash = true
	seen := map[string]bool{}
	for i := 0; i < 14; i++ {
		id := do("milkgo particles")
		if kindOf[id] != "particles" || flickers[id] || seen[id] && i < 8 {
			t.Fatalf("%d: %q is %s, flickers %v, seen %v", i, id, kindOf[id], flickers[id], seen[id])
		}
		seen[id] = true
	}
	if s.set.Look.Auto == nil && s.set.Look.visible() != milkScene {
		t.Error("the scene comes in")
	}
	s.set.NoFlash = false
	// back and next, as in a browser; next past the last is another of the kind
	a := do("milkgo fractal")
	b := do("milkgo sparkle")
	c := do("milk dd3387")
	if do("milkgo back") != b || do("milkgo back") != a || do("milkgo next") != b || do("milkgo next") != c {
		t.Errorf("%s %s %s: at %s", a, b, c, s.set.Milk)
	}
	if d := do("milkgo next"); d == c || kindOf[d] != kindOf[c] {
		t.Errorf("past the last: %s, %s after %s, %s", d, kindOf[d], c, kindOf[c])
	}
	// the TV's own choice counts too, once nothing is picked; not the old one it still shows after a pick
	x := s.set.Milk
	s.milkShown("0a1b2c")
	if do("milkgo back") != c || do("milkgo next") != x {
		t.Error("a preset on its way out isn't the last one played")
	}
	s.set.Milk = ""
	s.milkShown("0a1b2c")
	if do("milkgo back") != x || do("milkgo next") != "0a1b2c" {
		t.Error("the TV's own came after it")
	}
	if was := s.set.Milk; do("milkgo nonsense") != was || do("milkgo") != was {
		t.Error("not a kind")
	}
	if id := do("milkgo any"); kindOf[id] == "" {
		t.Errorf("any: %q", id)
	}
	// the player's own
	do("milk " + a)
	do("milkpad save 7")
	do("milk " + b)
	do("milkpad save 8")
	do("milkpad play 3") // an empty one
	if s.set.Milk != b || do("milkpad play 7") != a || !slices.Contains(s.set.MilkKeep, a) || slices.Contains(s.set.MilkKeep, b) {
		t.Errorf("saved %v, kept %v, on %s", s.set.MilkPads, s.set.MilkKeep, s.set.Milk)
	}
	if f := strings.Split(strings.Split(s.infoBody(), "|")[9], ","); f[24] != strconv.Itoa(milkNumber(a)) || f[17] != "-1" {
		t.Errorf("the Move is told: %v", f)
	}
	for i := 0; i < 2*milkPast; i++ {
		s.milkPlayed(p.list[i%800].ID)
	}
	if len(s.milkWas) != milkPast || s.milkAt != milkPast-1 {
		t.Errorf("it remembers %d, at %d", len(s.milkWas), s.milkAt)
	}
	r := settings{MilkPads: []string{"0a1b2c", "<b>"}}
	r.cleanMilk()
	if len(r.MilkPads) != milkPads || r.MilkPads[0] != "0a1b2c" || r.MilkPads[1] != "" {
		t.Errorf("read back: %q", r.MilkPads)
	}
}

// each preset is a file of its own, which the TV page fetches when it wants it
func TestMilkFiles(t *testing.T) {
	list, err := webFiles.ReadFile("web/milk.js")
	if err != nil {
		t.Fatal(err)
	}
	ids := regexp.MustCompile(`"id":"([0-9a-f]{6})"`).FindAllSubmatch(list, -1)
	files, err := webFiles.ReadDir("web/milk")
	if err != nil || len(ids) < 200 || len(files) != len(ids) {
		t.Fatalf("%d presets, %d files: %v", len(ids), len(files), err)
	}
	h := padServer(t).handler()
	for i, id := range ids {
		if i%50 != 0 {
			continue
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest("GET", "/static/milk/"+string(id[1])+".json", nil))
		if w.Code != 200 || !json.Valid(w.Body.Bytes()) {
			t.Errorf("%s: %d", id[1], w.Code)
		}
	}
}

// MilkDrop is most of a show on a TV that can draw it, none of it on one that can't; and a slow one gives it up
func TestShowsUseMilkDrop(t *testing.T) {
	share := func(ready bool) float64 {
		n, on := 0, 0
		for show := 1; show <= len(shows); show++ {
			r := newShowRun(t, show, 128, true)
			r.s.set.Look.A = 0
			r.s.milkGL = ready
			r.play(1800000)
			for _, l := range r.looks {
				n++
				if l.visible() == milkScene {
					on++
				}
			}
		}
		return float64(on) / float64(n)
	}
	if x := share(false); x != 0 {
		t.Errorf("no WebGL2: %.2f of it", x)
	}
	if x := share(true); x < 0.55 || x > 0.85 {
		t.Errorf("%.2f of the shows is MilkDrop", x)
	}
}

func TestMilkSlow(t *testing.T) {
	s := padServer(t)
	good, bad := probeReport{GL2: true, FPS: 30, Milk: "0a1b2c"}, probeReport{GL2: true, FPS: 12, Milk: "0a1b2c"}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.set.Look.A, s.set.Look.XF, s.set.Look.Kal = milkScene, 0, 0
	if s.milkReady(1000) {
		t.Error("nothing known of the TV yet")
	}
	s.milkProbe(good, 1000)
	if !s.milkReady(1000) {
		t.Error("a TV that can")
	}
	for range 3 {
		s.milkProbe(bad, 2000)
	}
	s.milkProbe(good, 2000) // a slow moment
	for range 3 {
		s.milkProbe(bad, 3000)
	}
	if !s.milkReady(3000) {
		t.Error("given up too soon")
	}
	s.set.Look.XF, s.set.Look.B = 100, 19
	for range 9 {
		s.milkProbe(bad, 3000)
	}
	if !s.milkReady(3000) {
		t.Error("blamed for the scene in front of it")
	}
	s.set.Look.XF = 0
	s.milkProbe(bad, 3000)
	if s.milkReady(3001) || !s.milkReady(3000+milkAgain) {
		t.Error("slow: not for a while, then again")
	}
	s.milkProbe(probeReport{GL2: true, FPS: 12}, 3000+milkAgain) // slow, but not with MilkDrop on
	if s.milkLow != 0 {
		t.Error("another scene's slowness")
	}
}

// its pad while it is on: another preset, and one held is let go
func TestMilkNext(t *testing.T) {
	s := padServer(t)
	s.mu.Lock()
	defer s.mu.Unlock()
	s.control("launch 22", 2000, 2000)
	if s.set.Look.visible() != milkScene || s.milkSkip != 0 {
		t.Fatalf("it comes in: %+v", s.set.Look)
	}
	s.set.Milk = "0a1b2c"
	s.control("launch 22", 60000, 60000)
	if s.milkSkip != 1 || s.set.Milk != "" || s.set.Look.visible() != milkScene {
		t.Errorf("another: %d %q", s.milkSkip, s.set.Milk)
	}
}

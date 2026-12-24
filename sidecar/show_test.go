// Copyright (c) 2026 Mathew Taylor — Licensed under GPL-3.0-only
package main

import (
	"math"
	"os"
	"regexp"
	"strings"
	"testing"
)

// run plays bars of a show at bpm: the grid running (or not), a tick every 100 ms, and what it did each tick.
type showRun struct {
	s     *server
	now   float64
	looks []look
	yts   []string // the Web Video scene's video, each tick
}

func newShowRun(t *testing.T, show int, bpm float64, running bool) *showRun {
	s := newServer(t.TempDir())
	s.show.rng.Seed(7)
	s.clock.ok = true
	s.mu.Lock()
	s.control("show "+string(rune('0'+show)), 1000, 1000)
	s.mu.Unlock()
	r := &showRun{s: s, now: 1000}
	if running {
		s.grid = beatGrid{Run: true, B0: 1000, BPM: bpm}
	} else {
		s.grid = beatGrid{BPM: bpm}
	}
	return r
}

func (r *showRun) play(ms float64) {
	end := r.now + ms
	for ; r.now < end; r.now += 100 {
		r.s.mu.Lock()
		r.s.showTick(r.now)
		r.looks = append(r.looks, r.s.set.Look)
		r.yts = append(r.yts, r.s.set.YT)
		r.s.mu.Unlock()
	}
}

func contains(l []int, v int) bool {
	for _, x := range l {
		if x == v {
			return true
		}
	}
	return false
}

func TestShowPresetsAreSane(t *testing.T) {
	b, err := os.ReadFile("web/scenes.js")
	if err != nil {
		t.Fatal(err)
	}
	scenes := len(regexp.MustCompile(`S\.push\(\{ name:`).FindAll(b, -1))
	if scenes < 11 {
		t.Fatalf("%d scenes in scenes.js", scenes)
	}
	for _, p := range shows {
		if p.name == "" || len(p.scenes) < 3 || len(p.modes) == 0 || len(p.mirrors) == 0 || p.bpmHi <= p.bpmLo || p.phraseSec <= 0 || p.fadeBars <= 0 {
			t.Errorf("%s: %+v", p.name, p)
		}
		for _, sc := range p.scenes {
			if sc < 0 || sc >= scenes {
				t.Errorf("%s: scene %d of %d", p.name, sc, scenes)
			}
		}
		for _, m := range p.modes {
			if m < 0 || m >= mergeModes {
				t.Errorf("%s: merge %d", p.name, m)
			}
		}
		for _, m := range p.mirrors {
			if m < 0 || m >= mirrors {
				t.Errorf("%s: mirror %d", p.name, m)
			}
		}
		if p.hueLo < 0 || p.hueHi > 100 || p.hueLo >= p.hueHi || p.trailsLo < 0 || p.trailsHi > 100 || p.trailsLo >= p.trailsHi {
			t.Errorf("%s: ranges %+v", p.name, p)
		}
	}
	if snapBars(8.4) != 8 || snapBars(3) != 4 || snapBars(0.3) != 2 || snapBars(100) != 64 || snapBars(80) != 32 && snapBars(80) != 64 || snapBars(40) != 32 || snapBars(11) != 8 || snapBars(12) != 16 {
		t.Error("snapBars")
	}
}

// every show, at slow, middle and fast tempos, stays inside its own rules, fades land on bar lines, a scene is
// never faded to itself, and the knobs it owns stay in range
func TestShowsPlay(t *testing.T) {
	for i, p := range shows {
		for _, bpm := range []float64{80, 128, 175} {
			r := newShowRun(t, i+1, bpm, true)
			r.play(180000)
			barMs := 4 * 60000 / bpm
			changes, fades := 0, 0
			var prev look
			for k, l := range r.looks {
				if l.Hue < p.hueLo-2 || l.Hue > p.hueHi+2 && p.hueHi < 100 {
					t.Fatalf("%s %g: hue %d", p.name, bpm, l.Hue)
				}
				if l.Energy < 20 || l.Energy > 100 || l.Trails < p.trailsLo/4 || l.Trails > min(85, p.trailsHi+12) || p.gentle && (l.Trails < p.trailsLo || l.Trails > p.trailsHi) || l.XF != 0 && l.XF != 100 {
					t.Fatalf("%s %g: %+v", p.name, bpm, l)
				}
				if !contains(p.modes, l.Mode) && k > 0 && l.Mode != defaultLook.Mode {
					t.Fatalf("%s %g: merge %d", p.name, bpm, l.Mode)
				}
				if k > 0 && l.Auto != nil && (prev.Auto == nil || prev.Auto.Start != l.Auto.Start) {
					fades++
					u := l.Auto
					shown := prev.A
					if prev.XF >= 50 {
						shown = prev.B
					}
					now := l.B
					if u.To == 0 {
						now = l.A
					}
					if now == shown || !contains(p.scenes, now) {
						t.Fatalf("%s %g: faded to scene %d from %d (%v)", p.name, bpm, now, shown, p.scenes)
					}
					bars := (u.Start - 1000) / barMs
					if math.Abs(bars-math.Round(bars)) > 1e-6 || math.Abs(u.Len-p.fadeBars*barMs) > 1e-6 {
						t.Fatalf("%s %g: fade starts at bar %v, %v ms long", p.name, bpm, bars, u.Len)
					}
				}
				if k > 0 && (l.A != prev.A || l.B != prev.B || l.XF != prev.XF || l.Mode != prev.Mode || l.Kal != prev.Kal) {
					changes++
				}
				prev = l
			}
			phrases := 180000 / (float64(snapBars(p.phraseSec*1000/barMs)) * barMs)
			if fades < int(phrases)-2 || fades > int(phrases)+2 || changes < fades {
				t.Errorf("%s %g bpm: %d fades, %d changes in 3 minutes (phrases %.1f)", p.name, bpm, fades, changes, phrases)
			}
		}
	}
}

// the tempo matters: the same show faster does more, and picks from further along its scene list
func TestShowFollowsTheTempo(t *testing.T) {
	count := func(bpm float64) (fades int, energy int, meanPos float64) {
		p := shows[2]
		r := newShowRun(t, 3, bpm, true)
		r.play(1800000) // half an hour: enough picks to average out the dice
		n := 0
		var prev look
		for k, l := range r.looks {
			if k > 0 && l.Auto != nil && (prev.Auto == nil || prev.Auto.Start != l.Auto.Start) {
				fades++
				now := l.B
				if l.Auto.To == 0 {
					now = l.A
				}
				for i, sc := range p.scenes {
					if sc == now {
						meanPos += float64(i) / float64(len(p.scenes)-1)
						n++
					}
				}
			}
			prev = l
			energy = max(energy, l.Energy)
		}
		return fades, energy, meanPos / float64(max(1, n))
	}
	slowF, slowE, slowP := count(140)
	fastF, fastE, fastP := count(180)
	if fastE <= slowE || fastP < slowP+0.2 {
		t.Errorf("rave at 140 bpm: %d fades, peak energy %d, scene %.2f; at 180: %d, %d, %.2f", slowF, slowE, slowP, fastF, fastE, fastP)
	}
}

// a knob the player turns is theirs for a while; so are the scene knobs together
func TestShowLeavesTurnedKnobs(t *testing.T) {
	r := newShowRun(t, 1, 128, true)
	r.play(5000)
	r.s.mu.Lock()
	r.s.control("set a 2", r.now, r.now)
	r.s.control("set hue 50", r.now, r.now)
	touched := r.now
	a, b, hue := r.s.set.Look.A, r.s.set.Look.B, r.s.set.Look.Hue
	r.s.mu.Unlock()
	r.play(showHold - 3000)
	l := r.s.set.Look
	if l.A != a || l.B != b || l.Hue != hue {
		t.Errorf("the show took a knob back inside the hold: %+v (a %d, b %d, hue %d)", l, a, b, hue)
	}
	if l.Auto != nil && l.Auto.Start > touched {
		t.Errorf("a fade started while the scene knobs were held: %+v", l.Auto)
	}
	r.play(60000)
	if l := r.s.set.Look; l.Hue == hue && l.Auto == nil && l.A == a {
		t.Errorf("after the hold the show should be back: %+v", l)
	}
	// the fade button holds the scene knobs too
	r.s.mu.Lock()
	r.s.control("auto", r.now, r.now)
	before := *r.s.set.Look.Auto
	r.s.mu.Unlock()
	r.play(showHold - 5000)
	if u := r.s.set.Look.Auto; u == nil || *u != before {
		t.Errorf("a fade replaced the player's: %+v vs %+v", u, before)
	}
}

// with Move stopped it runs on a free clock; stopping and starting restarts its phrases on the new clock; show 0 is off
func TestShowStoppedAndOff(t *testing.T) {
	r := newShowRun(t, 2, 124, false)
	r.play(240000)
	fades := 0
	var prev look
	for k, l := range r.looks {
		if k > 0 && l.Auto != nil && (prev.Auto == nil || prev.Auto.Start != l.Auto.Start) {
			fades++
		}
		prev = l
	}
	if fades < 3 {
		t.Errorf("stopped: %d fades in 4 minutes", fades)
	}
	r.s.mu.Lock()
	r.s.grid = beatGrid{Run: true, B0: r.now - 20000, BPM: 124} // Move starts, in the middle of its own count
	r.s.mu.Unlock()
	r.play(20000)
	if r.s.set.Look.Auto == nil {
		t.Error("Move started: the show stopped")
	}
	r.s.mu.Lock()
	r.s.control("show 0", r.now, r.now)
	l0 := r.s.set.Look
	r.s.mu.Unlock()
	r.play(60000)
	if l := r.s.set.Look; l.A != l0.A || l.B != l0.B || l.Hue != l0.Hue || l.Mode != l0.Mode || l.Show != 0 {
		t.Errorf("show 0 should leave the look alone: %+v vs %+v", l, l0)
	}
	r.s.mu.Lock()
	r.s.control("show 99", r.now, r.now)
	if r.s.set.Look.Show != len(shows) {
		t.Errorf("show 99 = %d", r.s.set.Look.Show)
	}
	r.s.mu.Unlock()
}

// music whose beat is hard to follow (the heard grid comes and goes), with a drop heard every few seconds: the scene
// still stays its time
func TestShowKeepsItsScenes(t *testing.T) {
	for show, p := range shows {
		r := newShowRun(t, show+1, 124, false)
		s := r.s
		var at []float64
		was, start := s.set.Look.visible(), r.now
		for r.now < start+600000 {
			s.mu.Lock()
			if k := int((r.now - start) / 100); k%70 == 0 {
				s.heard.Run = !s.heard.Run
				s.heard.B0, s.heard.BPM = r.now-float64(k%13)*4000, 124
			} else if k%90 == 0 {
				s.moment.drop = r.now
			}
			s.mu.Unlock()
			r.play(100)
			if v := s.set.Look.visible(); v != was {
				was, at = v, append(at, r.now)
			}
		}
		barMs := 4 * 60000 / 124.0
		least := showDwell * float64(p.phraseBars(barMs)) * barMs
		for i := 1; i < len(at); i++ {
			if at[i]-at[i-1] < least-200 {
				t.Errorf("%s: a scene for only %.0f s", p.name, (at[i]-at[i-1])/1000)
			}
		}
		if len(at) < 3 || len(at) > 17 {
			t.Errorf("%s: %d scenes in ten minutes", p.name, len(at))
		}
	}
}

// where the music is (moment.go) steers a show: a build holds the scene for the drop, the drop cuts at once to a
// hard scene with the energy full, and a breakdown brings a calm one in, lower
func TestShowFollowsTheMusic(t *testing.T) {
	r := newShowRun(t, 1, 128, true) // Techno
	s := r.s
	p := shows[0]
	hear := func(state string) {
		s.mu.Lock()
		s.moment.state, s.moment.refN, s.moment.at, s.moment.i = state, 16, r.now, 0.75
		if state == momBuild {
			s.moment.p = 0.8
		}
		s.mu.Unlock()
	}
	barMs := 4 * 60000 / 128.0
	hear(momGroove)
	r.play(barMs * 2)
	scenes := func() (int, int, int) { l := s.set.Look; return l.A, l.B, l.XF }

	// a build: phrases go by and the scene stays
	hear(momBuild)
	a0, b0, x0 := scenes()
	for i := 0; i < 40; i++ { // 40 bars: two phrases at least
		s.mu.Lock()
		s.moment.at = r.now
		s.mu.Unlock()
		r.play(barMs)
	}
	if a, b, x := scenes(); a != a0 || b != b0 || x != x0 {
		t.Fatalf("a build changed the scene: %d %d %d -> %d %d %d", a0, b0, x0, a, b, x)
	}
	if e := s.set.Look.Energy; e < 95 {
		t.Errorf("a build's energy rises: %d", e)
	}

	// the drop: a cut, now, to the hard end of the list
	s.mu.Lock()
	s.moment.state, s.moment.drop, s.moment.at = momDrop, r.now, r.now
	s.mu.Unlock()
	before := s.set.Look
	r.play(100)
	l := s.set.Look
	if l.XF == before.XF || l.Auto != nil {
		t.Fatalf("the drop cuts at once: xf %d -> %d, auto %v", before.XF, l.XF, l.Auto)
	}
	shown := l.A
	if l.XF >= 50 {
		shown = l.B
	}
	if i := indexOf(p.scenes, shown); i < len(p.scenes)/3 {
		t.Errorf("a hard scene on the drop: %d (%d in the list)", shown, i)
	}
	if l.Energy != 100 {
		t.Errorf("full energy on the drop: %d", l.Energy)
	}
	r.play(barMs * 3)
	if s.set.Look.XF != l.XF {
		t.Errorf("and it stays a while (the phrase starts again from the drop)")
	}

	// a breakdown: a calm scene at the next phrase, the energy down
	hear(momBreak)
	for i := 0; i < 20; i++ {
		s.mu.Lock()
		s.moment.at = r.now
		s.mu.Unlock()
		r.play(barMs)
	}
	l = s.set.Look
	shown = l.A
	if l.XF >= 50 {
		shown = l.B
	}
	if i := indexOf(p.scenes, shown); i > len(p.scenes)/2 {
		t.Errorf("a calm scene in a breakdown: %d (%d in the list)", shown, i)
	}
	if l.Energy > 85 {
		t.Errorf("a breakdown's energy is lower: %d", l.Energy)
	}

	// a knob the player has is theirs, drop or not
	s.mu.Lock()
	s.control("set energy 30", r.now, r.now)
	s.moment.state, s.moment.drop, s.moment.at = momDrop, r.now, r.now
	s.mu.Unlock()
	r.play(100)
	if s.set.Look.Energy != 30 {
		t.Errorf("the player's energy stays: %d", s.set.Look.Energy)
	}
}

func indexOf(l []int, v int) int {
	for i, x := range l {
		if x == v {
			return i
		}
	}
	return -1
}

// Chill: a drop is no cut, and the energy stays low
func TestShowChillIsGentle(t *testing.T) {
	r := newShowRun(t, 5, 90, true) // Chill
	s := r.s
	barMs := 4 * 60000 / 90.0
	r.play(barMs * 2)
	s.mu.Lock()
	s.moment.state, s.moment.refN, s.moment.at, s.moment.i = momDrop, 16, r.now, 1
	s.moment.drop = r.now
	before := s.set.Look
	s.mu.Unlock()
	r.play(100)
	if l := s.set.Look; l.XF != before.XF || l.A != before.A || l.B != before.B {
		t.Errorf("Chill cut on a drop: %+v -> %+v", before, l)
	}
	for i := 0; i < 8; i++ {
		s.mu.Lock()
		s.moment.at = r.now
		s.mu.Unlock()
		r.play(barMs)
	}
	if e := s.set.Look.Energy; e > 60 {
		t.Errorf("Chill's energy stays low, even loud: %d", e)
	}
}

// the scene knob is the scenes' own while a show runs, unless turned lately; the player's setting is kept
func TestShowSceneKnobAuto(t *testing.T) {
	r := newShowRun(t, 1, 128, true)
	s := r.s
	s.mu.Lock()
	s.set.Look.Param = 96
	s.mu.Unlock()
	r.play(500)
	if !s.paramAuto || s.set.Look.Param != 96 {
		t.Fatalf("a show: the scenes' own (the setting kept): %v %d", s.paramAuto, s.set.Look.Param)
	}
	s.mu.Lock()
	s.control("set param 50", r.now, r.now)
	s.mu.Unlock()
	r.play(500)
	if s.paramAuto || s.set.Look.Param != 50 {
		t.Errorf("turned: the player's: %v %d", s.paramAuto, s.set.Look.Param)
	}
	r.play(31000)
	if !s.paramAuto {
		t.Errorf("30 s on: the scenes' own again")
	}
	s.mu.Lock()
	s.startShow(0, r.now)
	s.mu.Unlock()
	r.play(500)
	if s.paramAuto {
		t.Errorf("no show: the knob as set")
	}
	if !strings.Contains(string(s.viewState()), `"paramAuto":false`) {
		t.Errorf("the pages are told: %s", s.viewState())
	}
}

// stopped, the show leaves the picture that is on: its fade waiting for the bar is dropped, one just begun goes back,
// one most of the way finishes, and the player's own goes on; which show it was is kept
func TestStopStays(t *testing.T) {
	s := newShowRun(t, 2, 128, true).s
	s.mu.Lock()
	defer s.mu.Unlock()
	l := &s.set.Look
	stop := func(at float64, own bool) {
		s.startShow(2, 0)
		l.A, l.B, l.XF, l.Auto = 13, 22, 100, &autoFade{From: 0, To: 1, Start: 1000, Len: 2000, How: 5}
		if own {
			s.touch("xf", 0)
		}
		s.startShow(0, at)
		if l.Show != 0 || s.vjLast != 2 {
			t.Errorf("stopped at %v: show %d, last %d", at, l.Show, s.vjLast)
		}
	}
	if stop(500, false); l.XF != 0 || l.Auto != nil {
		t.Errorf("a fade still to come: dropped: %d %v", l.XF, l.Auto)
	}
	if stop(1500, false); l.XF != 0 || l.Auto == nil || l.Auto.To != 0 || l.Auto.From <= 0.1 || l.Auto.From >= 0.2 || !l.Auto.Rev || l.Auto.How != 5 || l.Auto.Start+l.Auto.Len > 2100 {
		t.Errorf("one just begun: back: %d %+v", l.XF, l.Auto)
	}
	if stop(2500, false); l.XF != 100 || l.Auto == nil || l.Auto.To != 1 {
		t.Errorf("one nearly done: on: %d %+v", l.XF, l.Auto)
	}
	if stop(500, true); l.XF != 100 || l.Auto == nil {
		t.Errorf("the player's own: on: %d %+v", l.XF, l.Auto)
	}
	s.startShow(0, 9000)
	if s.vjLast != 2 {
		t.Errorf("off twice: the last one is still kept: %d", s.vjLast)
	}
	if f := strings.Split(strings.Split(s.infoBody(), "|")[9], ","); f[36] != "2" || !strings.Contains(string(s.viewState()), `"vjLast":2`) {
		t.Errorf("the Move and the pages are told: %v", f)
	}
}

// a show goes round its scenes: one it just had comes back only after most of the others
func TestShowGoesRound(t *testing.T) {
	for show := 1; show <= len(shows); show++ {
		s := newShowRun(t, show, 128, true).s
		p := shows[show-1]
		last := map[int]int{}
		soon, showing := 0, -1
		for i := 0; i < 400; i++ {
			sc := s.pickScene(p, 0.5, showing)
			if sc == showing {
				t.Fatalf("%s: the scene showing again", p.name)
			}
			if was, ok := last[sc]; ok && i-was <= 3 {
				soon++
			}
			last[sc], showing = i, sc
		}
		if soon > 60 {
			t.Errorf("%s: %d of 400 scenes were back within 3 changes", p.name, soon)
		}
		if n := len(p.scenes) - 1; len(last) < n {
			t.Errorf("%s: only %d of its scenes came in", p.name, len(last))
		}
	}
}

// the music stops: the calm look comes in and waits; a new song is eased in from there
func TestShowOutroAndIntro(t *testing.T) {
	r := newShowRun(t, 1, 128, true) // Techno
	s, p := r.s, shows[0]
	barMs := 4 * 60000 / 128.0
	frames := func(bars int, lb float64) {
		for i := 0; i < bars*20; i++ {
			s.mu.Lock()
			bp := s.grid.beatAt(r.now)
			s.moment.feed(r.now, bp, lb, lb-6, lb-12, uint32(max(0, bp)), 0)
			s.mu.Unlock()
			r.play(barMs / 20)
		}
	}
	shown := func() int {
		l := s.set.Look
		if l.XF >= 50 {
			return l.B
		}
		return l.A
	}
	frames(20, -12)
	if s.show.outro || s.show.introTo != 0 {
		t.Fatalf("music playing all along is no intro: %+v", s.show)
	}
	frames(8, -90)
	l := s.set.Look
	if !s.show.outro || l.Energy != 25 || l.Kal != 0 || indexOf(p.scenes, shown()) > len(p.scenes)/2 {
		t.Fatalf("silence: the calm look: %+v", l)
	}
	was := shown()
	frames(40, -90)
	if shown() != was {
		t.Errorf("and it waits: scene %d -> %d", was, shown())
	}
	frames(3, -20) // the next song, quieter than the last
	e0 := s.set.Look.Energy
	if s.show.outro || e0 >= 80 || shown() == was {
		t.Errorf("a song starts: a new calm scene, the energy still low: %+v", s.set.Look)
	}
	frames(9, -20)
	if e := s.set.Look.Energy; e <= e0 || e < 75 {
		t.Errorf("and it rises to the show's: %d -> %d", e0, e)
	}
	if s.moment.refN < 8 || s.moment.refB > -18 {
		t.Errorf("the new song's own groove: %d beats at %.0f dB", s.moment.refN, s.moment.refB)
	}
}

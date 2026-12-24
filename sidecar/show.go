// Copyright (c) 2026 Mathew Taylor — Licensed under GPL-3.0-only
package main

import (
	"context"
	"fmt"
	"math"
	"math/rand"
	"slices"
	"time"
)

// The shows: a VJ who plays the mixer for you. Pick one (Shift+Loop on the Move) and the look changes itself,
// on bar lines, the way a person with the knobs would: a new scene comes in about once a minute, on a phrase (32 bars at 125 bpm), and none stays less than 0.6
// of that, whatever happens (showDwell), half way the merge or the mirror changes, the colour drifts every bar, trails and energy build over four
// phrases and fall back. How often and how hard follows Move's tempo.
//
// Turning a knob takes that setting back: the show leaves it alone for showHold after the last touch (the three
// scene knobs and the fade are held together: a person is mixing).
type showPreset struct {
	name      string
	scenes    []int   // from calm to intense (web/scenes.js order): the tempo picks where in the list
	modes     []int   // merge modes it uses
	mirrors   []int   // mirror settings it uses (0 off, 1 2-way .. 4 8-way)
	bpmLo     float64 // the tempo range it is made for: scenes and energy follow where the tempo is in it
	bpmHi     float64
	phraseSec float64 // seconds between scene changes (snapped to 2, 4, 8, 16, 32 or 64 bars)
	fadeBars  float64 // how long the fade to the new scene takes
	hueLo     int     // the colour turn wanders between these (0-100)
	hueHi     int
	hueStep   float64 // percent a bar at the middle tempo
	trailsLo  int
	trailsHi  int
	energy    float64 // at the middle of the tempo range
	eSlope    float64 // more or less for each bpm above or below it
	// the pads it plays itself (vhits says how much): the chance of a hit on each 16th of a bar, how hard, and where
	// across the pads: a column of (step*colMul + bar*colAdd) mod 8, any row
	play    [16]float64
	velLo   int
	velHi   int
	colMul  int
	colAdd  int
	changes []int // how its scenes change (trans.go), but in a breakdown
	busy    bool  // two fingers at once, and quick ones (strokes.go)
	gentle  bool  // a drop is no cut, and the music moves the energy less (Chill)
}

const (
	showHold  = 30000.0 // ms a knob stays the player's after it was touched
	showPhase = 4       // phrases in a build: the last is the peak
	showMilk  = 0.7     // how much of a show is MilkDrop: the chance it comes in, or stays with another preset, each phrase
	showDwell = 0.6     // how much of a phrase a scene (or a MilkDrop preset) has at least, before a drop or a phrase may change it
	showIntro = 8       // bars a song that starts from silence is eased in: a calm scene, the energy rising
)

// Scene numbers: 0 Glow, 1 Acid, 2 Amiga, 3 Fractal, 4 Plasma, 5 Vector, 6 Tunnel, 7 Laser, 8 Fire, 9 Flame, 10 Life,
// 11 Mesh Grid, 12 Dot Grid, 13 Topological, 14 Polar Curves, 15 Monjori, 16 Light Fall, 17 Tornado Vortex, 18 Unravel,
// 19 Fractals, 20 Nostalgia, 21 Web Video, 22 MilkDrop (every show's main one, showMilk, on a TV that can draw it: not in the lists), 23 Ink
// (a show only picks Web Video when there are saved videos, and then the next of them each time).
// Merge: 0 fade, 1 add, 2 screen, 3 multiply, 4 difference, 5 lighten, 6 wipe, 7 split.
// Mirror: 0 off, 1-4 2, 4, 6, 8 way, 5-8 the same spliced (every other segment shows the other deck).
var shows = []showPreset{
	// Techno is the hard one: a new scene on the phrase as the others, but in a beat (near a cut); the
	// harsh merges (difference most), mirrors, hot and crisp; the page adds its punch on the beat (viz.js SHOW_PUNCH)
	{name: "Techno", scenes: []int{12, 9, 13, 11, 5, 18, 10, 6, 17, 7}, modes: []int{4, 4, 7, 6, 1}, mirrors: []int{0, 1, 2, 6, 8},
		bpmLo: 120, bpmHi: 145, phraseSec: 60, fadeBars: 0.25, hueLo: 45, hueHi: 85, hueStep: 3, trailsLo: 0, trailsHi: 20, energy: 88, eSlope: 0.5,
		play: [16]float64{0, 0, 0.7, 0.25, 0, 0, 0.7, 0.2, 0, 0, 0.7, 0.3, 0, 0, 0.7, 0.2}, velLo: 50, velHi: 100, colMul: 3, colAdd: 5,
		busy: true, changes: slices.Concat([]int{chGlitch, chGlitch, chPush, chBlinds, chZoom, chMerge}, sharp)},
	{name: "House", scenes: []int{0, 14, 4, 16, 23, 8, 21, 20, 1, 2, 3}, modes: []int{0, 2, 5, 1}, mirrors: []int{0, 0, 0, 1},
		bpmLo: 115, bpmHi: 130, phraseSec: 60, fadeBars: 2, hueLo: 0, hueHi: 100, hueStep: 2, trailsLo: 30, trailsHi: 55, energy: 55, eSlope: 0.9,
		play: [16]float64{0.35, 0, 0.55, 0, 0.35, 0, 0.6, 0.15, 0.35, 0, 0.55, 0, 0.35, 0, 0.6, 0.2}, velLo: 40, velHi: 85, colMul: 1, colAdd: 3,
		changes: slices.Concat([]int{chMerge, chCircle, chBlinds, chInk, chTiles, chZoom}, flowing, shapely)},
	{name: "Rave", scenes: []int{4, 9, 15, 1, 19, 21, 2, 23, 20, 10, 6, 17, 3, 7}, modes: []int{1, 4, 2, 7}, mirrors: []int{2, 3, 4, 7},
		bpmLo: 140, bpmHi: 180, phraseSec: 45, fadeBars: 1, hueLo: 0, hueHi: 100, hueStep: 4, trailsLo: 40, trailsHi: 70, energy: 85, eSlope: 0.3,
		play: [16]float64{0.8, 0.5, 0.55, 0.5, 0.8, 0.5, 0.55, 0.5, 0.8, 0.5, 0.55, 0.5, 0.8, 0.5, 0.55, 0.6}, velLo: 70, velHi: 127, colMul: 5, colAdd: 1,
		busy: true, changes: slices.Concat([]int{chZoom, chPixels, chGlitch, chTiles, chPush, chMelt}, sharp, shapely)},
	{name: "Rock", scenes: []int{0, 21, 8, 23, 11, 3, 5, 16, 7}, modes: []int{0, 3, 5}, mirrors: []int{0, 0, 0, 0, 1},
		bpmLo: 80, bpmHi: 140, phraseSec: 60, fadeBars: 1, hueLo: 0, hueHi: 28, hueStep: 1.5, trailsLo: 50, trailsHi: 75, energy: 60, eSlope: 0.4,
		play: [16]float64{0.85, 0, 0.05, 0, 0.8, 0, 0.05, 0, 0.85, 0, 0.05, 0.1, 0.8, 0, 0.05, 0}, velLo: 85, velHi: 127, colMul: 2, colAdd: 3,
		changes: slices.Concat([]int{chMelt, chMerge, chPush, chZoom, chCircle}, shapely, []int{chWind, chShards, chBlackHole, chWarp, chSmear})},
	// Chill is the slow one: the calm scenes, a new one every two minutes or so dissolving over eight, soft merges, the
	// mirror seldom, the colour drifting slowly, long trails, low energy; a drop is no cut, and the page keeps its
	// reactions small (viz.js SHOW_CALM: no flashes, strobes or flicks)
	{name: "Chill", scenes: []int{0, 16, 23, 4, 20, 13, 14, 21, 3, 9, 15, 19}, modes: []int{0, 0, 2, 5}, mirrors: []int{0, 0, 0, 1},
		bpmLo: 70, bpmHi: 125, phraseSec: 110, fadeBars: 8, hueLo: 0, hueHi: 100, hueStep: 0.7, trailsLo: 55, trailsHi: 80, energy: 38, eSlope: 0.3,
		play: [16]float64{0.3, 0, 0, 0, 0, 0, 0, 0, 0.2, 0, 0, 0, 0, 0, 0, 0}, velLo: 25, velHi: 60, colMul: 3, colAdd: 1, gentle: true,
		changes: slices.Concat([]int{chMerge, chInk, chInk}, flowing)},
}

// the energy of the four phrases of a build
var showArc = [showPhase]float64{-8, 0, 6, 14}

type showState struct {
	rng      *rand.Rand
	fresh    bool // just switched on: the next bar line starts the first phrase
	lastBar  int64
	phase    int64   // the bar a phrase started on
	phrase   int     // phrases done
	run      bool    // whether it was on a grid (or a free clock, with Move stopped and no beat heard)
	onMove   bool    // whether that grid was Move's own
	sceneAt  float64 // when it last changed the scene or the preset
	t0       float64
	hueF     float64
	hueDir   float64
	touched  map[string]float64
	lastFade float64 // when the last fade of the show ends
	lastDrop float64 // the last drop it reacted to (moment.go)
	recent   []int   // the scenes it brought in, the last at the end: it goes round the others before them (pickScene)
	outro    bool    // the music stopped: the calm look is on, and stays until it plays again
	// its fingers (strokes.go): the last kind of stroke, when the last began, when each is free; the plans sent
	strokeKind int
	strokeAt   float64
	strokeTo   [2]float64
	strokeBy   float64 // when all must be over, as the next bar is for taps; 0 no matter
	// its taps (taps.go): the bars they go on for (from, to), how they go, and the last pad and way round
	tapFrom, tapTo              int64
	tapKind, tapC, tapR, tapDir int
	plans                       int
	introTo                     int64 // the bar a song's intro is over; 0 when there is none
}

func newShowState() showState {
	return showState{rng: rand.New(rand.NewSource(time.Now().UnixNano())), touched: map[string]float64{}, fresh: true, hueDir: 1, sceneAt: -1e12}
}

// touch notes a knob the player turned. s.mu is held.
func (s *server) touch(key string, now float64) { s.show.touched[key] = now }

func (sh *showState) held(now float64, keys ...string) bool {
	for _, k := range keys {
		if t, ok := sh.touched[k]; ok && now-t < showHold {
			return true
		}
	}
	return false
}

// startShow is "show n" from the Move: 0 is off, and the picture that is on stays. s.mu is held.
func (s *server) startShow(n int, now float64) {
	l := &s.set.Look
	if n = max(0, min(n, len(shows))); n == 0 && l.Show > 0 {
		s.vjLast = l.Show
		s.stay(now)
	}
	l.Show = n
	s.show.fresh = true
	s.show.touched = map[string]float64{}
	s.show.hueF = float64(l.Hue)
	s.show.lastFade, s.show.sceneAt = 0, -1e12
	s.show.lastDrop = s.moment.drop // only drops from now on
	s.show.recent, s.show.outro, s.show.introTo = nil, false, 0
}

// stay ends the show's fade, so the picture that is on the TV stays: one waiting for its bar is dropped, one not half
// way yet goes back, one further on finishes. The player's own fade goes on. s.mu is held.
func (s *server) stay(now float64) {
	l, u := &s.set.Look, s.set.Look.Auto
	if u == nil || now >= u.Start+u.Len || s.show.held(now, "xf") {
		return
	}
	if now <= u.Start {
		l.XF, l.Auto = int(math.Round(u.From*100)), nil
	} else if x := (now - u.Start) / u.Len; x < 0.5 {
		l.Auto = &autoFade{From: u.From + (u.To-u.From)*x*x*(3-2*x), To: u.From, Start: now, Len: max(300, min(x*u.Len, 2000)), How: u.How, Rev: !u.Rev}
		l.XF = int(math.Round(u.From * 100))
	}
}

// runShow ticks the show ten times a second.
func (s *server) runShow(ctx context.Context) {
	t := time.NewTicker(100 * time.Millisecond)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			s.mu.Lock()
			now := s.now()
			s.fxExpire(now)
			s.fadeNext(now)
			s.cueTick(now)
			s.pageGone(now)
			s.showTick(now)
			s.mu.Unlock()
		}
	}
}

// showTick: at each new bar it plans the next bar line, so a change lands on the downbeat. s.mu is held.
func (s *server) showTick(now float64) {
	l := &s.set.Look
	if l.Show < 1 || l.Show > len(shows) {
		if s.paramAuto {
			s.paramAuto = false
			s.changed()
		}
		return
	}
	sh := &s.show
	// the scene knob is the scenes' own while a show runs, unless the player turned it lately (a knob left high
	// from before would hold every scene the show brings in to one setting)
	if auto := l.Param > 0 && !sh.held(now, "param"); auto != s.paramAuto {
		s.paramAuto = auto
		s.changed()
	}
	g := s.beats() // Move's transport, or the beat heard while it is stopped
	bpm := g.BPM
	if bpm <= 0 {
		bpm = 120
	}
	bar := float64(max(1, s.bar))
	barMs := bar * 60000 / bpm
	run, onMove, moved := g.Run, s.grid.Run, false
	if run != sh.run || onMove != sh.onMove || sh.fresh {
		// another clock. Move's own, starting, is a phrase of its own; but the beat heard comes and goes with the music,
		// and the show carries on where it was in its phrase
		moved = !sh.fresh && !onMove && sh.lastBar != math.MinInt64
		sh.run, sh.onMove, sh.t0 = run, onMove, now
		if !moved {
			sh.lastBar, sh.fresh = math.MinInt64, true
		}
	}
	var barF float64
	if run {
		barF = g.beatAt(now) / bar
	} else {
		barF = (now - sh.t0) / barMs
	}
	cur := int64(math.Floor(barF))
	if !sh.fresh && (moved || !onMove && (cur < sh.lastBar || cur > sh.lastBar+2)) {
		sh.phase, sh.introTo, sh.lastBar = sh.phase+cur-sh.lastBar, sh.introTo+cur-sh.lastBar, cur
	}
	// a drop: the show cuts at once (not on the next bar line), and the phrase starts again from it. If the scene is
	// new itself, it stays, and only the energy goes up
	if d := s.moment.drop; d > sh.lastDrop {
		sh.lastDrop = d
		if p := shows[l.Show-1]; !sh.fresh && now-d < 2000 && !p.gentle {
			if !sh.rested(p, barMs, now) {
				if !sh.held(now, "energy") {
					l.Energy = 100
					s.sendInfo()
					s.changed()
				}
			} else if s.showDrop(p, now) {
				sh.phase, sh.introTo = cur, 0
				s.sendInfo()
				s.changed()
			}
		}
	}
	if cur == sh.lastBar {
		return
	}
	if cur < sh.lastBar || cur > sh.lastBar+2 && sh.lastBar != math.MinInt64 { // the transport jumped
		sh.fresh = true
	}
	sh.lastBar = cur
	next := cur + 1
	if sh.fresh {
		sh.phase, sh.fresh, sh.introTo = next, false, 0
	}
	var at float64 // the bar line of bar `next`
	if run {
		at = g.timeOf(float64(next) * bar)
	} else {
		at = sh.t0 + float64(next)*barMs
	}
	if s.showBar(shows[l.Show-1], next, at, barMs, bpm, now) {
		s.sendInfo()
		s.changed()
	}
}

// phraseBars: how many bars a phrase of the show has at this tempo.
func (p showPreset) phraseBars(barMs float64) int { return snapBars(p.phraseSec * 1000 / barMs) }

// rested: the scene has been on long enough for another. s.mu is held.
func (sh *showState) rested(p showPreset, barMs, now float64) bool {
	return now-sh.sceneAt >= showDwell*float64(p.phraseBars(barMs))*barMs
}

// showBar does what the show wants on bar n (which starts at `at`); it says whether the look changed.
func (s *server) showBar(p showPreset, n int64, at, barMs, bpm, now float64) bool {
	l, sh := &s.set.Look, &s.show
	changed := false
	mid := (p.bpmLo + p.bpmHi) / 2
	pos := math.Max(0, math.Min(1, (bpm-p.bpmLo)/(p.bpmHi-p.bpmLo))) // where the tempo is in its range
	rel := n - sh.phase
	if rel < 0 {
		return false
	}
	set := func(dst *int, v int, keys ...string) {
		if !sh.held(now, keys...) && *dst != v {
			*dst, changed = v, true
		}
	}

	// the music stopped (moment.go: a few seconds of silence): the calmest scene dissolves in, plain and low, and
	// waits. The next song starts a phrase of its own, eased in: a calm scene, the energy rising to the show's
	// over showIntro bars, unless a drop comes first
	if s.moment.silent(now) {
		if !sh.outro {
			sh.outro, sh.introTo = true, 0
			end := p
			end.fadeBars = 4
			s.showScene(end, 0, at, barMs, now)
			changed = true
		}
		set(&l.Kal, 0, "kal")
		set(&l.Mode, 0, "mode")
		set(&l.Energy, 25, "energy")
		return changed
	}
	if sh.outro {
		sh.outro, sh.phase, sh.introTo, sh.sceneAt = false, n, n+showIntro, -1e12
		rel = 0
	}
	intro := 0.0 // 1 as the song starts, falling to 0
	if n < sh.introTo {
		intro = float64(sh.introTo-n) / showIntro
	}
	s.showHits(p, n, at, barMs)

	// the colour drifts every bar, bouncing between the show's limits
	step := p.hueStep * math.Pow(bpm/mid, 0.5)
	sh.hueF += sh.hueDir * step
	if lo, hi := float64(p.hueLo), float64(p.hueHi); sh.hueF > hi || sh.hueF < lo {
		sh.hueF = math.Max(lo, math.Min(hi, sh.hueF))
		sh.hueDir = -sh.hueDir
	}
	set(&l.Hue, int(math.Round(sh.hueF)), "hue")

	// where the music is (moment.go), when it is heard: a build holds the scene for the drop and its energy rises
	// with it; a breakdown brings in a calm scene, lower; a peak a hard one; and the energy follows the music's
	// own (the arc of phrases only without it)
	mo, heard := s.moment.state, s.moment.refN >= 4 && now-s.moment.at < 2000
	if !heard {
		mo = ""
	}
	if p.gentle {
		switch mo { // no hard scene for a peak, nor a cut for a drop (above): a breakdown may still bring a calm one
		case momPeak, momDrop:
			mo = ""
		}
	}
	building := mo == momBuild || mo == momGap
	every := int64(p.phraseBars(barMs))
	if heard {
		// wide enough to see: the groove leaves room above it, a breakdown falls well below, a build climbs to the top
		k, base := 1.0, p.energy-10
		if p.gentle {
			k, base = 0.25, p.energy
		}
		e := base + (bpm-mid)*p.eSlope + (s.moment.i-0.75)*60*k
		switch mo {
		case momBuild, momGap:
			e += 38 * s.moment.p * k
		case momBreak:
			e -= 28 * k
		case momPeak, momDrop:
			e += 24 * k
		}
		e -= 25 * intro
		set(&l.Energy, int(math.Max(20, math.Min(100, math.Round(e)))), "energy")
	}
	if !heard && intro > 0 { // (the first beats of a song: its groove isn't known yet)
		set(&l.Energy, int(math.Max(20, math.Round(p.energy+(bpm-mid)*p.eSlope-25*intro))), "energy")
	}
	switch {
	case rel%every == 0 && (building || !sh.rested(p, barMs, now)): // the scene waits for the drop, or is new itself
	case rel%every == 0:
		sh.phrase++
		switch mo {
		case momBreak:
			pos = 0
		case momPeak:
			pos = 1
		}
		if intro > 0 {
			pos = math.Min(pos, 0.2)
		}
		s.showScene(p, pos, at, barMs, now)
		set(&l.Mode, p.modes[sh.rng.Intn(len(p.modes))], "mode")
		set(&l.Kal, p.mirrors[sh.rng.Intn(len(p.mirrors))], "kal")
		peak := showArc[sh.phrase%showPhase]
		if !heard && intro == 0 {
			e := p.energy + (bpm-mid)*p.eSlope + peak
			set(&l.Energy, int(math.Max(20, math.Min(100, math.Round(e)))), "energy")
		}
		if p.gentle {
			tr := p.trailsLo + int(float64(p.trailsHi-p.trailsLo)*(0.5+0.5*peak/14)*(0.6+0.4*sh.rng.Float64()))
			set(&l.Trails, max(p.trailsLo, min(p.trailsHi, tr)), "trails")
		} else {
			// enough to see: long trails one phrase, nearly none the next; and another colour
			lo, hi := p.trailsLo/4, min(85, p.trailsHi+12)
			if sh.phrase%2 == 0 {
				lo = (p.trailsLo + p.trailsHi) / 2
			} else {
				hi = p.trailsLo * 3 / 4
			}
			set(&l.Trails, lo+sh.rng.Intn(max(1, hi-lo+1)), "trails")
			sh.hueJump(p)
			set(&l.Hue, int(math.Round(sh.hueF)), "hue")
		}
		changed = true
	case every >= 4 && rel%every == every/2: // half way: something small
		switch sh.rng.Intn(3) {
		case 0:
			set(&l.Kal, p.mirrors[sh.rng.Intn(len(p.mirrors))], "kal")
		case 1:
			sh.hueF = math.Max(float64(p.hueLo), math.Min(float64(p.hueHi), sh.hueF+float64(sh.rng.Intn(21)-10)))
			set(&l.Hue, int(math.Round(sh.hueF)), "hue")
		case 2:
			set(&l.Mode, p.modes[sh.rng.Intn(len(p.modes))], "mode")
		}
	}
	return changed
}

// hueJump turns the colour a good way round at once, inside the show's limits (the page eases it over a second). s.mu is held.
func (sh *showState) hueJump(p showPreset) {
	lo, hi := float64(p.hueLo), float64(p.hueHi)
	by := (hi - lo) * (0.25 + 0.25*sh.rng.Float64())
	if sh.hueF+by*sh.hueDir > hi || sh.hueF+by*sh.hueDir < lo {
		sh.hueDir = -sh.hueDir
	}
	sh.hueF = math.Max(lo, math.Min(hi, sh.hueF+by*sh.hueDir))
}

// showDrop: the drop, now. A cut to a hard scene (the end of the show's list), a new merge and mirror, the energy
// full. Not while the player has the scene knobs. It says whether it did. s.mu is held.
func (s *server) showDrop(p showPreset, now float64) bool {
	l, sh := &s.set.Look, &s.show
	if sh.held(now, "a", "b", "xf") {
		return false
	}
	showing, hidden := &l.A, &l.B
	to := 100
	if l.XF >= 50 {
		showing, hidden, to = &l.B, &l.A, 0
	}
	milk := s.milkReady(now)
	if milk && *showing == milkScene && sh.rng.Float64() < 0.5 {
		s.set.Milk = "" // the page cuts to another preset itself (scenes.js milkFrame), if this TV is quick at it
		l.Auto, l.XF = nil, 100-to
	} else {
		if milk && *showing != milkScene && sh.rng.Float64() < showMilk {
			*hidden, s.set.Milk = milkScene, ""
		} else {
			*hidden = s.pickScene(p, 1, *showing)
		}
		s.webNext(*hidden, now)
		l.Auto, l.XF = nil, to
	}
	sh.lastFade, sh.sceneAt = 0, now
	if !sh.held(now, "hue") {
		sh.hueJump(p)
		l.Hue = int(math.Round(sh.hueF))
	}
	if !sh.held(now, "mode") {
		l.Mode = p.modes[sh.rng.Intn(len(p.modes))]
	}
	if !sh.held(now, "kal") {
		l.Kal = p.mirrors[sh.rng.Intn(len(p.mirrors))]
	}
	if !sh.held(now, "energy") {
		l.Energy = 100
	}
	return true
}

// webNext: Web Video coming in takes the next saved video (unless the player just picked one). s.mu is held.
func (s *server) webNext(scene int, now float64) {
	if scene == ytScene && len(s.set.Webs) > 0 && !s.show.held(now, "yt") {
		s.set.YT = s.set.Webs[(s.webIndex(s.set.YT)+1)%len(s.set.Webs)].ID
		s.settingsChanged()
	}
}

// showScene puts a new scene on the deck that isn't showing and fades to it from bar line `at`.
func (s *server) showScene(p showPreset, pos, at, barMs, now float64) {
	l, sh := &s.set.Look, &s.show
	if sh.held(now, "a", "b", "xf") || now < sh.lastFade || (l.Auto != nil && now < l.Auto.Start+l.Auto.Len) {
		return // the player is on the scene knobs, or a fade is still going
	}
	showing, hidden := &l.A, &l.B
	to := 1.0
	if l.XF >= 50 {
		showing, hidden, to = &l.B, &l.A, 0
	}
	if !sh.outro && s.milkReady(now) && sh.rng.Float64() < showMilk {
		s.set.Milk = "" // a preset held on the phone page is let go, as a knob is
		if *showing == milkScene {
			sh.sceneAt = now
			return // it stays: the page dissolves to its next preset on the phrase
		}
		*hidden = milkScene
	} else {
		*hidden = s.pickScene(p, pos, *showing)
	}
	s.webNext(*hidden, now)
	length, how := p.fadeBars*barMs, chMerge
	if l.XF == 0 || l.XF == 100 {
		how = s.change()
	}
	l.Auto = &autoFade{From: float64(l.XF) / 100, To: to, Start: at, Len: length, How: how}
	l.XF = int(to * 100)
	sh.lastFade, sh.sceneAt = at+length, now
}

// pickScene: a scene of the show's, nearest pos in its list (0 calm .. 1 intense), not the one showing, and seldom
// one of the last few it brought in: a VJ goes round the set before a look comes back.
func (s *server) pickScene(p showPreset, pos float64, showing int) int {
	sh := &s.show
	n := len(p.scenes)
	var w [16]float64
	total := 0.0
	for i := 0; i < n && i < len(w); i++ {
		if p.scenes[i] == showing || (p.scenes[i] == ytScene && len(s.set.Webs) == 0) {
			continue
		}
		d := float64(i)/float64(max(1, n-1)) - pos
		w[i] = math.Exp(-d * d / 0.12)
		if slices.Contains(sh.recent, p.scenes[i]) {
			w[i] *= 0.04
		}
		total += w[i]
	}
	pick := p.scenes[0]
	if total > 0 {
		r := sh.rng.Float64() * total
		for i := 0; i < n && i < len(w); i++ {
			if r -= w[i]; r <= 0 && w[i] > 0 {
				pick = p.scenes[i]
				break
			}
		}
	}
	sh.recent = append(sh.recent, pick)
	if keep := n / 2; len(sh.recent) > keep {
		sh.recent = sh.recent[len(sh.recent)-keep:]
	}
	return pick
}

// snapBars: the nearest of 2, 4, 8, 16, 32, 64 bars to b (by ratio).
func snapBars(b float64) int {
	best, bd := 2, math.Inf(1)
	for _, c := range []int{2, 4, 8, 16, 32, 64} {
		if d := math.Abs(math.Log(math.Max(b, 0.5) / float64(c))); d < bd {
			best, bd = c, d
		}
	}
	return best
}

// showHits plays the pads for bar n, which starts at `at`: strokes (strokes.go) that start on the show's pattern, more
// or fewer by vhits and the energy, as burst events the pages draw like a pad's (the stroke itself in the scenes with
// fingers, a hit on each of its beats in the others, the first the hardest), and a plan
// of them for the Move's own pads to light. Only while those are in Play or Virtual VJ mode, and not in use. s.mu is held.
func (s *server) showHits(p showPreset, n int64, at, barMs float64) {
	if !s.padAuto {
		return
	}
	now := s.now()
	for _, h := range s.pads {
		if h.N > 0 && (h.V > 0 || now-h.At < handsOff) {
			return // the player's hands are on them
		}
	}
	l, sh := &s.set.Look, &s.show
	mult := [...]float64{0, 0.5, 1, 1.6}[max(0, min(l.VHits, 3))]
	if mult == 0 {
		return
	}
	dens := mult * (0.5 + 0.5*float64(l.Energy)/100)
	plan, fingers := playPlan{}, touchScene(l.visible())
	any := s.showTaps(p, n, at, barMs, &plan)
	taps := any
	for st, prob := range p.play {
		if taps || prob == 0 || sh.rng.Float64() >= prob*dens {
			continue
		}
		col := int((int64(st)*int64(p.colMul) + n*int64(p.colAdd)) % 8)
		if col < 0 {
			col += 8
		}
		row := sh.rng.Intn(4)
		vel := p.velLo + sh.rng.Intn(max(1, p.velHi-p.velLo+1))
		if st%4 == 0 {
			vel = min(127, vel+15)
		}
		beat := -1.0
		if s.beats().Run {
			beat = float64(n*int64(max(1, s.bar))) + float64(st)/4
		}
		ms := float64(st) * barMs / 16
		ev := visEvent{ID: s.eseq + 1, Kind: "burst", X: (float64(col) + 0.5) / 8, Y: 1 - (float64(row)+0.5)/4, Vel: vel, At: at + ms, Beat: beat}
		beatMs := barMs / float64(max(1, s.bar))
		path, length, ok := s.strokePlan(p, ev.At, ev.X, ev.Y, beatMs)
		if !ok {
			continue
		}
		plan.stroke(ms, barMs, length, path)
		any = true
		if fingers {
			ev.Path, ev.Len = path, length
			s.events[s.eseq%eventRing] = ev
			s.eseq++
			continue
		}
		for k := 0; float64(k)*beatMs <= length; k++ {
			q, e := path[int(math.Round(float64(k)*beatMs/length*(strokePts-1)))], ev
			e.ID, e.X, e.Y, e.At = s.eseq+1, q[0], q[1], ev.At+float64(k)*beatMs
			if k > 0 {
				e.Vel = max(1, vel*2/3)
			}
			if beat >= 0 {
				e.Beat = beat + float64(k)
			}
			s.events[s.eseq%eventRing] = e
			s.eseq++
		}
	}
	if any {
		beat := -1.0
		if s.grid.Run {
			beat = float64(n * int64(max(1, s.bar)))
		}
		sh.plans++
		s.play = fmt.Sprintf("%d,%.0f,%.0f,%.0f,%s", sh.plans, beat, math.Max(0, at-now), barMs, plan.b.String())
		s.sendInfo()
		s.wake()
	}
}

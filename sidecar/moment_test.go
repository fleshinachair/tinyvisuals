// Copyright (c) 2026 Mathew Taylor — Licensed under GPL-3.0-only
package main

import (
	"strings"
	"testing"
)

// a song for the tracker: frames 100 a second, at 128 bpm on Move's grid
type tune struct {
	m           momentTracker
	t           float64
	beat        int
	kicks, hits uint32
	states      []string // each state as it came
	maxP        float64
	dropAt      []float64 // when each beat with a drop in it started
}

// beatSpec: one beat of the song
type beatSpec struct {
	kick       bool
	hits       int
	lb, lm, lh float64
	gap        bool // the second half of the beat is silent
}

func newTune() *tune { return &tune{m: newMomentTracker(), t: 10000} }

func (u *tune) play(n int, f func(i int) beatSpec) {
	beatMs := 60000.0 / 128
	for i := 0; i < n; i++ {
		b := f(i)
		start := u.t
		frames := int(beatMs / 10)
		drops := u.m.drop
		for j := 0; j < frames; j++ {
			if j == 0 && b.kick {
				u.kicks++
			}
			if b.hits > 0 && j%(frames/b.hits) == 0 && j/(frames/b.hits) < b.hits {
				u.hits++
			}
			lb, lm, lh := b.lb, b.lm, b.lh
			if b.gap && j >= frames/2 {
				lb, lm, lh = -80, -80, -80
			}
			u.m.feed(u.t, float64(u.beat)+float64(j)/float64(frames), lb, lm, lh, u.kicks, u.hits)
			if len(u.states) == 0 || u.states[len(u.states)-1] != u.m.state {
				u.states = append(u.states, u.m.state)
			}
			if u.m.p > u.maxP {
				u.maxP = u.m.p
			}
			u.t += 10
		}
		if u.m.drop != drops {
			u.dropAt = append(u.dropAt, start)
		}
		u.beat++
	}
}

// the groove: a kick each beat and the bass in, a snare every other beat
func groove(i int) beatSpec { return beatSpec{kick: true, hits: i % 2, lb: -12, lm: -18, lh: -24} }

// a breakdown: the kick and the bass out
func breakdown(int) beatSpec { return beatSpec{hits: 0, lb: -40, lm: -20, lh: -26} }

// a build: the snare in 8ths, 16ths, then 32nds, the top rising; its last beat falls silent (the gap)
func build(n int) func(i int) beatSpec {
	return func(i int) beatSpec {
		h := []int{2, 4, 8}[min(2, i*3/n)]
		return beatSpec{hits: h, lb: -40, lm: -18, lh: -26 + float64(i), gap: i == n-1}
	}
}

func (u *tune) saw(t *testing.T, want ...string) {
	t.Helper()
	at := 0
	for _, s := range u.states {
		if at < len(want) && s == want[at] {
			at++
		}
	}
	if at < len(want) {
		t.Fatalf("states %v, wanted %v in that order", u.states, want)
	}
}

func TestMomentGroove(t *testing.T) {
	u := newTune()
	u.play(96, groove)
	if len(u.states) != 1 || u.states[0] != momGroove {
		t.Fatalf("a steady groove is only the groove: %v", u.states)
	}
	if v := u.m.view(); v.I < 0.6 || v.I > 0.9 || v.Drop != 0 {
		t.Fatalf("the groove's intensity is about 0.75, and no drop: %+v", v)
	}
}

func TestMomentBuildAndDrop(t *testing.T) {
	u := newTune()
	u.play(32, groove)
	u.play(16, breakdown)
	u.play(16, build(16))
	dropBeat := u.t
	u.play(64, groove)
	u.saw(t, momGroove, momBreak, momBuild, momGap, momDrop, momPeak)
	if u.maxP < 0.6 {
		t.Errorf("the build came far: p %.2f", u.maxP)
	}
	if len(u.dropAt) != 1 || u.dropAt[0] != dropBeat {
		t.Fatalf("one drop, on the first beat back: %v (wanted %v)", u.dropAt, dropBeat)
	}
	if d := u.m.drop - dropBeat; d < 0 || d > 150 {
		t.Errorf("heard %.0f ms into the beat: at once, not on the next beat", d)
	}
	if u.m.state != momGroove {
		t.Errorf("the peak ends, back to the groove: %s", u.m.state)
	}
}

func TestMomentBreakThenGroove(t *testing.T) {
	u := newTune()
	u.play(32, groove)
	u.play(16, breakdown)
	u.play(8, groove)
	u.saw(t, momGroove, momBreak, momDrop)
	if len(u.dropAt) != 1 {
		t.Fatalf("the groove back after a breakdown is a drop: %v", u.dropAt)
	}
}

func TestMomentShortBreakIsNoDrop(t *testing.T) {
	// the drums out for a bar and a half, as in someone's playing: a break, but the groove back is no drop
	u := newTune()
	u.play(32, groove)
	u.play(6, breakdown)
	u.play(16, groove)
	u.saw(t, momGroove, momBreak)
	if len(u.dropAt) != 0 {
		t.Fatalf("no drop after a short pause: %v (states %v)", u.dropAt, u.states)
	}
}

func TestMomentRollOverTheGroove(t *testing.T) {
	// a snare roll with the kick and the bass in all along: a build, but no drop after it
	u := newTune()
	u.play(32, groove)
	u.play(8, func(i int) beatSpec { b := groove(i); b.hits = []int{4, 4, 8, 8, 8, 8, 8, 8}[i]; return b })
	u.play(32, groove)
	u.saw(t, momGroove, momBuild)
	if len(u.dropAt) != 0 {
		t.Fatalf("no drop without the bass going out first: %v (states %v)", u.dropAt, u.states)
	}
	if u.m.state != momGroove {
		t.Errorf("it comes back to the groove: %v", u.states)
	}
	if v := u.m.view(); v.R != 0 && v.R > 0.2 {
		t.Errorf("the roll is over: r %.2f", v.R)
	}
}

func TestMomentRestart(t *testing.T) {
	// the module starts again: its counts go back to 0, which is no flood of hits
	u := newTune()
	u.play(32, groove)
	u.kicks, u.hits = 0, 0
	u.play(16, groove)
	if strings.Contains(strings.Join(u.states, " "), momBuild) {
		t.Fatalf("counts starting again aren't a roll: %v", u.states)
	}
}

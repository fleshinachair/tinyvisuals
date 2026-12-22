// Copyright (c) 2026 Mathew Taylor — Licensed under GPL-3.0-only

package main

// Where the music is, as a lighting desk follows it: the groove, a breakdown, a build (and how far it has come),
// the gap before the drop, the drop, and the peak after it (a chorus, the high point). Heard live, from the DSP's
// frames (no looking ahead): each band's dB as it is, the kicks, and the hits of the middle band (a snare roll is
// hits coming closer together). VJ tools judge a moment against the track itself, not against a fixed level
// (MilkDrop's presets read 1.0 as the song's own average), so everything here is against "the groove": the
// beats with a kick and the bass in, followed over the last few bars.
//
//   break   the bass or the kick gone for a bar
//   build   hits coming faster than the groove's (a roll), or the top rising while the bass is out; p, how far
//           it has come, rises with its length, the roll and the rise
//   gap     the sound falls away suddenly in a build: the drop is next
//   drop    a kick with the full bass back, after a build, a gap or a 2-bar break: at once, not on the next beat
//   peak    after a drop (8 bars), or a section louder and busier than the groove (a chorus)
//   groove  the rest
//
// The pages get it as the "m" event (viz.js: the build's riser and flashes on the roll, black in the gap, the
// flash and the shake of the drop); the shows hold their changes in a build and cut on the drop (show.go).

import "math"

const (
	momGroove = "groove"
	momBreak  = "break"
	momBuild  = "build"
	momGap    = "gap"
	momDrop   = "drop"
	momPeak   = "peak"

	momHist       = 16   // beats remembered
	momRefBeats   = 16.0 // the groove follows about this many of its beats
	momPeakBeats  = 32   // a drop's peak lasts this long
	momBreakBeats = 8    // a break this long, then the groove back, is a drop

	momSoundDB = -55.0  // the mix below this is silence: a song has ended, or hasn't begun
	momSilence = 6000.0 // ms of it: the next sound is a new song, with a groove of its own
)

// beatStat is one beat heard: mean dB (all, bass, middle, top), kicks and hits in it
type beatStat struct {
	L, B, M, H float64
	K, S       int
}

// momentView is what the pages get
type momentView struct {
	S    string  `json:"s"`
	P    float64 `json:"p"`    // a build: how far it has come, 0-1
	R    float64 `json:"r"`    // the roll: hits over the groove's, 0-1
	I    float64 `json:"i"`    // loudness against the groove's, 0-1 (0.75: the groove)
	Drop float64 `json:"drop"` // when the last drop was heard (our clock), 0 none
	At   float64 `json:"at"`   // when this was heard
}

type momentTracker struct {
	cur                       int64 // the beat being heard
	n                         int
	sumL, sumB, sumM, sumH    float64
	k, s                      int
	lastK, lastS              uint32
	seen                      bool
	hist                      [momHist]beatStat
	nh                        int // beats in hist
	refL, refB, refS          float64
	refN                      int // groove beats followed
	state                     string
	since                     int64 // the beat it came into this state
	quiet, groove, calm, loud int   // beats in a row: bass or kick gone; in the groove; not building; loud and busy
	p, r, i                   float64
	fastL, lastL              float64
	kickAt                    float64 // when the last kick was heard
	minB                      float64 // a build: its quietest bass
	peakTo                    int64
	drop, at                  float64
	soundAt                   float64 // the last sound (momSoundDB), or the first frame
	songAt                    float64 // when the song playing began, after a silence; 0: it was playing already
}

func newMomentTracker() momentTracker { return momentTracker{state: momGroove, i: 0.75, kickAt: -1e9} }

func dbSum(dbs ...float64) float64 {
	p := 0.0
	for _, d := range dbs {
		p += math.Pow(10, d/10)
	}
	if p <= 0 {
		return -120
	}
	return 10 * math.Log10(p)
}

// silent: heard at t, and nothing to hear for momSilence
func (m *momentTracker) silent(t float64) bool {
	return m.seen && t-m.at < 2000 && m.at-m.soundAt > momSilence
}

func clamp01(x float64) float64 { return math.Max(0, math.Min(1, x)) }

func (m *momentTracker) view() momentView {
	return momentView{S: m.state, P: math.Round(m.p*100) / 100, R: math.Round(m.r*100) / 100, I: math.Round(m.i*100) / 100, Drop: m.drop, At: m.at}
}

func (m *momentTracker) set(state string, beat int64) {
	if m.state != state {
		m.state, m.since = state, beat
	}
}

// feed takes one frame heard at t: the beat position (< 0: Move stopped, then 120 bpm from our clock), each band's
// dB, and the kicks and hits so far. It says whether the pages should be told: the state changed, or a beat ended.
func (m *momentTracker) feed(t, bp, lb, lm, lh float64, kicks, hits uint32) bool {
	beat := int64(math.Floor(t / 500))
	if bp >= 0 {
		beat = int64(math.Floor(bp))
	}
	if !m.seen {
		m.seen, m.lastK, m.lastS, m.cur, m.fastL, m.soundAt = true, kicks, hits, beat, dbSum(lb, lm, lh), t
	}
	since := func(now, was uint32) int { // counted since; none if the module started counting again
		if now < was {
			return 0
		}
		return int(now - was)
	}
	nk, ns := since(kicks, m.lastK), since(hits, m.lastS)
	m.lastK, m.lastS = kicks, hits
	if nk > 0 {
		m.kickAt = t
	}
	L := dbSum(lb, lm, lh)
	m.at = t
	told := false
	if L > momSoundDB {
		if t-m.soundAt > momSilence { // a new song: the last one's groove says nothing about it
			was := *m
			*m = newMomentTracker()
			m.seen, m.lastK, m.lastS, m.cur, m.fastL, m.at = true, kicks, hits, beat, L, t
			m.kickAt, m.drop, m.songAt = was.kickAt, was.drop, t
			told = true
		}
		m.soundAt = t
	}
	m.fastL += 0.3 * (L - m.fastL)

	if beat != m.cur {
		if beat > m.cur && m.n > 0 {
			f := float64(m.n)
			m.endBeat(beatStat{m.sumL / f, m.sumB / f, m.sumM / f, m.sumH / f, m.k, m.s}, m.cur)
			told = true
		}
		m.cur, m.n, m.sumL, m.sumB, m.sumM, m.sumH, m.k, m.s = beat, 0, 0, 0, 0, 0, 0, 0
	}
	m.k += nk
	m.s += ns
	m.n++
	m.sumL += L
	m.sumB += lb
	m.sumM += lm
	m.sumH += lh

	if m.refN < 4 {
		return told
	}
	// the gap: in a build the sound falls away at once
	if m.state == momBuild && m.p > 0.2 && m.fastL < m.lastL-12 {
		m.set(momGap, m.cur)
		return true
	}
	// the drop: the full bass back with a kick (the band's level comes a moment after the kick), after a gap, a
	// build that had the bass out, or a break of two bars or more (a bar's pause in someone's playing isn't one)
	if t-m.kickAt < 150 && lb >= m.refB-4 &&
		(m.state == momGap || m.state == momBuild && m.minB < m.refB-8 || m.state == momBreak && m.cur-m.since >= momBreakBeats) {
		m.set(momDrop, m.cur)
		m.drop, m.p, m.r = t, 0, 0
		m.peakTo = m.cur + momPeakBeats
		m.quiet, m.calm = 0, 0
		return true
	}
	return told
}

// endBeat: a beat heard; the groove followed, and the state moved on. It says whether the state changed.
func (m *momentTracker) endBeat(st beatStat, b int64) bool {
	was := m.state
	m.hist[m.nh%momHist] = st
	m.nh++
	m.lastL = st.L
	groove := st.K >= 1 && (m.refN == 0 || st.B >= m.refB-6)
	if groove && m.state != momBuild && m.state != momGap {
		a := 1 / math.Min(float64(m.refN+1), momRefBeats)
		if m.refN == 0 {
			m.refL, m.refB, m.refS = st.L, st.B, float64(st.S)
		}
		m.refL += a * (st.L - m.refL)
		m.refB += a * (st.B - m.refB)
		m.refS += a * (float64(st.S) - m.refS)
		m.refN++
	}
	if m.refN < 4 {
		return false
	}
	m.i += 0.5 * (clamp01((st.L-m.refL+9)/12) - m.i)
	if st.K == 0 || st.B < m.refB-9 {
		m.quiet++
		m.groove = 0
	} else {
		m.quiet = 0
		m.groove++
	}
	if st.L >= m.refL+2 && float64(st.S) >= m.refS && st.K >= 1 {
		m.loud++
	} else {
		m.loud = 0
	}

	// a roll: hits over the groove's, rising; a riser: the top up over the last 4 beats against the 4 before
	r := clamp01((float64(st.S) - math.Max(m.refS, 1.5) - 1) / 5)
	prevS := m.back(1).S
	rising := r >= 0.25 && st.S >= prevS
	dH := 0.0
	if m.nh >= 8 {
		for i := 0; i < 4; i++ {
			dH += (m.back(i).H - m.back(i+4).H) / 4
		}
	}
	riser := dH >= 3 && m.quiet > 0
	m.r = math.Max(r, m.r*0.5)

	switch m.state {
	case momGroove, momPeak, momDrop:
		switch {
		case rising || riser:
			m.set(momBuild, b)
			m.p, m.calm, m.minB = 0, 0, st.B
		case m.quiet >= 4:
			m.set(momBreak, b)
		case m.state != momGroove && (b >= m.peakTo && m.loud == 0 || m.quiet >= 2):
			m.set(momGroove, b)
		case m.state == momDrop:
			m.set(momPeak, b)
		case m.state == momGroove && m.loud >= 8:
			m.set(momPeak, b)
			m.peakTo = b + 16
		}
	case momBreak:
		switch {
		case rising || riser:
			m.set(momBuild, b)
			m.p, m.calm, m.minB = 0, 0, math.Min(st.B, m.refB-9) // out of a break: the bass was out
		case m.groove >= 2:
			m.set(momGroove, b)
		}
	case momBuild:
		m.minB = math.Min(m.minB, st.B)
		if r >= 0.15 || dH > 0.5 {
			m.calm = 0
		} else {
			m.calm++
		}
		n := float64(b - m.since + 1)
		m.p = math.Max(m.p, clamp01(math.Max(n/16, math.Max(r, dH/12))))
		switch {
		case m.calm >= 4 || b-m.since > 64: // it didn't come to anything
			if m.quiet > 0 {
				m.set(momBreak, b)
			} else {
				m.set(momGroove, b)
			}
			m.p = 0
		}
	case momGap:
		if b-m.since >= 4 { // no drop came
			m.p = 0
			if m.quiet > 0 {
				m.set(momBreak, b)
			} else {
				m.set(momGroove, b)
			}
		}
	}
	return m.state != was
}

// back is the beat heard i beats before the last (0: the last)
func (m *momentTracker) back(i int) beatStat {
	if i >= m.nh || i >= momHist {
		return beatStat{}
	}
	return m.hist[(m.nh-1-i+momHist*2)%momHist]
}

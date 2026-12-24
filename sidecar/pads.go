// Copyright (c) 2026 Mathew Taylor — Licensed under GPL-3.0-only
package main

// What the Move's pads do in scene mode (ui.js): launch a scene, hold an effect, save and recall a look.

// launch brings scene n in on the next bar line, on the deck that isn't showing, as a VJ's clip pad does. With
// a fade already going, n takes the place of the scene it is going to. s.mu is held.
func (s *server) launch(n int, t, now float64) { s.launchAs(n, 0, t, now) }

// launchAs is launch with a change of the player's choice (as fadeAs has them; 0 none).
func (s *server) launchAs(n, how int, t, now float64) {
	l := &s.set.Look
	n = max(0, min(n, maxScenes-1))
	s.touch("a", now)
	s.touch("b", now)
	s.touch("xf", now)
	showing, hidden := &l.A, &l.B
	if l.XF >= 50 {
		showing, hidden = &l.B, &l.A
	}
	if l.Auto != nil && now < l.Auto.Start+l.Auto.Len { // under way or waiting for its bar line: its target (XF) changes
		*showing = n
		return
	}
	if *showing == n {
		return
	}
	*hidden = n
	s.autoFade(t, now, how)
}

// fadeAs is the Fade pad: to the other side from the next bar, drawn as the player says (1.., trans.go's numbers and one
// more, as "trans" has them), or 0, as change() picks. One picked while a fade waits for its bar line is that fade's; while one
// is under way it comes after it (fadeNext), on the next bar line. 0 then turns back, as the pad always did. s.mu is held.
func (s *server) fadeAs(how int, t, now float64) {
	how = max(0, min(how, changeKinds))
	u := s.set.Look.Auto
	s.nextFade = 0
	switch {
	case how == 0 || u == nil || now >= u.Start+u.Len:
		s.autoFade(t, now, how)
	case now >= u.Start:
		s.nextFade = how
	case u.From == 0 || u.From == 1: // (from part way it is the merge's)
		w := *u
		w.How, w.Rev = how-1, false
		s.set.Look.Auto, s.lastChange = &w, w.How
	}
}

// fadeNext starts the one that waited for a fade to end; a cut or the T-bar meanwhile, and it is dropped. s.mu is held.
func (s *server) fadeNext(now float64) {
	if s.nextFade == 0 {
		return
	}
	u := s.set.Look.Auto
	if u != nil && now < u.Start+u.Len {
		return
	}
	if u != nil {
		s.autoFade(now, now, s.nextFade)
		s.settingsChanged()
	}
	s.nextFade = 0
}

// visible is the scene on show now.
func (l *look) visible() int {
	if l.XF >= 50 {
		return l.B
	}
	return l.A
}

// cut swaps the decks at once.
func (s *server) cut(now float64) {
	l := &s.set.Look
	s.touch("xf", now)
	l.XF, l.Auto = 100-l.XF, nil
}

func (s *server) saveSnap(n int, now float64) {
	if n < 0 || n >= snaps {
		return
	}
	l := s.set.Look
	s.set.Snaps[n] = snap{Set: true, Scene: l.visible(), Mode: l.Mode, Hue: l.Hue, Energy: l.Energy, Trails: l.Trails, Kal: l.Kal, Param: l.Param}
	if l.visible() == milkScene {
		s.set.Snaps[n].Milk = s.set.Milk
	}
}

func (s *server) loadSnap(n int, t, now float64) {
	if n < 0 || n >= snaps || !s.set.Snaps[n].Set {
		return
	}
	k, l := s.set.Snaps[n], &s.set.Look
	for _, key := range []string{"mode", "hue", "energy", "trails", "kal", "param"} {
		s.touch(key, now)
	}
	l.Mode, l.Hue, l.Energy, l.Trails, l.Kal, l.Param = k.Mode, k.Hue, k.Energy, k.Trails, k.Kal, k.Param
	s.show.hueF = float64(k.Hue)
	if k.Scene == milkScene {
		s.set.Milk = k.Milk
	}
	s.launch(k.Scene, t, now)
}

// savedMask: bit n is set when look n is saved.
func (s *server) savedMask() int {
	m := 0
	for i, k := range s.set.Snaps {
		if k.Set {
			m |= 1 << i
		}
	}
	return m
}

// fxFlag is a hold by its number: 0 black, 1 strobe, 2 freeze.
func (s *server) fxFlag(i int) *bool { return [...]*bool{&s.fx.Black, &s.fx.Strobe, &s.fx.Freeze}[i] }

// setFX turns a hold on or off. A hold let go within fxMin ends then (a tap on the pad shows for that long).
// s.mu is held.
func (s *server) setFX(name string, on bool, now float64) {
	i := -1
	for k, n := range [...]string{"black", "strobe", "freeze"} {
		if n == name {
			i = k
		}
	}
	if i < 0 || i == 1 && on && s.set.NoFlash {
		return
	}
	f := s.fxFlag(i)
	switch {
	case on:
		*f = true
		s.fx.since[i], s.fx.offAt[i] = now, 0
		s.fx.Until = now + fxMax
	case *f && now-s.fx.since[i] < fxMin:
		s.fx.offAt[i] = s.fx.since[i] + fxMin
	default:
		*f = false
		s.fx.offAt[i] = 0
	}
	s.fx.Only = s.fx.Only && s.fx.Strobe
	s.changed()
	s.sendInfo()
}

// fxMask is the holds that are on, for the lamps on the Move's screen: black 1, strobe 2, freeze 4.
func (s *server) fxMask() int {
	m := 0
	for i := 0; i < 3; i++ {
		if *s.fxFlag(i) {
			m |= 1 << i
		}
	}
	return m
}

// setEffect holds effect n at a strength (1-3), or lets it go (0), as setFX does. s.mu is held.
func (s *server) setEffect(n, v int, now float64) {
	if n < 0 || n >= effects {
		return
	}
	switch i := 3 + n; {
	case v > 0:
		s.fx.Held[n] = min(v, 3)
		s.fx.since[i], s.fx.offAt[i] = now, 0
		s.fx.Until = now + fxMax
	case s.fx.Held[n] > 0 && now-s.fx.since[i] < fxMin:
		s.fx.offAt[i] = s.fx.since[i] + fxMin
	default:
		s.fx.Held[n], s.fx.offAt[i] = 0, 0
	}
	s.changed()
}

// fxExpire ends holds let go early and those whose release never came. s.mu is held.
func (s *server) fxExpire(now float64) {
	for i := 0; i < 3; i++ {
		if f := s.fxFlag(i); *f && s.fx.offAt[i] > 0 && now >= s.fx.offAt[i] {
			*f, s.fx.offAt[i] = false, 0
			s.fx.Only = s.fx.Only && s.fx.Strobe
			s.changed()
			s.sendInfo()
		}
	}
	for i := range s.fx.Held {
		if at := s.fx.offAt[3+i]; s.fx.Held[i] > 0 && at > 0 && now >= at {
			s.fx.Held[i], s.fx.offAt[3+i] = 0, 0
			s.changed()
		}
	}
	if (s.fx.Black || s.fx.Strobe || s.fx.Freeze || s.fx.Held != [effects]int{}) && now > s.fx.Until {
		s.fx = fxState{}
		s.changed()
		s.sendInfo()
	}
}

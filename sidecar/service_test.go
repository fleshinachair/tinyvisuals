// Copyright (c) 2026 Mathew Taylor — Licensed under GPL-3.0-only
package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"math"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func near(t *testing.T, what string, got, want, tol float64) {
	t.Helper()
	if math.Abs(got-want) > tol {
		t.Errorf("%s = %.3f, want %.3f ± %.3f", what, got, want, tol)
	}
}

// Frames arrive late by 1-15 ms of jitter; the clock keeps the quickest, so it lands within a ms of the truth.
func TestClockTakesTheQuickest(t *testing.T) {
	var c dspClock
	const truth = 5000.0 // frame 0 was heard at 5 s on our clock
	for i := 0; i < 300; i++ {
		n := uint64(i * 441) // 10 ms of frames
		heard := truth + float64(n)*1000/sampleRate
		late := 1 + float64((i*7919)%15)
		c.add(n, heard+late)
	}
	now := truth + 3000
	near(t, "offset", c.offset(now), truth+1, 0.01)
	near(t, "at", c.at(44100, now), truth+1000+1, 0.01)
}

// The window forgets: once the module is opened again (n from 0, much later), the old offset goes in seconds.
func TestClockForgets(t *testing.T) {
	var c dspClock
	for i := 0; i < 100; i++ {
		c.add(uint64(i*441), 1000+float64(i)*10+2)
	}
	for i := 0; i < 1000; i++ { // ten seconds of a later offset
		c.add(uint64(i*441), 20000+float64(i)*10+3)
	}
	near(t, "offset", c.offset(30000), 20003, 0.01)
}

func TestGridTarget(t *testing.T) {
	var g beatGrid
	// 120 bpm, beat 0 at 1000 ms: beats every 500 ms
	if !g.update(2, 120, 2000) {
		t.Fatal("a new grid should be news")
	}
	near(t, "b0", g.B0, 1000, 1e-9)
	near(t, "beatAt", g.beatAt(2250), 2.5, 1e-9)

	at, b := g.target(2010, 200, 0.5) // 2210 is beat 2.42: the next 8th is 2.5, at 2250
	near(t, "at", at, 2250, 1e-9)
	near(t, "beat", b, 2.5, 1e-9)
	at, b = g.target(2050, 200, 1) // 2250 is 2.5: the next beat is 3, at 2500
	near(t, "at", at, 2500, 1e-9)
	near(t, "beat", b, 3, 1e-9)
	at, _ = g.target(1800, 200, 1) // exactly on beat 2: that one, not the next
	near(t, "on the beat", at, 2000, 1e-6)

	// jitter is smoothed, a jump (Start again) is taken whole
	g.update(4, 120, 3010) // says b0 = 1010
	near(t, "smoothed", g.B0, 1000+gridSmooth*10, 1e-9)
	g.update(0, 120, 9000)
	near(t, "jumped", g.B0, 9000, 1e-9)

	if !g.update(-1, 120, 9500) || g.Run {
		t.Error("stopping should be news, and stop the grid")
	}
	at, b = g.target(10000, 200, 0.5)
	near(t, "stopped at", at, 10200, 1e-9)
	near(t, "stopped beat", b, stoppedBeat, 0)
}

func TestSettingsClean(t *testing.T) {
	s := settings{DelayMs: -5, LeadMs: 5000, Quant: 0.3}.clean()
	if s.DelayMs != 0 || s.LeadMs != 1000 || s.Quant != defaultSettings.Quant {
		t.Errorf("clean gave %+v", s)
	}
}

func TestCleanInfo(t *testing.T) {
	if got := clean("Living|Room;TV é", 40); strings.ContainsAny(got, "|;é") {
		t.Errorf("clean left a separator or non-ASCII: %q", got)
	}
}

// One test from end to end: a fake module on one end of a pipe, a page on the event stream.
func TestModuleToPage(t *testing.T) {
	s := newServer(t.TempDir())
	hs := httptest.NewServer(s.handler())
	defer hs.Close()

	mod, ours := net.Pipe()
	defer mod.Close()
	go s.serveConn(ours)
	got := make(chan msg, 8)
	go func() { // what the service tells the module
		r := bufio.NewScanner(mod)
		for r.Scan() {
			var m msg
			if json.Unmarshal(r.Bytes(), &m) == nil {
				got <- m
			}
		}
	}()
	send := func(f string, a ...any) {
		t.Helper()
		mod.SetWriteDeadline(time.Now().Add(2 * time.Second))
		if _, err := fmt.Fprintf(mod, f+"\n", a...); err != nil {
			t.Fatal(err)
		}
	}

	send(`{"ev":"hello","session":"abc"}`)
	select {
	case m := <-got:
		if m["cmd"] != "info" {
			t.Errorf("after hello the module should get info, got %v", m)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("no info after hello")
	}

	// a page connects
	req, _ := http.NewRequest("GET", hs.URL+"/api/events", nil)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	lines := make(chan string, 256)
	go func() {
		r := bufio.NewScanner(res.Body)
		r.Buffer(make([]byte, 4096), 1<<20)
		for r.Scan() {
			lines <- r.Text()
		}
		close(lines)
	}()

	// the module plays at 120 bpm and someone hits the top-right pad
	for i := 0; i < 20; i++ {
		n := uint64(i * 441)
		send(`{"ev":"f","n":%d,"b":200,"m":50,"h":10,"k":%d,"o":0,"bp":%.4f,"bpm":120,"us":40}`, n, i/10, 4+float64(i)*0.02)
	}
	send(`{"ev":"ctl","n":%d,"v":"1:burst 7 3 100"}`, 19*441)

	var sawState, sawFrame, sawEvent bool
	var ev visEvent
	deadline := time.After(3 * time.Second)
	kind := ""
	for !(sawState && sawFrame && sawEvent) {
		select {
		case l, ok := <-lines:
			if !ok {
				t.Fatal("the stream ended")
			}
			if strings.HasPrefix(l, "event: ") {
				kind = l[7:]
			} else if strings.HasPrefix(l, "data: ") {
				switch kind {
				case "state":
					sawState = true
				case "f":
					sawFrame = true
				case "ev":
					sawEvent = true
					if err := json.Unmarshal([]byte(l[6:]), &ev); err != nil {
						t.Fatal(err)
					}
				}
			}
		case <-deadline:
			t.Fatalf("state %v frames %v event %v", sawState, sawFrame, sawEvent)
		}
	}
	near(t, "x", ev.X, 15.0/16, 1e-9)
	near(t, "y", ev.Y, 1.0/8, 1e-9)
	if ev.Vel != 100 {
		t.Errorf("vel %d", ev.Vel)
	}
	if ev.Beat < 0 || ev.Beat != math.Round(ev.Beat*2)/2 {
		t.Errorf("a hit with the transport running should land on an 8th, got beat %v", ev.Beat)
	}
	s.mu.Lock()
	tb := s.grid.timeOf(ev.Beat)
	s.mu.Unlock()
	near(t, "at is its beat's time", ev.At, tb, 1e-6)

	// the MilkDrop scene on a deck: the module is asked for the sound itself, and the page gets it, with its time;
	// off the decks it is asked to stop
	cmd := func(want string) {
		t.Helper()
		for {
			select {
			case m := <-got:
				if m["cmd"] == "wave" {
					if m["val"] != want {
						t.Fatalf("wave %v, want %s", m["val"], want)
					}
					return
				}
			case <-time.After(2 * time.Second):
				t.Fatalf("the module was never told wave %s", want)
			}
		}
	}
	scene := func(n, frame int) {
		s.mu.Lock()
		s.set.Look.A, s.set.Look.B = 0, n
		s.mu.Unlock()
		send(`{"ev":"f","n":%d,"b":200,"m":50,"h":10,"k":2,"o":0,"bp":5,"bpm":120,"us":40}`, frame*441)
	}
	scene(milkScene, 21)
	cmd("1")
	sound := strings.Repeat("gICA", waveLen/4)
	send(`{"ev":"w","n":%d,"v":"short"}`, 21*441) // not a wave: ignored
	send(`{"ev":"w","n":%d,"v":"%s"}`, 21*441, sound)
	deadline = time.After(2 * time.Second)
	for heard := false; !heard; {
		select {
		case l := <-lines:
			if strings.HasPrefix(l, "event: ") {
				kind = l[7:]
			} else if kind == "w" && strings.HasPrefix(l, "data: ") {
				var w wave
				if err := json.Unmarshal([]byte(l[6:]), &w); err != nil || w.V != sound || w.At <= 0 {
					t.Fatalf("the page's wave: %v %d %v", err, len(w.V), w.At)
				}
				heard = true
			}
		case <-deadline:
			t.Fatal("the page never got the sound")
		}
	}
	scene(1, 22)
	cmd("0")

	// settings from the Move go to the module's screen; a line sent again (not acknowledged) changes nothing more
	send(`{"ev":"ctl","n":0,"v":"1:burst 7 3 100;2:delay 120"}`)
	send(`{"ev":"ctl","n":0,"v":"1:burst 7 3 100;2:delay 120"}`)
	for done := false; !done; {
		select {
		case m := <-got:
			if v, _ := m["val"].(string); strings.Contains(v, "|120|") {
				done = true
			}
		case <-time.After(2 * time.Second):
			t.Fatal("the delay never reached the module's info")
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.set.DelayMs != 120 || s.eseq != 1 {
		t.Errorf("a resent line was done twice: delay %d, hits %d", s.set.DelayMs, s.eseq)
	}
}

// The knobs: each sets its part of the look, clamped; the T-bar ends an auto fade; Shift + the T-bar puts a
// crossfade on the next bar line, a bar long; the Move's screen hears all of it.
func TestLookKnobs(t *testing.T) {
	s := newServer(t.TempDir())
	s.mu.Lock()
	defer s.mu.Unlock()
	s.clock.ok = true
	for _, c := range []string{"set a 5", "set b 99", "set xf 40", "set mode 3", "set hue 120", "set energy -5", "set trails 70", "set kal 2", "set param 250", "set nonsense 3"} {
		s.control(c, 1000, 1000)
	}
	l := s.set.Look
	if l.A != 5 || l.B != maxScenes-1 || l.XF != 40 || l.Mode != 3 || l.Hue != 100 || l.Energy != 0 || l.Trails != 70 || l.Kal != 2 || l.Param != 100 {
		t.Errorf("look %+v", l)
	}

	// 120 bpm, 4 beats a bar, beat 0 at 1000 ms: bar lines every 2000 ms
	s.grid.update(1, 120, 1500)
	s.control("auto", 2100, 2100) // 200 ms lead: the next bar line after 2300 is 3000
	u := s.set.Look.Auto
	if u == nil || u.From != 0.4 || u.To != 1 || math.Abs(u.Start-3000) > 1e-6 || math.Abs(u.Len-2000) > 1e-6 || s.set.Look.XF != 100 {
		t.Fatalf("auto %+v, xf %d", u, s.set.Look.XF)
	}
	s.control("auto", 3500, 3500) // a quarter through it (0.4 -> 1, eased: 0.49375): back the other way, from there
	if u = s.set.Look.Auto; math.Abs(u.From-0.49375) > 1e-9 || u.To != 0 || math.Abs(u.Start-5000) > 1e-6 || s.set.Look.XF != 0 {
		t.Errorf("auto again %+v", u)
	}
	s.control("set xf 10", 3600, 3600)
	if s.set.Look.Auto != nil {
		t.Error("the T-bar should end an auto fade")
	}

	s.infoSent = ""
	s.conn = nil // sendInfo needs a module to tell; check the body it builds instead
	if !strings.Contains(string(s.viewState()), `"look":{"a":5,"b":31,"xf":10,"mode":3`) {
		t.Errorf("state %s", s.viewState())
	}
}

// the settings file from before Minimal '12 went: scenes above 7 move down one; one already current isn't touched
func TestSettingsMigrate(t *testing.T) {
	dir := t.TempDir()
	old := `{"delay":10,"lead":170,"quant":0.25,"look":{"a":9,"b":7,"xf":0,"mode":2,"hue":0,"energy":50,"trails":10,"kal":0},` +
		`"snaps":[{"set":true,"scene":11,"mode":1},{"set":true,"scene":3},{"set":true,"scene":7}]}`
	if err := os.WriteFile(filepath.Join(dir, "visuals.json"), []byte(old), 0o644); err != nil {
		t.Fatal(err)
	}
	s := newServer(dir)
	l := s.set.Look
	if s.set.Ver != settingsVer || l.A != 8 || l.B != 7 || s.set.Snaps[0].Scene != 10 || s.set.Snaps[1].Scene != 3 || s.set.Snaps[2].Scene != 7 || s.set.LeadMs != 170 {
		t.Errorf("migrated: ver %d, look %+v, snaps %+v", s.set.Ver, l, s.set.Snaps[:3])
	}
	if l.VHits != 0 {
		t.Errorf("a show's own pad playing should be reset: %d", l.VHits)
	}
	// version 3: Loops was 11, Subwoofer 21, Nostalgia 22; then Loops was the last (21) and Subwoofer gone, and since
	// version 5 Loops is gone too: what was Loops is Web Video (21)
	v3 := `{"ver":3,"look":{"a":11,"b":22,"xf":100,"energy":50,"trails":10,"vhits":1},"snaps":[{"set":true,"scene":21},{"set":true,"scene":15},{"set":true,"scene":4}]}`
	if err := os.WriteFile(filepath.Join(dir, "visuals.json"), []byte(v3), 0o644); err != nil {
		t.Fatal(err)
	}
	s = newServer(dir)
	if l = s.set.Look; l.A != 21 || l.B != 20 || s.set.Snaps[0].Scene != 20 || s.set.Snaps[1].Scene != 14 || s.set.Snaps[2].Scene != 4 || l.VHits != 1 {
		t.Errorf("version 3's scenes: %+v %+v", l, s.set.Snaps[:3])
	}
	// version 4: Loops 21, Web Video 22 (and the one video before the list): both are Web Video, 21, on the list
	v4 := `{"ver":4,"yt":"v:dQw4w9WgXcQ","look":{"a":21,"b":22,"xf":100,"energy":50,"trails":10},"snaps":[{"set":true,"scene":22},{"set":true,"scene":20}]}`
	if err := os.WriteFile(filepath.Join(dir, "visuals.json"), []byte(v4), 0o644); err != nil {
		t.Fatal(err)
	}
	s = newServer(dir)
	if l = s.set.Look; l.A != 21 || l.B != 21 || s.set.Snaps[0].Scene != 21 || s.set.Snaps[1].Scene != 20 || len(s.set.Webs) != 1 || s.set.Webs[0].ID != "v:dQw4w9WgXcQ" {
		t.Errorf("version 4's scenes and video: %+v %+v %+v", l, s.set.Snaps[:2], s.set.Webs)
	}
	cur := `{"ver":5,"look":{"a":9,"b":10,"xf":100,"energy":50,"trails":10,"vhits":1},"snaps":[{"set":true,"scene":10}]}`
	if err := os.WriteFile(filepath.Join(dir, "visuals.json"), []byte(cur), 0o644); err != nil {
		t.Fatal(err)
	}
	s = newServer(dir)
	if l = s.set.Look; l.A != 9 || l.B != 10 || s.set.Snaps[0].Scene != 10 || l.VHits != 1 {
		t.Errorf("a current file was changed: %+v %+v", l, s.set.Snaps[0])
	}
	s = newServer(t.TempDir()) // no file: defaults, current version
	if s.set.Ver != settingsVer || s.set.Look.A != milkScene || s.set.Look.B != 0 {
		t.Errorf("fresh: %+v", s.set)
	}
}

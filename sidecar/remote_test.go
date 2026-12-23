// Copyright (c) 2026 Mathew Taylor — Licensed under GPL-3.0-only
package main

import (
	"bufio"
	"context"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestRemoteAPI(t *testing.T) {
	s := padServer(t)
	h := httptest.NewServer(s.handler())
	defer h.Close()
	do := func(method, path, body string, hdr bool) (int, string) {
		req, _ := http.NewRequest(method, h.URL+path, strings.NewReader(body))
		if hdr {
			req.Header.Set("X-TinyVisuals", "1")
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		b, _ := io.ReadAll(resp.Body)
		return resp.StatusCode, string(b)
	}
	if code, body := do("GET", "/r", "", false); code != 200 || !strings.Contains(body, "TinyVisuals") {
		t.Errorf("the page: %d", code)
	}
	if code, _ := do("GET", "/remote", "", false); code != 200 {
		t.Errorf("/remote: %d", code)
	}
	// a page that isn't ours (no custom header) can't drive it
	if code, _ := do("POST", "/api/remote/cmd", `{"cmd":"launch 3"}`, false); code != 403 {
		t.Errorf("without the header: %d", code)
	}
	if code, _ := do("POST", "/api/remote/cmd", `{"cmd":"launch 3"}`, true); code != 200 {
		t.Errorf("launch: %d", code)
	}
	s.mu.Lock()
	launched := s.set.Look.A == 3 || s.set.Look.B == 3
	s.mu.Unlock()
	if !launched {
		t.Error("launch 3 did nothing")
	}
	if code, _ := do("POST", "/api/remote/cmd", `{"cmd":"set hue 40"}`, true); code != 200 || s.set.Look.Hue != 40 {
		t.Errorf("set hue: %d %d", code, s.set.Look.Hue)
	}
	if code, _ := do("POST", "/api/remote/cmd", `{"cmd":"fx black 1"}`, true); code != 200 || !s.fx.Black {
		t.Errorf("fx: %d", code)
	}
	for _, c := range []string{"burst 1 1 100", "move 4 1 1", "delay 500", "lead 900", "remote 0", "quant 4", "flash", "", "show", strings.Repeat("set hue 1 ", 20)} {
		code, _ := do("POST", "/api/remote/cmd", `{"cmd":"`+c+`"}`, true)
		if c == "show" {
			continue // "show" with no number is allowed (it is show 0)
		}
		if code != 400 {
			t.Errorf("%q: %d", c, code)
		}
	}
	if code, _ := do("POST", "/api/remote/cmd", `{"cmd":`, true); code != 400 {
		t.Errorf("bad json: %d", code)
	}

	// the Web Video list through the API: saved with a name, played; a bad link isn't
	if code, body := do("POST", "/api/remote/webs", `{"id":"vimeo:163535912","title":"  Night\tdrive  "}`, true); code != 200 {
		t.Fatalf("add: %d %s", code, body)
	}
	if code, _ := do("POST", "/api/remote/webs", `{"id":"http://x"}`, true); code != 400 {
		t.Errorf("bad id: %d", code)
	}
	if code, _ := do("POST", "/api/remote/webs", `{"id":"v:dQw4w9WgXcQ"}`, false); code != 403 {
		t.Errorf("add without the header: %d", code)
	}
	s.mu.Lock()
	if len(s.set.Webs) != 1 || s.set.Webs[0].Title != "Night drive" || s.set.YT != "vimeo:163535912" {
		t.Errorf("saved and playing: %+v %q", s.set.Webs, s.set.YT)
	}
	s.mu.Unlock()
	for _, c := range []string{"ytsel 0", "ytdel vimeo:163535912", "yt -"} {
		if code, _ := do("POST", "/api/remote/cmd", `{"cmd":"`+c+`"}`, true); code != 200 {
			t.Errorf("%s: %d", c, code)
		}
	}

	// the Move turns the phone page off, and on
	s.mu.Lock()
	s.control("remote 0", 1, 1)
	s.mu.Unlock()
	if code, body := do("GET", "/r", "", false); code != 403 || !strings.Contains(body, "off") {
		t.Errorf("off: %d", code)
	}
	if code, _ := do("POST", "/api/remote/cmd", `{"cmd":"cut"}`, true); code != 403 {
		t.Errorf("a command with it off: %d", code)
	}
	if code, _ := do("POST", "/api/remote/webs", `{"id":"v:dQw4w9WgXcQ"}`, true); code != 403 {
		t.Errorf("add with it off: %d", code)
	}
	s.mu.Lock()
	s.control("remote 1", 2, 2)
	s.mu.Unlock()
	if code, _ := do("GET", "/r", "", false); code != 200 {
		t.Errorf("on again: %d", code)
	}
}

func TestPublicIP(t *testing.T) {
	for ip, want := range map[string]bool{"8.8.8.8": true, "1.1.1.1": true, "127.0.0.1": false, "10.1.2.3": false, "192.168.1.169": false, "172.16.0.9": false,
		"169.254.1.1": false, "100.64.0.1": false, "0.0.0.0": false, "::1": false, "fe80::1": false, "fd00::1": false, "224.0.0.1": false} {
		if got := publicIP(net.ParseIP(ip)); got != want {
			t.Errorf("publicIP(%s) = %v", ip, got)
		}
	}
	// the title from a site on this network: refused (the Move asks only the internet)
	s := newServer(t.TempDir())
	src := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { io.WriteString(w, `{"title":"Local"}`) }))
	defer src.Close()
	s.titleURL = func(string) string { return src.URL }
	s.mu.Lock()
	s.set.Webs = []webLink{{ID: "v:dQw4w9WgXcQ"}}
	s.mu.Unlock()
	s.fetchTitle("v:dQw4w9WgXcQ")
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.set.Webs[0].Title != "" {
		t.Errorf("a title from this network: %q", s.set.Webs[0].Title)
	}
}

// The phone's touch pad: the finger goes to the TV pages as its own small event, not to the phone's light stream.
func TestTouchPad(t *testing.T) {
	s := padServer(t)
	h := httptest.NewServer(s.handler())
	defer h.Close()
	cmd := func(c string) int {
		req, _ := http.NewRequest("POST", h.URL+"/api/remote/cmd", strings.NewReader(`{"cmd":"`+c+`"}`))
		req.Header.Set("X-TinyVisuals", "1")
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		return resp.StatusCode
	}
	// a stream, its "t" events in order
	watch := func(query string) (chan touchState, func()) {
		ctx, stop := context.WithCancel(context.Background())
		req, _ := http.NewRequestWithContext(ctx, "GET", h.URL+"/api/events"+query, nil)
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		out := make(chan touchState, 16)
		go func() {
			defer resp.Body.Close()
			sc, kind := bufio.NewScanner(resp.Body), ""
			for sc.Scan() {
				l := sc.Text()
				if strings.HasPrefix(l, "event: ") {
					kind = l[7:]
				} else if strings.HasPrefix(l, "data: ") && kind == "t" {
					var f touchState
					json.Unmarshal([]byte(l[6:]), &f)
					out <- f
				}
			}
		}()
		return out, stop
	}
	next := func(ch chan touchState) (touchState, bool) {
		select {
		case f := <-ch:
			return f, true
		case <-time.After(400 * time.Millisecond):
			return touchState{}, false
		}
	}
	tv, stopTV := watch("")
	defer stopTV()
	phone, stopPhone := watch("?light=1")
	defer stopPhone()
	if f, ok := next(tv); !ok || f.X != 500 || f.Y != 500 || f.On {
		t.Errorf("a TV page that comes gets the finger at once, in the middle and up: %+v %v", f, ok)
	}
	if code := cmd("touch 120 900 1"); code != 200 {
		t.Fatalf("touch: %d", code)
	}
	if f, ok := next(tv); !ok || f.X != 120 || f.Y != 900 || !f.On || f.At <= 0 {
		t.Errorf("the finger down: %+v %v", f, ok)
	}
	cmd("touch 5000 -7 0")
	if f, ok := next(tv); !ok || f.X != 1000 || f.Y != 0 || f.On {
		t.Errorf("kept in range, and up: %+v %v", f, ok)
	}
	if f, ok := next(phone); ok {
		t.Errorf("the phone's own stream doesn't get it: %+v", f)
	}
	s.mu.Lock()
	rev := s.stateRev
	s.mu.Unlock()
	cmd("touch 300 300 1")
	s.mu.Lock()
	same := s.stateRev == rev
	s.mu.Unlock()
	next(tv)
	// the Move's pads go the same way: held, pressed harder, let go (and still told, so a quick tap is seen)
	for i, c := range []struct {
		cmd  string
		want [4]int
	}{{"burst 7 3 100 1", [4]int{31, 100, 1, 100}}, {"pad 31 120", [4]int{31, 120, 1, 100}}, {"pad 31 0", [4]int{31, 0, 1, 100}}, {"burst 7 3 50 1", [4]int{31, 50, 2, 50}}} {
		s.mu.Lock()
		s.control(c.cmd, s.now(), s.now())
		s.mu.Unlock()
		if f, ok := next(tv); !ok || len(f.Pads) != 1 || f.Pads[0] != c.want {
			t.Errorf("%d %s: %+v %v", i, c.cmd, f, ok)
		}
	}
	s.mu.Lock()
	rev = s.fingerRev
	s.control("burst 1 1 90", s.now(), s.now())
	s.control("pad 9 80", s.now(), s.now())
	s.control("pad 99 80", s.now(), s.now())
	if s.fingerRev != rev {
		t.Error("a hit from the phone isn't a held pad, and a pad that is up can't be pressed harder")
	}
	s.mu.Unlock()
	if !same {
		t.Error("a finger moving doesn't send the whole state again")
	}
}

// What the TV shows over the picture: stats, nothing or debug; saved, in the state, and told to the Move.
func TestScreenSetting(t *testing.T) {
	s := padServer(t)
	s.mu.Lock()
	defer s.mu.Unlock()
	if l := defaultSettings.Look; s.set.Screen != screenOff || l.visible() != milkScene || l.Show != 0 {
		t.Errorf("a new install starts on MilkDrop with nothing written over it: %d %+v", s.set.Screen, l)
	}
	for _, c := range []struct {
		cmd  string
		want int
	}{{"screen 1", screenOff}, {"screen 2", screenDebug}, {"screen 9", screenDebug}, {"screen -3", screenStats}} {
		s.control(c.cmd, s.now(), s.now())
		if s.set.Screen != c.want {
			t.Errorf("%s: %d, want %d", c.cmd, s.set.Screen, c.want)
		}
	}
	s.control("screen 1", s.now(), s.now())
	if v := string(s.viewState()); !strings.Contains(v, `"screen":1`) {
		t.Errorf("the pages get it: %s", v)
	}
	if !remoteCmds["screen"] {
		t.Error("the phone page may set it")
	}
}

// The YouTube scene's playlist: only a playlist id or "v:" and a video id; "-" clears it; saved and in the state.
func TestYouTubeSetting(t *testing.T) {
	s := padServer(t)
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, c := range []struct{ cmd, want string }{
		{"yt PLWCZsXXifZmYDqhIMionUg4MK-oUgShKK", "PLWCZsXXifZmYDqhIMionUg4MK-oUgShKK"},
		{"yt <script>", "PLWCZsXXifZmYDqhIMionUg4MK-oUgShKK"},
		{"yt short", "PLWCZsXXifZmYDqhIMionUg4MK-oUgShKK"},
		{"yt v:dQw4w9WgXcQ", "v:dQw4w9WgXcQ"},
		{"yt v:dQw4w9WgXcQx", "v:dQw4w9WgXcQ"},
		{"yt", "v:dQw4w9WgXcQ"},
		{"yt vimeo:163535912", "vimeo:163535912"},
		{"yt vimeo:163535912/0123abcdef", "vimeo:163535912/0123abcdef"},
		{"yt vimeo:abc", "vimeo:163535912/0123abcdef"},
		{"yt -", ""},
	} {
		s.control(c.cmd, s.now(), s.now())
		if s.set.YT != c.want {
			t.Errorf("%s: %q, want %q", c.cmd, s.set.YT, c.want)
		}
	}
	s.control("yt PLad8xkvWV1--dw7nEkQUpEoma9sap9UY9", s.now(), s.now())
	if v := string(s.viewState()); !strings.Contains(v, `"yt":"PLad8xkvWV1--dw7nEkQUpEoma9sap9UY9"`) {
		t.Errorf("the pages get it: %s", v)
	}
	if !remoteCmds["yt"] {
		t.Error("the phone page may set it")
	}
	c := settings{YT: "bad id!"}.clean()
	if c.YT != "" {
		t.Errorf("a bad saved id is dropped: %q", c.YT)
	}
}

// the shows bring in Web Video only when there are saved videos, and the next of them each time
func TestShowsAndYouTube(t *testing.T) {
	run := func(webs []webLink, held bool) (*showRun, map[int]bool) {
		r := newShowRun(t, 3, 150, true) // Rave, which has Web Video in its list
		r.s.set.Webs = webs
		if held {
			r.s.show.touched["yt"] = 1e12 // the player just picked one (for ever, here)
		}
		r.play(20 * 60 * 1000)
		used := map[int]bool{}
		for _, l := range r.looks {
			used[l.A], used[l.B] = true, true
		}
		return r, used
	}
	if _, used := run(nil, false); used[ytScene] {
		t.Error("a show chose Web Video with nothing saved")
	}
	three := []webLink{{ID: "PLWCZsXXifZmYDqhIMionUg4MK-oUgShKK"}, {ID: "vimeo:163535912"}, {ID: "v:dQw4w9WgXcQ"}}
	r, used := run(three, false)
	if !used[ytScene] {
		t.Fatal("a show never chose Web Video in 20 minutes, with videos saved")
	}
	seen := map[string]bool{}
	for _, y := range r.yts {
		seen[y] = true
	}
	if !seen["PLWCZsXXifZmYDqhIMionUg4MK-oUgShKK"] || !seen["vimeo:163535912"] {
		t.Errorf("each time it comes in, the next video: %v", seen)
	}
	r, _ = run(three, true)
	for _, y := range r.yts {
		if y != "" {
			t.Fatalf("the player's pick stays theirs: %q", y)
		}
	}
}

// The Web Video list: saved links with names, one playing; the Move picks by place, the pages and the Move get it.
func TestWebList(t *testing.T) {
	src := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.Contains(r.URL.Path, "bad") {
			http.NotFound(w, r)
			return
		}
		io.WriteString(w, `{"title":"Setting Sun (free VJ loop)\n","author_name":"beeple"}`)
	}))
	defer src.Close()
	s := padServer(t)
	s.allowPrivate = true
	s.titleURL = func(id string) string {
		if strings.HasPrefix(id, "vimeo:") {
			return src.URL + "/bad"
		}
		return src.URL + "/ok"
	}
	s.mu.Lock()
	if err := s.addWeb("PLWCZsXXifZmYDqhIMionUg4MK-oUgShKK", ""); err != nil {
		t.Fatal(err)
	}
	s.addWeb("vimeo:163535912", "")
	s.addWeb("v:dQw4w9WgXcQ", "My | video; one")
	if err := s.addWeb("nope!", ""); err == nil {
		t.Error("a bad id is refused")
	}
	if s.set.YT != "v:dQw4w9WgXcQ" || len(s.set.Webs) != 3 {
		t.Errorf("each added plays: %q %d", s.set.YT, len(s.set.Webs))
	}
	s.mu.Unlock()
	deadline := time.Now().Add(3 * time.Second)
	for {
		s.mu.Lock()
		title := s.set.Webs[0].Title
		s.mu.Unlock()
		if title != "" || time.Now().After(deadline) {
			if title != "Setting Sun (free VJ loop)" {
				t.Errorf("the site's title, on one line: %q", title)
			}
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if w := s.websView(); w[1].Title != "Vimeo 163535912" || w[2].Title != "My | video; one" {
		t.Errorf("no title from the site: a name from the id; a name given stays: %+v", w)
	}
	info := s.infoBody()
	if !strings.HasSuffix(info, "|2||Setting Sun (free VJ;Vimeo 163535912;My / video/ one|") {
		t.Errorf("the Move: the one playing, and the names (no | or ;): %s", info)
	}
	s.control("ytsel 1", s.now(), s.now())
	if s.set.YT != "vimeo:163535912" {
		t.Errorf("ytsel 1: %q", s.set.YT)
	}
	s.control("ytsel 9", s.now(), s.now())
	if s.set.YT != "vimeo:163535912" {
		t.Errorf("ytsel past the end: %q", s.set.YT)
	}
	s.control("ytsel -1", s.now(), s.now())
	if s.set.YT != "" || !strings.Contains(s.infoBody(), "|-1|") {
		t.Errorf("ytsel -1: none: %q", s.set.YT)
	}
	s.addWeb("vimeo:163535912", "Night drive") // again, with a name: renamed, not twice
	if len(s.set.Webs) != 3 || s.set.Webs[1].Title != "Night drive" || s.set.YT != "vimeo:163535912" {
		t.Errorf("renamed: %+v", s.set.Webs)
	}
	s.control("ytdel vimeo:163535912", s.now(), s.now())
	if len(s.set.Webs) != 2 || s.set.YT != "" {
		t.Errorf("the one playing removed: off the TV too: %+v %q", s.set.Webs, s.set.YT)
	}
	if v := string(s.viewState()); !strings.Contains(v, `"webs":[{"id":"PLWCZsXXifZmYDqhIMionUg4MK-oUgShKK","title":"Setting Sun (free VJ loop)"}`) {
		t.Errorf("the pages get the list: %s", v)
	}
	for i := len(s.set.Webs); i < maxWebs; i++ {
		if err := s.addWeb("PL"+strings.Repeat("x", 10)+string(rune('a'+i)), "n"); err != nil {
			t.Fatal(err)
		}
	}
	if err := s.addWeb("v:aaaaaaaaaaa", ""); err == nil || !strings.Contains(err.Error(), "full") {
		t.Errorf("a full list: %v", err)
	}
	if len(s.infoBody()) > infoMax {
		t.Errorf("the info fits the module's: %d", len(s.infoBody()))
	}
	for _, c := range []string{"ytsel", "ytdel"} {
		if !remoteCmds[c] {
			t.Errorf("the phone page may send %s", c)
		}
	}

	// a saved file: bad and twice-saved ones dropped; the one playing from before the list is put on it
	c := settings{YT: "v:dQw4w9WgXcQ", Webs: []webLink{{ID: "bad id"}, {ID: "vimeo:1234567", Title: "a\nb"}, {ID: "vimeo:1234567"}}}.clean()
	if len(c.Webs) != 2 || c.Webs[0].Title != "a b" || c.Webs[1].ID != "v:dQw4w9WgXcQ" {
		t.Errorf("cleaned: %+v", c.Webs)
	}
}

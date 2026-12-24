// Copyright (c) 2026 Mathew Taylor — Licensed under GPL-3.0-only

package main

// The phone page's API (web/remote.html), and the Web Video scene's list: the YouTube and Vimeo links a player
// saved, each with a name, one of them playing (settings.YT). The TV page plays it in the site's own embedded
// player (web/viz.js); nothing here plays video. The phone page adds, picks and removes them; the Move picks one
// (Menu, then Menu again: the list), by its place in the list.
//
// A link with no name gets the site's own title (oEmbed), fetched from here: only from YouTube's or Vimeo's
// address, and only from public addresses (checked at every connection).

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net"
	"net/http"
	"net/url"
	"strings"
	"syscall"
	"time"
)

const (
	ytScene   = 21 // the Web Video scene's number (web/scenes.js order)
	milkScene = 22 // the MilkDrop scene's: it draws the sound itself (dsp.go askWave)
	maxWebs   = 24 // links in the list
)

// webLink is a saved video: its id (server.go ytID) and its name ("": none yet, webTitle gives one)
type webLink struct {
	ID    string `json:"id"`
	Title string `json:"title"`
}

// webTitle is the name to show: the saved one, or what the id is
func webTitle(w webLink) string {
	if w.Title != "" {
		return w.Title
	}
	switch {
	case strings.HasPrefix(w.ID, "vimeo:"):
		return "Vimeo " + strings.SplitN(w.ID[6:], "/", 2)[0]
	case strings.HasPrefix(w.ID, "v:"):
		return "YouTube video"
	}
	return "YouTube playlist"
}

// webPage is the link a person would open for id
func webPage(id string) string {
	switch {
	case strings.HasPrefix(id, "vimeo:"):
		return "https://vimeo.com/" + id[6:]
	case strings.HasPrefix(id, "v:"):
		return "https://www.youtube.com/watch?v=" + id[2:]
	}
	return "https://www.youtube.com/playlist?list=" + id
}

// oembedURL is where the site says a video's title
func oembedURL(id string) string {
	if strings.HasPrefix(id, "vimeo:") {
		return "https://vimeo.com/api/oembed.json?url=" + url.QueryEscape(webPage(id))
	}
	return "https://www.youtube.com/oembed?format=json&url=" + url.QueryEscape(webPage(id))
}

// cleanTitle keeps a name to one line of 60 characters
func cleanTitle(t string) string {
	t = strings.Join(strings.Fields(strings.Map(func(r rune) rune {
		if r < 0x20 || r == 0x7F {
			return ' '
		}
		return r
	}, t)), " ")
	r := []rune(t)
	if len(r) > 60 {
		r = r[:60]
	}
	return string(r)
}

func (s *server) webIndex(id string) int {
	for i, w := range s.set.Webs {
		if w.ID == id {
			return i
		}
	}
	return -1
}

// addWeb saves a link, or renames one already saved, and plays it; with no name it asks the site for its title.
// s.mu is held.
func (s *server) addWeb(id, title string) error {
	if !ytID.MatchString(id) {
		return errors.New("that isn't a YouTube or Vimeo link")
	}
	title = cleanTitle(title)
	if i := s.webIndex(id); i >= 0 {
		if title != "" {
			s.set.Webs[i].Title = title
		}
	} else {
		if len(s.set.Webs) >= maxWebs {
			return fmt.Errorf("the list is full (%d): remove one first", maxWebs)
		}
		s.set.Webs = append(s.set.Webs, webLink{ID: id, Title: title})
		if title == "" {
			go s.fetchTitle(id)
		}
	}
	s.set.YT = id
	s.touch("yt", s.now()) // the player's pick: a show leaves it a while
	s.settingsChanged()
	return nil
}

// removeWeb takes a link off the list (and off the TV, if it is playing). s.mu is held.
func (s *server) removeWeb(id string) bool {
	i := s.webIndex(id)
	if i < 0 {
		return false
	}
	s.set.Webs = append(s.set.Webs[:i], s.set.Webs[i+1:]...)
	if s.set.YT == id {
		s.set.YT = ""
	}
	s.settingsChanged()
	return true
}

// websView is the list for the pages, each with its name
func (s *server) websView() []webLink {
	out := make([]webLink, len(s.set.Webs))
	for i, w := range s.set.Webs {
		out[i] = webLink{ID: w.ID, Title: webTitle(w)}
	}
	return out
}

// fetchTitle asks the site for a saved link's title, and names it if it has no name yet
func (s *server) fetchTitle(id string) {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	s.mu.Lock()
	u := s.titleURL(id)
	s.mu.Unlock()
	req, err := http.NewRequestWithContext(ctx, "GET", u, nil)
	if err != nil {
		return
	}
	req.Header.Set("User-Agent", "TinyVisuals")
	resp, err := s.webClient().Do(req)
	if err != nil {
		log.Printf("web video title: %v", err)
		return
	}
	defer resp.Body.Close()
	var b struct {
		Title string `json:"title"`
	}
	if resp.StatusCode != 200 || json.NewDecoder(io.LimitReader(resp.Body, 64<<10)).Decode(&b) != nil || cleanTitle(b.Title) == "" {
		log.Printf("web video title: %s: %d", id, resp.StatusCode)
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if i := s.webIndex(id); i >= 0 && s.set.Webs[i].Title == "" {
		s.set.Webs[i].Title = cleanTitle(b.Title)
		s.settingsChanged()
	}
}

// missingTitles names the saved links that have no name yet (saved with no internet), at the start
func (s *server) missingTitles() {
	s.mu.Lock()
	var ids []string
	for _, w := range s.set.Webs {
		if w.Title == "" {
			ids = append(ids, w.ID)
		}
	}
	s.mu.Unlock()
	for _, id := range ids {
		s.fetchTitle(id)
	}
}

// publicIP: an address on the internet, not one of this network's.
func publicIP(ip net.IP) bool {
	if ip.IsLoopback() || ip.IsPrivate() || ip.IsUnspecified() || ip.IsMulticast() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() {
		return false
	}
	if v4 := ip.To4(); v4 != nil && v4[0] == 100 && v4[1]&0xC0 == 64 { // 100.64.0.0/10, carrier-grade NAT
		return false
	}
	return true
}

// webClient reaches only the internet, not this network (allowPrivate: the tests' own server)
func (s *server) webClient() *http.Client {
	d := &net.Dialer{Timeout: 10 * time.Second, Control: func(network, address string, _ syscall.RawConn) error {
		if s.allowPrivate {
			return nil
		}
		host, _, err := net.SplitHostPort(address)
		if ip := net.ParseIP(host); err != nil || ip == nil || !publicIP(ip) {
			return errors.New("that address is on your own network, not on the internet")
		}
		return nil
	}}
	return &http.Client{Timeout: 15 * time.Second, Transport: &http.Transport{DialContext: d.DialContext, TLSHandshakeTimeout: 10 * time.Second}}
}

// ---------------------------------------------------------------- the phone page's API

// remoteCmds are what the phone may send the service, in ui.js's own words (dsp.go control).
var remoteCmds = map[string]bool{"set": true, "launch": true, "cut": true, "auto": true, "show": true, "fx": true, "snap": true, "vhits": true,
	"touch": true, "screen": true, "yt": true, "ytsel": true, "ytdel": true, "milk": true, "milkmark": true, "milkfrom": true, "noflash": true, "listen": true, "follow": true,
	"trans": true, "strobe": true, "pfx": true, "cue": true}

// remoteOK lets a request through when the phone page is on and the request is one a page of ours made: a custom
// header, which another site's page can't send to us without our say-so (no CORS), so a stranger's web page can't
// drive the visuals from a visitor's phone.
func (s *server) remoteOK(w http.ResponseWriter, r *http.Request) bool {
	s.mu.Lock()
	off := s.set.RemoteOff
	s.mu.Unlock()
	if off {
		fail(w, http.StatusForbidden, "The phone page is off. On the Move: Shift + jog click.")
		return false
	}
	if r.Header.Get("X-TinyVisuals") != "1" {
		fail(w, http.StatusForbidden, "Not from the phone page")
		return false
	}
	return true
}

func (s *server) remoteRoutes(m *http.ServeMux, web fs.FS) {
	page := func(w http.ResponseWriter, r *http.Request) {
		s.mu.Lock()
		off := s.set.RemoteOff
		s.mu.Unlock()
		w.Header().Set("Cache-Control", "no-cache")
		if off {
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			w.WriteHeader(http.StatusForbidden)
			io.WriteString(w, `<!doctype html><meta name=viewport content="width=device-width"><body style="font:18px system-ui;background:#111;color:#eee;padding:2em"><h2>The phone page is off</h2><p>On the Move, hold Shift and click the jog wheel to turn it on, then reload.`)
			return
		}
		http.ServeFileFS(w, r, web, "remote.html")
	}
	m.HandleFunc("GET /r", page)
	m.HandleFunc("GET /remote", page)
	m.HandleFunc("POST /api/remote/cmd", func(w http.ResponseWriter, r *http.Request) {
		if !s.remoteOK(w, r) {
			return
		}
		var b struct {
			Cmd string `json:"cmd"`
		}
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, 512)).Decode(&b) != nil {
			fail(w, http.StatusBadRequest, "can't read that")
			return
		}
		f := strings.Fields(b.Cmd)
		if len(f) == 0 || len(b.Cmd) > 80 || !remoteCmds[f[0]] {
			fail(w, http.StatusBadRequest, "not a command")
			return
		}
		s.mu.Lock()
		now := s.now()
		s.control(strings.Join(f, " "), now, now)
		s.mu.Unlock()
		reply(w, msg{"ok": true})
	})
	// a link to save (and play), with its name if the player gave one
	m.HandleFunc("POST /api/remote/webs", func(w http.ResponseWriter, r *http.Request) {
		if !s.remoteOK(w, r) {
			return
		}
		var b struct {
			ID    string `json:"id"`
			Title string `json:"title"`
		}
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, 2048)).Decode(&b) != nil {
			fail(w, http.StatusBadRequest, "can't read that")
			return
		}
		s.mu.Lock()
		err := s.addWeb(b.ID, b.Title)
		s.mu.Unlock()
		if err != nil {
			fail(w, http.StatusBadRequest, err.Error())
			return
		}
		reply(w, msg{"ok": true})
	})
}

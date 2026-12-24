// Copyright (c) 2026 Mathew Taylor — Licensed under GPL-3.0-only
package main

import (
	"bytes"
	"context"
	"embed"
	"encoding/json"
	"fmt"
	"io/fs"
	"log"
	"math"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"
)

//go:embed web
var webFiles embed.FS

const (
	frameRing  = 256 // ~2.5 s of frames at 100 a second
	eventRing  = 64
	maxStreams = 16
	sendGap    = 20 * time.Millisecond // between two sends to one page: frames go in batches
	heartbeat  = 15 * time.Second
	probeGone  = 17000. // ms with no report from the page
	infoMax    = 700    // bytes: the module keeps LK_INFO (768)
)

// settings are kept in visuals.json in the module's folder, a moment after they change, so the look the
// Move left is the one the next start comes back to.
type settings struct {
	Ver     int         `json:"ver"`   // of the file: 2 after Minimal '12 was taken out (the scenes above it moved down one)
	DelayMs int         `json:"delay"` // the TV's own delay: the page draws this much early
	LeadMs  int         `json:"lead"`  // a hit lands at least this long after the press
	Quant   float64     `json:"quant"` // beats a hit is put on: 0.25 a 16th, 0.5 an 8th, 1 a beat
	Look    look        `json:"look"`
	Snaps   [snaps]snap `json:"snaps"` // saved looks (pads, scene mode)
	// the phone page (web/remote.html) is off when this is set; the Move turns it off and on (Shift + jog click)
	RemoteOff bool `json:"remote_off"`
	// what the TV shows over the picture: screenStats (the VJ at work, and warnings), screenOff (nothing: for a
	// show), screenDebug (the device's numbers). The phone page and the Move (Shift + Menu) change it.
	Screen int `json:"screen"`
	// the Web Video scene's video, one of Webs: a YouTube playlist's id, "v:" and a YouTube video's id, or "vimeo:"
	// and a Vimeo video's number (and "/" its private hash, for an unlisted one); "" none. The TV page plays it in
	// the site's own embedded player, under the picture (web/viz.js); the phone page and the Move pick it.
	YT string `json:"yt"`
	// the saved links, with their names (remote.go)
	Webs []webLink `json:"webs"`
	// the MilkDrop scene's presets (milk.go), by their ids in web/milk.js: the one picked ("": in turn), and the ones
	// the player kept, on the phone page or a pad
	Milk     string   `json:"milk"`
	MilkKeep []string `json:"milk_keep"`
	MilkPads []string `json:"milk_pads"` // the player's own, on the Move's pads (milk.go); "" an empty one
	MilkFrom string   `json:"milk_from"` // what plays when none is picked: "" any, "keep" the kept ones, or a kind (milk.go)
	// no flashing: no strobes (the pad too), white flashes or deck flicks, and sudden changes of light softened (viz.js)
	NoFlash bool      `json:"no_flash"`
	Strobe  strobeSet `json:"strobe_set"` // the held strobe (strobe.go)
	// the picture follows Move's tracks (tracks.go): followOff, followTracks, followKey
	Follow int `json:"follow"`
	// how scenes change (trans.go): 0 to suit the music, 1 the merge knob's way, 2.. always one of the changes
	Trans int `json:"trans"`
	// what it all moves to: 0 the Move's mix, 1 what comes into its line input (or its microphone, with nothing
	// plugged in), heard only and not played (dsp.go askListen; src/dsp/plugin.c)
	Listen int `json:"listen"`
}

// ytID is what the Web Video scene's id may be: a YouTube playlist (PL..., OL..., RD..., 12-64 characters), "v:"
// and a YouTube video's 11, or "vimeo:" and a Vimeo video's number, with its hash if it is unlisted
var ytID = regexp.MustCompile(`^(v:[A-Za-z0-9_-]{11}|[A-Za-z0-9_-]{12,64}|vimeo:[0-9]{3,12}(/[0-9a-f]{6,24})?)$`)

const (
	screenStats = iota
	screenOff
	screenDebug
)

// snap is a saved look: the scene on show and the rest of the mixer. Which scene comes in is a launch.
type snap struct {
	Set    bool   `json:"set"`
	Scene  int    `json:"scene"`
	Mode   int    `json:"mode"`
	Hue    int    `json:"hue"`
	Energy int    `json:"energy"`
	Trails int    `json:"trails"`
	Kal    int    `json:"kal"`
	Param  int    `json:"param"`
	Milk   string `json:"milk,omitempty"` // the MilkDrop preset picked, if that is the scene
}

// touchState is the phone page's touch pad: where the finger is or was last (0-1000 across and down, 500 the
// middle), and whether it is down. The phone says it again every second while it is held, so a page that has
// heard nothing for a while (`at`, the service's time) takes the finger as lifted.
type touchState struct {
	X  int     `json:"x"`
	Y  int     `json:"y"`
	On bool    `json:"on"`
	At float64 `json:"at"`
	// The Move's hit pads held, or let go a moment ago, as fingers too: which (0-31 from bottom left), how hard now
	// (0 let go), how many times it has been hit (so a page sees a tap it slept through), how hard it was hit.
	Pads [][4]int `json:"p,omitempty"`
}

// heldPad is one of the Move's hit pads: how hard it is pressed (0 not), was hit, how often, and when that changed.
type heldPad struct {
	V, Hit, N int
	At        float64
}

// touchView is what the TV pages get: the phone's finger and the pads. s.mu is held.
func (s *server) touchView() touchState {
	t, now := s.finger, s.now()
	for i, p := range s.pads {
		if p.V > 0 || (p.N > 0 && now-p.At < 2000) {
			t.Pads = append(t.Pads, [4]int{i, p.V, p.N, p.Hit})
		}
	}
	return t
}

// fx are the performance holds (pads, scene mode): the page blacks out, strobes or freezes while they are on. The
// Move sends the release, but a lost one must not leave the TV black: they end by themselves after fxMax.
type fxState struct {
	Black  bool         `json:"black"`
	Strobe bool         `json:"strobe"`
	Freeze bool         `json:"freeze"`
	Only   bool         `json:"only"` // the strobe alone, black in between: no visuals (only with the fast one unlocked: strobe.go)
	Until  float64      `json:"-"`
	Held   [effects]int `json:"held"` // the effect pads (web/fx.js, ui.js EFFECTS): the row held, 1 light .. 3 full, or 0

	since [3 + effects]float64 // when each hold went on (black, strobe, freeze, the effects)
	offAt [3 + effects]float64 // when a hold let go too soon is to end (0: none)
}

// look is what the pages draw (web/viz.js): two scenes and how they are mixed, as the Move's knobs set it.
// Percentages are 0-100.
type look struct {
	A      int       `json:"a"`      // deck A's scene (web/scenes.js order)
	B      int       `json:"b"`      // deck B's
	XF     int       `json:"xf"`     // the crossfade: 0 all A, 100 all B
	Mode   int       `json:"mode"`   // how they merge: fade, add, screen, multiply, difference, lighten, wipe, split
	Hue    int       `json:"hue"`    // colour turn
	Energy int       `json:"energy"` // how hard it moves with the music
	Trails int       `json:"trails"` // video feedback
	Kal    int       `json:"kal"`    // mirror: off, 2, 4, 6, 8 way; 5-8 the same, spliced
	Param  int       `json:"param"`  // the scene's own knob (Shift + energy): 0 is the scene's choice, 1-100 is yours
	VHits  int       `json:"vhits"`  // how much a show plays the pads itself: 0 not at all .. 3 a lot
	Show   int       `json:"show"`   // 0 the player mixes; 1.. a show (show.go) does, until a knob is touched
	Auto   *autoFade `json:"auto,omitempty"`
}

// autoFade is a crossfade put on a bar: from and to are 0..1, start and len ms on our clock.
type autoFade struct {
	From  float64 `json:"from"`
	To    float64 `json:"to"`
	Start float64 `json:"start"`
	Len   float64 `json:"len"`
	How   int     `json:"how"`           // how it is drawn (trans.go)
	Rev   bool    `json:"rev,omitempty"` // turned back part way: it is drawn as the fade it was, going back
}

const (
	maxScenes  = 32
	effects    = 8 // the effect pads
	mergeModes = 8
	mirrors    = 9 // off, 2, 4, 6, 8 way, then the same spliced (every other segment the other deck)
	snaps      = 8
	fxMax      = 15000.0 // ms
	fxMin      = 400.0   // ms a hold shows at least: a tap on the pad must be seen
)

var defaultLook = look{A: milkScene, B: 0, Energy: 60, Trails: 30, VHits: 0}

const settingsVer = 5

var defaultSettings = settings{Ver: settingsVer, DelayMs: 0, LeadMs: 200, Quant: 0.5, Look: defaultLook, Screen: screenOff, Strobe: defaultStrobe} // a new install: MilkDrop, and nothing written over it

// a frame as the pages get it: [t, bass, middle, top, kicks, onset, hits]
type frame [7]float64

type visEvent struct {
	ID   uint64  `json:"id"`
	Kind string  `json:"kind"`
	X    float64 `json:"x"` // 0 left .. 1 right
	Y    float64 `json:"y"` // 0 top .. 1 bottom
	Vel  int     `json:"vel"`
	At   float64 `json:"at"`   // when it should be seen, on our clock
	Beat float64 `json:"beat"` // the beat it is on, -1 none
	// a finger's stroke instead of a tap: where it goes, evenly over Len ms (strokes.go)
	Path [][2]float64 `json:"path,omitempty"`
	Len  float64      `json:"len,omitempty"`
	Tap  bool         `json:"tap,omitempty"` // the show's own tap (taps.go), a fingertip as a player's pad is
}

type server struct {
	dir     string
	port    int
	started time.Time
	cast    *caster

	mu         sync.Mutex
	conn       net.Conn
	session    string
	ip         string
	moveTVs    []tv
	castState  int
	castText   string
	clock      dspClock
	grid       beatGrid
	heard      heardGrid // the beat in the music, from the module's tempo tracker: for while grid is stopped
	bar        int       // beats in a bar (Move's time signature), from ui.js
	playing    bool
	set        settings
	saveTimer  *time.Timer
	flash      bool
	frames     [frameRing]frame
	fseq       uint64 // frames ever
	wave       wave   // the sound itself, while the MilkDrop scene is on a deck
	waveRev    uint64
	waveOn     bool // the module was asked for it
	listenOn   int  // what the module was told to listen to (dsp.go askListen); -1 not yet
	events     [eventRing]visEvent
	eseq       uint64
	ctlSeen    uint64 // the last control id done (dsp.go controls)
	show       showState
	fx         fxState
	lastChange int     // how the last fade was drawn (trans.go)
	vjLast     int     // the show that ran last, for the button that stops it to bring back (the Move's Loop, the phone page); 0 none (not saved)
	nextFade   int     // a change picked while a fade was under way: the next fade's (pads.go), 0 none
	milkSkip   int     // counts the player's asking for another preset, and a drop's (milk.go)
	milkHow    int     // how the picked preset comes in: -1 a cut, 1.. that change (as trans numbers them), 0 the page picks
	milkGL     bool    // the page showing can draw MilkDrop
	milkLow    int     // slow probes in a row while it did
	milkOffTo  float64 // too slow: the shows leave it out until then
	padAuto    bool    // the Move's pads are in Play or Virtual VJ mode: only then does a show play them (not saved)
	play       string  // the show's pads for the coming bar, for the Move's lights (strokes.go playPlan)
	stateRev   uint64
	finger     touchState // a finger on the phone page's touch pad: where it is (not saved)
	fingerRev  uint64
	pads       [32]heldPad
	moment     momentTracker // where the music is (moment.go): sent to the TV pages as "m" (not saved)
	momentRev  uint64
	tracks     *trackView // Move's tracks (tracks.go); nil: not told yet
	milkNow    string     // the MilkDrop preset the TV says it shows (milk.go)
	milkWas    []string   // the ones that played, the last at the end
	milkAt     int        // where Back and Next are in them
	cue        *cueState  // what is lined up, for the phone's preview (cue.go); nil nothing
	cued       []string   // the presets that were lined up lately
	cuePages   int        // pages showing it
	paramAuto  bool       // a show runs and the scene knob wasn't turned lately: the pages draw the scenes' own (show.go)
	qrWant     int        // the QR code the Move shows (qr.go): 0 none, 1 the phone page, 2 the picture; not saved
	probe      string     // the last report of the page on the TV, "" once there is none (pageGone)
	probeAt    float64
	dspUs      int
	infoSent   string
	streams    map[chan struct{}]bool

	allowPrivate bool                // tests: a title may come from this machine
	titleURL     func(string) string // where a saved link's title comes from (remote.go oembedURL; tests: their own)
}

func newServer(dir string) *server {
	s := &server{dir: dir, started: time.Now(), bar: 4, set: defaultSettings, streams: map[chan struct{}]bool{}, show: newShowState(), finger: touchState{X: 500, Y: 500}, moment: newMomentTracker(),
		titleURL: oembedURL}
	s.cast = &caster{changed: func() {
		st, name := s.cast.state()
		s.mu.Lock()
		if st != castOff || s.castState == castStarting || s.castState == castOn {
			s.castState, s.castText = st, name
		}
		s.sendInfo()
		s.mu.Unlock()
	}}
	if b, err := os.ReadFile(s.settingsPath()); err == nil {
		s.set.Ver = 0 // a file without a version is the first
		if err := json.Unmarshal(b, &s.set); err != nil {
			log.Printf("visuals.json: %v", err)
			s.set = defaultSettings
		}
		s.set = s.set.migrate()
	}
	s.set = s.set.clean()
	s.set.Look.Auto = nil // a fade from before is long over
	return s
}

func (c settings) clean() settings {
	c.DelayMs = max(0, min(c.DelayMs, 1000))
	c.LeadMs = max(0, min(c.LeadMs, 1000))
	if c.Quant != 0.25 && c.Quant != 0.5 && c.Quant != 1 {
		c.Quant = defaultSettings.Quant
	}
	c.Screen = max(screenStats, min(c.Screen, screenDebug))
	c.Follow = max(followOff, min(c.Follow, followKey))
	c.Trans = max(0, min(c.Trans, changeKinds))
	c.Listen = max(0, min(c.Listen, 1))
	if c.NoFlash {
		c.Strobe.Fast = false
	}
	c.Strobe = c.Strobe.clean()
	webs, seen := []webLink{}, map[string]bool{}
	for _, w := range c.Webs {
		if ytID.MatchString(w.ID) && !seen[w.ID] && len(webs) < maxWebs {
			seen[w.ID] = true
			webs = append(webs, webLink{ID: w.ID, Title: cleanTitle(w.Title)})
		}
	}
	if !ytID.MatchString(c.YT) {
		c.YT = ""
	} else if !seen[c.YT] { // the one playing is on the list (a file from before the list, too)
		if len(webs) >= maxWebs {
			webs = webs[1:]
		}
		webs = append(webs, webLink{ID: c.YT})
	}
	c.Webs = webs
	c.cleanMilk()
	l := &c.Look
	l.A, l.B = max(0, min(l.A, maxScenes-1)), max(0, min(l.B, maxScenes-1))
	l.XF, l.Hue = max(0, min(l.XF, 100)), max(0, min(l.Hue, 100))
	l.Energy, l.Trails = max(0, min(l.Energy, 100)), max(0, min(l.Trails, 100))
	l.Mode, l.Kal = max(0, min(l.Mode, mergeModes-1)), max(0, min(l.Kal, mirrors-1))
	l.Show, l.Param, l.VHits = max(0, min(l.Show, len(shows))), max(0, min(l.Param, 100)), max(0, min(l.VHits, 3))
	for i := range c.Snaps {
		n := &c.Snaps[i]
		n.Scene, n.Mode, n.Kal = max(0, min(n.Scene, maxScenes-1)), max(0, min(n.Mode, mergeModes-1)), max(0, min(n.Kal, mirrors-1))
		n.Hue, n.Energy, n.Trails, n.Param = max(0, min(n.Hue, 100)), max(0, min(n.Energy, 100)), max(0, min(n.Trails, 100)), max(0, min(n.Param, 100))
	}
	return c
}

// now is our clock: ms since this process started (monotonic).
func (s *server) now() float64 { return float64(time.Since(s.started).Microseconds()) / 1000.0 }

func (s *server) settingsPath() string { return filepath.Join(s.dir, "visuals.json") }

// saveSoon writes the settings a moment after the last change: a knob turned writes once. s.mu is held.
func (s *server) saveSoon() {
	if s.saveTimer != nil {
		s.saveTimer.Stop()
	}
	s.saveTimer = time.AfterFunc(2*time.Second, func() {
		s.mu.Lock()
		b, _ := json.Marshal(s.set)
		s.mu.Unlock()
		tmp := s.settingsPath() + ".part"
		if err := os.WriteFile(tmp, b, 0o644); err == nil {
			err = os.Rename(tmp, s.settingsPath())
			if err != nil {
				log.Printf("visuals.json: %v", err)
			}
		}
	})
}

func (s *server) wake() {
	for ch := range s.streams {
		select {
		case ch <- struct{}{}:
		default: // it has a wake-up waiting already
		}
	}
}

func (s *server) changed() {
	s.stateRev++
	s.wake()
}

// ---------------------------------------------------------------- what the pages get

func (s *server) viewState() []byte {
	b, _ := json.Marshal(msg{"now": s.now(), "grid": s.grid, "heard": s.heard.beatGrid, "bar": s.bar, "flash": s.flash,
		"delay": s.set.DelayMs, "lead": s.set.LeadMs, "quant": s.set.Quant, "look": s.set.Look, "fx": s.fx, "open": s.conn != nil,
		"webs": s.websView(), "remote": !s.set.RemoteOff, "saved": s.savedMask(),
		"padAuto": s.padAuto, "screen": s.set.Screen, "yt": s.set.YT, "paramAuto": s.paramAuto,
		"milk": s.set.Milk, "milkNow": s.milkNow, "milkSkip": s.milkSkip, "milkHow": s.milkHow, "milkKeep": s.set.MilkKeep, "milkFrom": s.set.MilkFrom,
		"cue": s.cue, "noflash": s.set.NoFlash, "strobe": s.set.Strobe, "follow": s.set.Follow, "tracks": s.tracks, "trans": s.set.Trans, "listen": s.set.Listen, "vjLast": s.vjLast})
	return b
}

func (s *server) stream(w http.ResponseWriter, r *http.Request) {
	ch := make(chan struct{}, 1)
	s.mu.Lock()
	if len(s.streams) >= maxStreams {
		s.mu.Unlock()
		fail(w, http.StatusServiceUnavailable, "too many pages")
		return
	}
	s.streams[ch] = true
	cue := r.URL.Query().Get("cue") == "1" // the phone's preview (cue.go)
	if cue {
		s.cuePages++
	}
	// a page that comes (back) gets the state, and only hits still to come: one that missed a hit shows none
	state, fseq, eseq, first, touch, mom, wav := s.stateRev, s.fseq, s.eseq, true, s.fingerRev, s.momentRev, s.waveRev
	for eseq > 0 && s.eseq-eseq < eventRing && s.events[(eseq-1)%eventRing].At > s.now() {
		eseq--
	}
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		delete(s.streams, ch)
		if cue {
			s.cuePages--
		}
		s.mu.Unlock()
	}()
	h := w.Header()
	h.Set("Content-Type", "text/event-stream")
	h.Set("Cache-Control", "no-store")
	h.Set("X-Accel-Buffering", "no")
	rc := http.NewResponseController(w)
	rc.SetReadDeadline(time.Time{})

	light := r.URL.Query().Get("light") == "1" // the phone page: the state only, not the levels and hits
	beat := time.NewTicker(heartbeat)
	defer beat.Stop()
	ping := false
	for {
		var out bytes.Buffer
		s.mu.Lock()
		if first || s.stateRev != state {
			fmt.Fprintf(&out, "event: state\ndata: %s\n\n", s.viewState())
		}
		if (first || s.fingerRev != touch) && !light {
			b, _ := json.Marshal(s.touchView())
			fmt.Fprintf(&out, "event: t\ndata: %s\n\n", b)
		}
		if (first || s.momentRev != mom) && !light {
			b, _ := json.Marshal(s.moment.view())
			fmt.Fprintf(&out, "event: m\ndata: %s\n\n", b)
		}
		if s.fseq-fseq > frameRing {
			fseq = s.fseq - frameRing
		}
		if s.fseq > fseq && !light {
			list := make([]frame, 0, s.fseq-fseq)
			for i := fseq; i < s.fseq; i++ {
				list = append(list, s.frames[i%frameRing])
			}
			b, _ := json.Marshal(list)
			fmt.Fprintf(&out, "event: f\ndata: %s\n\n", b)
		}
		if s.waveRev != wav && !light {
			b, _ := json.Marshal(s.wave)
			fmt.Fprintf(&out, "event: w\ndata: %s\n\n", b)
		}
		if s.eseq-eseq > eventRing {
			eseq = s.eseq - eventRing
		}
		for ; eseq < s.eseq; eseq++ {
			if light {
				continue
			}
			b, _ := json.Marshal(s.events[eseq%eventRing])
			fmt.Fprintf(&out, "event: ev\ndata: %s\n\n", b)
		}
		state, fseq, first, touch, mom, wav = s.stateRev, s.fseq, false, s.fingerRev, s.momentRev, s.waveRev
		s.mu.Unlock()
		if ping && out.Len() == 0 {
			out.WriteString(": still here\n\n")
		}
		ping = false
		if out.Len() > 0 {
			rc.SetWriteDeadline(time.Now().Add(10 * time.Second))
			if _, err := w.Write(out.Bytes()); err != nil || rc.Flush() != nil {
				return
			}
		}
		select {
		case <-r.Context().Done():
			return
		case <-time.After(sendGap):
		}
		select {
		case <-r.Context().Done():
			return
		case <-ch:
		case <-beat.C:
			ping = true
		}
	}
}

// probeReport is what a page says about itself every few seconds (telemetry only: it changes nothing).
type probeReport struct {
	FPS      float64 `json:"fps"`
	DrawMs   float64 `json:"draw"`
	GL       bool    `json:"gl"`
	GL2      bool    `json:"gl2"`
	Renderer string  `json:"renderer"`
	W        int     `json:"w"`
	H        int     `json:"h"`
	Tier     int     `json:"tier"`
	RttMs    float64 `json:"rtt"`
	LateMs   float64 `json:"late"` // the latest a hit arrived, past when it should have been seen (+ = too late)
	BufMs    float64 `json:"buf"`  // how far behind the sound's levels play (viz.js needBuf)
	TV       bool    `json:"tv"`
	UA       string  `json:"ua"`
	// the screen as the page sees it: CSS pixels and how many device pixels each is (a Chromecast: 1280 x 720 at
	// 1, its 720p graphics plane), and what draws the GPU scenes (scenes.js: WebGL2, or JS)
	ScreenW int     `json:"sw"`
	ScreenH int     `json:"sh"`
	DPR     float64 `json:"dpr"`
	GPU     string  `json:"gpu"`
	On      string  `json:"on"`   // the decks' scenes and what each costs, the crossfade, the colour knob, the mirror
	Milk    string  `json:"milk"` // the MilkDrop preset on show (its id), "" none
}

func (s *server) takeProbe(p probeReport) {
	gl := "no GL"
	if p.GL2 {
		gl = "GL2"
	} else if p.GL {
		gl = "GL1"
	}
	text := fmt.Sprintf("%s %.0ffps %.0fms t%d rtt%.0f", gl, p.FPS, p.DrawMs, p.Tier, p.RttMs)
	log.Printf("page probe (tv=%v): %s %dx%d late %.0f ms, sound %.0f ms behind, renderer %q, screen %dx%d @%.2f, scenes %q, on %q, %s", p.TV, text, p.W, p.H, p.LateMs, p.BufMs,
		p.Renderer, p.ScreenW, p.ScreenH, p.DPR, p.GPU, p.On, p.UA)
	s.mu.Lock()
	if p.TV || s.castState != castOn { // the TV's word counts over a PC's while it is cast to
		s.probe, s.probeAt = text, s.now()
		s.milkShown(p.Milk)
		s.milkProbe(p, s.now())
		s.sendInfo()
	}
	s.mu.Unlock()
}

// pageGone: the page says how it does every 5 s, so after a few missed ones there is no picture any more: the Move's
// TV lamp goes out. s.mu is held.
func (s *server) pageGone(now float64) {
	if s.probe != "" && now-s.probeAt > probeGone {
		s.probe = ""
		s.sendInfo()
	}
}

// ---------------------------------------------------------------- the Move's screen

func clean(t string, n int) string {
	b := make([]byte, 0, len(t))
	for _, c := range []byte(t) {
		switch {
		case c == '|' || c == ';':
			c = '/'
		case c < 0x20 || c >= 0x7F:
			c = '?'
		}
		b = append(b, c)
	}
	if len(b) > n {
		b = b[:n]
	}
	return string(b)
}

// sendInfo tells the module what its screen shows, when that changed. s.mu is held.
//
// cast state|cast text|page address|probe|lead ms|delay ms|flash|quant|TV;TV;...|a,b,xf,mode,hue,energy,trails,kal,show,param,vhits,saved|phone page on
func (s *server) sendInfo() {
	body := s.infoBody()
	if body == s.infoSent || s.conn == nil {
		return
	}
	s.infoSent = body
	s.tell(msg{"cmd": "info", "val": body})
}

// heardBPM is the tempo heard in the music while Move's transport is stopped; 0 while it runs, or with none heard. s.mu is held.
func (s *server) heardBPM() float64 {
	if s.grid.Run || !s.heard.Run {
		return 0
	}
	return s.heard.BPM
}

// infoBody is what the Move is told (ui.js pollInfo reads it): cast|text|address|probe|lead|delay|flash|quant|
// TVs|look|remote|screen|web video playing|QR code|web video names|the show's pads
func (s *server) infoBody() string {
	names := make([]string, len(s.moveTVs))
	for i, t := range s.moveTVs {
		names[i] = clean(t.Name, 22)
	}
	flash := 0
	if s.flash {
		flash = 1
	}
	l := s.set.Look
	remote := 1
	if s.set.RemoteOff {
		remote = 0
	}
	noflash := 0
	if s.set.NoFlash {
		noflash = 1
	}
	body := fmt.Sprintf("%d|%s|%s|%s|%d|%d|%d|%g|%s|%d,%d,%d,%d,%d,%d,%d,%d,%d,%d,%d,%d,%d,%d,%d,%d,%d%s|%d|%d", s.castState, clean(s.castText, 40), clean(s.baseURL(), 40),
		clean(s.probe, 40), s.set.LeadMs, s.set.DelayMs, flash, s.set.Quant, strings.Join(names, ";"),
		l.A, l.B, l.XF, l.Mode, l.Hue, l.Energy, l.Trails, l.Kal, l.Show, l.Param, l.VHits, s.savedMask(), noflash, s.set.Follow, s.set.Trans, milkNumber(s.set.Milk), milkNumber(s.milkNow), s.milkPadNumbers()+s.cueNumbers()+fmt.Sprintf(",%d", s.fxMask())+s.strobeNumbers()+fmt.Sprintf(",%d,%.0f,%d", s.vjLast, s.heardBPM(), s.set.Listen), remote, s.set.Screen)
	// then the Web Video list for the Move's menu: the one playing (-1 none), and as many names as fit
	sel := s.webIndex(s.set.YT)
	if s.set.YT == "" {
		sel = -1
	}
	body += fmt.Sprintf("|%d|%s|", sel, s.qrField())
	for i, w := range s.set.Webs {
		n := clean(webTitle(w), 20)
		if len(body)+len(n)+2+len(s.play) > infoMax {
			break
		}
		if i > 0 {
			body += ";"
		}
		body += n
	}
	body += "|" + s.play
	if len(body) > infoMax {
		body = body[:infoMax]
	}
	return body
}

// qrField is the QR code the Move asked for, as qrHex makes it: only on the Move's own screen,
// never on the TV page, which anyone in the room can see.
func (s *server) qrField() string {
	u := s.baseURL()
	if u == "" {
		return ""
	}
	switch s.qrWant {
	case 1:
		if s.set.RemoteOff {
			return ""
		}
		return qrHex(u + "/r")
	case 2:
		return qrHex(u + "/")
	}
	return ""
}

// ---------------------------------------------------------------- the address

// lanIP picks the address to show: Wi-Fi first, then any other private one (TinyKaraoke's).
func lanIP() string {
	ifs, err := net.Interfaces()
	if err != nil {
		return ""
	}
	best, bestScore := "", -1
	for _, i := range ifs {
		if i.Flags&net.FlagUp == 0 || i.Flags&net.FlagLoopback != 0 {
			continue
		}
		addrs, _ := i.Addrs()
		for _, a := range addrs {
			n, ok := a.(*net.IPNet)
			if !ok || n.IP.To4() == nil || n.IP.IsLinkLocalUnicast() {
				continue
			}
			name, sc := strings.ToLower(i.Name), 1
			if n.IP.IsPrivate() {
				sc += 4
			}
			if strings.HasPrefix(name, "wl") || strings.Contains(name, "wi-fi") {
				sc += 8
			}
			if strings.HasPrefix(name, "usb") || strings.HasPrefix(name, "docker") || strings.HasPrefix(name, "veth") || strings.Contains(name, "wsl") {
				sc = 0
			}
			if sc > bestScore {
				best, bestScore = n.IP.String(), sc
			}
		}
	}
	return best
}

func (s *server) baseURL() string {
	if s.ip == "" {
		return ""
	}
	return fmt.Sprintf("http://%s:%d", s.ip, s.port)
}

func (s *server) watchAddress(ctx context.Context) {
	t := time.NewTicker(5 * time.Second)
	defer t.Stop()
	for {
		ip := lanIP()
		s.mu.Lock()
		if ip != s.ip {
			s.ip = ip
			log.Printf("address: %s", s.baseURL())
			s.sendInfo()
		}
		s.mu.Unlock()
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

// ---------------------------------------------------------------- HTTP

type msg map[string]any

func reply(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	json.NewEncoder(w).Encode(v)
}

func fail(w http.ResponseWriter, code int, why string) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(code)
	json.NewEncoder(w).Encode(msg{"error": why})
}

func (s *server) handler() http.Handler {
	web, _ := fs.Sub(webFiles, "web")
	m := http.NewServeMux()
	m.HandleFunc("GET /{$}", func(w http.ResponseWriter, r *http.Request) {
		s.cast.pageOpened(r.URL.Query().Get("tv"))
		w.Header().Set("Cache-Control", "no-cache")
		http.ServeFileFS(w, r, web, "index.html")
	})
	m.HandleFunc("GET /static/{file}", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-cache")
		http.ServeFileFS(w, r, web, r.PathValue("file"))
	})
	m.HandleFunc("GET /static/milk/{file}", func(w http.ResponseWriter, r *http.Request) { // a preset (milk.go)
		w.Header().Set("Cache-Control", "no-cache")
		http.ServeFileFS(w, r, web, "milk/"+r.PathValue("file"))
	})
	s.remoteRoutes(m, web)
	m.HandleFunc("GET /api/events", s.stream)
	m.HandleFunc("GET /api/clock", func(w http.ResponseWriter, r *http.Request) {
		reply(w, msg{"t": s.now()})
	})
	m.HandleFunc("POST /api/probe", func(w http.ResponseWriter, r *http.Request) {
		var p probeReport
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&p); err != nil {
			fail(w, http.StatusBadRequest, "can't read that")
			return
		}
		if math.IsNaN(p.FPS) || math.IsNaN(p.DrawMs) {
			fail(w, http.StatusBadRequest, "can't read that")
			return
		}
		p.Renderer, p.UA, p.GPU = clean(p.Renderer, 80), clean(p.UA, 160), clean(p.GPU, 80)
		if math.IsNaN(p.DPR) || math.IsInf(p.DPR, 0) {
			p.DPR = 0
		}
		s.takeProbe(p)
		reply(w, msg{"ok": true})
	})
	return m
}

// migrate brings a settings file from an older version up to date.
func (c settings) migrate() settings {
	if c.Ver < 2 {
		// Minimal '12 (scene 7) was taken out: the ones above it are one lower, and what was Minimal is now what
		// followed it (Laser)
		down := func(n int) int {
			if n > 7 {
				return n - 1
			}
			return n
		}
		c.Look.A, c.Look.B = down(c.Look.A), down(c.Look.B)
		for i := range c.Snaps {
			c.Snaps[i].Scene = down(c.Snaps[i].Scene)
		}
		c.Ver = 2
	}
	if c.Ver < 3 {
		c.Look.VHits = 0 // a show played the pads by itself and it was too busy: now it is the player's choice (Virtual VJ pads)
		c.Ver = 3
	}
	if c.Ver < 4 {
		// Subwoofer (21) was taken out and Loops (11) went to the end: 12-20 are one lower, Nostalgia 20, Loops 21,
		// and what was Subwoofer is Nostalgia (the one after it)
		move := func(n int) int {
			switch {
			case n == 11:
				return 21
			case n > 11 && n <= 21:
				return n - 1
			case n == 22:
				return 20
			}
			return n
		}
		c.Look.A, c.Look.B = move(c.Look.A), move(c.Look.B)
		for i := range c.Snaps {
			c.Snaps[i].Scene = move(c.Snaps[i].Scene)
		}
		c.Ver = 4
	}
	if c.Ver < 5 {
		// Loops (21) was taken out: Web Video (22) is 21, and what was Loops is Web Video
		for _, n := range append([]*int{&c.Look.A, &c.Look.B}, func() (p []*int) {
			for i := range c.Snaps {
				p = append(p, &c.Snaps[i].Scene)
			}
			return
		}()...) {
			*n = min(*n, 21)
		}
		c.Ver = 5
	}
	return c
}

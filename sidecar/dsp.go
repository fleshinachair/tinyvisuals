// Copyright (c) 2026 Mathew Taylor — Licensed under GPL-3.0-only
package main

// The module's end of the link (src/dsp/link.h says what goes over it): it connects to us while TinyVisuals
// is loaded on the Move, also while it is suspended (Back) and the Move is played as usual.

import (
	"bufio"
	"encoding/json"
	"errors"
	"log"
	"math"
	"net"
	"os"
	"strconv"
	"strings"
	"time"
)

type dspLine struct {
	Ev      string  `json:"ev"`
	Session string  `json:"session"`
	N       uint64  `json:"n"`
	B       int     `json:"b"`
	M       int     `json:"m"`
	H       int     `json:"h"`
	K       uint32  `json:"k"`
	O       int     `json:"o"`
	S       uint32  `json:"s"`  // hits of the middle band so far (a snare roll: hits closer together)
	LB      int     `json:"lb"` // each band's dB as it is (not against its reference): where the music is
	LM      int     `json:"lm"`
	LH      int     `json:"lh"`
	BP      float64 `json:"bp"`
	BPM     float64 `json:"bpm"`
	TN      uint64  `json:"tn"` // the beat the module's tempo tracker heard last (its frame; 0 none yet)
	TB      float64 `json:"tb"` // the tempo through its last beats (0: not steady)
	TC      float64 `json:"tc"` // aubio's confidence
	Us      int     `json:"us"`
	V       string  `json:"v"`
}

// listenSocket takes the socket's path, clearing away one left by a crash but not one in use.
func listenSocket(path string) (net.Listener, error) {
	if c, err := net.DialTimeout("unix", path, time.Second); err == nil {
		c.Close()
		return nil, errors.New("another TinyVisuals service is already running")
	}
	os.Remove(path)
	l, err := net.Listen("unix", path)
	if err == nil {
		os.Chmod(path, 0o600)
	}
	return l, err
}

func (s *server) serveDSP(l net.Listener) {
	for {
		c, err := l.Accept()
		if errors.Is(err, net.ErrClosed) {
			return
		}
		if err != nil {
			time.Sleep(200 * time.Millisecond)
			continue
		}
		go s.serveConn(c)
	}
}

func (s *server) serveConn(c net.Conn) {
	s.mu.Lock()
	if s.conn != nil {
		s.conn.Close() // the module was opened again before we noticed it had gone
	}
	s.conn = c
	s.infoSent = ""
	s.waveOn = false
	s.listenOn = -1 // not told yet
	s.padAuto = false // the module says so again (move) if it is in Virtual VJ mode
	s.mu.Unlock()
	log.Print("TinyVisuals connected")

	r := bufio.NewScanner(c)
	r.Buffer(make([]byte, 4096), 64<<10)
	for r.Scan() {
		if b := r.Bytes(); len(b) > 0 && b[0] == '{' {
			s.onLine(c, b, s.now())
		}
	}
	c.Close()
	s.mu.Lock()
	if s.conn == c {
		s.conn = nil
		s.padAuto = false
		s.grid.Run = false
		s.heard.Run = false
		s.changed()
	}
	s.mu.Unlock()
	log.Print("TinyVisuals closed")
}

func (s *server) hangUp() {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.conn != nil {
		s.conn.Close()
	}
}

// tell sends the module a line. s.mu is held.
func (s *server) tell(m msg) {
	if s.conn == nil {
		return
	}
	b, err := json.Marshal(m)
	if err != nil {
		return
	}
	s.conn.SetWriteDeadline(time.Now().Add(2 * time.Second))
	if _, err := s.conn.Write(append(b, '\n')); err != nil {
		s.conn.Close()
	}
}

// onLine takes one line from the module, which arrived at now.
func (s *server) onLine(c net.Conn, line []byte, now float64) {
	var e dspLine
	if err := json.Unmarshal(line, &e); err != nil {
		log.Printf("bad line from the module: %v", err)
		return
	}
	if e.Ev == "cast" {
		go s.moveCast(e.V)
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.conn != c {
		return
	}
	switch e.Ev {
	case "hello":
		if e.Session != s.session {
			s.clock.reset() // a module opened again counts its frames from 0, and its controls from 1
			s.heard = heardGrid{}
			s.ctlSeen = 0
			s.qrWant = 0
			s.moment = newMomentTracker() // and its kicks and hits
			s.momentRev++
		}
		s.session = e.Session
		s.sendInfo()
		s.changed()
	case "f":
		s.clock.add(e.N, now)
		t := s.clock.at(e.N, now)
		s.frames[s.fseq%frameRing] = frame{t, float64(e.B), float64(e.M), float64(e.H), float64(e.K), float64(e.O), float64(e.S)}
		s.fseq++
		s.dspUs = e.Us
		if s.grid.update(e.BP, e.BPM, t) {
			s.stateRev++
		}
		tn := 0.0
		if e.TN != 0 {
			tn = s.clock.at(e.TN, now)
		}
		heard := math.Round(s.heardBPM())
		if s.heard.update(e.TN, e.TB, tn, s.grid.BPM, t) {
			s.stateRev++
		}
		if math.Round(s.heardBPM()) != heard {
			s.sendInfo() // (the Move's screen flashes with the strobe)
		}
		g := s.beats()
		bp := g.beatAt(t) // -1 with no beat
		if s.moment.feed(t, bp, float64(e.LB), float64(e.LM), float64(e.LH), e.K, e.S) {
			s.momentRev++
		}
		s.askWave()
		s.askListen()
		s.wake()
	case "w":
		if len(e.V) == waveLen { // the last of the sound itself, for the MilkDrop scene: as it is, to the pages
			s.wave = wave{At: s.clock.at(e.N, now), V: e.V}
			s.waveRev++
			s.wake()
		}
	case "ctl":
		s.controls(e.V, s.clock.at(e.N, now), now)
	}
}

// wave is the last 1024 samples heard, up to At on our clock: bytes round 128, base64 (tempo.c tp_wave).
type wave struct {
	At float64 `json:"at"`
	V  string  `json:"v"`
}

const waveLen = (1024 + 2) / 3 * 4

// askWave has the module send the sound itself while a deck has the MilkDrop scene, or the phone previews a preset, and only then. s.mu is held.
func (s *server) askWave() {
	on := s.set.Look.A == milkScene || s.set.Look.B == milkScene || s.cuePages > 0 && s.cue != nil && s.cue.Milk != ""
	if on == s.waveOn {
		return
	}
	s.waveOn = on
	val := "0"
	if on {
		val = "1"
	}
	s.tell(msg{"cmd": "wave", "val": val})
}

// askListen tells the module what to listen to, when that changed and when it has just come. Another sound is another
// song: the moment tracker learns its groove afresh, and the beat heard in the last one is over. s.mu is held.
func (s *server) askListen() {
	if s.listenOn == s.set.Listen {
		return
	}
	if s.listenOn >= 0 || s.set.Listen > 0 {
		s.heard = heardGrid{n: s.heard.n} // (its last beat isn't one of the new sound's)
		s.moment = newMomentTracker()
		s.momentRev++
	}
	s.listenOn = s.set.Listen
	s.tell(msg{"cmd": "listen", "val": strconv.Itoa(s.set.Listen)})
}

// controls takes a control line from ui.js: "id:command;id:command;...", ids rising. It sends again every
// command it hasn't seen acknowledged (overtake set_param can lose a write), so ids already done are skipped.
// A much smaller id is a ui.js started again. s.mu is held.
func (s *server) controls(v string, t, now float64) {
	for _, c := range strings.Split(v, ";") {
		head, cmd, ok := strings.Cut(c, ":")
		id, err := strconv.ParseUint(strings.TrimSpace(head), 10, 32)
		if !ok || err != nil || id == 0 {
			continue
		}
		if id <= s.ctlSeen && s.ctlSeen-id < 1000 {
			continue
		}
		s.ctlSeen = id
		s.control(cmd, t, now)
	}
}

// control does what ui.js asked for at time t (when the module had it). s.mu is held.
func (s *server) control(v string, t, now float64) {
	f := strings.Fields(v)
	if len(f) == 0 {
		return
	}
	arg := func(i int) int {
		if i >= len(f) {
			return 0
		}
		n, _ := strconv.Atoi(f[i])
		return n
	}
	if !s.clock.ok || t > now || now-t > 500 {
		t = now // no clock yet, or a stale one: the press is now
	}
	switch f[0] {
	case "burst": // col 0-7 (left to right), row 0-3 (bottom to top), velocity [1: a pad on the Move, held until "pad"]
		col, row, vel := max(0, min(arg(1), 7)), max(0, min(arg(2), 3)), max(1, min(arg(3), 127))
		g := s.beats()
		at, beat := g.target(t, float64(s.set.LeadMs), s.set.Quant)
		s.events[s.eseq%eventRing] = visEvent{ID: s.eseq + 1, Kind: "burst", X: (float64(col) + 0.5) / 8, Y: 1 - (float64(row)+0.5)/4, Vel: vel, At: at, Beat: beat}
		s.eseq++
		if arg(4) == 1 {
			s.pads[row*8+col] = heldPad{V: vel, Hit: vel, N: s.pads[row*8+col].N + 1, At: now}
			s.fingerRev++
		}
		s.wake()
	case "pad": // pad <0-31 from bottom left> <1-127 how hard it is pressed now | 0 let go>
		if i, v := arg(1), max(0, min(arg(2), 127)); len(f) >= 3 && i >= 0 && i < len(s.pads) && s.pads[i].V != v && s.pads[i].V > 0 {
			s.pads[i].V, s.pads[i].At = v, now
			s.fingerRev++
			s.wake()
		}
	case "delay":
		s.set.DelayMs += arg(1)
		s.settingsChanged()
	case "lead":
		s.set.LeadMs += arg(1)
		s.settingsChanged()
	case "quant":
		switch f[len(f)-1] {
		case "16":
			s.set.Quant = 0.25
		case "8":
			s.set.Quant = 0.5
		case "4":
			s.set.Quant = 1
		}
		s.settingsChanged()
	case "flash":
		s.flash = !s.flash
		s.sendInfo()
		s.changed()
	case "set": // a knob: set <a|b|xf|mode|hue|energy|trails|kal|param> <value>
		l := &s.set.Look
		s.touch(f[min(1, len(f)-1)], now) // the show leaves a knob alone for a while after it was turned
		switch f[min(1, len(f)-1)] {
		case "a":
			l.A = arg(2)
		case "b":
			l.B = arg(2)
		case "xf":
			l.XF, l.Auto = arg(2), nil // the T-bar takes over from an auto fade
		case "mode":
			l.Mode = arg(2)
		case "hue":
			l.Hue = arg(2)
		case "energy":
			l.Energy = arg(2)
		case "trails":
			l.Trails = arg(2)
		case "kal":
			l.Kal = arg(2)
		case "param":
			l.Param = arg(2)
			s.set.Milk = "" // the knob picks the preset now
		default:
			return
		}
		s.settingsChanged()
	case "launch": // launch <scene>: it comes in on the next bar
		if l := &s.set.Look; arg(1) == milkScene && l.visible() == milkScene && (l.Auto == nil || now >= l.Auto.Start+l.Auto.Len) {
			s.nextMilk(t, now) // MilkDrop's pad while it is on: another preset
			return
		}
		s.launch(arg(1), t, now)
		s.settingsChanged()
	case "cut": // to the other deck, or to what is lined up (cue.go), at once
		if !s.cuePlay(true, 0, t, now) {
			s.cut(now)
		}
		s.settingsChanged()
	case "fx": // fx <black|strobe|freeze> <1 on | 0 off>; fx strobe 2: the strobe alone, no visuals
		if len(f) >= 3 {
			s.setFX(f[1], arg(2) >= 1, now)
			if f[1] == "strobe" && arg(2) >= 1 {
				s.fx.Only = arg(2) == 2 && s.fx.Strobe && s.set.Strobe.Fast
			}
		}
	case "snap": // snap <save|load> <0-7>
		if len(f) >= 3 && f[1] == "save" {
			s.saveSnap(arg(2), now)
		} else if len(f) >= 3 && f[1] == "load" {
			s.loadSnap(arg(2), t, now)
		}
		s.settingsChanged()
	case "vhits": // vhits <0-3>: how much a show plays the pads
		s.set.Look.VHits = arg(1)
		s.settingsChanged()
	case "show": // show <0 off | 1.. a show>
		s.startShow(arg(1), now)
		s.settingsChanged()
	case "auto": // auto [<n>]: crossfade to the other side over a bar, from the next bar; drawn as n says (as trans numbers them), or as change() picks
		s.touch("xf", now)
		if !s.cuePlay(false, arg(1), t, now) {
			s.fadeAs(arg(1), t, now)
		}
		s.settingsChanged()
	case "cue": // cue <scene n | milk id | kind (milkgo's) | off>: lines one up for the phone's preview; auto or cut plays it
		switch {
		case len(f) >= 3 && f[1] == "scene":
			s.cueUp(arg(2), "", now)
		case len(f) >= 3 && f[1] == "milk":
			s.cueUp(milkScene, f[2], now)
		case len(f) >= 3 && f[1] == "kind":
			s.cueKind(f[2], now)
		case len(f) == 2 && f[1] == "off":
			s.cueOff()
		}
	case "touch": // touch <x 0-1000> <y 0-1000, 0 the top> <1 finger down | 0 up>: the phone page's touch pad
		s.finger = touchState{X: max(0, min(arg(1), 1000)), Y: max(0, min(arg(2), 1000)), On: arg(3) == 1, At: now}
		s.fingerRev++
		s.wake()
	case "yt": // yt <a playlist id | v:<a video id> | vimeo:<number>[/<hash>] | - none>: the Web Video scene's video (saved in the list)
		if len(f) >= 2 && f[1] == "-" {
			s.touch("yt", now)
			s.set.YT = ""
			s.settingsChanged()
		} else if len(f) >= 2 {
			s.addWeb(f[1], "")
		}
	case "ytsel": // ytsel <n, in the list | -1 none>: the Move picks the Web Video scene's video (remote.go)
		s.touch("yt", now)
		if n := arg(1); n >= 0 && n < len(s.set.Webs) {
			s.set.YT = s.set.Webs[n].ID
			s.settingsChanged()
		} else if n < 0 {
			s.set.YT = ""
			s.settingsChanged()
		}
	case "ytdel": // ytdel <id>: off the list
		if len(f) >= 2 {
			s.removeWeb(f[1])
		}
	case "milk": // milk <a preset's id | - any>: the MilkDrop scene's preset; it comes in if it isn't on
		if len(f) >= 2 {
			s.pickMilk(f[1], t, now)
		}
	case "milkgo": // milkgo <back | next | any | a kind, in small letters>: another preset, from the Move's pads
		if len(f) >= 2 {
			s.goMilk(f[1], t, now)
		}
	case "milkpad": // milkpad <save | play> <0-7>: the player's own presets on the pads
		if len(f) >= 3 {
			s.milkPad(arg(2), f[1] == "save", t, now)
		}
	case "milkmark": // milkmark <id> <1 keep | 0 not>
		if len(f) >= 3 {
			s.markMilk(f[1], arg(2) > 0)
		}
	case "milkfrom": // milkfrom <all | keep | a kind>: which presets play when none is picked
		if len(f) >= 2 {
			s.milkFrom(f[1])
		}
	case "noflash": // noflash <0 | 1>
		s.set.NoFlash = arg(1) == 1
		if s.set.NoFlash {
			s.setFX("strobe", false, now)
			s.fx.Strobe, s.fx.Only = false, false
			s.setStrobe("fast", 0) // it has to be asked for again
		}
		s.settingsChanged()
	case "strobe": // strobe <rate | hz | colour | shape | pattern | length | level | fast> <n>: how the held one flashes (strobe.go)
		if len(f) >= 3 {
			s.setStrobe(f[1], arg(2))
		}
	case "follow": // follow <0 off | 1 the tracks' colours | 2 the key's>
		s.set.Follow = arg(1)
		s.settingsChanged()
	case "listen": // listen <0 the Move's mix | 1 its line input>
		s.set.Listen = arg(1)
		s.settingsChanged()
		s.askListen()
	case "trans": // trans <0 to suit the music | 1 the merge knob's way | 2.. a change>: how scenes change (trans.go)
		s.set.Trans = arg(1)
		s.settingsChanged()
	case "pfx": // pfx <0-7> <1-3 | 0 off>: an effect pad, and how strong
		if len(f) >= 3 {
			s.setEffect(arg(1), arg(2), now)
		}
	case "tracks": // tracks <level> <colour> x4 <selected> <root>: Move's tracks, when they change (tracks.go)
		s.takeTracks(f[1:])
	case "screen": // screen <0 the VJ's stats | 1 nothing | 2 debug>: what the TV shows over the picture
		s.set.Screen = arg(1)
		s.settingsChanged()
	case "qr": // qr <0 none | 1 the phone page | 2 the picture>: a QR code for the Move's screen, in the info
		if q := arg(1); q >= 0 && q <= 2 && q != s.qrWant {
			s.qrWant = q
			s.sendInfo()
		}
	case "remote": // remote <0 off | 1 on>: the phone page
		s.set.RemoteOff = arg(1) == 0
		s.settingsChanged()
	case "move": // move <beats in a bar> <playing> <pads in Virtual VJ mode>; ui.js sends it every few seconds
		if b := arg(1); b > 0 && b <= 16 && b != s.bar {
			s.bar = b
			s.changed()
		}
		s.playing = arg(2) == 1
		if auto := arg(3) == 1; auto != s.padAuto {
			s.padAuto = auto
			s.changed() // the TV page says which mode the pads are in
		}
	}
}

// beats is the grid the beat comes from: Move's transport, or with it stopped the beat heard in the music, or
// neither (Run false, BPM Move's last tempo). s.mu is held.
func (s *server) beats() beatGrid {
	if !s.grid.Run && s.heard.Run {
		return s.heard.beatGrid
	}
	return s.grid
}

// settingsChanged: s.mu is held.
func (s *server) settingsChanged() {
	s.set = s.set.clean()
	s.saveSoon()
	s.sendInfo()
	s.changed()
}

// autoFade puts a crossfade to the other side on the next bar line, a bar long (two seconds with Move stopped),
// as a video mixer's beat-synced auto transition. s.mu is held.
func (s *server) autoFade(t, now float64, pick int) {
	l := &s.set.Look
	from, to := float64(l.XF)/100, 1.0
	if from >= 0.5 {
		to = 0
	}
	how, rev := chMerge, false
	if l.XF == 0 || l.XF == 100 { // (a T-bar part way: only the merge can go on from there)
		if how = pick - 1; pick < 1 {
			how = s.change()
		}
		s.lastChange = how
	}
	if u := l.Auto; u != nil && now < u.Start+u.Len { // one under way: back the other way, from where it is
		x := max(0, min((now-u.Start)/u.Len, 1))
		from, to = u.From+(u.To-u.From)*x*x*(3-2*x), 1-u.To
		how, rev = u.How, !u.Rev
	}
	g := s.beats()
	start, _ := g.target(t, float64(s.set.LeadMs), float64(max(1, s.bar)))
	length := 2000.0
	if g.Run && g.BPM > 0 {
		length = float64(max(1, s.bar)) * 60000 / g.BPM
	}
	l.Auto = &autoFade{From: from, To: to, Start: start, Len: length, How: how, Rev: rev}
	l.XF = int(to * 100)
}

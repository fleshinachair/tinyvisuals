// Copyright (c) 2026 Mathew Taylor — Licensed under GPL-3.0-only
package main

import (
	"context"
	"crypto/tls"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Casting the visuals page to a TV (copied from TinyKaraoke's sidecar/cast.go, AirPlay left out). A Chromecast only opens pages it knows as "receivers", from HTTPS; DashCast is a
// public one that opens any address it is given. It has to open ours in its own place ("force"): inside its
// HTTPS page a plain HTTP one would be blocked. From then on the page talks to us like any other, and the
// control connection stays open to see when the TV moves on to something else, and to stop.
//
// The protocol (Cast V2): TLS on port 8009, each message a length and a small protobuf with JSON in it.

const (
	dashCast     = "84912283"
	nsConnection = "urn:x-cast:com.google.cast.tp.connection"
	nsHeartbeat  = "urn:x-cast:com.google.cast.tp.heartbeat"
	nsReceiver   = "urn:x-cast:com.google.cast.receiver"
	nsDashCast   = "urn:x-cast:com.madmod.dashcast"
	castSender   = "sender-tinyvisuals"
	castReceiver = "receiver-0"
	castMaxFrame = 256 << 10
)

// how long each step may take; the tests shorten them
var (
	castDial   = 4 * time.Second
	castLaunch = 25 * time.Second // DashCast comes from the internet, and some TVs ask first
	castOpen   = 15 * time.Second
	castPing   = 5 * time.Second
	castSilent = 20 * time.Second
	castRetry  = 5 * time.Second
	castTries  = 12
)

// ---------------------------------------------------------------- messages

type castMsg struct{ from, ns, text string }

func castField(b []byte, n int, s string) []byte {
	b = binary.AppendUvarint(b, uint64(n<<3|2))
	b = binary.AppendUvarint(b, uint64(len(s)))
	return append(b, s...)
}

func castEncode(from, to, ns, text string) []byte {
	b := []byte{0, 0, 0, 0, 1 << 3, 0} // room for the length; version 0
	b = castField(b, 2, from)
	b = castField(b, 3, to)
	b = castField(b, 4, ns)
	b = append(b, 5<<3, 0) // the payload is text
	b = castField(b, 6, text)
	binary.BigEndian.PutUint32(b, uint32(len(b)-4))
	return b
}

func castDecode(b []byte) (m castMsg, err error) {
	bad := errors.New("bad cast message")
	for len(b) > 0 {
		tag, n := binary.Uvarint(b)
		if n <= 0 {
			return m, bad
		}
		b = b[n:]
		v, n := binary.Uvarint(b)
		if n <= 0 {
			return m, bad
		}
		b = b[n:]
		switch tag & 7 {
		case 0:
		case 2:
			if v > uint64(len(b)) {
				return m, bad
			}
			s := string(b[:v])
			b = b[v:]
			switch tag >> 3 {
			case 2:
				m.from = s
			case 4:
				m.ns = s
			case 6:
				m.text = s
			}
		default:
			return m, bad
		}
	}
	return m, nil
}

func castRead(r io.Reader) (castMsg, error) {
	var h [4]byte
	if _, err := io.ReadFull(r, h[:]); err != nil {
		return castMsg{}, err
	}
	n := binary.BigEndian.Uint32(h[:])
	if n > castMaxFrame {
		return castMsg{}, errors.New("cast message too long")
	}
	b := make([]byte, n)
	if _, err := io.ReadFull(r, b); err != nil {
		return castMsg{}, err
	}
	return castDecode(b)
}

type castApp struct {
	AppID       string
	SessionID   string
	TransportID string
	Namespaces  []struct{ Name string }
}

// castStatus is what a TV says about itself: RECEIVER_STATUS, or LAUNCH_ERROR with a reason.
type castStatus struct {
	Type, Reason string
	Status       struct{ Applications []castApp }
}

func (s castStatus) app(match func(castApp) bool) *castApp {
	if i := slices.IndexFunc(s.Status.Applications, match); i >= 0 {
		return &s.Status.Applications[i]
	}
	return nil
}

// ---------------------------------------------------------------- one connection to a TV

// castErr is a failure in words: for the host's page, and shorter for the Move's screen (47 letters fit).
type castErr struct{ long, short string }

func (e castErr) Error() string { return e.long }

var errLost = castErr{"lost the TV", "Lost the TV"}

type castConn struct {
	c    net.Conn
	mu   sync.Mutex // writes: ours, and the reader's answers to PING
	req  int
	in   chan castStatus
	quit chan struct{}
}

func dialTV(ctx context.Context, t tv) (*castConn, error) {
	ctx, cancel := context.WithTimeout(ctx, castDial)
	defer cancel()
	// every Chromecast signs its own certificate, so there is nothing to check it against
	d := tls.Dialer{Config: &tls.Config{InsecureSkipVerify: true}}
	c, err := d.DialContext(ctx, "tcp", net.JoinHostPort(t.IP, strconv.Itoa(t.Port)))
	if err != nil {
		return nil, err
	}
	k := &castConn{c: c, in: make(chan castStatus, 16), quit: make(chan struct{})}
	go k.read()
	k.send(castReceiver, nsConnection, msg{"type": "CONNECT", "origin": msg{}})
	return k, nil
}

func (k *castConn) close() {
	close(k.quit)
	k.c.Close()
}

func (k *castConn) send(to, ns string, m msg) {
	b, _ := json.Marshal(m)
	k.mu.Lock()
	defer k.mu.Unlock()
	k.c.SetWriteDeadline(time.Now().Add(castDial))
	if _, err := k.c.Write(castEncode(castSender, to, ns, string(b))); err != nil {
		k.c.Close() // the reader ends, and says so
	}
}

// ask sends the receiver a request; the answer is a status like any other.
func (k *castConn) ask(m msg) {
	k.req++
	m["requestId"] = k.req
	k.send(castReceiver, nsReceiver, m)
}

func (k *castConn) read() {
	defer close(k.in)
	for {
		k.c.SetReadDeadline(time.Now().Add(castSilent)) // it answers our PINGs, so silence is a lost TV
		m, err := castRead(k.c)
		if err != nil {
			return
		}
		switch m.ns {
		case nsHeartbeat:
			var h struct{ Type string }
			if json.Unmarshal([]byte(m.text), &h) == nil && h.Type == "PING" {
				k.send(m.from, nsHeartbeat, msg{"type": "PONG"})
			}
		case nsReceiver:
			var s castStatus
			if json.Unmarshal([]byte(m.text), &s) != nil {
				continue
			}
			select {
			case k.in <- s:
			case <-k.quit:
				return
			}
		}
	}
}

// until follows the TV's status until ok says yes, or done is closed (nil: never).
func (k *castConn) until(ctx context.Context, done <-chan struct{}, ok func(castStatus) bool) error {
	beat := time.NewTicker(castPing)
	defer beat.Stop()
	for {
		select {
		case s, open := <-k.in:
			switch {
			case !open:
				return errLost
			case s.Type == "LAUNCH_ERROR":
				return castErr{"it wouldn't start DashCast (" + cleanName(s.Reason) + ")", "The TV refused to start DashCast"}
			case s.Type == "RECEIVER_STATUS" && ok(s):
				return nil
			}
		case <-done:
			return nil
		case <-beat.C:
			k.send(castReceiver, nsHeartbeat, msg{"type": "PING"})
		case <-ctx.Done():
			return ctx.Err()
		}
	}
}

// stopApp ends a session, and waits a little for it to be gone.
func (k *castConn) stopApp(session string) {
	ctx, cancel := context.WithTimeout(context.Background(), castDial)
	defer cancel()
	k.ask(msg{"type": "STOP", "sessionId": session})
	k.until(ctx, nil, func(s castStatus) bool { return s.app(hasSession(session)) == nil })
}

func isDashCast(a castApp) bool { return a.AppID == dashCast }

func hasSession(id string) func(castApp) bool {
	return func(a castApp) bool { return a.SessionID == id }
}

// ---------------------------------------------------------------- what is being cast

// ---------------------------------------------------------------- what is being cast

type caster struct {
	mu      sync.Mutex
	finding sync.Mutex // one search at a time
	tvs     []tv       // from the last search
	cur     *casting
	changed func() // not called with mu held
}

type casting struct {
	tv     tv
	on     bool   // the TV has opened our page
	key    string // in the page's address, to know it is the TV asking
	opened chan struct{}
	once   sync.Once
	step   chan error
	cancel context.CancelFunc
	done   chan struct{}
}

func (c *caster) find(ctx context.Context, ip string) ([]tv, error) {
	c.finding.Lock()
	defer c.finding.Unlock()
	l, err := discover(ctx, ip, mdnsGroup, discoverTime)
	if err == nil {
		c.mu.Lock()
		c.tvs = l
		c.mu.Unlock()
	}
	return l, err
}

// state is what the Move's screen shows: castOff, castStarting or castOn, and the TV's name.
func (c *caster) state() (int, string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.cur == nil {
		return castOff, ""
	}
	if c.cur.on {
		return castOn, c.cur.tv.Name
	}
	return castStarting, c.cur.tv.Name
}

// pageOpened is called with the key of each page that has one.
func (c *caster) pageOpened(key string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.cur != nil && key == c.cur.key {
		c.cur.once.Do(func() { close(c.cur.opened) })
	}
}

// start shows base's page on t, in place of what was cast before, and returns once the TV has it (or not).
func (c *caster) start(t tv, base string) error {
	ctx, cancel := context.WithCancel(context.Background())
	x := &casting{tv: t, key: randomHex(6), opened: make(chan struct{}), cancel: cancel, done: make(chan struct{}), step: make(chan error, 1)}
	c.mu.Lock()
	old := c.cur
	c.cur = x
	c.mu.Unlock()
	c.changed()
	go func() {
		defer close(x.done)
		defer cancel()
		if old != nil {
			old.cancel()
			<-old.done
		}
		err := x.run(ctx, base+"/?tv="+x.key, func() {
			c.mu.Lock()
			x.on = true
			c.mu.Unlock()
			log.Printf("casting to %s (%s)", t.Name, t.IP)
			x.tell(nil)
			c.changed()
		})
		log.Printf("cast to %s ended: %v", t.Name, err)
		c.mu.Lock()
		if c.cur == x {
			c.cur = nil
		}
		c.mu.Unlock()
		c.changed()
		x.tell(err)
	}()
	return <-x.step
}

func (x *casting) tell(err error) {
	select {
	case x.step <- err:
	default: // nobody waits any more
	}
}

// stop ends the cast, and gives the TV back.
func (c *caster) stop() {
	c.mu.Lock()
	x := c.cur
	c.mu.Unlock()
	if x != nil {
		x.cancel()
		<-x.done
	}
}

var errCastEnded = castErr{"the TV moved on to something else", "The TV moved on"}

// run starts the page on the TV, calls ready once it is open, and returns when the cast is over.
func (x *casting) run(ctx context.Context, url string, ready func()) error {
	k, err := dialTV(ctx, x.tv)
	if err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		log.Printf("%s: %v", x.tv.Name, err)
		return castErr{"can't connect to it. Is it switched on?", "Can't connect. Is it on?"}
	}
	session := ""
	defer func() {
		if session != "" {
			k.stopApp(session)
		}
		k.close()
	}()

	lctx, cancel := context.WithTimeout(ctx, castLaunch)
	defer cancel()
	// a DashCast that is open already has left its own page, so it doesn't listen any more: start a new one
	var old *castApp
	k.ask(msg{"type": "GET_STATUS"})
	if err := k.until(lctx, nil, func(s castStatus) bool { old = s.app(isDashCast); return true }); err != nil {
		return x.why(ctx, err)
	}
	if old != nil {
		k.stopApp(old.SessionID)
	}
	var app castApp
	k.ask(msg{"type": "LAUNCH", "appId": dashCast})
	err = k.until(lctx, nil, func(s castStatus) bool {
		a := s.app(func(a castApp) bool { return isDashCast(a) && (old == nil || a.SessionID != old.SessionID) })
		if a == nil {
			return false
		}
		app, session = *a, a.SessionID
		return slices.ContainsFunc(a.Namespaces, func(n struct{ Name string }) bool { return n.Name == nsDashCast })
	})
	if err != nil {
		return x.why(ctx, err)
	}
	k.send(app.TransportID, nsConnection, msg{"type": "CONNECT", "origin": msg{}})
	k.send(app.TransportID, nsDashCast, msg{"url": url, "force": true, "reload": false, "reload_time": 0, "sessionId": session})

	gone := func(s castStatus) bool { return s.app(hasSession(session)) == nil }
	octx, cancel2 := context.WithTimeout(ctx, castOpen)
	defer cancel2()
	err = k.until(octx, x.opened, gone)
	select {
	case <-x.opened:
	default:
		if err == nil {
			session = ""
			return errCastEnded
		}
		if errors.Is(err, context.DeadlineExceeded) {
			return castErr{"it started, but couldn't open the page. Is it on the same network as the Move?", "It can't open the page. Same Wi-Fi?"}
		}
		return x.why(ctx, err)
	}
	ready()

	for {
		switch err := k.until(ctx, nil, gone); {
		case err == nil:
			session = ""
			return errCastEnded
		case ctx.Err() != nil:
			return ctx.Err()
		}
		// the connection dropped: the page is most likely still up, so look again for a while
		n, err := x.again(ctx)
		if err != nil {
			session = "" // nobody to tell
			return err
		}
		k.close()
		k = n
		k.ask(msg{"type": "GET_STATUS"})
	}
}

func (x *casting) again(ctx context.Context) (*castConn, error) {
	for range castTries {
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(castRetry):
		}
		if k, err := dialTV(ctx, x.tv); err == nil {
			return k, nil
		}
	}
	return nil, errLost
}

// why puts a failed start in words.
func (x *casting) why(ctx context.Context, err error) error {
	if ctx.Err() == nil && errors.Is(err, context.DeadlineExceeded) {
		return castErr{"it didn't start DashCast in time. It needs the internet, and may ask on its screen first", "It didn't start in time. Online?"}
	}
	return err
}

// ---------------------------------------------------------------- from the Move

// what the Move's screen shows (the info line's second field)
const (
	castOff = iota
	castFinding
	castList
	castStarting
	castOn
	castFailed
	maxMoveTVs = 8
)

// moveCast does what was asked on the Move: find, start:<n> or stop.
func (s *server) moveCast(do string) {
	say := func(state int, text string) {
		s.mu.Lock()
		s.castState, s.castText = state, text
		s.sendInfo()
		s.mu.Unlock()
	}
	s.mu.Lock()
	ip, base := s.ip, s.baseURL()
	var t tv
	if n, err := strconv.Atoi(strings.TrimPrefix(do, "start:")); err == nil && strings.HasPrefix(do, "start:") && n >= 0 && n < len(s.moveTVs) {
		t = s.moveTVs[n]
	}
	s.mu.Unlock()
	switch {
	case do == "stop":
		s.cast.stop()
	case ip == "":
		say(castFailed, "The Move isn't on Wi-Fi")
	case do == "find":
		say(castFinding, "")
		l, err := s.cast.find(context.Background(), ip)
		if err != nil {
			log.Printf("looking for TVs: %v", err)
			say(castFailed, "Can't look for TVs here")
			return
		}
		s.mu.Lock()
		s.moveTVs = l[:min(len(l), maxMoveTVs)]
		s.mu.Unlock()
		say(castList, fmt.Sprintf("%d found", len(l)))
	case t.ID == "":
		say(castFailed, "That TV isn't there now")
	default:
		if err := s.cast.start(t, base); err != nil {
			var e castErr
			if errors.As(err, &e) {
				say(castFailed, e.short)
			} else if !errors.Is(err, context.Canceled) {
				say(castFailed, "It didn't work")
			}
		}
	}
}

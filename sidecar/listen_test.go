// Copyright (c) 2026 Mathew Taylor — Licensed under GPL-3.0-only

package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"net"
	"strings"
	"testing"
	"time"
)

// The line input instead of the mix: the module is told when it comes and when it changes, the Move and the pages see
// it, and it is another song: the beat heard in the last one and its groove are gone.
func TestListen(t *testing.T) {
	s := padServer(t)
	s.set.Listen = 1 // (kept from last time)
	mod, ours := net.Pipe()
	defer mod.Close()
	go s.serveConn(ours)
	told := make(chan string, 8)
	go func() {
		r := bufio.NewScanner(mod)
		for r.Scan() {
			var m msg
			if json.Unmarshal(r.Bytes(), &m) == nil && m["cmd"] == "listen" {
				told <- fmt.Sprint(m["val"])
			}
		}
	}()
	want := func(v string) {
		t.Helper()
		select {
		case got := <-told:
			if got != v {
				t.Errorf("told listen %s, want %s", got, v)
			}
		case <-time.After(2 * time.Second):
			t.Fatalf("the module was never told listen %s", v)
		}
	}
	send := func(l string) {
		mod.SetWriteDeadline(time.Now().Add(2 * time.Second))
		fmt.Fprintln(mod, l)
	}
	send(`{"ev":"hello","session":"abc"}`)
	for i := 1; i < 5; i++ {
		send(fmt.Sprintf(`{"ev":"f","n":%d,"b":9,"m":9,"h":9,"bp":-1,"bpm":120}`, i*441))
	}
	want("1")
	s.mu.Lock()
	s.heard = heardGrid{beatGrid: beatGrid{Run: true, BPM: 128}, n: 77}
	s.moment.state = momPeak
	s.mu.Unlock()
	send(`{"ev":"ctl","n":2205,"v":"1:listen 0"}`)
	want("0")
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.heard.Run || s.heard.n != 77 || s.moment.state == momPeak {
		t.Errorf("another song: %+v %s", s.heard, s.moment.state)
	}
	for _, c := range []struct{ cmd, v string }{{"listen 1", "1"}, {"listen 0", "0"}, {"listen 9", "1"}, {"listen -3", "0"}} {
		s.control(c.cmd, 2000, 2000)
		f := strings.Split(strings.Split(s.infoBody(), "|")[9], ",")
		if f[len(f)-1] != c.v || !strings.Contains(string(s.viewState()), `"listen":`+c.v) {
			t.Errorf("%s: the Move sees %s, want %s", c.cmd, f[len(f)-1], c.v)
		}
	}
	if len(told) > 4 {
		t.Errorf("told %d times", len(told))
	}
}

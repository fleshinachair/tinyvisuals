// Copyright (c) 2026 Mathew Taylor — Licensed under GPL-3.0-only

// TinyVisuals' service: runs on the Move as a Schwung module service ("service" in module.json), so it is up
// whether or not the module is open. The module sends what it hears (levels, kicks, Move's beat) and what is
// played on its pads over a Unix socket (src/dsp/link.h); this keeps the beat on its own clock, puts every hit on
// the grid ahead of time, serves the page a Chromecast shows (web/) and casts it.
//
// Schwung gives a service a fixed environment: on the Move the settings are in visuals.json in the module's
// folder. The TV_* variables are for running it elsewhere.
package main

import (
	"context"
	"errors"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"runtime/debug"
	"strconv"
	"syscall"
	"time"
)

const defaultPort = 8090 // TinyKaraoke's is 8088

func env(name, def string) string {
	if v := os.Getenv(name); v != "" {
		return v
	}
	return def
}

// listenHTTP takes the wanted port, or one of the next four if something else has it.
func listenHTTP(port int) (net.Listener, int, error) {
	var first error
	for p := port; p < port+5; p++ {
		l, err := net.Listen("tcp", ":"+strconv.Itoa(p))
		if err == nil {
			return l, p, nil
		}
		if first == nil {
			first = err
		}
	}
	return nil, 0, first
}

func main() {
	log.SetFlags(log.LstdFlags)
	debug.SetGCPercent(50)
	debug.SetMemoryLimit(32 << 20)

	dir := env("TV_DIR", env("SCHWUNG_MODULE_DIR", "."))
	port := defaultPort
	if p, err := strconv.Atoi(os.Getenv("TV_PORT")); err == nil && p > 0 {
		port = p
	}
	sock := env("TINYVISUALS_SOCK", "/tmp/tinyvisuals.sock")

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	ul, err := listenSocket(sock)
	if err != nil {
		log.Fatalf("%s: %v", sock, err)
	}
	tl, port, err := listenHTTP(port)
	if err != nil {
		ul.Close()
		log.Fatalf("port %d: %v", port, err)
	}
	s := newServer(dir)
	s.port = port
	hs := &http.Server{
		Handler:           s.handler(),
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       20 * time.Second,
		IdleTimeout:       60 * time.Second,
		MaxHeaderBytes:    16 << 10,
		BaseContext:       func(net.Listener) context.Context { return ctx }, // ends the event streams too
	}
	go s.serveDSP(ul)
	go s.watchAddress(ctx)
	go s.runShow(ctx)
	go s.missingTitles()
	go func() {
		if err := hs.Serve(tl); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Printf("http: %v", err)
			stop()
		}
	}()
	log.Printf("TinyVisuals on port %d, socket %s", port, sock)

	<-ctx.Done()
	ul.Close() // removes the socket file
	s.hangUp()
	s.cast.stop() // the page would stay on the TV without us
	sctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if hs.Shutdown(sctx) != nil {
		hs.Close()
	}
	log.Print("stopped")
}

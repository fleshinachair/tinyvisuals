// Copyright (c) 2026 Mathew Taylor — Licensed under GPL-3.0-only
//
// The TV page. A Chromecast is a low-power device that draws web pages in a browser without WebGL (Google's Cast
// UX guidelines), so this draws on a small 2D canvas, scaled up, 30 frames a second at most, and steps down
// when it can't keep up (TinyKaraoke's ambient.js does the same).
//
// SIZE. It draws at the screen's own resolution when it can (up to 3840 wide, 4K), and fewer pixels when it
// can't: it starts at 640, steps up while frames take little time and stay at 30 a second, and down when they
// don't (then waits 30 s before trying up again; a size it fell back from within 10 s isn't tried again). A
// Chromecast settles wherever it keeps up. ?max=1920 caps it; ?min=1280 starts there and never goes under (the recorder).
//
// TIME. Everything the service sends is on its clock (ms since it started); sync() keeps `off`, the difference
// from ours, from the quickest of the last few round trips. Two kinds of things are drawn:
//   - what was heard: it can only be shown after it arrived. The levels and the sound itself play from a buffer, so
//     they move evenly: `buf` ms behind, as little as this link has needed lately (needBuf(); ?buf=80 fixes it). A
//     kick or a hit doesn't wait for the buffer, and once the kicks fall on a steady beat each is drawn when it
//     is due, not when it has been heard ("Kicks on time" below). The TV shows it all later still;
//   - what was scheduled (a hit on the next beat, the beat flash): it comes with `at`, the time it should be seen,
//     and is drawn at at - delay, delay being the TV's own lag (set from the Move, Shift + jog). That lands on
//     the beat whatever the Wi-Fi did, as long as it arrived in time (`late` says by how much it didn't).
//
// The page only ever reports how it is doing (/api/probe); it controls nothing.
//
// ON SCREEN. At the bottom, what the VJ is doing: the show (or manual), the holds, the scenes and the crossfade,
// and every knob, the ones just turned marked. At the top, a warning while something drops out: frames, the link,
// the Move's sound data, hits arriving late. The setting (st.screen: the phone page, or Shift + Menu on the Move) picks that, nothing (for a show) or the device's
// numbers; ?hud=0, ?hud=1 and ?hud=tech in the address win over it.
//
// WEB VIDEO. A YouTube playlist or a Vimeo video plays in the site's own embedded player under the canvas (#web):
// the canvas is see-through where the Web Video deck shows. See "Web Video" below.
(function () {
  "use strict";
  var TV = /[?&]tv=/.test(location.search);
  var CUE = /[?&]cue=1/.test(location.search);   // the phone page's preview: what is lined up, instead of what the TV shows (cueView())
  // what shows over the picture: the address can say (?hud=0, ?hud=tech, ?hud=1), else the setting (st.screen)
  var HUD_URL = /[?&]hud=0/.test(location.search) ? "" : /[?&]hud=tech/.test(location.search) ? "tech" : /[?&]hud=1/.test(location.search) ? "perf" : null;
  function hudMode() { return HUD_URL !== null ? HUD_URL : st.screen === 1 ? "" : st.screen === 2 ? "tech" : "perf"; }
  var PIN = /[?&]buf=(\d+)/.exec(location.search), buf = PIN ? +PIN[1] : 80, bufTo = buf, FRAME_MS = 1000 / 30;

  var cv = document.getElementById("c"), cx = cv.getContext("2d");   // with alpha: the Web Video deck is see-through
  var hud = document.getElementById("hud"), big = document.getElementById("big"), warn = document.getElementById("warn");

  // ---------------------------------------------------------------- clock
  var off = 0, rtt = -1, syncs = [];
  function now() { return performance.now() + off; }
  function sync() {
    var t0 = performance.now();
    fetch("/api/clock", { cache: "no-store" }).then(function (r) { return r.json(); }).then(function (j) {
      var t1 = performance.now();
      syncs.push({ r: t1 - t0, o: j.t - (t0 + t1) / 2 });
      if (syncs.length > 10) syncs.shift();
      var b = syncs[0];
      for (var i = 1; i < syncs.length; i++) if (syncs[i].r < b.r) b = syncs[i];
      off = b.o;
      rtt = b.r;
    }).catch(function () {});
  }
  sync();
  setTimeout(sync, 300);
  setTimeout(sync, 700);
  setInterval(sync, 2000);

  // ---------------------------------------------------------------- what the service says
  var st = { grid: { run: false, b0: 0, bpm: 120 }, bar: 4, flash: false, delay: 0, lead: 200, open: false };
  var frames = [], evs = [], late = -1e9, linked = false;
  var es = new EventSource("/api/events" + (CUE ? "?cue=1" : ""));
  es.onopen = function () { linked = true; };
  es.onerror = function () { linked = false; };
  var KNOBS = ["show", "a", "b", "xf", "mode", "hue", "energy", "trails", "kal", "param"], turned = {}, prevLook = null;
  es.addEventListener("state", function (e) {
    st = JSON.parse(e.data);
    if (CUE) cueView(st);
    var lk = st.look;
    if (lk && prevLook) for (var k = 0; k < KNOBS.length; k++) if (lk[KNOBS[k]] !== prevLook[KNOBS[k]]) turned[KNOBS[k]] = performance.now();
    if (lk) prevLook = lk;
    if (st.open && !wasOpen && !CUE && !/[?&]logo=0/.test(location.search)) TVLOGO.show(beatNow);   // the module opened (or this page came): the logo, ten seconds
    wasOpen = st.open;
    // the fast strobe is on: said over the picture for a moment, for whoever is in the room
    var fast = st.open && !!st.strobe && st.strobe.fast && !st.noflash && !CUE;
    if (note && fast !== fastSaid) {
      var nth = ++noteN;
      note.textContent = fast ? "Fast strobe lighting in use" : "";
      if (fast) setTimeout(function () { if (nth === noteN) note.textContent = ""; }, 8000);
    }
    fastSaid = fast;
  });
  var note = document.getElementById("note"), fastSaid = false, noteN = 0;
  // The preview (sidecar/cue.go): the scene lined up alone, with the mixer as it is, so it looks as it will on the TV; no
  // show, holds, flash test or video, and no TV to be ahead of.
  function cueView(s) {
    var c = s.cue, l = s.look || LOOK;
    s.look = { a: c ? c.scene : 0, b: c ? c.scene : 0, xf: 0, mode: 0, hue: l.hue, energy: l.energy, trails: l.trails, kal: l.kal > 4 ? l.kal - 4 : l.kal, param: 0, show: 0, vhits: 0 };
    s.milk = c ? c.milk : "";
    s.fx = c ? {} : { black: true };
    s.flash = s.padAuto = false;
    s.delay = s.milkSkip = s.milkHow = s.follow = 0;
    s.yt = "";
    s.screen = 1;
    s.cue = null;
  }
  var wasOpen = false;
  function beatNow() {
    var tv = now() + st.delay;
    return st.grid.run && st.grid.bpm > 0 ? beatAt(tv) : heardRun() ? (tv - fb0) / fbPer : null;
  }
  var heardAt = performance.now(), lateAt = -1e9, lateMs = 0, drops = [];   // for the warnings
  es.addEventListener("f", function (e) {
    heardAt = performance.now();
    var l = JSON.parse(e.data);
    for (var i = 0; i < l.length; i++) frames.push(l[i]);
    if (frames.length > 400) frames.splice(0, frames.length - 300);
  });
  // How far behind the levels play: how old the newest frame is as a picture is drawn, over the last few seconds.
  // Three pictures in four then have the frame they want; the rest take the newest there is, and the levels are eased
  // anyway. (Waiting for the late ones too made a Chromecast, whose Wi-Fi hands them over in lumps, 100 ms late all the
  // time.) Never more than 80 ms. draw() goes there: up at once, down slowly.
  var needs = [], needN = 0;
  function needBuf(t) {
    if (PIN || rtt < 0 || !frames.length) return;
    needs[needN++ % 200] = t - frames[frames.length - 1][0];
    if (needN % 25) return;
    var s = needs.slice().sort(function (a, b) { return a - b; });
    bufTo = clamp(s[Math.floor(s.length * 0.75)], 20, 80);
  }
  var finger = { x: 500, y: 500, on: false, at: 0 };   // the phone's touch pad (where it is, 0-1000; down or not)
  es.addEventListener("t", function (e) { finger = JSON.parse(e.data); padsHeard(finger.p || []); });
  // The Move's hit pads as fingers (server.go touchView): at once, not on the beat, for the scenes that let you touch
  // them (Ink, MilkDrop). pads: each pad's last word; padNew: those just hit; padLast: the one before, to slide from.
  var pads = {}, padNew = [], padLast = null, padsKnown = false;
  function padsHeard(list) {
    var n = performance.now(), i;
    for (i in pads) pads[i].v = 0;
    list.forEach(function (q) {
      var p = pads[q[0]];
      if (padsKnown && q[2] !== (p ? p.n : 0)) {
        var h = { i: q[0], x: ((q[0] & 7) + 0.5) / 8, y: 1 - ((q[0] >> 3) + 0.5) / 4, col: q[0] & 7, v: q[3] / 127, at: n, from: null };
        if (padLast && padLast.i !== h.i && n - padLast.at < 350) h.from = { x: padLast.x, y: padLast.y };
        padLast = h;
        padNew.push(h);
        p = null;
      }
      pads[q[0]] = { v: q[1], n: q[2], at: p ? p.at : n };
    });
    padsKnown = true;                         // (what was so when the page came isn't a hit)
  }
  // where the music is (sidecar/moment.go): groove, break, build (p how far, r the roll), gap, drop, peak; i the
  // loudness against the groove's (0.75 is it); drop: when the last drop was heard. Each applies when its frame does.
  var moms = [], mo = { s: "groove", p: 0, r: 0, i: 0.75, drop: 0, at: 0 };
  es.addEventListener("m", function (e) { moms.push(JSON.parse(e.data)); if (moms.length > 64) moms.splice(0, moms.length - 32); });
  // the sound itself, for MilkDrop '01 (only sent while it is on a deck): { at, v }, 1024 bytes in base64
  var waves = [], wave = null;
  es.addEventListener("w", function (e) {
    var d = JSON.parse(e.data), s = atob(d.v), w = new Uint8Array(1024);
    for (var i = 0; i < 1024; i++) w[i] = i < s.length ? s.charCodeAt(i) : 128;
    waves.push({ at: d.at, w: w });
    if (waves.length > 60) waves.splice(0, waves.length - 40);
  });
  es.addEventListener("ev", function (e) {
    var v = JSON.parse(e.data);
    late = Math.max(late, now() - (v.at - st.delay));
    if (now() - (v.at - st.delay) > 40) { lateAt = performance.now(); lateMs = Math.max(lateMs, now() - (v.at - st.delay)); }
    evs.push(v);
  });

  function frameAt(t) {          // the last frame heard at or before t
    for (var i = frames.length - 1; i >= 0; i--) if (frames[i][0] <= t) return frames[i];
    return null;
  }
  function beatAt(t) { var g = st.grid; return g.run && g.bpm > 0 ? (t - g.b0) * g.bpm / 60000 : -1; }

  // ---------------------------------------------------------------- the look
  // Two decks, A and B, each a scene from scenes.js, mixed as on a VJ's video mixer: knob 3 is the T-bar, knob 4
  // how the two merge. On the mix: trails (video feedback), the mirror, then the pad hits. The look comes from
  // the Move (st.look); `auto` is a crossfade put on the next bar, which every page plays from the beat grid.
  var SC = self.TVScenes || [];
  var MODES = ["fade", "lighter", "screen", "multiply", "difference", "lighten", "wipe", "split"];
  var MIRRORS = [0, 2, 4, 6, 8, 2, 4, 6, 8];   // 5-8: the same, spliced (the other deck shows in the black: mirrored())
  var SPLICE = 5;
  var LOOK = { a: 0, b: 1, xf: 0, mode: 0, hue: 0, energy: 60, trails: 30, kal: 0, param: 0 };
  var decks = [{ i: -1 }, { i: -1 }], M = {}, F = {}, T = {}, broken = {};

  // ---------------------------------------------------------------- Web Video: YouTube or Vimeo, under the picture
  // A page can't draw another site's video into a canvas, so the site's own embedded player sits under the canvas
  // (#web), and the canvas is see-through where the Web Video deck is to show: the deck is clear, the mix lets it
  // through, and for the blend merges the browser blends the canvas with the player (CSS mix-blend-mode), the video
  // fading to black (white for multiply) for the second half. The player is made the first time the deck is in
  // the mix, and plays muted. YouTube's then plays on, under the picture, all the time: told to play again it shows
  // its play button for a moment, every time the deck came back. Vimeo's pauses when the deck leaves the mix (it
  // shows nothing). Until it is playing (web.live; YouTube's a moment after, past its own start-up icons) the
  // deck is black: a new video, or Vimeo's deck back in the mix. YouTube (its IFrame
  // API): a playlist goes on to its next video every eight bars, the scene knob picks one, and a video that won't
  // play here is skipped. Vimeo: one video, looped (play and pause through its player's postMessage API). The colour
  // knob turns its hues and the finger zooms and moves it; trails and the mirror don't reach it.
  var WEB = document.getElementById("web"), WEBI = -1, wl = { op: 1, blend: "normal", back: "#000" };
  for (var wi = 0; wi < SC.length; wi++) if (SC[wi].layer === "web") WEBI = wi;
  var web = { id: "", kind: "", made: false, yt: null, el: null, ready: false, playing: false, live: false, liveBy: 0, tryAt: 0,
              phrase: -1, pick: -1, errs: 0, bad: "", api: 0, apiAt: -1e9, css: {} };
  var CSS_BLEND = { lighter: self.CSS && CSS.supports && CSS.supports("mix-blend-mode", "plus-lighter") ? "plus-lighter" : "screen",
                    screen: "screen", multiply: "multiply", difference: "difference", lighten: "lighten" };
  function webDrop() {                     // the player goes (a new video, or none)
    if (web.yt) try { web.yt.destroy(); } catch (e) {}
    if (WEB) while (WEB.firstChild) WEB.removeChild(WEB.firstChild);
    web.yt = web.el = null;
    web.made = web.ready = web.playing = web.live = false;
    web.liveBy = web.moved = web.at = 0;
    web.heard = web.ticks = false;
    web.pick = web.phrase = -1;
    web.errs = web.tryAt = 0;
    web.bad = "";
    web.ar = web.vw = web.vh = 0;
    web.fitKey = "";
  }
  // The video fills the screen, stretched: the site's player keeps a video's shape (bars at the sides or above), so
  // the player is laid out at the video's own shape (Vimeo says it; YouTube's taken as 16:9) as wide as the screen,
  // and stretched up or down to its height.
  function webFit() {
    var el = web.el;
    if (web.kind === "yt") try { el = web.yt && web.yt.getIframe ? web.yt.getIframe() : null; } catch (e) { el = null; }
    if (!el || !el.style) return;
    var Wv = self.innerWidth || 1280, Hv = self.innerHeight || 720, ar = web.ar || 16 / 9, h = Wv / ar;
    var key = Wv + "x" + Hv + "@" + ar.toFixed(4);
    if (web.fitKey === key && web.fitEl === el) return;
    web.fitKey = key;
    web.fitEl = el;
    el.style.left = "0px";
    el.style.width = Wv + "px";
    el.style.height = h.toFixed(1) + "px";
    el.style.top = ((Hv - h) / 2).toFixed(1) + "px";
    el.style.transform = "scaleY(" + (Hv / h).toFixed(4) + ")";
  }
  function webApi() {                      // YouTube's IFrame API, once; again 30 s after it failed
    if (web.api === 1 || web.api === 2 || performance.now() - web.apiAt < 30000) return;
    web.api = 1;
    web.apiAt = performance.now();
    var prev = self.onYouTubeIframeAPIReady;
    self.onYouTubeIframeAPIReady = function () { web.api = 2; if (prev) try { prev(); } catch (e) {} webMake(); };
    var sc = document.createElement("script");
    sc.src = "https://www.youtube.com/iframe_api";
    sc.onerror = function () { web.api = 0; web.bad = "Web Video: can't reach YouTube"; };
    (document.head || document.body).appendChild(sc);
  }
  function webMake() {                     // the player for web.id
    var id = web.id;
    if (!WEB || !id || web.made) return;
    if (web.kind === "vimeo") {
      var m = id.slice(6).split("/"), f = document.createElement("iframe");
      f.src = "https://player.vimeo.com/video/" + m[0] + "?" + (m[1] ? "h=" + m[1] + "&" : "") +
              "autoplay=1&muted=1&loop=1&autopause=0&controls=0&title=0&byline=0&portrait=0&dnt=1";
      f.setAttribute("allow", "autoplay; fullscreen");
      f.setAttribute("frameborder", "0");
      WEB.appendChild(f);
      web.el = f;
      web.made = web.ready = web.playing = true;
      web.liveBy = performance.now() + 3000;
      web.since = performance.now();
      return;
    }
    if (!(self.YT && YT.Player)) { webApi(); return; }   // made when the API has come
    var d = document.createElement("div"), v = id.indexOf("v:") === 0 ? id.slice(2) : "";
    var pv = { autoplay: 1, mute: 1, controls: 0, disablekb: 1, fs: 0, iv_load_policy: 3, playsinline: 1, rel: 0, loop: 1, origin: location.origin };
    if (v) pv.playlist = v;                // one video: a playlist of itself, so it loops
    else { pv.listType = "playlist"; pv.list = id; }
    WEB.appendChild(d);
    web.made = true;
    try {
      var o = { width: "100%", height: "100%", playerVars: pv, events: {
        onReady: function (e) { web.ready = true; try { e.target.mute(); e.target.setLoop(true); } catch (x) {} },
        onStateChange: function (e) {
          web.playing = e.data === 1 || e.data === 3;
          if (e.data === 1) { if (!web.live && !web.liveBy) web.liveBy = performance.now() + 1500; web.errs = 0; web.bad = ""; }
        },
        onError: function (e) {
          web.errs++;
          if (v || web.errs > 30) {        // nothing else to play
            web.bad = e.data === 101 || e.data === 150 || e.data === 153 ? "Web Video: its owner doesn't let it play here" : "Web Video: YouTube can't play that";
            return;
          }
          try { web.yt.nextVideo(); } catch (x) {}
        } } };
      if (v) o.videoId = v;                // (not there at all for a playlist: YouTube checks it if it is)
      web.yt = new YT.Player(d, o);
    } catch (e) { web.bad = "Web Video: YouTube's player failed"; }
  }
  function webCss(el, k, v) {              // a style, set only when it changes
    if (!el || web.css[k] === v) return;
    web.css[k] = v;
    if (k === "blend") el.style.mixBlendMode = v; else if (k === "back") el.style.background = v; else el.style[k] = v;
  }
  // Vimeo's player says when it plays (after it is asked to, once it is ready)
  function vimeoPost(m) { try { web.el.contentWindow.postMessage(JSON.stringify(m), "https://player.vimeo.com"); } catch (e) {} }
  addEventListener("message", function (e) {
    if (e.origin !== "https://player.vimeo.com" || web.kind !== "vimeo" || !web.el || e.source !== web.el.contentWindow) return;
    var d = e.data;
    if (typeof d === "string") try { d = JSON.parse(d); } catch (x) { return; }
    web.heard = true;
    if (d && (d.method === "getVideoWidth" || d.method === "getVideoHeight")) {   // its shape, for the stretch
      if (d.method === "getVideoWidth") web.vw = +d.value || 0; else web.vh = +d.value || 0;
      if (web.vw > 0 && web.vh > 0) web.ar = web.vw / web.vh;
      return;
    }
    if (!d || !d.event) return;
    if (d.event === "ready") {
      vimeoPost({ method: "addEventListener", value: "playing" }); vimeoPost({ method: "addEventListener", value: "pause" });
      vimeoPost({ method: "addEventListener", value: "timeupdate" });
      vimeoPost({ method: "getVideoWidth" }); vimeoPost({ method: "getVideoHeight" });
    }
    else if (d.event === "timeupdate") {     // it moves: that, and not what it says, is playing
      var at = d.data ? +d.data.seconds : 0;
      if (at !== web.at && web.playing) { web.ticks = web.live = true; web.moved = performance.now(); web.tries = 0; }
      web.at = at;
    }
    else if (d.event === "playing" || d.event === "play") { if (web.playing) { web.live = true; web.moved = performance.now(); } }
    else if (d.event === "pause") web.live = false;
  });
  // each frame: the player follows the deck (on: in the mix), the look and the music (a: none while frozen or black)
  function webSync(on, a) {
    if (!WEB) return;
    var id = st.yt || "", t = performance.now();
    if (id !== web.id) { webDrop(); web.tries = 0; web.id = id; web.kind = id.indexOf("vimeo:") === 0 ? "vimeo" : id ? "yt" : ""; }
    if (on && id && !web.made && !(web.bad && web.kind === "vimeo")) webMake();
    if (web.made) webFit();
    var play = !!(on && web.ready && !web.bad);
    if (web.kind === "yt") play = !!(web.ready && !web.bad);   // once made, YouTube's plays on (off the decks too)
    if (web.kind === "vimeo" && web.el) {
      if (play !== web.playing || t - web.tryAt > 2000) {   // again now and then: the player may not have been listening
        if (play && !web.playing) { web.liveBy = t + 3000; web.since = t; }
        if (!play) web.live = false;
        web.tryAt = t;
        web.playing = play;
        vimeoPost({ method: play ? "play" : "pause" });
      }
      if (play && !web.live && !web.heard && web.liveBy && t > web.liveBy) web.live = true;   // a player that says nothing at all: shown anyway
      // Told to play but not moving: a still picture looks as if the TV froze. Black after 4 s of that, and the
      // player made again; the third time, a line saying so instead (it tries again the next time the deck is on).
      if (play && web.heard && web.live && web.ticks && t - web.moved > 4000) { web.live = false; web.since = t; }
      if (play && web.heard && !web.live && t - web.since > (web.moved ? 4000 : 9000)) {
        var n0 = (web.tries || 0) + 1;
        webDrop();
        web.tries = n0;
        if (n0 > 2) web.bad = "Web Video: Vimeo isn't playing this one";
        else webMake();
      }
    }
    if (!on && web.kind === "vimeo" && web.tries) { web.tries = 0; web.bad = ""; }
    if (web.kind === "yt" && web.yt && web.ready) {
      if (play !== web.playing && t - web.tryAt > (play ? 1000 : 300)) {
        web.tryAt = t;
        if (!play) web.live = false;
        try { if (play) web.yt.playVideo(); else web.yt.pauseVideo(); } catch (e) {}
      }
      if (!web.live && web.liveBy && web.playing && t > web.liveBy) web.live = true;
      if (on && play && a) {                     // which of the playlist: the knob's, or, in a show, the next every eight bars
        var n = 0, ph = Math.floor(a.beat / (a.bar * 8));
        try { n = (web.yt.getPlaylist() || []).length; } catch (e) {}
        if (n > 1 && a.p > 0) {
          var k = Math.min(n - 1, Math.floor(a.p * n));
          if (k !== web.pick) { web.pick = k; try { web.yt.playVideoAt(k); } catch (e) {} }
        } else if (n > 1 && a.vj && web.phrase >= 0 && ph !== web.phrase) {
          web.pick = -1;
          try { web.yt.nextVideo(); } catch (e) {}
        }
        web.phrase = ph;
      }
    }
    if (!a) return;                        // the look stays as it was
    var sh = on && (a.yt || a.ytWait), s = 1 + 0.35 * a.mt;
    var under = !sh && web.kind === "yt" && web.made;   // YouTube's off the decks: still there, under the (solid) picture, so it plays on
    webCss(WEB, "visibility", sh || under ? "visible" : "hidden");
    webCss(WEB, "opacity", sh ? wl.op.toFixed(2) : under ? "1" : "0");
    webCss(cv, "blend", sh ? wl.blend : "normal");
    webCss(document.body, "back", sh ? wl.back : "#000");
    webCss(WEB, "filter", sh && a.tinted ? "hue-rotate(" + Math.round(a.hue) + "deg)" : "none");
    webCss(WEB, "transform", sh && a.mt > 0.01 ? "translate(" + (-a.mx * (s - 1) * 50).toFixed(1) + "vw," + (-a.my * (s - 1) * 50).toFixed(1) + "vh) scale(" + s.toFixed(3) + ")" : "none");
  }
  self.TVWebNote = function () {           // for the debug line
    return !web.id ? "" : web.bad ? web.bad : (web.kind === "vimeo" ? "Vimeo " : "YouTube ") + (web.made ? web.ready ? web.live ? "playing" : web.playing ? "starting" : "paused" : "loading" : "waiting");
  };

  // ---------------------------------------------------------------- size and step-down
  var TIERS = [3840, 2560, 1920, 1280, 960, 640, 480, 320, 192, 128], LAST = TIERS.length - 1;
  var FLOOR = 6;                      // 480 wide: below it only for a device that really can't draw (under 15 fps)
  var DOWN_MS = 18, UP_MS = 12;       // drawing (JS) over DOWN_MS a frame is too much; a size predicted under UP_MS is worth a try
                                      // (a frame at 30 fps is 33 ms and the browser needs some: a Chromecast with Google TV ran 30 fps at 15 ms)
  var MAX = +(/[?&]max=(\d+)/.exec(location.search) || [])[1] || Infinity, MIN = +(/[?&]min=(\d+)/.exec(location.search) || [])[1] || 0;
  var top = 0, tier = 0, W = 0, H = 0, upAfter = 0, upAt = -1e9, failed = -1;   // failed: a tier it fell back from at once
  function sizes() {                  // the largest tier the screen can show, and hasn't failed at
    var px = Math.min(MAX, Math.round((innerWidth || 640) * (self.devicePixelRatio || 1)));
    for (top = 0; top < LAST && TIERS[top] > px; top++) {}
    if (top <= failed) top = Math.min(LAST, failed + 1);
  }
  sizes();
  for (tier = top; tier < LAST && TIERS[tier] > (MIN || 640); tier++) {}   // start at 640 (or the screen, if smaller)
  function lowest() { for (var i = LAST; i > top && TIERS[i] < MIN; i--) {} return i; }
  self.TVSHARP = MIN > 0;                                         // (scenes.js: MilkDrop keeps its pixels too)
  function layer(o) {
    o.c = document.createElement("canvas");
    o.c.width = W;
    o.c.height = H;
    o.g = o.c.getContext("2d");
    o.g.fillStyle = "#000";
    o.g.fillRect(0, 0, W, H);
    return o;
  }
  function fit() {
    var a = innerWidth && innerHeight ? innerWidth / innerHeight : 16 / 9, w = TIERS[tier];
    W = cv.width = w;
    H = cv.height = Math.max(36, Math.round(w / a));
    cx.fillStyle = "#000";
    cx.fillRect(0, 0, W, H);
    decks.forEach(function (d) { layer(d); d.i = -1; });   // the scenes start again at the new size
    layer(M);
    layer(F);
    layer(T);
  }
  fit();
  addEventListener("resize", function () { sizes(); if (tier < top) tier = top; fit(); });   // a new shape: a new H too
  var costs = [], gaps = [], fps = 0, drawMs = 0;
  // The frame rate: 30, or the screen's own (60, or 50) once the page is at the largest size the screen shows and
  // has room to spare: the sharpness first, then the smoothness. If it can't keep that up, back to 30 first, the
  // size kept. ?fps=30 or ?fps=60 in the address decides.
  var RATE = 30, hz = 60, rafs = [], lastRaf = 0, rateAt = -1e9, rateAgain = 0;
  var UP60_MS = 6, DOWN60_MS = 11;    // the JS a frame: under UP60_MS at 30 fps is room for 60; over DOWN60_MS at 60 is too much
  function fpsWanted() { var m = /[?&]fps=(30|60)/.exec(location.search || ""); return m ? +m[1] : 0; }
  function setRate(r) { RATE = r; FRAME_MS = 1000 / r; }
  function check() {        // three seconds of frames: fewer pixels if it can't keep up, more if it has room
    var sc = 0, sg = 0, sr = 0, i;
    for (i = 0; i < costs.length; i++) sc += costs[i];
    for (i = 0; i < gaps.length; i++) sg += gaps[i];
    for (i = 0; i < rafs.length; i++) sr += rafs[i];
    drawMs = sc / costs.length;
    fps = 1000 / (sg / gaps.length);
    if (rafs.length) hz = clamp(1000 / (sr / rafs.length), 24, 144);
    costs = [];
    gaps = [];
    rafs = [];
    var t = performance.now(), want = fpsWanted(), expect = hz / Math.max(1, Math.round(hz / RATE));   // the fps this rate gives here
    if (want && want !== RATE) { setRate(want); return; }
    if (!want && RATE > 30 && (fps < expect * 0.85 || drawMs > DOWN60_MS)) {   // can't keep the full rate: 30, the size kept
      rateAgain = t + (t - rateAt < 10000 ? 300000 : 60000);   // (fell at once: not for five minutes)
      setRate(30);
      upAfter = Math.max(upAfter, t + 10000);
      return;
    }
    // (MilkDrop gives up its own pixels first, and a smaller page wouldn't make it quicker: not under 640 for it)
    if (milkOn() && self.TVMilkRoom() && (drawMs > DOWN_MS || fps < expect * 0.73) && fps >= expect * 0.5) { upAfter = Math.max(upAfter, t + 30000); return; }
    if ((drawMs > DOWN_MS || fps < expect * 0.73) && tier < (MIN ? lowest() : fps < expect * 0.5 ? LAST : Math.max(milkOn() ? TIERS.indexOf(640) : FLOOR, top))) {
      if (t - upAt < 10000) {         // it only just came up to this size: too big, not a busy moment
        failed = tier;
        top = Math.min(LAST, tier + 1);
      }
      tier++;
      upAfter = t + 30000;
      fit();
    } else if (tier > top && fps >= expect * 0.9 && t > upAfter &&
               drawMs * (milkOn() ? 1 : 0.4 + 0.6 * Math.pow(TIERS[tier - 1] / TIERS[tier], 2)) < UP_MS) {   // what the next size up would cost (some of it, the scenes' own sums, doesn't grow with the pixels)
      tier--;
      upAt = t;
      fit();
    } else if (!want && RATE === 30 && tier === top && hz > 40 && t > upAfter && t > rateAgain && fps >= expect * 0.9 && drawMs < UP60_MS) {
      setRate(60);                    // the largest size, and room: the screen's own rate
      rateAt = t;
    }
  }

  // ---------------------------------------------------------------- drawing
  var lv = [0, 0, 0], kickSeen = -1, kick = 0, last = 0;
  var fb0 = 0, fbPer = 500, fbErr = 0, kickTs = [];      // the beat while Move is stopped: from fb0, fbPer ms a beat, on the kicks heard
  var avg = [0.5, 0.5, 0.5], dev = [0.08, 0.08, 0.08], band = [0, 0, 0], hitSeen = -1, rollAt = -1e9, vjBar = -1, vjHue = 0;
  var mx = 0, my = 0, mt = 0;                 // the finger, eased: -1..1 across and down (0 the middle), and 0..1 how down it is
  function ease(cur, want, dt) { return cur + (want - cur) * (1 - Math.exp(-dt / (want > cur ? 40 : 260))); }

  function clamp(x, lo, hi) { return x < lo ? lo : x > hi ? hi : x; }
  function sceneOf(i) { return SC.length ? ((i % SC.length) + SC.length) % SC.length : -1; }

  // a deck's scene, made when it changes
  function ready(d, i) {
    i = sceneOf(i);
    if (i < 0) return null;
    if (d.i !== i) {
      if (d.s && d.s.dispose) try { d.s.dispose(); } catch (e) {}   // a video stops decoding
      d.i = i;
      d.g.fillStyle = "#000";
      d.g.fillRect(0, 0, W, H);
      try { d.s = SC[i].make(W, H); } catch (e) { d.s = null; }
    }
    return d.s && !broken[i] ? d.s : null;
  }

  // a pad hit, on its beat, to a scene on show: each answers in its own style
  function give(d, i, h) {
    var s = ready(d, i);
    if (s && s.hit) try { s.hit(h); } catch (e) { broken[d.i] = true; }
  }

  // one deck: its scene's next frame, in its own canvas
  function deck(d, i, a) {
    if (!ready(d, i)) return;
    i = d.i;
    var t0 = performance.now();
    try { d.s.draw(d.g, W, H, a); }
    catch (e) { broken[i] = true; d.g.fillStyle = "#000"; d.g.fillRect(0, 0, W, H); }   // a broken scene stays black, the rest go on
    d.g.globalAlpha = 1;
    d.g.globalCompositeOperation = "source-over";
    d.ms = (d.ms || 0) * 0.9 + 0.1 * (performance.now() - t0);        // for the on-screen line
  }

  // the crossfade now: the T-bar, or the auto fade the Move put on a bar
  function crossfade(lk, tv) {
    var u = lk.auto;
    if (u && u.len > 0 && tv < u.start + u.len) {
      var x = clamp((tv - u.start) / u.len, 0, 1);
      return u.from + (u.to - u.from) * x * x * (3 - 2 * x);
    }
    return clamp(lk.xf / 100, 0, 1);
  }

  // how the fade under way is drawn: { n: which change (fx.js), b: from A to B, seed }, or null for the merge's way
  function changing(lk, tv) {
    var u = lk.auto;
    if (!self.TVChange || !u || !(u.how > 0) || tv >= u.start + u.len) return null;
    var n = st.noflash ? self.TVChangeCalm(u.how) : u.how;
    if (tv < u.start) { if (changing.ahead !== u.start) { changing.ahead = u.start; self.TVChangeAhead(n); } return null; }
    return { n: n, b: (u.to > 0.5) !== !!u.rev, seed: Math.floor(u.start) % 100003 };
  }

  // A and B into F, merged as the mode says; returns the canvas to show
  // (ya, yb: that deck is the Web Video, see-through; wl: how the video under it is to show)
  function mix(lk, xf, a, ya, yb, how) {
    var A = decks[0].c, B = decks[1].c, mode = MODES[lk.mode] || "fade", g = F.g;
    wl.op = 1;
    wl.blend = "normal";
    wl.back = "#000";
    if (xf <= 0.001) return A;
    if (xf >= 0.999) return B;
    if (how && !ya && !yb) {                // a fade drawn as a change (fx.js), from one deck to the other
      if (self.TVChange(how.n, g, how.b ? A : B, how.b ? B : A, how.b ? xf : 1 - xf, W, H, how.seed)) return F.c;
    }
    g.globalCompositeOperation = "source-over";
    g.globalAlpha = 1;
    if ((ya || yb) && CSS_BLEND[mode]) {    // a blend with the video: the browser does it, the other deck on the canvas
      if (ya && yb) return A;
      var u = ya ? xf : 1 - xf;             // how far over to the other deck alone
      wl.blend = CSS_BLEND[mode];
      wl.back = mode === "multiply" ? "#fff" : "#000";
      if (u >= 0.5) { wl.op = 1 - (u - 0.5) * 2; return ya ? B : A; }
      g.clearRect(0, 0, W, H);
      g.globalAlpha = u * 2;
      g.drawImage(ya ? B : A, 0, 0);
      g.globalAlpha = 1;
      return F.c;
    }
    if (ya || yb) g.clearRect(0, 0, W, H);
    g.globalAlpha = yb && mode === "fade" ? 1 - xf : 1;   // fading to the video: A goes see-through
    g.drawImage(A, 0, 0);
    g.globalAlpha = 1;
    if (mode === "fade") {
      g.globalAlpha = xf;
      g.drawImage(B, 0, 0);
    } else if (mode === "wipe") {           // a hard edge across the screen, lit
      var ex = Math.round(xf * W);
      if (yb) g.clearRect(ex, 0, W - ex, H);
      g.drawImage(B, ex, 0, W - ex, H, ex, 0, W - ex, H);
      g.fillStyle = "rgba(255,255,255," + (0.4 + 0.5 * a.kick).toFixed(3) + ")";
      g.fillRect(ex, 0, 1, H);
    } else if (mode === "split") {          // a slanted split that leans with the beat
      var lean = H * 0.6 * Math.sin(a.beat * Math.PI / 4), x0 = xf * (W + H * 0.6) - H * 0.3;
      g.save();
      g.beginPath();
      g.moveTo(x0 - lean / 2, 0);
      g.lineTo(W, 0);
      g.lineTo(W, H);
      g.lineTo(x0 + lean / 2, H);
      g.closePath();
      g.clip();
      if (yb) g.clearRect(0, 0, W, H);
      g.drawImage(B, 0, 0);
      g.restore();
    } else {                                // a blend: A, then A blended with B, then B
      var m = M.g;
      m.globalCompositeOperation = "source-over";
      m.drawImage(A, 0, 0);
      m.globalCompositeOperation = mode;
      m.drawImage(B, 0, 0);
      m.globalCompositeOperation = "source-over";
      if (xf < 0.5) { g.globalAlpha = xf * 2; g.drawImage(M.c, 0, 0); }
      else { g.drawImage(M.c, 0, 0); g.globalAlpha = (xf - 0.5) * 2; g.drawImage(B, 0, 0); }
    }
    g.globalAlpha = 1;
    return F.c;
  }

  // src onto the screen, folded into k mirrored segments (0: as it is). Spliced (under: the other deck), the
  // segments take turns: one shows the mix, the next the other deck, each mirrored as ever (2 way: left and right;
  // 4 way: a chequerboard of the quarters; 6 and 8 way: the wedges in turn).
  function mirrored(src, k, a, under) {
    if (!k) { cx.drawImage(src, 0, 0); return; }
    var w2 = W / 2, h2 = H / 2, i;
    if (k === 2 || k === 4) {
      var qw = w2, qh = k === 4 ? h2 : H;
      for (i = 0; i < k; i++) {
        cx.save();
        cx.translate(i & 1 ? W : 0, i & 2 ? H : 0);
        cx.scale(i & 1 ? -1 : 1, i & 2 ? -1 : 1);
        cx.drawImage(under && ((i ^ (i >> 1)) & 1) ? under : src, 0, 0, qw, qh, 0, 0, qw, qh);
        cx.restore();
      }
      return;
    }
    var wedge = Math.PI * 2 / k, R = Math.hypot(W, H) / 2, spin = a.beat * Math.PI / 32;
    // A wedge copies the slice of the picture between angles spin and spin + wedge. The picture only reaches the
    // screen's corner (R) from its centre in some directions (a slice pointing up leaves it at H / 2), so where it
    // would stop short mirrored copies of it go on past its edges (no seam), down and up, or left and right.
    var needX = false, needY = false, j, ang;
    for (j = 0; j <= 4; j++) {
      ang = spin + wedge * j / 4;
      if (w2 < R * Math.abs(Math.cos(ang))) needX = true;
      if (h2 < R * Math.abs(Math.sin(ang))) needY = true;
    }
    var put = function (img) {
      var d;
      cx.drawImage(img, -w2, -h2);
      for (d = -1; d <= 1; d += 2) {
        if (needY) { cx.save(); cx.translate(0, d * h2); cx.scale(1, -1); cx.translate(0, -d * h2); cx.drawImage(img, -w2, -h2); cx.restore(); }
        if (needX) { cx.save(); cx.translate(d * w2, 0); cx.scale(-1, 1); cx.translate(-d * w2, 0); cx.drawImage(img, -w2, -h2); cx.restore(); }
      }
    };
    for (i = 0; i < k; i++) {
      cx.save();
      cx.translate(w2, h2);
      // an odd wedge is flipped about its far edge, so that flipped it still lands on its own sector, not the last one's
      cx.rotate((i & 1 ? i + 1 : i) * wedge + spin);
      if (i & 1) cx.scale(1, -1);
      cx.beginPath();
      cx.moveTo(0, 0);
      cx.arc(0, 0, R, -0.01, wedge + 0.01);
      cx.closePath();
      cx.clip();
      cx.rotate(-spin);
      put(under && (i & 1) ? under : src);
      cx.restore();
    }
  }

  // The beat while Move is stopped (someone playing pads, or a tune through it, with no transport): it follows the
  // kicks, so the strobe and everything else on the beat land with the music. The tempo is the one most of the
  // last kicks' intervals agree on, folded into 80-160 bpm (Move's own tempo, if it is that, or double or half);
  // each kick pulls the beat half way onto it, smoothly. With no kicks for 4 s it eases back to Move's tempo.
  // Better than the kicks: the beat the module's tempo tracker (aubio) hears, which the service keeps as a grid
  // (st.heard). While there is one the beat follows it instead, its count and all, easing onto it.
  function kickTime(f, seen) {                // the kick's own time: the first frame that counted it
    var at = f[0];
    for (var i = frames.length - 1; i >= 0 && frames[i][0] >= f[0] - 300; i--)
      if (frames[i][0] <= f[0] && frames[i][4] > seen) at = frames[i][0];
    return at;
  }
  function kickAt(at) {
    if (kickTs.length && at - kickTs[kickTs.length - 1] < 150) return;   // the same kick, or a flam
    kickTs.push(at);
    if (kickTs.length > 13) kickTs.shift();
    if (heardRun()) return;                   // the tracker's beat leads
    var c = kickTempo();
    if (c) setPer(fbPer + (c - fbPer) * 0.35, at);
    var b = (at - fb0) / fbPer, e = b - Math.round(b);
    if (Math.abs(e) < 0.4) fbErr = 0.5 * e * fbPer;   // let in over a moment (freeBeat): the beat never jumps
  }
  function heardRun() { var h = st.heard; return !!(h && h.run && h.bpm > 0); }
  function moveBeatMs() { return st.grid && st.grid.bpm > 0 ? 60000 / st.grid.bpm : 500; }
  function setPer(p, at) { var b = (at - fb0) / fbPer; fbPer = p; fb0 = at - b * p; }   // the beat goes on from where it is
  function kickTempo() {
    var iv = [], i, j, best = 0, votes = 0, mv = moveBeatMs();
    for (i = 1; i < kickTs.length; i++) {
      var d = kickTs[i] - kickTs[i - 1];
      if (d < 150 || d > 3000) continue;
      while (d < 375) d *= 2;
      while (d >= 750) d /= 2;
      iv.push(d);
    }
    for (i = 0; i < iv.length; i++) {
      var n = 0, sum = 0;
      for (j = 0; j < iv.length; j++) if (Math.abs(iv[j] - iv[i]) < iv[i] * 0.04) { n++; sum += iv[j]; }
      if (n > votes) { votes = n; best = sum / n; }
    }
    if (votes < 4) return 0;
    for (var k = 0.5; k <= 2; k *= 2) if (Math.abs(mv * k - best) < best * 0.04) return mv * k;
    return best;
  }
  function freeBeat(tv, dt) {
    if (heardRun()) {
      setPer(60000 / st.heard.bpm, tv);
      var d = (tv - fb0) / fbPer - (tv - st.heard.b0) / fbPer;
      fb0 += Math.round(d) * fbPer;           // the count, at once (the picture's phase doesn't move)...
      fbErr = st.heard.b0 - fb0;              // ...and the phase, over a moment
    }
    var c = fbErr * (1 - Math.exp(-dt / 120));
    fb0 += c;
    fbErr -= c;
    if (!heardRun() && (!kickTs.length || tv - kickTs[kickTs.length - 1] > 4000)) setPer(fbPer + (moveBeatMs() - fbPer) * (1 - Math.exp(-dt / 2000)), tv);
    return (tv - fb0) / fbPer;
  }

  // ---------------------------------------------------------------- kicks on time
  // A kick heard is always late: the sound has to be measured, sent and drawn, and the TV adds its own lag. But most
  // music's next kick is no surprise. Where there is a beat (Move's, or the tracker's) the page keeps which beats
  // had a kick, and how far off the beat they sit; one is due where the last four beats all had one, or where
  // the same beat of the last two bars did. It is drawn when the TV should show it (tv: ahead by the TV's lag),
  // and the kick itself, when it is heard, isn't drawn again. If it doesn't come (a fill, a breakdown), that was one
  // pulse too many: everything learned is dropped, and kicks are drawn as they are heard until they are steady again.
  var KICK_NEAR = 45, onBeat = [], due = [], beatDone = -1e9, kickOff = 0, kickHow = 0.8, kickGrid = 0, gridB = 0, dueAt = -1e9;
  function kicksForget() { onBeat = []; due = []; beatDone = -1e9; }
  function hadKick(i) {
    for (var j = onBeat.length - 1; j >= 0; j--) if (onBeat[j].i === i && Math.abs(onBeat[j].o - kickOff) < KICK_NEAR) return true;
    return false;
  }
  function kickDue(i) {
    var n = Math.max(1, st.bar || 4), j, all = true;
    function had(k) { return hadKick(k) || due.indexOf(k) >= 0; }   // (or it is on its way: drawn, not heard yet)
    for (j = 1; j <= 4; j++) all = all && had(i - j);
    return all || had(i - n) && had(i - 2 * n);
  }
  function kicks(f, t, tv) {                  // how strong a kick to draw now, 0 none; f: the newest frame
    var which = st.grid.run && st.grid.bpm > 0 ? 1 : heardRun() ? 2 : 0, g = which === 1 ? st.grid : st.heard, out = 0;
    var per = which ? 60000 / g.bpm : 0, b = which ? (t - g.b0) / per : 0, i, x, o;
    if (which !== kickGrid || Math.abs(b - gridB) > 2 || f[4] < kickSeen) kicksForget();   // another beat, or it jumped
    kickGrid = which;
    gridB = b;
    if (kickSeen >= 0 && f[4] > kickSeen) {   // one heard
      var at = kickTime(f, kickSeen);
      out = Math.min(1, 0.5 + f[5] / 255);
      kickAt(at);
      if (which) {
        x = (at - g.b0) / per;
        i = Math.round(x);
        o = (x - i) * per;
        if (Math.abs(x - i) < 0.2) {
          onBeat.push({ i: i, o: o });
          if (onBeat.length > 24) onBeat.shift();
          var os = onBeat.slice(-9).map(function (k) { return k.o; }).sort(function (p, q) { return p - q; });
          kickOff = os[os.length >> 1];
          kickHow += (out - kickHow) * 0.25;
          if (due.indexOf(i) >= 0 && Math.abs(o - kickOff) < KICK_NEAR) out = 0;   // it was drawn when it was due
          beatDone = Math.max(beatDone, i);
        }
      }
    }
    kickSeen = f[4];
    if (!which) return out;
    due = due.filter(function (k) { return !hadKick(k); });
    for (i = 0; i < due.length; i++) if (f[0] > g.b0 + due[i] * per + kickOff + KICK_NEAR + 15) { kicksForget(); break; }   // it never came
    x = (tv - kickOff - g.b0) / per;
    i = Math.floor(x);
    if (i > beatDone && (x - i) * per < 60 && kickDue(i)) {
      due.push(i);
      beatDone = i;
      dueAt = t;
      out = Math.max(out, kickHow);
    }
    return out;
  }

  // ---------------------------------------------------------------- following Move's tracks (sidecar/tracks.go)
  // Each track has a light of its own along the foot of the picture, in its colour, as strong as its fader: a mute
  // puts it out, a solo leaves only that one, and one coming back blooms. The picture leans to a colour (the soloed
  // or the selected track's, or with st.follow 2 the key's: neighbours on the circle of fifths are neighbours in
  // colour), and calms down as tracks go. It knows the settings, not each track's sound: the lights move with the
  // mix's bass, middle, top and all of it. Not over Web Video (the canvas is see-through there).
  // Move says a colour as an index; these are Ableton's 70, as Live numbers them.
  var TRACK_COLOURS = ("ff94a6ffa529cc9927f7f47cbffb001aff2f25ffa85cffe88bc5ff5480e492a7ffd86ce4e553a0ffffff" +
    "ff3636f66c0399724bfff03487ff673dc30000bfaf19e9ff10a4ee007dc0886ce4b677c6ff39d4d0d0d0" +
    "e2675affa374d3ad71edffaed2e498bad0749bc48dd4fde1cdf1f8b9c1e3cdbbe4ae98e5e5dce1a9a9a9" +
    "c6928bb7825699836abfba69a6be007db04d88c2ba9bb3c485a5c28393cca595b5bf9fbebc71967b7b7b" +
    "af3333a95131724f41dbc30085961f539f310a9c8e2363841a2f962f52a2624bada34badcc2e6e3c3c3c").match(/.{6}/g);
  var tk = [0, 1, 2, 3].map(function () { return { lv: 1, on: true, pop: 0 }; }), lean = null;
  function trackHSL(col, i) {                 // [hue, saturation %]: its colour, clear enough for a light
    var x = TRACK_COLOURS[col], n = parseInt(x || "", 16);
    if (!x) return [[0, 45, 130, 215][i], 90];
    var r = n >> 16, g = n >> 8 & 255, b = n & 255, hi = Math.max(r, g, b), lo = Math.min(r, g, b), d = hi - lo;
    if (d < 20) return [0, 0];
    var h = hi === r ? (g - b) / d : hi === g ? 2 + (b - r) / d : 4 + (r - g) / d;
    return [(h * 60 + 360) % 360, Math.max(75, Math.round(100 * d / hi))];
  }
  function followed(a, dt) {                  // before the decks draw: the levels eased, and the energy with them
    var T4 = st.tracks, on = st.follow > 0 && T4 && !st.listen, sum = 0;   // (the line input isn't Move's tracks)
    for (var i = 0; i < 4; i++) {
      var want = on ? T4.lv[i] / 100 : 1, l = tk[i];
      if (on && want > 0.02 && !l.on) l.pop = 1;
      l.on = want > 0.02;
      l.lv = ease(l.lv, want, dt * 0.4);
      l.pop *= Math.exp(-dt / 350);
      sum += l.lv;
    }
    if (on) a.e *= 0.45 + 0.55 * Math.min(1, sum / 3);
  }
  function trackLights(a) {
    var T4 = st.tracks, i, c, solo = -1, n = 0;
    for (i = 0; i < 4; i++) if (T4.lv[i] > 0) { n++; solo = i; }
    var who = n === 1 ? solo : T4.sel;
    c = st.follow === 2 ? (T4.root >= 0 ? [(T4.root * 7 % 12) * 30, 85] : null) : who >= 0 ? trackHSL(T4.col[who], who) : null;
    if (c && c[1] > 0) {                      // the lean, turning the short way round
      if (!lean) lean = c.slice();
      lean[0] = (lean[0] + ((c[0] - lean[0] + 540) % 360 - 180) * (1 - Math.exp(-a.dt / 0.4)) + 360) % 360;
      cx.globalCompositeOperation = "color";
      cx.globalAlpha = n === 1 ? 0.85 : 0.7;
      cx.fillStyle = "hsl(" + lean[0].toFixed(0) + "," + c[1] + "%,50%)";
      cx.fillRect(0, 0, W, H);
    }
    cx.globalCompositeOperation = "lighter";
    cx.globalAlpha = 1;
    var move = [Math.max(a.bass * 0.7, a.kick), a.mid, a.high, (a.bass + a.mid + a.high) / 3];
    for (i = 0; i < 4; i++) {
      var l = tk[i], al = l.lv * (0.25 + 0.4 * move[i]) + (st.noflash ? 0 : 0.35 * l.pop);
      if (al < 0.02) continue;
      c = trackHSL(T4.col[i], i);
      var x = W * (i + 0.5) / 4, y = H * 1.02, r = H * (0.16 + 0.22 * l.lv + 0.1 * move[i] + 0.2 * l.pop);
      var gr = cx.createRadialGradient(x, y, 0, x, y, r), hs = "hsla(" + c[0].toFixed(0) + "," + c[1] + "%,";
      gr.addColorStop(0, hs + "62%," + Math.min(1, al).toFixed(3) + ")");
      gr.addColorStop(1, hs + "45%,0)");
      cx.fillStyle = gr;
      cx.fillRect(x - r, y - r, 2 * r, r);
    }
    cx.globalCompositeOperation = "source-over";
  }

  // ---------------------------------------------------------------- no flashing (st.noflash)
  // For people sensitive to it: no strobe (nor the pad's), white flash, negative, punch or flick; the kick and the pads
  // reach the scenes at half strength; and what still changes suddenly is spread over a few frames, each one mixed
  // with the last. It isn't a promise: a scene's own patterns, or a video's, aren't measured.
  var SOFT = {};
  function soften(a) {
    if (!SOFT.c || SOFT.c.width !== W || SOFT.c.height !== H) { layer(SOFT); SOFT.g.drawImage(cv, 0, 0); return; }
    cx.globalCompositeOperation = "source-over";
    cx.globalAlpha = Math.pow(0.6, clamp(a.dt * 30, 0.25, 4));
    cx.drawImage(SOFT.c, 0, 0);
    cx.globalAlpha = 1;
    SOFT.g.drawImage(cv, 0, 0);
  }

  var fxOn = false;                          // effect pads held: what they cost isn't the scenes' to pay for with pixels
  var hueNow = -1;
  var lite = false, drawn = false;           // lite: this frame drew nothing (black, frozen): not a measure of the device

  function draw(t, dt) {
    var tv = t + st.delay;                    // what the TV shows when this frame reaches the screen
    needBuf(t);
    buf += clamp(bufTo - buf, -dt * 0.01, dt * 0.3);   // (never so fast that what it plays would go back)
    var f = frameAt(t - buf), fresh = PIN ? f : frameAt(t), i;
    var want = f ? [f[1] / 255, f[2] / 255, f[3] / 255] : [0, 0, 0];
    for (i = 0; i < 3; i++) lv[i] = ease(lv[i], want[i], dt);
    var kickNew = false;
    kick *= Math.exp(-dt / 160);
    if (fresh) {
      var struck = kicks(fresh, t, tv);
      if (struck) { kickNew = true; kick = Math.max(kick, struck); }
    }
    // The bands the scenes get: each against its own last few seconds (as MilkDrop's 1.0 is the song's own level),
    // half and half with the level as it is. In a full mix the bass sits near the top and pumps a few dB: against
    // its own average and spread that moves the picture as much as a bassline alone does.
    var ka = 1 - Math.exp(-dt / 5000);
    for (i = 0; i < 3; i++) {
      avg[i] += (lv[i] - avg[i]) * ka;
      dev[i] += (Math.abs(lv[i] - avg[i]) - dev[i]) * ka;
      band[i] = clamp(0.5 * lv[i] + 0.5 * clamp(0.5 + 0.25 * (lv[i] - avg[i]) / Math.max(0.03, dev[i]), 0, 1), 0, 1);
    }
    var hitNew = false;                       // a hit of the middle band (a snare, a clap; a roll is many)
    if (fresh && fresh.length > 6) { if (hitSeen >= 0 && fresh[6] > hitSeen) hitNew = true; hitSeen = fresh[6]; }
    while (moms.length && moms[0].at <= t - buf) mo = moms.shift();
    while (waves.length && waves[0].at <= t - buf) wave = waves.shift();

    if (st.flash) { BARE.held = false; shake(0); return drawFlash(tv); }
    big.textContent = "";
    var fx = st.fx || {};
    lite = false;
    if (fx.black) {                           // a pad held: the TV goes black, nothing else drawn
      lite = true;
      BARE.held = false;
      cx.globalCompositeOperation = "source-over";
      cx.globalAlpha = 1;
      cx.fillStyle = "#000";
      cx.fillRect(0, 0, W, H);
      webSync(web.on, null);              // (the video plays on under the black)
      shake(0);
      return;
    }
    if (fx.freeze && drawn) { lite = true; webSync(web.on, null); shake(0); strobeStep(false); return; }   // the last frame stays

    // the finger: followed closely while it's down, so it feels held; it isn't down if the phone went quiet
    var down = finger.on && t - finger.at < 2500, fk = 1 - Math.exp(-dt / (down ? 90 : 250));
    mx += (clamp(finger.x / 500 - 1, -1, 1) - mx) * fk;
    my += (clamp(finger.y / 500 - 1, -1, 1) - my) * fk;
    mt += ((down ? 1 : 0) - mt) * (1 - Math.exp(-dt / (down ? 80 : 400)));

    var lk = st.look || LOOK, b = beatAt(tv), run = b >= 0;
    if (!run) b = freeBeat(tv, dt);           // Move stopped: the beat from the kicks heard
    // the colour knob as it is, but a show's jump to another colour turns there in about a second, the short way round
    var hueTo = lk.hue || 0;
    if (!(lk.show > 0) || hueNow < 0) hueNow = hueTo;
    else hueNow = (hueNow + ((hueTo - hueNow + 150) % 100 - 50) * (1 - Math.exp(-dt / 350)) + 100) % 100;
    if (Math.abs(hueNow - hueTo) < 0.3) hueNow = hueTo;
    var a = { t: tv / 1000, dt: dt / 1000, beat: b, ph: b - Math.floor(b), bar: st.bar || 4, bpm: run ? st.grid.bpm : 60000 / fbPer,
              bass: band[0], mid: band[1], high: band[2], lvl: lv, kick: kick, kickNew: kickNew, e: clamp(lk.energy / 100, 0, 1),
              hue: hueNow / 100 * 360, tinted: hueNow > 0, run: run, u: W / 320, p: st.paramAuto ? 0 : clamp((lk.param || 0) / 100, 0, 1),
              mx: mx, my: my, mt: mt, pads: [], padNew: [], wave: wave && t - buf - wave.at < 300 ? wave.w : null,
              milk: st.milk || "", milkCue: st.cue ? st.cue.milk : "", milkFrom: st.milkFrom || "", trans: st.trans | 0, milkKeep: st.milkKeep, milkSkip: st.milkSkip | 0, milkHow: st.milkHow | 0, vj: lk.show > 0, noflash: !!st.noflash, yt: web.id && !web.bad && web.live ? web.id : "",
              ytWait: !!(web.id && !web.bad && !web.live), ytNote: web.bad };
    var pn = performance.now(), soft = st.noflash ? 0.5 : 1;
    padNew.forEach(function (h) { if (pn - h.at < 400) a.padNew.push({ x: h.x, y: h.y, col: h.col, v: h.v * soft, from: h.from }); });
    padNew = [];
    for (i in pads) if (pads[i].v > 0 && pn - pads[i].at < 30000)   // (longer: its release was lost)
      a.pads.push({ x: ((i & 7) + 0.5) / 8, y: 1 - ((i >> 3) + 0.5) / 4, col: i & 7, v: pads[i].v / 127 * soft });
    followed(a, dt);
    if (st.noflash) a.kick *= 0.5;
    var xf = crossfade(lk, tv), wv = WEBI >= 0 && (sceneOf(lk.a) === WEBI || sceneOf(lk.b) === WEBI);
    var vj = moment(a, lk, t, hitNew);
    if (st.noflash) { vj.flash = vj.flick = vj.shake = 0; vj.strobe = false; }
    if (vj.flick && !wv) xf = vj.flick > 0 ? 1 : 0;   // the Virtual VJ flicks the crossfader (both decks drawn)
    var wa = WEBI >= 0 && sceneOf(lk.a) === WEBI && xf < 0.999, wb = WEBI >= 0 && sceneOf(lk.b) === WEBI && xf > 0.001;
    web.on = wa || wb;
    for (i = evs.length - 1; i >= 0; i--) {     // hits whose beat has come: to the scenes on show
      var v = evs[i];
      if (tv < v.at) continue;
      evs.splice(i, 1);
      if (tv - v.at > 1000) continue;           // long gone (the page was away)
      var h = { x: v.x, y: v.y, v: Math.max(0, Math.min(1, v.vel / 127)), col: Math.max(0, Math.min(7, Math.floor(v.x * 8))),
                row: Math.max(0, Math.min(3, Math.floor(v.y * 4))), t0: v.at / 1000, path: v.path, len: (v.len || 0) / 1000, tap: !!v.tap };   // (path, tap: the show's, a finger's stroke or tap: strokes.go, taps.go)
      var hp = pads[(3 - h.row) * 8 + h.col];
      h.live = !v.path && !v.tap && !!hp && pn - hp.at < 2500;       // a hand on the Move, not the show's: a scene you touch has answered it already
      if (st.noflash) h.v *= 0.5;
      if (xf < 0.999) give(decks[0], lk.a, h);
      if (xf > 0.001) give(decks[1], lk.b, h);
    }
    var splice = lk.kal >= SPLICE && sceneOf(lk.a) !== WEBI && sceneOf(lk.b) !== WEBI;   // both decks drawn: the one mostly hidden fills every other segment
    var tr = clamp(lk.trails / 100, 0, 1), k = MIRRORS[lk.kal] || 0;
    // One scene that paints its whole picture each frame (scenes.js `whole`), with nothing done to it after: straight
    // onto the screen's canvas, two copies of the picture fewer.
    var solo = splice || vj.flick || wa || wb || tr > 0.01 || k ? -1 : xf <= 0.001 ? 0 : xf >= 0.999 ? 1 : -1;
    if (solo >= 0) { ready(decks[solo], solo ? lk.b : lk.a); if (!(SC[decks[solo].i] || {}).whole) solo = -1; }
    if (solo >= 0) {
      var keep = decks[solo].g;
      cx.globalAlpha = 1;
      cx.globalCompositeOperation = "source-over";
      decks[solo].g = cx;
      deck(decks[solo], solo ? lk.b : lk.a, a);
      decks[solo].g = keep;
    } else {
      if (xf < 0.999 || splice || vj.flick) deck(decks[0], lk.a, a);
      if (xf > 0.001 || splice || vj.flick) deck(decks[1], lk.b, a);
    }
    var ya = wa && !!a.yt, yb = wb && !!a.yt, see = ya || yb;   // see: the canvas is see-through in places
    var src = solo >= 0 ? null : mix(lk, xf, a, ya, yb, wa || wb ? null : changing(lk, tv));

    cx.globalAlpha = 1;
    cx.globalCompositeOperation = "source-over";
    webSync(web.on, a);
    if (tr > 0.01) {                          // video feedback: the last frame, a little bigger and turned, under this one
      if (see) T.g.clearRect(0, 0, W, H);
      T.g.drawImage(cv, 0, 0);
      cx.fillStyle = "#000";
      if (see) cx.clearRect(0, 0, W, H); else cx.fillRect(0, 0, W, H);
      cx.save();
      cx.translate(W / 2, H / 2);
      var step = clamp(a.dt * 30, 0.25, 4);   // (a 30 fps frame's worth: the same trails at 60 fps)
      cx.rotate(0.006 * tr * Math.sin(a.t * 0.13) * step);
      var z = Math.pow(1 + 0.03 * tr * (0.5 + a.e), step);
      cx.scale(z, z);
      cx.globalAlpha = Math.pow(0.5 + 0.45 * tr, step);
      cx.drawImage(T.c, -W / 2, -H / 2);
      cx.restore();
      cx.globalAlpha = 1;
      cx.globalCompositeOperation = "lighten";
    } else if (see) cx.clearRect(0, 0, W, H);
    if (src) mirrored(src, k, a, splice ? decks[xf < 0.5 ? 1 : 0].c : null);
    cx.globalCompositeOperation = "source-over";
    if (st.follow > 0 && st.tracks && !see) trackLights(a);
    fxOn = !see && !!self.TVEffect && self.TVEffect(fx.held, cx, cv, W, H, a);   // (before the flashes, so a stutter can't hold one)
    if ((SHOW_PUNCH[lk.show | 0] || 0) > 0 && !see && !st.noflash) showPunch(a, SHOW_PUNCH[lk.show | 0], STROBE_FILL[lk.show | 0]);
    if (!see) reactions(a, vj);
    burst.on = vj.strobe && vj.fast && !see;
    shake(see ? 0 : vj.shake);
    if (st.noflash && !see) soften(a); else SOFT.c = null;
    strobeStep(true);
    drawn = true;
  }

  // Strobes: never more than 3 flashes a second (the limit broadcasters and WCAG hold to for people sensitive to
  // flashing): 8ths up to 90 bpm, quarters up to 180, every other beat above. And never seconds of them: a burst is
  // one bar, and at most one starts every STROBE_COOL ms, in the shows that have one (the tables below; the pads are
  // the player's own hand: strobeOn() below).
  // Once the player has unlocked the fast strobe, the Virtual VJ presses it too: the same bursts and the same budget,
  // but as the player has set it, in every show but Chill: on a drop, and at the end of every 32 bars (two beats in a
  // groove, a bar at a peak). The player's own strobing counts as one, so the VJ's never comes right after it.
  var STROBE_COOL = 45000;
  var STROBE_DROP = [0, 1, 0, 1, 0, 0];    // the bar after a drop strobes: Techno, Rave (House and Rock only flash once)
  var STROBE_BUILD = [0, 0, 0, 1, 0, 0];   // Rave: the last bar of a build strobes too, and goes on into the drop's
  var STROBE_FILL = [0, 1, 0, 0, 0, 0];    // Techno: the phrase fill (the last two beats of every 32 bars, if it is a peak)
  var burst = { at: -1e9, until: 0, drop: 0, build: false, buildAt: -1e9, fillBar: -1e9, fillOn: false, on: false };   // on: the Virtual VJ presses the fast one
  function flashRate(bpm) { return bpm <= 90 ? 2 : bpm <= 180 ? 1 : 0.5; }   // flashes a beat
  function pulse(a, ms) {                   // on for ms of each flash's period (at most 40% of it)
    var r = flashRate(a.bpm), x = a.beat * r;
    return x - Math.floor(x) < Math.min(0.4, ms * a.bpm * r / 60000);
  }

  // The strobe, held (the Move's pads, the phone page): white on the beat's flashes, as often as flashRate() says; or as it
  // is set (sidecar/strobe.go), for a player who said yes to the warning (fast): flashes a beat, quarters to
  // 32nds, or so many a second, up to what a club's strobe does (25). That takes in the 10 to 25 a second most likely to
  // set off a seizure, so it is never the default, and no flashing turns it off. The Virtual VJ presses it too, seldom. A
  // tempo too fast for the one picked gets the next one down. Without the yes, no two flashes start within 330 ms.
  // 17 a second doesn't fit in 30 pictures a second, so the strobe goes by the screen's refresh, not by the picture: a
  // copy of the picture without it is kept (BARE), and the flash and the copy take turns on the refreshes in between (it
  // strobes over a frozen picture too). A fast flash is a fixed number of refreshes, so all are as bright, and there
  // is always one without it between two.
  var STROBE_FAST = [0, 1, 2, 3, 4, 6, 8], STROBE_HZ = 7, STROBE_TOP = 25;
  var STROBE_COLOURS = ["#fff", "#ff1818", "#ff9a00", "#00ff50", "#1838ff", "#ff20c8", "#000"];   // and one more: the coloured ones in turn (ui.js STROBE_COLOURS)
  var STROBE = { rate: 0, hz: 100, colour: 0, shape: 0, pattern: 0, length: 35, level: 100, fast: false };
  var BARE = { held: false, white: false };
  // n: the flash it is at; left: refreshes still to go in it; was: on in the last refresh; at: when it began; count: of
  // all flashes; b0: the beat it was pressed on; ph: how many flashes since then, by Hz; t: when it last looked
  var fl = { n: 0, left: 0, was: false, at: -1e9, count: 0, b0: 0, ph: 0, t: 0 };
  function strobeRate(i, bpm) {
    for (; i > 0; i--) if (STROBE_FAST[i] * bpm / 60 <= STROBE_TOP) return STROBE_FAST[i];
    return 0;
  }
  function strobeSet() {                    // locked: the plain one, as bright as it is set
    if (st.strobe && st.strobe.fast) return st.strobe;
    STROBE.level = st.strobe ? st.strobe.level : 100;
    return STROBE;
  }
  function between() { return fpsWanted() !== 30; }   // (the recorder takes 30 pictures a second: what is in between would be lost)
  // the build: from a slow one it doubles every two beats, up to r
  function climb(r, least, step) { return r / Math.pow(2, Math.max(0, Math.floor(Math.log2(r / least) + 1e-6) - step)); }
  function strobeOn(press) {                // is it on in this refresh; press: just pressed
    var sb = strobeSet(), fast = !!sb.fast, t = performance.now(), tv = now() + st.delay;
    var run = st.grid.run && st.grid.bpm > 0, bpm = run ? st.grid.bpm : 60000 / fbPer, b = run ? beatAt(tv) : (tv - fb0) / fbPer;
    if (press) { fl.b0 = Math.floor(b); fl.ph = 0; fl.t = t; }
    var beats = Math.abs(Math.floor(b) - fl.b0), step = sb.pattern === 2 ? Math.floor(beats / 2) : 99, r, x, every;
    if (sb.rate === STROBE_HZ) {
      r = climb(clamp(sb.hz / 10, 1, STROBE_TOP), 1.5, step);
      x = fl.ph += Math.min(t - fl.t, 200) * r / 1000;
      every = 1000 / r;
    } else {
      r = fast ? strobeRate(Math.min(sb.rate | 0, STROBE_FAST.length - 1), bpm) : 0;
      r = r ? climb(r, 1, step) : flashRate(bpm);
      x = b * r;
      every = 60000 / (bpm * r);
    }
    fl.t = t;
    var n = Math.floor(x), late = (x - n) * every;
    if (press) fl.n = late < 110 ? n - 1 : n;         // (on the beat; one just begun still counts)
    if (n !== fl.n && !fl.was) {
      if (fast || t - fl.at >= 330) {
        fl.n = n;
        if (sb.pattern === 1 ? !(beats & 1) : sb.pattern !== 3 || chance(n) < 0.55) {
          var ref = between() ? 1000 / hz : FRAME_MS, long = Math.min(110, 0.35 * every) * sb.length / 35;
          fl.left = Math.max(1, Math.min(Math.round(long / ref), Math.floor(every / ref) - 1));
          fl.at = t;
          fl.count++;
        }
      } else if (late > 110) fl.n = n;                // (too soon after the last, and by now off the beat)
    }
    return fl.was = fl.left-- > 0;
  }
  function chance(n) { var x = Math.sin(n * 12.9898) * 43758.5453; return x - Math.floor(x); }
  function flashNow(plain) {                // one flash over the picture, in its colour and shape (plain: over black, so not one made of the picture)
    var sb = strobeSet(), c = fl.count, shape = plain && sb.shape >= 3 ? 0 : sb.shape, x, y;
    var colour = STROBE_COLOURS[sb.colour] || STROBE_COLOURS[1 + c % 5], level = clamp(sb.level / 100, 0.1, 1);
    if (shape >= 3 && colour === "#000") colour = "#fff";      // (the negative by black would be nothing)
    if (shape === 4) return starkly(colour, c & 1, level);
    cx.globalCompositeOperation = shape === 3 ? "difference" : "source-over";
    cx.globalAlpha = level;
    cx.fillStyle = colour;
    if (shape === 1) cx.fillRect(c & 1 ? W >> 1 : 0, 0, W - (W >> 1), H);
    else if (shape === 2) {
      for (y = 0; y < 3; y++) for (x = (y + c) & 1; x < 6; x += 2)
        cx.fillRect(Math.round(x * W / 6), Math.round(y * H / 3), Math.ceil(W / 6), Math.ceil(H / 3));
    } else cx.fillRect(0, 0, W, H);
    cx.globalAlpha = 1;
    cx.globalCompositeOperation = "source-over";
  }
  // The picture in black and white, nothing in between (or in black and the colour), or that negative: its greys, times 3.3
  // and cut off, then the top 40% of that spread out, so what is lighter than about a quarter comes out white.
  function starkly(colour, negative, level) {
    cx.globalAlpha = 1;
    [["color", "#808080"], ["color-dodge", "#b3b3b3"], ["color-burn", "#666"], ["difference", negative ? "#fff" : ""], ["multiply", colour === "#fff" ? "" : colour]].forEach(function (p) {
      if (!p[1]) return;
      cx.globalCompositeOperation = p[0];
      cx.fillStyle = p[1];
      cx.fillRect(0, 0, W, H);
    });
    cx.globalCompositeOperation = "source-over";
    if (level < 1) {
      cx.globalAlpha = 1 - level;
      cx.drawImage(BARE.c, 0, 0);
      cx.globalAlpha = 1;
    }
  }
  function strobeStep(fresh) {              // fresh: a new picture was just drawn
    var held = st.fx && st.fx.strobe, on = !st.noflash && (held || burst.on && performance.now() < burst.until), press = !BARE.held;
    if (held) burst.at = performance.now();
    if (fresh) BARE.white = false;
    if (!on) {
      if (BARE.held && BARE.white) bare();  // (let go over a frozen picture)
      BARE.held = BARE.white = fl.was = false;
      fl.left = 0;
      return;
    }
    if (fresh || press) {
      if (!BARE.c || BARE.c.width !== W || BARE.c.height !== H) layer(BARE);
      BARE.g.clearRect(0, 0, W, H);         // (see-through where a web video shows)
      BARE.g.drawImage(cv, 0, 0);
      BARE.held = true;
    }
    var w = strobeOn(press);
    var sb = strobeSet(), alone = !!(held && st.fx.only && sb.fast && sb.colour !== 6);   // (black flashes on black would be nothing: over the picture, then)
    if (alone || sb.shape === 5) {          // dark in between, not the picture
      if (fresh || press || w !== STILL.on || alone !== STILL.alone) { if (alone) strobeAlone(w); else stopMotion(w); }
      STILL.on = w;
      STILL.alone = alone;
      BARE.white = true;                    // (the picture has to be put back)
      return;
    }
    STILL.on = null;
    if (w === BARE.white) return;
    if (w) flashNow(); else bare();
    BARE.white = w;
  }
  // The strobe alone, no visuals (a colour pad held on the Move): its flashes in the dark, as a coloured strobe in a club.
  function strobeAlone(w) {
    cx.globalCompositeOperation = "source-over";
    cx.globalAlpha = 1;
    cx.fillStyle = "#000";
    cx.fillRect(0, 0, W, H);
    if (w) flashNow(true);
  }
  // Stop motion, as a strobe does it to a dancer in a dark room: black, and in each flash the picture as it was when the
  // flash began, held still (the picture goes on behind it, so the next one has moved on). In a colour, if one is picked.
  var STILL = { on: null, n: -1, alone: false };   // on: what shows (a flash or a still, or black; null: neither); alone: strobeAlone()'s; n: the flash the still is of
  function stopMotion(w) {
    var sb = strobeSet(), colour = STROBE_COLOURS[sb.colour] || STROBE_COLOURS[1 + fl.count % 5];
    if (w && (STILL.n !== fl.count || !STILL.c || STILL.c.width !== W || STILL.c.height !== H)) {
      if (!STILL.c || STILL.c.width !== W || STILL.c.height !== H) layer(STILL);
      STILL.g.clearRect(0, 0, W, H);
      STILL.g.drawImage(BARE.c, 0, 0);
      STILL.n = fl.count;
    }
    cx.globalCompositeOperation = "source-over";
    cx.globalAlpha = 1;
    if (w) {
      cx.clearRect(0, 0, W, H);             // (a web video shows through it)
      cx.drawImage(STILL.c, 0, 0);
      if (colour !== "#fff" && colour !== "#000" && !web.on) {   // (by black it would be nothing)
        cx.globalCompositeOperation = "multiply";
        cx.fillStyle = colour;
        cx.fillRect(0, 0, W, H);
        cx.globalCompositeOperation = "source-over";
      }
    }
    if (!w || sb.level < 100) {
      cx.globalAlpha = w ? 1 - clamp(sb.level / 100, 0.1, 1) : 1;
      cx.fillStyle = "#000";
      cx.fillRect(0, 0, W, H);
      cx.globalAlpha = 1;
    }
  }
  function bare() {
    cx.globalCompositeOperation = "source-over";
    cx.globalAlpha = 1;
    cx.clearRect(0, 0, W, H);
    cx.drawImage(BARE.c, 0, 0);
  }
  function startBurst(len, joins) {         // a strobed burst, if the last was long enough ago (joins: carrying on from the build's)
    var n = performance.now();
    if (n - burst.at < STROBE_COOL && !(joins && n - burst.buildAt < 30000)) return false;
    burst.at = n;
    burst.until = n + len;
    return true;
  }

  // A show's own punch, on the beat the TV shows (only Techno has one, at full): the kick punches the picture in (a
  // brighter copy of it, a little bigger); with `fill` (the strobe table), the last two beats of every 32nd bar strobe
  // when the music is at a peak, and the bar after opens on a flash of the negative. Not over Web Video (the canvas
  // is see-through there).
  var SHOW_PUNCH = [0, 1, 0, 0, 0, 0];
  var SHOW_MOOD = [-1, 0.7, 0.45, 0.85, 0.6, 0.15];   // how busy the MilkDrop presets it likes are, 0..1 (-1: as the energy knob)
  var SHOW_CALM = [0, 0, 0, 0, 0, 1];   // Chill: the music's moments only a little, and never a flash, strobe or flick
  function showPunch(a, p, fill) {
    var bar = Math.floor(a.beat / a.bar), inBar = a.beat - bar * a.bar, kp = a.kick * a.e * p;
    if (kp > 0.04) {
      var z = 1 + 0.07 * kp;
      cx.save();
      cx.globalCompositeOperation = "lighter";
      cx.globalAlpha = Math.min(1, 0.35 * kp);
      cx.translate(W / 2, H / 2);
      cx.scale(z, z);
      cx.drawImage(cv, -W / 2, -H / 2);
      cx.restore();
    }
    cx.globalAlpha = 1;
    if (fill && ((bar % 32) + 32) % 32 === 31 && inBar >= a.bar - 2) {
      if (burst.fillBar !== bar) { burst.fillBar = bar; burst.fillOn = mo.s === "peak" && startBurst((a.bar - inBar) * 60000 / a.bpm, false); }
      if (burst.fillOn && !strobeSet().fast && pulse(a, 90)) {
        cx.globalAlpha = 0.65 * p;
        cx.fillStyle = "#fff";
        cx.fillRect(0, 0, W, H);
      }
    } else if (fill && burst.fillOn && bar === burst.fillBar + 1 && inBar < 0.25) {
      cx.globalCompositeOperation = "difference";
      cx.globalAlpha = 0.7 * p;
      cx.fillStyle = "#fff";
      cx.fillRect(0, 0, W, H);
    }
    cx.globalAlpha = 1;
    cx.globalCompositeOperation = "source-over";
  }

  // ---------------------------------------------------------------- the music's moments, and the Virtual VJ's hands
  // What VJ tools and lighting desks do with a drop (MaestroDMX, rekordbox's phrases, Synesthesia): the build rises
  // (the picture pushes in as it comes), the gap before the drop goes dark, a breakdown dims. Half as much without
  // a show, and never white without one; with the Virtual VJ the snare roll flashes, the drop flashes white and the
  // picture punches in on its kicks for two bars; it also strobes the drop's first bar, and rides the knobs on the beat: the energy
  // with the bass and the build, a colour sweep up a build and a step each bar at a peak, and the crossfader
  // flicked to the other deck on the last beat of each eighth bar. Strobes stay under 3 flashes a second, a few bars in a set (STROBE_*),
  // unless the player has unlocked the fast one.
  // moment() sets a's music (a.build, a.roll, a.inten, a.mo, a.dropAge) and says what to draw over the picture.
  function moment(a, lk, t, hitNew) {
    var calm = !!SHOW_CALM[lk.show | 0], vj = lk.show > 0 && !calm, R = vj ? 1 : calm ? 0.25 : 0.5, s = mo.s, building = s === "build" || s === "gap";
    var dropAge = mo.drop ? (t - buf - mo.drop) / 1000 : 99, barS = a.bar * 60 / a.bpm;
    var o = { R: R, vj: vj, s: s, build: building ? mo.p : 0, gap: s === "gap", dropAge: dropAge, barS: barS,
              flash: 0, flick: 0, shake: 0, strobe: false };
    a.build = o.build; a.roll = mo.r; a.inten = mo.i; a.mo = s; a.dropAge = dropAge;
    var mood = SHOW_MOOD[lk.show | 0];
    if (!(mood >= 0)) mood = clamp(lk.energy / 100, 0, 1);
    a.mood = clamp(mood + (s === "break" ? -0.4 : s === "peak" || s === "drop" ? 0.25 : 0) * (calm ? 0.3 : 1), 0, 1);
    if (hitNew && building && mo.r > 0.2 && performance.now() - rollAt > 333) { rollAt = performance.now(); }   // (3 flashes a second at most)
    var since = (performance.now() - rollAt) / 1000;
    // white only with the Virtual VJ, and only in flashes: the roll's hits, the drop (never seconds of it)
    if (vj && building && !o.gap && since < 0.1) o.flash = 0.4 * mo.r * (1 - since / 0.1);   // the roll, a flash a hit
    if (vj && dropAge >= 0 && dropAge < 0.25) o.flash = Math.max(o.flash, 0.8 * (1 - dropAge / 0.25));   // the drop
    if (vj && dropAge >= 0 && dropAge < 2 * barS) o.shake = a.kick * (1 - dropAge / (2 * barS));   // the Virtual VJ's only
    var show = lk.show | 0, fast = !!strobeSet().fast;   // the strobed bars: a drop's, and a Rave build's (see the tables), one burst in 45 s
    if (vj && (fast || STROBE_DROP[show]) && mo.drop && mo.drop !== burst.drop && dropAge >= 0 && dropAge < barS) {
      burst.drop = mo.drop;
      startBurst((barS - dropAge) * 1000, STROBE_BUILD[show]);
      burst.buildAt = -1e9;
    }
    if (vj && STROBE_BUILD[show] && s === "build" && mo.p > 0.85 && !burst.build) {
      burst.build = true;
      if (startBurst(barS * 1000, false)) burst.buildAt = performance.now();
    }
    if (s !== "build") burst.build = false;
    var bar = Math.floor(a.beat / a.bar), inBar = a.beat - bar * a.bar;
    if (((bar % 32) + 32) % 32 < 31 && bar !== burst.fillBar + 1) burst.fillBar = -1e9;   // (Move started again counts from 0: the same bar is another)
    if (vj && fast && (s === "peak" || s === "groove") && ((bar % 32) + 32) % 32 === 31 && burst.fillBar !== bar && inBar >= (s === "peak" ? 0 : a.bar - 2)) {
      burst.fillBar = bar;
      burst.fillOn = startBurst((a.bar - inBar) * 60000 / a.bpm, false);
    }
    o.strobe = vj && performance.now() < burst.until;
    o.fast = o.strobe && fast;                // (strobeStep() draws it)
    if (!vj) return o;
    a.e = clamp(a.e + 0.35 * (a.bass - 0.5) + 0.3 * o.build - (s === "break" ? 0.15 : 0), 0, 1);   // the energy, ridden
    if (bar !== vjBar) { if (s === "peak" || s === "drop") vjHue = (vjHue + 70) % 360; vjBar = bar; }
    if (a.tinted) a.hue = (a.hue + vjHue + 120 * o.build) % 360;
    if ((s === "groove" || s === "peak") && ((bar % 8) + 8) % 8 === 7 && inBar >= a.bar - 1)
      o.flick = Math.floor(a.beat * flashRate(a.bpm)) % 2 ? (lk.xf >= 50 ? -1 : 1) : 0;   // (as often as a strobe may)
    return o;
  }
  function reactions(a, o) {
    var b = o.build;
    cx.globalAlpha = 1;
    if (b > 0.02 && !o.gap) {                 // the build: the picture pushes in as it comes (no whitening: it blew out)
      var z = 1 + 0.08 * b * o.R;
      cx.save();
      cx.globalAlpha = 0.35 * b * o.R;
      cx.translate(W / 2, H / 2);
      cx.scale(z, z);
      cx.drawImage(cv, -W / 2, -H / 2);
      cx.restore();
    }
    cx.globalCompositeOperation = "source-over";
    if (o.gap) { cx.globalAlpha = 0.85 * o.R; cx.fillStyle = "#000"; cx.fillRect(0, 0, W, H); }   // the gap: dark
    else if (o.s === "break") { cx.globalAlpha = 0.25 * o.R; cx.fillStyle = "#000"; cx.fillRect(0, 0, W, H); }
    if (o.strobe && !o.fast && pulse(a, 90)) o.flash = Math.max(o.flash, 0.65);   // a strobed bar (not full white)
    if (o.flash > 0.01) { cx.globalAlpha = Math.min(1, o.flash); cx.fillStyle = "#fff"; cx.fillRect(0, 0, W, H); }
    cx.globalAlpha = 1;
  }
  var shook = "";
  function shake(k) {                         // the canvas punches in (the page's own layer: cheap) on the drop's kicks; it doesn't wander
    var v = k > 0.02 ? "scale(" + (1 + 0.025 * k).toFixed(3) + ")" : "";
    if (v !== shook) { shook = v; cv.style.transform = v; }
  }

  // the flash test: white for 70 ms on each beat as the TV shows it, the beat's number in the bar
  function drawFlash(tv) {
    webSync(false, null);
    var b = beatAt(tv), on = b >= 0 && b - Math.floor(b) < 70 * st.grid.bpm / 60000;
    cx.globalCompositeOperation = "source-over";
    cx.fillStyle = on && !st.noflash ? "#fff" : "#000";   // (no flashing: the number alone)
    cx.fillRect(0, 0, W, H);
    var n = b >= 0 ? String(Math.floor(b) % Math.max(1, st.bar) + 1) : "-";
    if (big.textContent !== n) big.textContent = n;
  }

  // ---------------------------------------------------------------- the loop
  function loop(ts) {
    requestAnimationFrame(loop);
    if (lastRaf && ts - lastRaf < 200) rafs.push(ts - lastRaf);   // the screen's refresh
    lastRaf = ts;
    if (ts - last < FRAME_MS - 2) {
      if (BARE.held && between() && !st.flash && !(st.fx && st.fx.black)) strobeStep(false);
      return;
    }
    var dt = last ? Math.min(ts - last, 200) : FRAME_MS;
    if (last) gaps.push(ts - last);
    if (last && !document.hidden) for (var miss = Math.round((ts - last) / FRAME_MS) - 1; miss > 0 && drops.length < 600; miss--) drops.push(ts);   // frames missed
    last = ts;
    var t0 = performance.now();
    draw(now(), dt);
    if (fxOn || BARE.held) { costs = []; gaps = []; rafs = []; return; }
    if (lite) return;                         // black or frozen: cheap frames say nothing about what the device can do
    costs.push(performance.now() - t0);
    if (costs.length >= 90) check();
  }
  requestAnimationFrame(loop);

  // ---------------------------------------------------------------- telling the service how it goes
  function glInfo() {
    var r = { gl: false, gl2: false, renderer: "" };
    try {
      var g2 = document.createElement("canvas").getContext("webgl2");
      var g = g2 || document.createElement("canvas").getContext("webgl") || document.createElement("canvas").getContext("experimental-webgl");
      r.gl2 = !!g2;
      r.gl = !!g;
      if (g) {
        var d = g.getExtension("WEBGL_debug_renderer_info");
        r.renderer = String(d ? g.getParameter(d.UNMASKED_RENDERER_WEBGL) : g.getParameter(g.RENDERER));
        var lose = g.getExtension("WEBGL_lose_context");
        if (lose) lose.loseContext();
      }
    } catch (e) {}
    return r;
  }
  var gl = glInfo();
  function report() {
    if (!fps || CUE) return;                  // (the phone isn't the TV)
    fetch("/api/probe", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
      fps: fps, rate: RATE, draw: drawMs, gl: gl.gl, gl2: gl.gl2, renderer: gl.renderer, w: W, h: H, tier: tier, rtt: rtt,
      late: late > -1e8 ? late : 0, buf: buf, tv: TV, ua: navigator.userAgent,
      sw: (self.screen && screen.width) | 0, sh: (self.screen && screen.height) | 0, dpr: self.devicePixelRatio || 1, gpu: milkNote() || self.TVGPU || "", on: onText(), milk: milkId() }) }).catch(function () {});
    late = -1e9;
  }
  setInterval(report, 5000);
  var milkSaid = "";                        // a new MilkDrop preset is told at once: the phone page shows its name
  setInterval(function () { var id = milkId(); if (id !== milkSaid) { milkSaid = id; report(); } }, 300);

  function lookText() {
    var lk = st.look || LOOK, A = SC[sceneOf(lk.a)], B = SC[sceneOf(lk.b)];
    return (A ? A.name : "?") + " / " + (B ? B.name : "?") + " " + lk.xf + "%";
  }
  function milkOn() { return decks.some(function (d) { return SC[d.i] && SC[d.i].short === "Milk01"; }); }
  function milkId() { return milkOn() ? self.TVMilkId() : ""; }
  function milkNote() {                     // MilkDrop's engine, while it is on a deck: the preset, its size, what its shaders took
    return milkOn() ? self.TVMilkNote() : "";
  }
  function onText() {                       // for the service's log: what it was drawing at these numbers
    var lk = st.look || LOOK, names = decks.map(function (d) { return SC[d.i] ? SC[d.i].short + " " + (d.ms || 0).toFixed(0) + "ms" : "-"; });
    return names.join(" / ") + " xf" + lk.xf + " hue" + lk.hue + " kal" + lk.kal + (decks.some(function (d) { return SC[d.i] && SC[d.i].short === "Ink"; }) ? " " + self.TVInkNote() : "") + (web.on && web.id ? " " + self.TVWebNote() : "");
  }
  function milkLine() {                     // for the screen: which preset it is, and whether the player picked it
    var name = milkOn() && self.TVMilkName();
    return name ? "MilkDrop preset: " + name + (st.milk ? "  (picked)" : "") : "";
  }
  // what each deck's scene costs a frame (a slow device: which scene it is)
  function deckText() {
    var text = decks.map(function (d, n) {
      return (n ? "B " : "A ") + (d.s && SC[d.i] ? SC[d.i].name : "-") + " " + (d.ms || 0).toFixed(1) + " ms";
    }).join("   ");
    var wn = web.on && self.TVWebNote();
    var mk = milkNote(), ml = milkLine();
    return text + (wn ? "   " + wn : "") + (mk ? "\n" + (ml ? mk.replace(/: .*$/, "") + "\n" + ml : mk) : "");
  }
  // ---------------------------------------------------------------- on screen: the VJ at work, and what drops out
  var SHOW_NAMES = ["Off", "Techno", "House", "Rave", "Rock", "Chill"];        // sidecar/show.go's order (tests/ui_test.mjs checks)
  var MERGE_NAMES = ["Fade", "Add", "Screen", "Multiply", "Difference", "Lighten", "Wipe", "Split"];
  var HOLD = 3000, warnUntil = {};
  function knob(key, text) {                // a knob, marked for a few seconds after it moved
    return (performance.now() - (turned[key] || -1e9) < HOLD ? "\u25b8" : " ") + text;
  }
  // the tempo, the bar and the beat, as the picture has them now: Move's, or (stopped) the one heard in the music
  // (the tracker's, or else the kicks')
  function beatLine(prec) {
    var tv = now() + st.delay, run = st.grid.run && st.grid.bpm > 0, n = Math.max(1, st.bar || 4), tracked = !run && heardRun();
    var b = Math.floor(run ? beatAt(tv) : (tv - fb0) / fbPer), heard = tracked || kickTs.length && tv - kickTs[kickTs.length - 1] < 4000;
    return (run ? "" : "Move stopped  " + (heard ? "~" : "")) + (run ? st.grid.bpm : 60000 / fbPer).toFixed(run || tracked ? prec : 0) + " bpm" +
           (run || heard ? (heard && !run ? (tracked ? " (heard)" : " (kicks)") : "") + "  bar " + (Math.floor(b / n) + 1) + "  beat " + (((b % n) + n) % n + 1) + "/" + n : "");
  }
  function perfText() {
    var lk = st.look || LOOK, fx = st.fx || {}, A = SC[sceneOf(lk.a)], B = SC[sceneOf(lk.b)], i;
    var mode = lk.show > 0 ? "VIRTUAL VJ  " + (SHOW_NAMES[lk.show] || "show " + lk.show) : "MANUAL";
    var holds = (fx.black ? "  \u25a0 BLACKOUT" : "") + (fx.strobe ? "  \u25a0 STROBE" : "") + (fx.freeze ? "  \u25a0 FREEZE" : "") + (st.noflash ? "  \u00b7 no flashing" : "") + (st.follow > 0 ? "  \u00b7 following " + (st.follow === 2 ? "the key" : "the tracks") : "");
    var l1 = knob("show", mode) + (st.padAuto && lk.show > 0 && lk.vhits > 0 ? "  \u00b7 pads: Virtual VJ" : "") + "  \u00b7 " +
             beatLine(0) + holds +
             "  \u00b7 music: " + ({ groove: "groove", "break": "breakdown", build: "BUILD " + Math.round(mo.p * 100) + "%" + (mo.r > 0.2 ? " roll" : ""),
                                    gap: "GAP", drop: "DROP", peak: "PEAK" }[mo.s] || mo.s);
    var x = crossfade(lk, now()), an = A ? A.name : "?", bn = B ? B.name : "?", l2;
    if (x <= 0.001) l2 = knob("a", an) + "   (B: " + bn + ")";
    else if (x >= 0.999) l2 = knob("b", bn) + "   (A: " + an + ")";
    else {
      var k = Math.round(x * 10), fader = "";
      for (i = 0; i <= 10; i++) fader += i === k ? "\u25cf" : "\u2500";
      l2 = knob("a", an) + " " + knob("xf", fader) + " " + knob("b", bn) + "  " + knob("mode", MERGE_NAMES[lk.mode] || "Fade") +
           (lk.auto && now() < lk.auto.start + lk.auto.len ? "  fading" : "");
    }
    var l3 = knob("hue", "Colour " + (lk.hue ? Math.round(lk.hue * 3.6) + "\u00b0" : "own")) + "  " + knob("energy", "Energy " + lk.energy + "%") + "  " +
             knob("trails", "Trails " + lk.trails + "%") + "  " + knob("kal", "Mirror " + (MIRRORS[lk.kal] ? MIRRORS[lk.kal] + "-way" + (lk.kal >= SPLICE ? " splice" : "") : "off")) + "  " +
             knob("param", "Scene knob " + (lk.param ? lk.param + "%" + (st.paramAuto ? " (VJ: auto)" : "") : "auto"));
    var ml = milkLine();
    return l1 + "\n" + l2 + (ml ? "\n" + ml : "") + "\n" + l3;
  }
  function warnText() {
    var t = performance.now(), out = [], k;
    while (drops.length && t - drops[0] > 5000) drops.shift();
    var now5 = {
      link: !linked && "No link to the Move: same Wi-Fi?",
      open: linked && !st.open && "TinyVisuals isn't open on the Move",
      sound: linked && st.open && t - heardAt > 1500 && "No sound data from the Move",
      drops: drops.length >= 15 && "Frames dropped: " + drops.length + " in 5 s" + (fps && fps < 24 ? " (" + fps.toFixed(0) + " fps)" : "") + ": the picture stutters",   // (a 10th of them: a few now and then don't show)
      late: t - lateAt < 5000 && "Pad hits late by " + lateMs.toFixed(0) + " ms: raise the lead on the Move"
    };
    if (t - lateAt >= 5000) lateMs = 0;
    for (k in now5) if (now5[k]) warnUntil[k] = { until: t + HOLD, text: now5[k] };   // a warning stays a moment, so it doesn't flicker
    for (k in warnUntil) if (warnUntil[k].until > t) out.push("\u26a0 " + warnUntil[k].text);
    return out.join("\n");
  }
  function showHud() {
    var HUD = hudMode();
    if (HUD === "perf") {
      hud.textContent = perfText();
      if (warn) warn.textContent = warnText();
      return;
    }
    if (warn) warn.textContent = "";
    if (!HUD) { hud.textContent = ""; return; }
    hud.textContent =
      fps.toFixed(0) + "/" + RATE + " fps  draw " + drawMs.toFixed(1) + " ms  " + W + "x" + H + " t" + tier + "  " +
      (gl.gl2 ? "WebGL2" : gl.gl ? "WebGL1" : "no WebGL") + (gl.renderer ? " (" + gl.renderer + ")" : "") +
      "  scenes: " + (self.TVGPU || "JS") + "\n" +
      "clock rtt " + rtt.toFixed(0) + " ms  sound " + buf.toFixed(0) + " ms behind, kicks " + (now() - dueAt < 2500 ? "on time" : "as heard") + "  link " + (linked ? (st.open ? "Move ok" : "no module") : "lost") +
      "  lead " + st.lead + "  delay " + st.delay + "  last late " + (late > -1e8 ? late.toFixed(0) : "-") + " ms\n" +
      beatLine(1) + "  " + lookText() + "\n" + deckText();
  }
  setInterval(showHud, 250);

  // A Chromecast starts its screensaver when it thinks nothing is playing, and a web page plays nothing: a 2 px
  // video of a canvas, muted and looping, is something playing (TinyKaraoke's stage.js; untried on a real one).
  if (TV) (function keepAwake() {
    try { if (navigator.wakeLock) navigator.wakeLock.request("screen").catch(function () {}); } catch (e) {}
    try {
      var c = document.createElement("canvas"), v = document.createElement("video"), x, n = 0;
      c.width = c.height = 2;
      x = c.getContext("2d");
      if (!c.captureStream || !x) return;
      v.muted = true;
      v.setAttribute("playsinline", "");
      v.setAttribute("aria-hidden", "true");
      v.style.cssText = "position:fixed;right:0;bottom:0;width:2px;height:2px;opacity:.02;pointer-events:none";
      v.srcObject = c.captureStream(2);
      setInterval(function () { x.fillStyle = n++ & 1 ? "#000" : "#020202"; x.fillRect(0, 0, 2, 2); }, 500);
      document.body.appendChild(v);
      v.play().catch(function () {});
    } catch (e) {}
  })();
})();

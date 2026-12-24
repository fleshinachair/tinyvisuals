// Copyright (c) 2026 Mathew Taylor — Licensed under GPL-3.0-only
//
// The scenes: one style of club visuals each, from the late 80s to now. viz.js mixes two of them (decks A and
// B, as on a VJ's video mixer) and adds the trails, the mirror and the pad hits on top.
//
// A scene is { name, short, make(W, H) } and make returns { draw(g, W, H, a), hit(h) }, a fresh one for each deck.
// hit(h) is a pad landing on its beat: h.x, h.y 0..1 (where the pad is on the 8 x 4 grid, top row at the top),
// h.v 0..1 (how hard), h.col 0-7, h.row 0-3 (0 the top), h.t0 (a.t when it landed). Each scene answers in its own
// style, inside its own picture, so the hit goes through the merge, the trails and the mirror with the rest.
// draw draws a whole frame into g (its own canvas, W x H) every time, from:
//   a.t, a.dt       seconds (TV time), seconds since the last frame
//   a.beat, a.ph    beats (Move's transport; free-running at 120 bpm when it's stopped), the beat's phase 0..1
//   a.bar, a.bpm    beats in a bar, tempo
//   a.bass, a.mid, a.high   0..1, smoothed
//   a.kick          1 at a kick, falling away; a.kickNew is true on the frame a kick arrives
//   a.e             energy (knob 6), 0..1: how hard it moves with the music
//   a.hue           degrees (knob 5): turns every scene's colours; a.tinted is true when it isn't 0
//   a.p             0..1 (Shift + knob 6): the scene's own knob; 0 means its own choice, above 0 it is yours
//   a.u             W / 320: line widths and dot sizes are multiplied by it, so they look the same at any size
//   a.mx, a.my      -1..1: the finger on the phone page's touch pad, across and down (0, 0 the middle, as when no
//                   one has touched it); it stays where it was let go. Each scene moves with it in its own way: a
//                   centre, a camera, a light. a.mt 0..1 is how much it is held down now. They may be missing (tests).
//   a.wave          the last 1024 samples of the sound, bytes round 128, when the DSP sends them (MilkDrop '01), or null
//
// Everything here runs on a Chromecast's browser with no WebGL: a 2D canvas a few hundred pixels wide, scaled
// up (viz.js picks the size the device keeps up with, 128 to 1920 wide). Per-pixel scenes (fractal, plasma,
// floor) work at a fraction of that and keep to lookup tables.
(function () {
  "use strict";
  var TAU = Math.PI * 2;

  function clamp(x, lo, hi) { return x < lo ? lo : x > hi ? hi : x; }
  function hsl(h, s, l, a) {
    return "hsla(" + (((h % 360) + 360) % 360).toFixed(0) + "," + s + "%," + l + "%," + clamp(a === undefined ? 1 : a, 0, 1).toFixed(3) + ")";
  }
  // h degrees, s and l 0..1 -> a little-endian RGBA word for a Uint32Array view of ImageData
  function rgba(h, s, l) {
    h = (((h % 360) + 360) % 360) / 60;
    var c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs((h % 2) - 1)), m = l - c / 2, r, g, b;
    if (h < 1) { r = c; g = x; b = 0; } else if (h < 2) { r = x; g = c; b = 0; } else if (h < 3) { r = 0; g = c; b = x; }
    else if (h < 4) { r = 0; g = x; b = c; } else if (h < 5) { r = x; g = 0; b = c; } else { r = c; g = 0; b = x; }
    return (255 << 24 | Math.round((b + m) * 255) << 16 | Math.round((g + m) * 255) << 8 | Math.round((r + m) * 255)) >>> 0;
  }
  function canvas(w, h) {
    var c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    return c;
  }
  // a small canvas drawn pixel by pixel: { c, g, img, px (Uint32Array) }
  function pixels(w, h) {
    var c = canvas(w, h), g = c.getContext("2d"), img = g.createImageData(w, h);
    return { c: c, g: g, img: img, px: new Uint32Array(img.data.buffer), w: w, h: h };
  }
  // STEP: this frame's length in 30ths of a second (1 at 30 fps, 0.5 at 60), set before every scene's draw (the
  // end of this file). Whatever a scene does once a frame (a fade, a feedback zoom) goes by it, so the picture is
  // the same at 30 or 60 fps, only smoother.
  var STEP = 1;
  function perFrame(x) { return 1 - Math.pow(1 - clamp(x, 0, 1), STEP); }   // an amount given for a 30 fps frame, for this one
  function fade(g, W, H, a) {
    g.globalCompositeOperation = "source-over";
    g.globalAlpha = 1;
    g.fillStyle = "rgba(0,0,0," + perFrame(a).toFixed(3) + ")";
    g.fillRect(0, 0, W, H);
  }
  function glow(g, x, y, r, h, s, l, a) {
    if (r < 0.5 || a <= 0.004) return;
    var gr = g.createRadialGradient(x, y, 0, x, y, r);
    gr.addColorStop(0, hsl(h, s, l, a));
    gr.addColorStop(1, hsl(h, s, l * 0.5, 0));
    g.fillStyle = gr;
    g.fillRect(x - r, y - r, 2 * r, 2 * r);
  }
  // a palette of 256 colours, built again only when the hue moves by 3 degrees or more
  function palette(build) {
    var p = new Uint32Array(256), at = NaN;
    return function (hue) {
      var q = Math.round(hue / 3) * 3;
      if (q !== at) { at = q; for (var i = 0; i < 256; i++) p[i] = build(i, q); }
      return p;
    };
  }
  // the hits still showing: drops those older than life seconds, calls fn(h, age 0..1) for the rest
  function hits(list, a, life, fn) {
    for (var i = list.length - 1; i >= 0; i--) {
      var age = (a.t - list[i].t0) / life;
      if (age >= 1 || age < -1) { list.splice(i, 1); continue; }
      if (age >= 0) fn(list[i], age);
    }
  }
  function keep(list, h) { list.push(h); if (list.length > 16) list.shift(); }
  var COL_HUES = [0, 30, 60, 120, 180, 210, 270, 315];    // a pad column's colour, as its LEDs on the Move
  function hash(n) { n = (n ^ 61) ^ (n >>> 16); n = n + (n << 3); n = n ^ (n >>> 4); n = Math.imul(n, 0x27d4eb2d); return ((n ^ (n >>> 15)) >>> 0) / 4294967296; }

  var S = [];

  // ---------------------------------------------------------------- Glow (now): soft light that breathes
  S.push({ name: "Glow", short: "Glow", make: function () {
    var rings = [], hs = [];
    return { hit: function (h) { keep(hs, h); }, draw: function (g, W, H, a) {
      var m = Math.min(W, H), s = a.t, i, ox = W * (0.5 + 0.36 * (a.mx || 0)), oy = H * (0.55 + 0.36 * (a.my || 0));   // the finger: where the light is
      fade(g, W, H, 0.18 + 0.2 * a.bass);
      g.globalCompositeOperation = "lighter";
      var h = a.hue + 200 + 20 * Math.sin(s * 0.05);
      if (a.mt > 0.01) glow(g, ox, oy, m * 0.22, h + 30, 60, 80, 0.25 * a.mt);
      glow(g, ox, oy, m * (0.35 + 0.55 * a.bass * (0.5 + a.e)), h, 90, 45, 0.10 + 0.35 * a.bass);
      for (i = 0; i < 4; i++) {
        var p = i * 1.7;
        glow(g, W * (0.5 + 0.38 * Math.sin(s * (0.13 + 0.05 * i) + p)), H * (0.5 + 0.32 * Math.sin(s * (0.09 + 0.04 * i) + 2 * p)),
             m * (0.16 + 0.22 * a.mid), h + 60 + 40 * i, 90, 55, 0.05 + 0.25 * a.mid);
      }
      g.fillStyle = hsl(h + 180, 60, 85, 0.6 * a.high);
      var dot = Math.max(1, Math.round(a.u));
      for (i = Math.round(30 * a.high * (0.5 + a.e) * Math.sqrt(a.u)); i > 0; i--) g.fillRect(Math.random() * W, Math.random() * H, dot, dot);
      if (a.kickNew) rings.push(a.t);
      for (i = rings.length - 1; i >= 0; i--) {
        var age = (a.t - rings[i]) / 0.45;
        if (age >= 1) { rings.splice(i, 1); continue; }
        g.strokeStyle = hsl(h + 20, 80, 65, (0.4 + 0.6 * a.e) * (1 - age));
        g.lineWidth = Math.max(1, m * 0.03 * (1 - age));
        g.beginPath();
        g.arc(ox, oy, m * (0.1 + 0.6 * age), 0, TAU);
        g.stroke();
      }
      hits(hs, a, 0.9, function (p, age) {           // a bloom where the pad is, a soft ring going out
        var x = p.x * W, y = p.y * H, r = m * (0.1 + 0.45 * p.v) * (0.3 + 0.7 * Math.sqrt(age)), hh = h + 120 * p.x;
        glow(g, x, y, r, hh, 90, 65, (1 - age) * (0.4 + 0.6 * p.v));
        glow(g, x, y, r * 0.35, hh, 30, 95, (1 - age) * 0.8);
        g.strokeStyle = hsl(hh, 80, 70, (1 - age) * 0.6 * p.v);
        g.lineWidth = Math.max(1, 2 * a.u);
        g.beginPath();
        g.arc(x, y, r * 1.25, 0, TAU);
        g.stroke();
      });
      g.globalCompositeOperation = "source-over";
    } };
  } });

  // ---------------------------------------------------------------- Acid '89: the liquid light show
  // Oil-wheel projectors: big saturated blobs that smear into each other, and a strobe on the kick.
  S.push({ name: "Acid '89", short: "Acid89", make: function () {
    var hues = [300, 55, 120, 195, 20, 265], hs = [], strobe = 0;
    return { hit: function (h) { keep(hs, h); if (h.v > 0.85) strobe = Math.max(strobe, h.v); }, draw: function (g, W, H, a) {
      var m = Math.min(W, H), s = a.t * (0.4 + 0.5 * a.e), fx = 0.5 + 0.3 * (a.mx || 0), fy = 0.5 + 0.3 * (a.my || 0);   // the finger: the middle of the swirl
      fade(g, W, H, 0.07);
      g.globalCompositeOperation = "screen";
      for (var i = 0; i < hues.length; i++) {
        var p = i * 2.1;
        var x = W * (fx + 0.42 * Math.sin(s * (0.21 + 0.03 * i) + p)), y = H * (fy + 0.4 * Math.sin(s * (0.17 + 0.04 * i) + 1.3 * p));
        var r = m * (0.28 + 0.12 * Math.sin(s + p) + 0.3 * a.bass * a.e);
        glow(g, x, y, r, hues[i] + a.hue + 10 * Math.floor(a.beat / a.bar), 95, 50, 0.22 + 0.2 * a.mid);
      }
      hits(hs, a, 2.2, function (p, age) {           // a new blob of oil: it swells, drifts up and smears in
        var r = m * (0.12 + 0.3 * p.v) * (0.6 + 1.2 * Math.sqrt(age));
        glow(g, p.x * W, p.y * H - age * H * 0.15, r, hues[p.col % hues.length] + a.hue + 40, 95, 55, (1 - age) * (0.35 + 0.4 * p.v));
      });
      g.globalCompositeOperation = "source-over";
      var flash = Math.max(a.e > 0.55 && a.kick > 0.7 ? (a.kick - 0.7) * 2 * (a.e - 0.55) * 2 : 0, strobe);
      strobe *= Math.exp(-a.dt / 0.06);
      if (flash > 0.01) {
        g.fillStyle = "rgba(255,255,255," + Math.min(1, flash).toFixed(3) + ")";
        g.fillRect(0, 0, W, H);
      }
    } };
  } });

  // ---------------------------------------------------------------- Amiga '92: copper bars, stars and a floor
  // The rave flyer demoscene: raster bars bouncing over a starfield and a scrolling checkerboard, in fat pixels.
  S.push({ name: "Amiga '92", short: "Amiga92", make: function () {
    var lo = pixels(320, 180), w = 320, h = 180, horizon = 120, stars = [], i;
    for (i = 0; i < 220; i++) stars.push({ x: Math.random() * 2 - 1, y: Math.random() * 2 - 1, z: Math.random() });
    var floor = lo.g.createImageData(w, h - horizon), fpx = new Uint32Array(floor.data.buffer), hs = [], bits = [], snakes = [], side = 0;
    // a pad also lets out a snake of shaded bobs that uncoils from the hit into a Lissajous loop for two bars;
    // the column picks the loop, the velocity how long and fast the snake is
    var LOOPS = [[1, 2], [2, 3], [3, 2], [3, 4], [1, 3], [2, 1], [4, 3], [5, 4]];
    function bob(c, x, y, r, hue, al) {
      c.globalAlpha = al;
      c.fillStyle = hsl(hue, 90, 22);
      c.beginPath(); c.arc(x, y, r, 0, TAU); c.fill();
      c.fillStyle = hsl(hue, 90, 50);
      c.beginPath(); c.arc(x - r * 0.15, y - r * 0.15, r * 0.72, 0, TAU); c.fill();
      c.fillStyle = hsl(hue, 80, 88);
      c.fillRect(Math.round(x - r * 0.4), Math.round(y - r * 0.4), Math.max(1, Math.round(r * 0.35)), Math.max(1, Math.round(r * 0.35)));
      c.globalAlpha = 1;
    }
    return { hit: function (p) {
      keep(hs, p);
      snakes.push({ t0: p.t0, x: p.x * w, y: p.y * h, n: Math.round(12 + 8 * p.v), v: p.v, col: p.col, lp: LOOPS[p.col % LOOPS.length], ph: Math.random() * TAU });
      if (snakes.length > 4) snakes.shift();
      for (var k = Math.round(20 + 50 * p.v); k > 0; k--) {          // pixels bursting out of the hit
        var an = Math.random() * TAU, sp = (20 + Math.random() * 90) * (0.5 + p.v);
        bits.push({ x: p.x * w, y: p.y * h, vx: Math.cos(an) * sp, vy: Math.sin(an) * sp - 30, t0: p.t0, c: COL_HUES[p.col] });
      }
      if (bits.length > 600) bits.splice(0, bits.length - 600);
    }, draw: function (g, W, H, a) {
      var c = lo.g, x, y;
      c.fillStyle = "#000";
      c.fillRect(0, 0, w, h);
      // the floor: a checkerboard flying in, one square a beat
      // the finger steers: left or right of the middle, the floor slides that way and the stars come from there
      var c1 = rgba(a.hue + 210, 0.9, 0.5), c2 = rgba(a.hue + 210, 0.9, 0.12), scroll = a.beat;
      side = (side + (a.mx || 0) * a.dt * 3) % 64;
      for (y = 0; y < h - horizon; y++) {
        var d = 36 / (y + 3), v = Math.floor(d + scroll) & 1, row = y * w;
        for (x = 0; x < w; x++) fpx[row + x] = ((Math.floor((x - w / 2) * d * 0.03 + side + 64) & 1) ^ v) ? c1 : c2;
      }
      c.putImageData(floor, 0, horizon);
      // stars, faster with the bass
      var sp = a.dt * (0.25 + 1.6 * a.bass * a.e + 0.6 * a.kick * a.e);
      for (i = 0; i < stars.length; i++) {
        var st = stars[i];
        st.z -= sp;
        if (st.z <= 0.02) { st.x = Math.random() * 2 - 1; st.y = Math.random() * 2 - 1; st.z = 1; }
        var px = w * (0.5 + 0.3 * (a.mx || 0)) + st.x / st.z * w / 2, py = horizon * (0.5 + 0.3 * (a.my || 0)) + st.y / st.z * horizon / 2;
        if (px < 0 || px >= w || py < 0 || py >= horizon) { st.z = 0; continue; }
        var l = Math.round(255 * (1 - st.z));
        c.fillStyle = "rgb(" + l + "," + l + "," + l + ")";
        c.fillRect(px | 0, py | 0, 1, 1);
      }
      // copper bars: eight rows each, bright in the middle
      for (i = 0; i < 6; i++) {
        var by = Math.round(horizon * 0.5 + Math.sin(a.t * 1.9 + i * 0.55) * horizon * 0.42 * (0.55 + 0.45 * a.kick * a.e + 0.2 * a.bass));
        for (var r = 0; r < 14; r++) {
          c.fillStyle = hsl(a.hue + i * 50 + Math.floor(a.beat) * 7, 90, 10 + 55 * Math.sin((r + 0.5) / 14 * Math.PI));
          c.fillRect(0, by + r - 7, w, 1);
        }
      }
      hits(hs, a, 0.7, function (p, age) {           // a copper bar of the pad's colour, at its height
        var by = Math.round(p.y * h), th = Math.round(8 + 14 * p.v);
        for (var r = 0; r < th; r++) {
          c.fillStyle = hsl(a.hue + COL_HUES[p.col], 95, 15 + 70 * Math.sin((r + 0.5) / th * Math.PI) * (1 - age));
          c.fillRect(0, by + r - (th >> 1), w, 1);
        }
      });
      for (i = bits.length - 1; i >= 0; i--) {
        var bt = bits[i], ag = a.t - bt.t0;
        if (ag > 1.1) { bits.splice(i, 1); continue; }
        if (ag < 0) continue;
        var bx = bt.x + bt.vx * ag, byy = bt.y + bt.vy * ag + 60 * ag * ag;
        c.fillStyle = hsl(a.hue + bt.c, 100, 75 - 40 * ag);
        c.fillRect(bx | 0, byy | 0, 2, 2);
      }
      var life = 2 * a.bar * 60 / a.bpm, om = Math.PI * a.bpm / 60 / a.bar;   // half a turn a bar
      for (i = snakes.length - 1; i >= 0; i--) {
        var sn = snakes[i], s0 = a.t - sn.t0;
        if (s0 > life || s0 < -1) { snakes.splice(i, 1); continue; }
        if (s0 < 0) continue;
        var end = Math.min(1, (life - s0) / (life * 0.15)), lag = 0.07 * (1.3 - 0.5 * sn.v), wv = om * (0.7 + 0.6 * sn.v);
        for (var k = sn.n - 1; k >= 0; k--) {                     // tail first, so the head is on top
          var tau = s0 - k * lag;
          if (tau < 0) continue;
          var u = Math.min(1, tau / 0.8), ease = 1 - (1 - u) * (1 - u) * (1 - u);
          var lx = w / 2 + 125 * Math.sin(sn.lp[0] * tau * wv + sn.ph), ly = 70 + 55 * Math.sin(sn.lp[1] * tau * wv);
          var zz = Math.cos(sn.lp[0] * tau * wv + sn.ph), r = (3 + 1.6 * zz + 1.5 * sn.v * (1 - k / sn.n)) * (0.4 + 0.6 * end);
          bob(c, sn.x + (lx - sn.x) * ease, sn.y + (ly - sn.y) * ease, r, a.hue + COL_HUES[sn.col] + k * 4, end);
        }
      }
      g.imageSmoothingEnabled = false;
      g.drawImage(lo.c, 0, 0, W, H);
      g.imageSmoothingEnabled = true;
    } };
  } });

  // ---------------------------------------------------------------- Fractal '94: the Mandelbrot zoom
  // At the screen's own resolution: worker threads (one per spare core) compute each picture while the last
  // whole one zooms on, and its size adapts so a new one comes every ~0.35 s and colouring it takes ~5 ms a frame
  // here. The colours cycle with the beat (Fractint's palette cycling); a pad sends a ring of colour out.
  // Without workers it falls back to a small picture worked out a few rows a frame.
  //
  // WHERE IT GOES. A tour of well-known places (TOUR: seahorse valley, the double spirals, the minibrots...),
  // each dived to a depth where it still shows something (a few of them 10 digits deep), then a flight out over the
  // whole set and on to the next; every third dive instead lets the picker choose: each new picture is scored, cell
  // by cell near the middle, for where the set's edge is busiest (inside and outside mixed, escape counts that
  // vary), and the view glides towards the best. A tour place that goes dull (my coordinates are from memory)
  // hands over to the picker, which backs out a few levels and chooses again.
  // Scene knob: how deep to go before flying out, 2 to 10 digits (0: it decides, place by place).
  // x, y, and how many digits of depth (10^-e high) the place is worth (tests/page_test.mjs checks each still has detail)
  var TOUR = [[-0.743643887037151, 0.131825904205330, 10], [0.001643721971153, 0.822467633298876, 10], [-0.77568377, 0.13646737, 10],
              [-0.04524074130409, 0.9868162207157852, 10], [-0.761574, -0.0847596, 5], [-0.1011, 0.9563, 5], [-0.745428, 0.113009, 6],
              [-1.401155189, 0, 5], [-1.985424253, 0, 4]];
  var INSIDE = 65535, BANDS = 48;            // BANDS: palette steps for each doubling of the escape count
  // rows y0..y1 of a w x h picture centred on (cx, cy), s high: a palette index a pixel, INSIDE in the set
  function mandel(q) {
    var w = q.w, h = q.h, s = q.s / h, M = q.maxIt, k = q.k, out = new Uint16Array(w * (q.y1 - q.y0)), inside = 0, lo = 65535, hi = 0;
    var e2 = q.e2 || 0;                    // a point whose orbit comes back this close (squared) to where it was is going round a cycle: inside
    for (var y = q.y0; y < q.y1; y++) {
      var ci = q.cy + (y - h / 2) * s, row = (y - q.y0) * w;
      for (var x = 0; x < w; x++) {
        var cr = q.cx + (x - w / 2) * s, xq = cr - 0.25, qq = xq * xq + ci * ci;
        if (qq * (qq + xq) <= 0.25 * ci * ci || (cr + 1) * (cr + 1) + ci * ci <= 0.0625) { out[row + x] = 65535; inside++; continue; }   // the main bulbs
        var zr = 0, zi = 0, zr2 = 0, zi2 = 0, it = 0, sr = 0, si = 0, nx = 8, lim = 16, cyc = false;
        while (it < M && zr2 + zi2 < 256) {
          zi = 2 * zr * zi + ci; zr = zr2 - zi2 + cr; zr2 = zr * zr; zi2 = zi * zi; it++;
          if (it === nx) {                  // Brent's cycle test, every 8th step
            var dr = zr - sr, di = zi - si;
            if (dr * dr + di * di < e2) { cyc = true; break; }
            nx += 8;
            if (it >= lim) { sr = zr; si = zi; lim *= 2; }
          }
        }
        if (cyc || it >= M) { out[row + x] = 65535; inside++; continue; }
        var sm = it + 1 - Math.log(Math.log(zr2 + zi2) / 2 / Math.LN2) / Math.LN2, v = Math.floor(Math.log(sm + 2) / Math.LN2 * k);
        v = v < 0 ? 0 : v > 65534 ? 65534 : v;
        out[row + x] = v;
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
    }
    return { out: out, inside: inside, lo: lo, hi: hi };
  }
  var pool = null, handlers = {}, jobIds = 0;
  function workers() {
    if (pool !== null) return pool;
    pool = false;
    try {
      if (typeof Worker !== "function" || typeof Blob !== "function" || !self.URL || !URL.createObjectURL) return pool;
      var src = "var mandel=" + mandel.toString() + ";onmessage=function(e){var q=e.data,r=mandel(q);" +
                "postMessage({id:q.id,y0:q.y0,out:r.out,inside:r.inside,lo:r.lo,hi:r.hi},[r.out.buffer]);};";
      var url = URL.createObjectURL(new Blob([src], { type: "text/javascript" }));
      var n = Math.max(1, Math.min(6, (navigator.hardwareConcurrency || 2) - 1)), list = [];
      for (var i = 0; i < n; i++) {
        var wk = new Worker(url);
        wk.onmessage = function (e) { var f = handlers[e.data.id]; if (f) f(e.data); };
        list.push(wk);
      }
      pool = list;
    } catch (e) { pool = false; }
    return pool;
  }
  var clock = self.performance && performance.now ? function () { return performance.now(); } : Date.now;

  // On the GPU (WebGL, highp) every frame is worked out whole at the deck's size: sharp, and no new picture popping
  // in. The workers go on, small, to steer (pick, dull); deeper than float32 can see (a pixel under ~4e-7) it's
  // their pictures again, and on the GPU the tour stays above that (the depth knob can still go deeper).
  var MANDEL_FS = "uniform vec2 ctr;uniform float sc,maxIt,off,hue;uniform vec4 w0,w1,w2,w3,wa;" +
    "float wave(vec2 p,vec4 w,float a){if(a<=0.)return 0.;float d=(distance(p,w.xy)-w.z)/w.w;return abs(d)<2.?a*(1.-d*d/4.):0.;}" +
    "void main(){vec2 f=vec2(gl_FragCoord.x,res.y-gl_FragCoord.y);float cr=ctr.x+(f.x-res.x*.5)*sc,ci=ctr.y+(f.y-res.y*.5)*sc;" +
    "float xq=cr-.25,qq=xq*xq+ci*ci;if(qq*(qq+xq)<=.25*ci*ci||(cr+1.)*(cr+1.)+ci*ci<=.0625){gl_FragColor=vec4(0.,0.,0.,1.);return;}" +
    "float zr=0.,zi=0.,zr2=0.,zi2=0.,it=0.;" +
    "for(int i=0;i<1500;i++){if(it>=maxIt||zr2+zi2>=256.)break;zi=2.*zr*zi+ci;zr=zr2-zi2+cr;zr2=zr*zr;zi2=zi*zi;it+=1.;}" +
    "if(it>=maxIt){gl_FragColor=vec4(0.,0.,0.,1.);return;}" +
    "float v=log2(max(it+3.-log2(log2(zr2+zi2)*.5),1.))*48.;" +
    "float i=mod(v+off+wave(f,w0,wa.x)+wave(f,w1,wa.y)+wave(f,w2,wa.z)+wave(f,w3,wa.w),256.);" +
    "gl_FragColor=vec4(hsl(hue+220.+i*1.4,.85,.1+.55*(.5+.5*sin(i*.0736311))),1.);}";
  S.push({ name: "Fractal '94", short: "Fract94", make: function (W, H) {
    var wk = workers(), aspect = H / W, zb = 0, hs = [];
    var G0 = glCtx(), gpu = G0 && G0.prec === "highp" ? shader("mandel", MANDEL_FS) : null, gpuMin = 4e-7 * H, onGPU = false;
    var cx = -0.6, cy = 0, tx = -0.6, ty = 0, outTo = -1, picked = -1e9, needPick = false, now = 0, depthKnob = 0;
    var order = [], dives = 0, tour = true, dmax = 1e-6;     // the tour: where next, how deep   // the view's centre, where it's heading
    var mapW = wk ? Math.min(W, 480) : W >= 640 ? 320 : W >= 320 ? 160 : 96, cur = null, old = null, job = null, lastMs = 300, colourMs = 0;
    var pal = palette(function (i, hue) {
      return rgba(hue + 220 + i * 1.4, 0.85, 0.1 + 0.55 * (0.5 + 0.5 * Math.sin(i / 256 * TAU * 3)));
    });
    function scaleAt(b) { return 3.2 * Math.pow(0.5, b / 12); }
    // steps of zoom a second (12 to a doubling); twice as fast on the GPU, which works every frame out whole (the
    // workers' pictures have to last most of a second)
    function speed(a) { return outTo >= 0 ? -10 * a.bpm / 60 : a.bpm / 60 * (0.45 + 0.7 * a.e) * (onGPU ? 2.2 : 1); }
    function nextDive() {                      // where to dive now
      if (dives++ % 3 === 2) { tour = false; needPick = true; dmax = Math.pow(10, -(6 + 3 * Math.random())); if (gpu) dmax = Math.max(dmax, 1.5 * gpuMin); return; }
      if (!order.length) {
        for (var i = 0; i < TOUR.length; i++) order.push(i);
        for (i = order.length - 1; i > 0; i--) { var j = Math.floor(Math.random() * (i + 1)), t = order[i]; order[i] = order[j]; order[j] = t; }
      }
      var p = TOUR[order.pop()];
      tour = true;
      tx = p[0]; ty = p[1];
      dmax = Math.pow(10, -(Math.min(5, p[2]) + Math.random() * Math.max(0, p[2] - 5)));
      if (gpu) dmax = Math.max(dmax, 1.5 * gpuMin);   // on the GPU: as deep as it draws sharp
    }
    function start(a) {
      var w = Math.max(96, Math.round(mapW / 16) * 16), h = Math.max(54, Math.round(w * aspect)), ahead = lastMs / 1000 * 0.6;
      var s = scaleAt(Math.max(0, zb + ahead * speed(a)));          // about where the view will be when it's done
      var f = 1 - Math.exp(-ahead / 1.2), jx = cx + (tx - cx) * f, jy = cy + (ty - cy) * f;
      var maxIt = Math.min(4000, Math.round(120 + 60 * Math.log(3.2 / s) / Math.LN2));
      job = { id: ++jobIds, w: w, h: h, s: s, cx: jx, cy: jy, maxIt: maxIt, k: BANDS, e2: Math.pow(s / h * 0.01, 2),
              base: new Uint16Array(w * h), left: 0, row: 0, inside: 0, lo: 65535, hi: 0, t0: clock() };
      if (!wk) { job.left = 1; return; }
      handlers[job.id] = part;
      var step = Math.ceil(h / (wk.length * 3));                   // bands, round the workers: the set's inside is slow
      for (var b = 0, y = 0; y < h; b++, y += step) {
        job.left++;
        wk[b % wk.length].postMessage({ id: job.id, w: w, h: h, s: s, cx: job.cx, cy: job.cy, maxIt: maxIt, k: BANDS, e2: job.e2, y0: y, y1: Math.min(h, y + step) });
      }
    }
    function part(r) {
      var j = job;
      if (!j || r.id !== j.id) return;
      j.base.set(r.out, r.y0 * j.w);
      j.inside += r.inside;
      if (r.lo < j.lo) j.lo = r.lo;
      if (r.hi > j.hi) j.hi = r.hi;
      if (--j.left === 0) done(j);
    }
    function done(j) {
      delete handlers[j.id];
      job = null;
      lastMs = clock() - j.t0;
      var want = mapW * Math.sqrt(900 / Math.max(20, lastMs));      // a picture in about 0.9 s (it zooms slowly: more pixels) ...
      if (colourMs > 0) want = Math.min(want, j.w * Math.sqrt(6 / Math.max(0.5, colourMs)));   // ... and 6 ms a frame to colour
      mapW = Math.max(wk ? 160 : 96, Math.min(wk ? W : 320, mapW + (want - mapW) * 0.5));
      if (onGPU) mapW = Math.min(mapW, 200);    // only to steer by while the GPU draws: small
      var n = j.w * j.h, dull = j.s < 0.05 && (j.inside > 0.8 * n || j.hi - j.lo < 24 || j.inside === n);
      if (outTo < 0 && j.s < (depthKnob > 0 ? Math.pow(10, -(2 + 8 * depthKnob)) : dmax)) { outTo = 0; tx = cx; ty = cy; }           // deep enough: all the way out
      else if (outTo < 0 && dull) { outTo = Math.max(0, zb - 36); tour = false; needPick = true; }   // nothing here: back three levels, and look
      else if (outTo < 0 && !tour && (needPick || now - picked > 4 || offView(j))) { if (pick(j)) { picked = now; needPick = false; } }
      j.c = canvas(j.w, j.h);
      j.g = j.c.getContext("2d");
      j.img = j.g.createImageData(j.w, j.h);
      j.px = new Uint32Array(j.img.data.buffer);
      old = cur;
      cur = j;
    }
    // is the target out of the middle of picture j?
    function offView(j) { return Math.abs(tx - j.cx) > j.s * 0.35 / aspect || Math.abs(ty - j.cy) > j.s * 0.35; }
    // the busiest place near the middle of picture j: where the set's edge is
    function pick(j) {
      var G = 10, cw = j.w / G, ch = j.h / G, best = -1e9, bx = 0, by = 0, base = j.base;
      for (var gy = 2; gy < G - 2; gy++) for (var gx = 2; gx < G - 2; gx++) {
        var nin = 0, n = 0, sum = 0, sum2 = 0;
        for (var y = Math.floor(gy * ch); y < Math.floor((gy + 1) * ch); y += 2) for (var x = Math.floor(gx * cw); x < Math.floor((gx + 1) * cw); x += 2) {
          var v = base[y * j.w + x];
          if (v === INSIDE) nin++; else { n++; sum += v; sum2 += v * v; }
        }
        if (n < 4) continue;
        var mean = sum / n, sd = Math.sqrt(Math.max(0, sum2 / n - mean * mean)), inner = nin / (n + nin);
        var score = (inner > 0.02 && inner < 0.6 ? 1 : 0) + Math.min(1, sd / 30) + 0.6 * (mean - j.lo) / (j.hi - j.lo + 1) +
                    0.35 * Math.random() - 0.5 * (Math.abs(gx + 0.5 - G / 2) + Math.abs(gy + 0.5 - G / 2)) / G;
        if (score > best) { best = score; bx = (gx + 0.5) * cw; by = (gy + 0.5) * ch; }
      }
      if (best < -1e8) return false;
      tx = j.cx + (bx - j.w / 2) * j.s / j.h;
      ty = j.cy + (by - j.h / 2) * j.s / j.h;
      return true;
    }
    function colour(m, a) {
      var t0 = clock(), p = pal(a.hue), px = m.px, base = m.base, w = m.w, h = m.h, i = 0, x, y, k;
      // the colours flow out all the time, pushed on each beat (they stopped dead between beats: it stuttered)
      var push = Math.floor(a.beat) + 0.4 * a.ph + 0.6 * (1 - (1 - a.ph) * (1 - a.ph));
      var off = Math.floor(push * 24 + a.bass * 30 * a.e);
      var waves = [];                         // the hits: a ring of colour going out over the picture
      hits(hs, a, 1.3, function (q, age) {
        var r = age * w * 1.1, wd = w * 0.05;
        waves.push({ x: q.x * w, y: q.y * h, r: r, amp: 90 * q.v * (1 - age), wd: wd, o2: (r + 2 * wd) * (r + 2 * wd), i2: r > 2 * wd ? (r - 2 * wd) * (r - 2 * wd) : 0 });
      });
      for (y = 0; y < h; y++) {
        var near = null;
        for (k = 0; k < waves.length; k++) if (Math.abs(y - waves[k].y) < waves[k].r + 2 * waves[k].wd) (near || (near = [])).push(waves[k]);
        for (x = 0; x < w; x++, i++) {
          var b = base[i];
          if (b === INSIDE) { px[i] = 0xff000000; continue; }
          var o = off;
          if (near) for (k = 0; k < near.length; k++) {
            var wv = near[k], dx = x - wv.x, dy = y - wv.y, d2 = dx * dx + dy * dy;
            if (d2 < wv.o2 && d2 > wv.i2) { var d = (Math.sqrt(d2) - wv.r) / wv.wd; o += wv.amp * (1 - d * d / 4); }
          }
          px[i] = p[(b + o | 0) & 255];
        }
      }
      m.g.putImageData(m.img, 0, 0);
      colourMs = colourMs ? colourMs * 0.8 + 0.2 * (clock() - t0) : clock() - t0;
    }
    function show(g, m, s, W, H, punch) {   // picture m where it sits in the view now (centre cx, cy, s high)
      var k = m.s / s * punch, ox = (m.cx - cx) / s * H * punch, oy = (m.cy - cy) / s * H * punch;
      g.drawImage(m.c, W / 2 + ox - W * k / 2, H / 2 + oy - H * k / 2, W * k, H * k);
    }
    nextDive();
    return { where: function () { return { cx: cx, cy: cy, s: scaleAt(zb), zb: zb, out: outTo >= 0, tour: tour, dmax: dmax, dives: dives, mapW: mapW }; },   // for the tests
      hit: function (h) { keep(hs, h); if (hs.length > 4) hs.shift(); }, draw: function (g, W, H, a) {
      now = a.t;
      depthKnob = a.p > 0 ? a.p : 0;
      zb += a.dt * speed(a);
      if (outTo >= 0 && zb <= outTo) {        // backed out far enough: dive again, somewhere new
        var top = outTo <= 0;
        zb = Math.max(0, outTo);
        outTo = -1;
        if (top) nextDive(); else needPick = true;
      }
      if (outTo === 0 && zb < 24) { tx = -0.6; ty = 0; }                   // near the top again: back over the whole set
      if (a.mt > 0.05) {                       // a finger held off the middle: the view flies that way, half a screen a second at the edge
        var fs = scaleAt(zb) * 0.5 * a.dt * a.mt;
        tx += (a.mx || 0) * fs * W / H;
        ty += (a.my || 0) * fs;
      }
      var f = 1 - Math.exp(-a.dt / 1.2);       // the view glides to where it's heading
      cx += (tx - cx) * f;
      cy += (ty - cy) * f;
      if (!job) start(a);
      if (job && !wk) {                       // no workers: a few rows a frame, here
        var j = job, y1 = Math.min(j.h, j.row + Math.max(1, Math.round((cur ? 960 : 4800) / j.w)));
        var r = mandel({ w: j.w, h: j.h, s: j.s, cx: j.cx, cy: j.cy, maxIt: j.maxIt, k: BANDS, e2: j.e2, y0: j.row, y1: y1 });
        r.id = j.id;
        r.y0 = j.row;
        j.row = y1;
        if (y1 < j.h) j.left++;
        part(r);
      }
      var s = scaleAt(zb), punch = 1 + 0.015 * a.kick * a.e;
      onGPU = false;
      if (gpu && s > gpuMin) {
        var push = Math.floor(a.beat) + 0.4 * a.ph + 0.6 * (1 - (1 - a.ph) * (1 - a.ph)), ws = [];
        hits(hs, a, 1.3, function (q, age) { ws.push([q.x * W, q.y * H, age * W * 1.1, W * 0.05, 90 * q.v * (1 - age)]); });
        onGPU = gpu(g, W, H, function (u) {
          u.f2("ctr", cx, cy);
          u.f("sc", s / H / punch);
          u.f("maxIt", Math.min(1500, Math.round(120 + 60 * Math.log(3.2 / s) / Math.LN2)));
          u.f("off", (push * 24 + a.bass * 30 * a.e) % 256);
          u.f("hue", a.hue);
          for (var n = 0; n < 4; n++) { var q = ws[n] || [0, 0, 0, 1, 0]; u.f4("w" + n, q[0], q[1], q[2], q[3]); }
          u.f4("wa", ws[0] ? ws[0][4] : 0, ws[1] ? ws[1][4] : 0, ws[2] ? ws[2][4] : 0, ws[3] ? ws[3][4] : 0);
        });
        if (onGPU) return;
      }
      g.fillStyle = "#000";
      g.fillRect(0, 0, W, H);
      if (old) show(g, old, s, W, H, punch);  // under the new one, for its edges while it's ahead of the zoom
      if (cur) { colour(cur, a); show(g, cur, s, W, H, punch); }
    } };
  } });

  // ---------------------------------------------------------------- Plasma '95: the demoscene plasma
  // On the GPU (WebGL) every pixel at the deck's full size, the colours smooth (no palette steps); in JS a small
  // picture stretched up, as before. The same sums: units of 80 across, 45 down.
  var PLASMA_FS = "uniform vec4 ph,s0,s1,s2,s3,sr;uniform vec2 c;uniform float off,hue;" +
    "float stone(vec2 p,vec4 s,float r){float d=distance(p,s.xy);return d<r?s.z*sin(d*.6-s.w)*(1.-d/(r+.25)):0.;}" +
    "void main(){vec2 u=gl_FragCoord.xy/res,p=vec2(u.x*80.,(1.-u.y)*45.);" +
    "float v=sin(p.x*.16+ph.x)+sin(p.y*.21-ph.y)+sin((p.x+p.y)*.11+ph.z)+sin(distance(p,c)*.22-ph.w);" +
    "v+=stone(p,s0,sr.x)+stone(p,s1,sr.y)+stone(p,s2,sr.z)+stone(p,s3,sr.w);" +
    "float i=mod((v+4.)*32.+off,256.);gl_FragColor=vec4(hsl(hue+i*1.40625,.9,.35+.2*sin(i*.0490874)),1.);}";
  S.push({ name: "Plasma '95", short: "Plasma95", make: function (W) {
    var w = W >= 960 ? 320 : W >= 480 ? 160 : 80, h = Math.round(w * 9 / 16), lo = pixels(w, h), t = 0, sn = new Float32Array(1024), k = 80 / w;
    for (var i = 0; i < 1024; i++) sn[i] = Math.sin(i / 1024 * TAU);
    function sin(x) { return sn[(Math.floor(x / TAU * 1024) % 1024 + 1024) % 1024]; }
    var pal = palette(function (i, hue) { return rgba(hue + i * 360 / 256, 0.9, 0.35 + 0.2 * Math.sin(i / 256 * TAU * 2)); });
    var hs = [], gpu = shader("plasma", PLASMA_FS);
    return { hit: function (h) { keep(hs, h); if (hs.length > 4) hs.shift(); }, draw: function (g, W, H, a) {
      t += a.dt * (0.5 + 1.3 * a.e * (0.4 + a.bass));
      var gs = [];                            // the GPU: the same, every pixel (phases wrapped: they only go into sines)
      hits(hs, a, 1.8, function (q, age) { gs.push([q.x * 80, q.y * 45, 2.5 * q.v * (1 - age), age * 14, age * 72]); });
      var drawn = gpu(g, W, H, function (u) {
        u.f4("ph", (t * 1.1) % TAU, (t * 0.9) % TAU, (t * 0.6) % TAU, (t * 1.7) % TAU);
        u.f2("c", 80 * (0.5 + 0.45 * (a.mx || 0)) + 18 * Math.sin(t * 0.3), 45 * (0.5 + 0.45 * (a.my || 0)));
        u.f("off", (a.beat * 12 + a.kick * 24 * a.e) % 256);
        u.f("hue", a.hue + 280);
        for (var n = 0; n < 4; n++) { var q = gs[n] || [0, 0, 0, 0, 0]; u.f4("s" + n, q[0], q[1], q[2], q[3]); }
        u.f4("sr", gs[0] ? gs[0][4] : 0, gs[1] ? gs[1][4] : 0, gs[2] ? gs[2][4] : 0, gs[3] ? gs[3][4] : 0);
      });
      if (drawn) return;
      var p = pal(a.hue + 280), px = lo.px, off = Math.floor(a.beat * 12 + a.kick * 24 * a.e), cx = w * (0.5 + 0.45 * (a.mx || 0)) + 18 / k * sin(t * 0.3), cy = h * (0.5 + 0.45 * (a.my || 0));   // the finger: the rings' middle
      var stones = [];                        // the hits: rings of waves out from where they fell
      hits(hs, a, 1.8, function (q, age) { stones.push({ x: q.x * w, y: q.y * h, amp: 2.5 * q.v * (1 - age), ph: age * 14, r: age * w * 0.9 }); });
      for (var y = 0; y < h; y++) {
        for (var x = 0; x < w; x++) {
          var dx = x - cx, dy = y - cy;
          var v = sin(x * k * 0.16 + t * 1.1) + sin(y * k * 0.21 - t * 0.9) + sin((x + y) * k * 0.11 + t * 0.6) + sin(Math.sqrt(dx * dx + dy * dy) * k * 0.22 - t * 1.7);
          for (var s2 = 0; s2 < stones.length; s2++) {
            var st = stones[s2], ex = x - st.x, ey = y - st.y, d = Math.sqrt(ex * ex + ey * ey);
            if (d < st.r) v += st.amp * sin(d * k * 0.6 - st.ph) * (1 - d / (st.r + 1));
          }
          px[y * w + x] = p[(Math.floor((v + 4) * 32) + off) & 255];
        }
      }
      lo.g.putImageData(lo.img, 0, 0);
      g.drawImage(lo.c, 0, 0, W, H);
    } };
  } });

  // ---------------------------------------------------------------- Vector '98: wireframes over a neon grid
  var SOLIDS = (function () {
    var p = (1 + Math.sqrt(5)) / 2, l = [];
    l.push([[-1, -1, -1], [1, -1, -1], [1, 1, -1], [-1, 1, -1], [-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]]);
    l.push([[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]);
    l.push([[0, 1, p], [0, -1, p], [0, 1, -p], [0, -1, -p], [1, p, 0], [-1, p, 0], [1, -p, 0], [-1, -p, 0], [p, 0, 1], [-p, 0, 1], [p, 0, -1], [-p, 0, -1]]);
    l.push([[1, 1, 1], [1, -1, -1], [-1, 1, -1], [-1, -1, 1]]);
    return l.map(function (v) {               // edges: the pairs at the shortest distance
      var e = [], best = Infinity, i, j, d;
      for (i = 0; i < v.length; i++) for (j = i + 1; j < v.length; j++) {
        d = Math.hypot(v[i][0] - v[j][0], v[i][1] - v[j][1], v[i][2] - v[j][2]);
        if (d < best - 1e-6) { best = d; e = []; }
        if (Math.abs(d - best) < 1e-6) e.push([i, j]);
      }
      var r = Math.max.apply(null, v.map(function (q) { return Math.hypot(q[0], q[1], q[2]); }));
      return { v: v.map(function (q) { return [q[0] / r, q[1] / r, q[2] / r]; }), e: e };
    });
  })();
  function wire(g, sol, x, y, sc, ry, rx, hue, alpha, u) {
    var cs = Math.cos(ry), sn = Math.sin(ry), cx = Math.cos(rx), sx = Math.sin(rx);
    var pts = sol.v.map(function (q) {
      var x1 = q[0] * cs - q[2] * sn, z1 = q[0] * sn + q[2] * cs, y1 = q[1] * cx - z1 * sx, z2 = q[1] * sx + z1 * cx, k = 2.6 / (z2 + 3.2);
      return [x + x1 * sc * k, y + y1 * sc * k];
    });
    for (var pass = 0; pass < 2; pass++) {
      g.strokeStyle = pass ? hsl(hue, 90, 70, 0.95 * alpha) : hsl(hue, 90, 50, 0.25 * alpha);
      g.lineWidth = (pass ? 1.2 : 4) * u;
      g.beginPath();
      sol.e.forEach(function (e) { g.moveTo(pts[e[0]][0], pts[e[0]][1]); g.lineTo(pts[e[1]][0], pts[e[1]][1]); });
      g.stroke();
    }
  }
  // A pad throws a solid from where it is into orbit round the big one: caught over half a second, then round
  // a tilted ring that drifts, a comet tail behind it, for two bars; at the end it spirals in. The pad's row
  // sets the ring's size, its column the solid and colour, the velocity how fast it goes; the way round is
  // random. Ten at most.
  var CAPTURE = 0.6, ORBITS = 10;
  S.push({ name: "Vector '98", short: "Vector98", make: function () {
    var ry = 0, rx = 0, orb = [], turned = 0;
    function place(o, s, T) {                    // the orbiter's point in the solid's own units, s seconds in
      var end = Math.max(0, (s - T * 0.8) / (T * 0.2)), r = o.r * (1 - end * end), th = o.th + o.w * s;
      var tilt = o.tilt + 0.25 * Math.sin(s * o.pw), node = o.node + s * o.prec;
      var x = r * Math.cos(th), z = r * Math.sin(th), y = z * Math.sin(tilt);
      z *= Math.cos(tilt);
      var cn = Math.cos(node), sn = Math.sin(node);
      return [x * cn - y * sn, x * sn + y * cn, z];
    }
    return { hit: function (h) {
      orb.push({ t0: h.t0, x: h.x, y: h.y, v: h.v, col: h.col, r: 1.2 + 0.17 * (h.row % 4) + 0.12 * Math.random(),
        th: Math.random() * TAU, w: (Math.random() < 0.5 ? -1 : 1) * (0.9 + 1.8 * h.v), tilt: 0.35 + Math.random() * 0.9,
        node: (Math.random() - 0.5) * 1.6, prec: (Math.random() - 0.5) * 0.4, pw: 0.3 + Math.random() * 0.5, spin: Math.random() * TAU });
      if (orb.length > ORBITS) orb.shift();
    }, draw: function (g, W, H, a) {
      var m = Math.min(W, H), horizon = H * 0.58, i, z, y;
      fade(g, W, H, 0.45);
      g.globalCompositeOperation = "lighter";
      // the grid: a line a beat comes at you
      g.strokeStyle = hsl(a.hue + 300, 90, 55, 0.5 + 0.3 * a.kick * a.e);
      g.lineWidth = a.u;
      g.beginPath();
      for (i = 0; i < 10; i++) {
        z = i + 1 - a.ph;
        y = horizon + (H - horizon) * 0.9 / z;
        if (y > H) continue;
        g.moveTo(0, y);
        g.lineTo(W, y);
      }
      for (i = -8; i <= 8; i++) { g.moveTo(W / 2 + i * W * 0.02, horizon); g.lineTo(W / 2 + i * W * 0.22, H); }
      g.stroke();
      // the solid: another each bar, a punch on the kick
      var sol = SOLIDS[Math.floor(a.beat / a.bar) % SOLIDS.length], cx = W / 2, cy = horizon * 0.55, sc = m * 0.3;
      ry += a.dt * (0.4 + 1.6 * a.e * (0.3 + a.mid));
      rx = 0.4 + 0.25 * Math.sin(a.beat * Math.PI / 4) + 1.2 * (a.my || 0);   // the finger turns it, up and down
      var turn = 2.2 * (a.mx || 0);                                            // and round
      ry += turn - turned;
      turned = turn;
      wire(g, sol, cx, cy, sc * (1 + 0.3 * a.kick * a.e), ry, rx, a.hue + 180, 1, a.u);
      // the orbiters
      var T = 8 * 60 / a.bpm;
      function screen(q) { var k = 2.6 / (q[2] + 3.2); return [cx + q[0] * sc * k, cy + q[1] * sc * k, k]; }
      for (i = orb.length - 1; i >= 0; i--) {
        var o = orb[i], s = a.t - o.t0;
        if (s > T || s < -1) { orb.splice(i, 1); continue; }
        if (s < 0) continue;
        var hue = a.hue + COL_HUES[o.col], fadeOut = Math.min(1, (T - s) / (T * 0.2)), p = screen(place(o, s, T)), cap = Math.min(1, s / CAPTURE);
        if (cap < 1) {                                // caught: from the pad into the ring
          var e3 = 1 - Math.pow(1 - cap, 3);
          p[0] = o.x * W + (p[0] - o.x * W) * e3;
          p[1] = o.y * H + (p[1] - o.y * H) * e3;
          p[2] = 1 + (p[2] - 1) * e3;
          g.strokeStyle = hsl(hue, 90, 60, 0.5 * (1 - cap));        // the tether
          g.lineWidth = a.u;
          g.beginPath(); g.moveTo(cx, cy); g.lineTo(p[0], p[1]); g.stroke();
        }
        // the ring, faint, and the tail along it
        g.lineWidth = a.u;
        g.strokeStyle = hsl(hue, 80, 55, 0.12 * cap * fadeOut);
        g.beginPath();
        for (var k = 0; k <= 40; k++) {
          var q = screen(place({ r: o.r, th: k / 40 * TAU, w: 0, tilt: o.tilt, pw: o.pw, node: o.node, prec: o.prec }, s, 1e9));
          if (k) g.lineTo(q[0], q[1]); else g.moveTo(q[0], q[1]);
        }
        g.stroke();
        var prev = p;
        for (k = 1; k <= 10; k++) {
          var ts = s - k * 0.045;
          if (ts < CAPTURE * 0.5) break;
          var qt = screen(place(o, ts, T));
          g.strokeStyle = hsl(hue, 95, 65, 0.7 * (1 - k / 10) * fadeOut);
          g.lineWidth = (3 * (1 - k / 10) + 0.5) * a.u * qt[2];
          g.beginPath(); g.moveTo(prev[0], prev[1]); g.lineTo(qt[0], qt[1]); g.stroke();
          prev = qt;
        }
        wire(g, SOLIDS[o.col % SOLIDS.length], p[0], p[1], m * (0.05 + 0.06 * o.v) * p[2] * (1 + 0.4 * a.kick * a.e),
             ry * 2.5 + o.spin + s * 2, rx + s * 1.3, hue, fadeOut, a.u);
      }
      g.globalCompositeOperation = "source-over";
    } };
  } });

  // A pad fires a salvo down the tunnel: two to five rings of its colour, one a 16th, harder for more; and the
  // tunnel bends towards the pad, the far end most, then straightens over two beats.
  S.push({ name: "Tunnel '01", short: "Tunnel01", make: function () {
    var rings = [], spawned = -1, shots = [], bend = { x: 0, y: 0, t0: -1e9, v: 0 }, bpm = 120;
    return { hit: function (h) {
      var n = 2 + Math.round(3 * h.v), sx = 15 / bpm;            // a 16th apart
      for (var k = 0; k < n; k++) shots.push({ t0: h.t0 + k * sx, k: k, x: h.x, y: h.y, v: h.v * (1 - 0.12 * k), col: h.col, n: n });
      if (shots.length > 30) shots.splice(0, shots.length - 30);
      bend = { x: h.x - 0.5, y: h.y - 0.5, t0: h.t0, v: h.v };
    }, draw: function (g, W, H, a) {
      var m = Math.min(W, H), e8 = Math.floor(a.beat * 2), i, beat = 60 / a.bpm;
      bpm = a.bpm;
      if (e8 !== spawned) {
        spawned = e8;
        rings.push({ z: 8, h: a.hue + e8 * 9, sides: 3 + (Math.floor(a.beat / a.bar) % 4), b: e8 % 2 ? 0.6 : 1 });
      }
      var bs = a.t - bend.t0, bk = bs < 0 ? 0 : Math.min(1, bs / 0.15) * Math.exp(-bs / beat) * (0.5 + 0.5 * bend.v);
      function centre(z) {
        var far = Math.min(1, z / 6) * bk;
        var lean = Math.min(1, z / 8);              // the finger: where the far end goes
        return [W / 2 + W * 0.12 * Math.sin(a.t * 0.7 + z * 0.35) + bend.x * W * 0.7 * far + (a.mx || 0) * W * 0.45 * lean,
                H / 2 + H * 0.1 * Math.cos(a.t * 0.5 + z * 0.3) + bend.y * H * 0.7 * far + (a.my || 0) * H * 0.45 * lean];
      }
      function poly(c, R, sides, an0) {
        g.beginPath();
        for (var j = 0; j <= sides; j++) {
          var an = an0 + j / sides * TAU;
          if (j) g.lineTo(c[0] + Math.cos(an) * R, c[1] + Math.sin(an) * R); else g.moveTo(c[0] + Math.cos(an) * R, c[1] + Math.sin(an) * R);
        }
        g.stroke();
      }
      fade(g, W, H, 0.3);
      g.globalCompositeOperation = "lighter";
      var v = a.dt * 3.2 * (a.bpm / 120) * (0.6 + 0.8 * a.e);
      for (i = rings.length - 1; i >= 0; i--) {
        var r = rings[i];
        r.z -= v;
        if (r.z <= 0.25) { rings.splice(i, 1); continue; }
        var alpha = Math.min(1, (8 - r.z) / 2) * Math.min(1, r.z) * r.b * (0.6 + 0.4 * a.kick);
        g.strokeStyle = hsl(r.h, 85, 60, alpha);
        g.lineWidth = Math.max(1, 3 / r.z) * a.u;
        poly(centre(r.z), m * 0.55 / r.z, r.sides, a.t * 0.4 + r.z * 0.25);
      }
      var life = 1.4;                               // each shot: from the pad, away down the bent tunnel
      for (i = shots.length - 1; i >= 0; i--) {
        var p = shots[i], age = (a.t - p.t0) / life;
        if (age >= 1 || age < -2) { shots.splice(i, 1); continue; }
        if (age < 0) continue;
        var z = 0.5 + 7.5 * age * age, f = 1.5 / (1 + z), c = centre(z), sides = 3 + p.col % 6;
        c = [c[0] + (p.x * W - W / 2) * f, c[1] + (p.y * H - H / 2) * f];
        for (var ps = 0; ps < 2; ps++) {
          g.strokeStyle = hsl(a.hue + COL_HUES[p.col] + p.k * 12, 95, ps ? 72 : 55, (1 - age) * (0.5 + 0.5 * p.v) * (ps ? 1 : 0.3));
          g.lineWidth = Math.max(1, (ps ? 5 : 14) * p.v / z) * a.u;
          poly(c, m * 0.55 / z, sides, age * 3 * (p.k % 2 ? -1 : 1) + p.k * 0.4);
        }
      }
      g.globalCompositeOperation = "source-over";
    } };
  } });

  // ---------------------------------------------------------------- Laser '24: beams and a Lissajous figure
  S.push({ name: "Laser '24", short: "Laser24", make: function () {
    var hs = [];
    return { hit: function (h) { keep(hs, h); }, draw: function (g, W, H, a) {
      var m = Math.min(W, H), step = Math.floor(a.beat * 4), i, n = 8 + Math.floor(8 * a.e);
      fade(g, W, H, 0.35);
      g.globalCompositeOperation = "lighter";
      var fx = a.mx || 0, fy = a.my || 0;     // the finger: the fan's foot and lean, and where the figure is
      var ox = W * (0.5 + 0.3 * fx), oy = H * 1.05, spread = (0.45 + 0.35 * Math.sin(a.beat * TAU / 8)) * (0.7 + 0.5 * a.kick * a.e),
          sweep = Math.sin(a.beat * Math.PI / 2) * 0.35 * (1 - 0.5 * Math.abs(fx)) + 0.5 * fx;
      // the newest pad in the last beat pulls the whole fan onto its point and lets it go again
      var beat = 60 / a.bpm, cv = null, cw = 0;
      for (i = 0; i < hs.length; i++) { var ag = a.t - hs[i].t0; if (ag >= 0 && ag < beat && (!cv || hs[i].t0 > cv.t0)) cv = hs[i]; }
      if (cv) {
        cw = Math.sin(Math.PI * (a.t - cv.t0) / beat) * (0.6 + 0.4 * cv.v);
        var aim = Math.atan2(cv.y * H - oy, cv.x * W - ox);
      }
      for (var pass = 0; pass < 2; pass++) {
        g.lineWidth = (pass ? 1 : 5) * a.u;
        for (i = 0; i < n; i++) {
          if (a.e > 0.7 && (step + i) % 2) continue;                       // chopped on the 16ths when hard
          var an = -Math.PI / 2 + sweep + (i / (n - 1) - 0.5) * spread * Math.PI;
          if (cv) an += (aim + (i / (n - 1) - 0.5) * 0.06 - an) * cw;
          g.strokeStyle = hsl(a.hue + 120 + (i % 2) * 40 + (cv ? (COL_HUES[cv.col] - 120) * cw : 0), 100, pass ? 65 : 50, pass ? 0.8 : 0.1 + 0.1 * a.bass);
          g.beginPath();
          g.moveTo(ox, oy);
          g.lineTo(ox + Math.cos(an) * H * 1.6, oy + Math.sin(an) * H * 1.6);
          g.stroke();
        }
      }
      if (cv && cw > 0.3) glow(g, cv.x * W, cv.y * H, m * 0.12 * cw, a.hue + COL_HUES[cv.col], 100, 85, 0.8 * (cw - 0.3) / 0.7);   // where they meet
      var R = m * 0.28 * (0.8 + 0.35 * a.bass * a.e), ph = a.beat * Math.PI / 4;
      for (pass = 0; pass < 2; pass++) {
        g.strokeStyle = hsl(a.hue + 330, 100, pass ? 70 : 50, pass ? 0.9 : 0.15);
        g.lineWidth = (pass ? 1.2 : 5) * a.u;
        g.beginPath();
        for (i = 0; i <= 120; i++) {
          var s = i / 120 * TAU, x = W * (0.5 + 0.3 * fx) + R * 1.3 * Math.sin(3 * s + ph), y = H * (0.45 + 0.3 * fy) + R * Math.sin(2 * s);
          if (i) g.lineTo(x, y); else g.moveTo(x, y);
        }
        g.stroke();
      }
      hits(hs, a, 0.9, function (p, age) {           // a starburst of beams out of the hit, turning as it goes
        var nb = 6 + Math.round(10 * p.v), L = m * (0.3 + 0.9 * p.v) * Math.sqrt(age), x = p.x * W, y = p.y * H;
        for (var ps = 0; ps < 2; ps++) {
          g.lineWidth = (ps ? 1 : 5) * a.u;
          g.strokeStyle = hsl(a.hue + COL_HUES[p.col], 100, ps ? 70 : 50, (1 - age) * (ps ? 0.9 : 0.15));
          g.beginPath();
          for (var b = 0; b < nb; b++) {
            var an = b / nb * TAU + age * 1.5 + p.col;
            g.moveTo(x + Math.cos(an) * L * 0.15, y + Math.sin(an) * L * 0.15);
            g.lineTo(x + Math.cos(an) * L, y + Math.sin(an) * L);
          }
          g.stroke();
        }
      });
      g.globalCompositeOperation = "source-over";
    } };
  } });

  // ---------------------------------------------------------------- Fire '93: the demoscene fire
  // Heat rises from a row of embers at the bottom, each cell the average of the three below and the one under
  // those, less a random cooling; the palette turns that into flame. The bass feeds the embers, a kick throws
  // a gust and a shower of sparks, the sway comes from the mids and a slow wind leans the whole fire. Every eight
  // bars the fire is laid differently (a bed, torches, one blaze, rolling waves, twin fires) and its colour moves
  // (orange, red, blue gas, green), so it does not repeat. A pad lights a fireball where it is and throws sparks.
  // Scene knob: how tall the flames are (0: the music decides).
  var FIRE_HUES = [0, 0, 0, 0, -14, -14, 175, 95, 290];
  S.push({ name: "Fire '93", short: "Fire93", make: function (W) {
    var w = W >= 1280 ? 288 : W >= 640 ? 208 : 144, h = Math.round(w * 9 / 16), k = w / 192, lo = pixels(w, h), heat = new Uint8Array(w * (h + 1)), hs = [], sparks = [];
    var cur = new Float32Array(w), old = new Float32Array(w), rs = 2463534242, style = 0, phrase = -1, mixT = 1, hueOff = 0, hueTo = 0, acc = 1, kicked = false, i;
    var pal = palette(function (i, hue) {         // black, red, orange, yellow, white
      var t = i / 255;
      return rgba(hue + 6 + 52 * t, t > 0.85 ? 1 - (t - 0.85) * 4 : 1, t < 0.7 ? t * 0.75 : 0.525 + (t - 0.7) * 1.4);
    });
    function rnd() { rs ^= rs << 13; rs ^= rs >>> 17; rs ^= rs << 5; return (rs >>> 8 & 65535) / 65536; }
    function lay(st, t, out) {                    // how hard each ember burns along the bottom, 0..1
      var x, u, v, j;
      for (x = 0; x < w; x++) {
        u = x / w;
        switch (st) {
          case 0: v = 0.6; break;                                                                    // a bed of embers
          case 1: v = 0; for (j = 0; j < 5; j++) { var d = u - (j + 0.5) / 5 - 0.04 * Math.sin(t * 0.7 + j * 2); v = Math.max(v, Math.exp(-d * d / 0.0012)); } break;   // torches
          case 2: v = Math.exp(-Math.pow(u - 0.5 - 0.1 * Math.sin(t * 0.4), 2) / 0.04); break;      // one big blaze
          case 3: v = Math.pow(0.5 + 0.5 * Math.sin(u * 14 + t * 1.5), 1.5); break;                  // waves
          default: v = Math.max(Math.exp(-Math.pow(u - 0.25 - 0.06 * Math.sin(t * 0.5), 2) / 0.012), Math.exp(-Math.pow(u - 0.75 + 0.06 * Math.sin(t * 0.43), 2) / 0.012));   // twin fires
        }
        out[x] = v * (0.7 + 0.3 * rnd());
      }
    }
    lay(0, 0, cur);
    return { hit: function (p) {
      keep(hs, p);
      for (var n = Math.round(8 + 28 * p.v); n > 0; n--) {
        sparks.push({ x: p.x * w + (Math.random() - 0.5) * 6 * k, y: p.y * h, vx: (Math.random() - 0.5) * 24 * k, vy: -(14 + Math.random() * 40) * (0.6 + p.v) * k, t0: p.t0, l: 0.5 + Math.random() * 0.9 });
      }
      if (sparks.length > 300) sparks.splice(0, sparks.length - 300);
    }, draw: function (g, W, H, a) {
      var x, y, n, p, px = lo.px, ph = Math.floor(a.beat / (a.bar * 8));
      if (ph !== phrase) {                                  // a new phrase: another layout, another colour, glided to
        if (phrase >= 0) {
          old.set(cur);
          style = (style + 1 + Math.floor(rnd() * 4)) % 5;
          hueTo = FIRE_HUES[Math.floor(rnd() * FIRE_HUES.length)];
          mixT = 0;
        }
        phrase = ph;
      }
      mixT = Math.min(1, mixT + a.dt / 1.5);
      hueOff += (hueTo - hueOff) * Math.min(1, a.dt * 1.2);
      p = pal(a.hue + hueOff);
      kicked = kicked || a.kickNew;
      acc += a.dt * 30;                                     // the flames step on 30 times a second, however often drawn
      if (acc >= 1) {
      acc = Math.min(1, acc - 1);
      var kn = kicked;
      kicked = false;
      lay(style, a.t, cur);
      var hf = a.p > 0 ? 0.2 + 0.8 * a.p : 0.3 + 0.4 * (0.6 * a.e + 0.4 * a.bass), cool = 255 / (Math.max(0.15, hf + 0.2 * a.kick) * h), cc = cool * 1.2 / 65536 * 256;
      var seed = Math.min(1, 0.3 + 0.7 * (0.5 * a.bass + 0.5 * a.e)), base = h * w, gust = kn || a.kick > 0.8, m = mixT * mixT * (3 - 2 * mixT);
      for (x = 0; x < w; x++) heat[base + x] = gust ? 255 : 255 * seed * (old[x] + (cur[x] - old[x]) * m);
      if (kn) for (n = 0; n < 6; n++) sparks.push({ x: rnd() * w, y: h - 2, vx: (rnd() - 0.5) * 16 * k, vy: -(20 + rnd() * 30) * k, t0: a.t, l: 0.6 + rnd() * 0.8 });
      hits(hs, a, 0.4, function (q, age) {                 // a fireball: the heat set high in a disc, fading as it ages
        var r = (3 + 7 * q.v) * k, cx = q.x * w, cy = q.y * h, lvl = 255 * (1 - age);
        for (var yy = Math.max(0, Math.floor(cy - r)); yy < Math.min(h, cy + r); yy++) for (var xx = Math.max(0, Math.floor(cx - r)); xx < Math.min(w, cx + r); xx++) {
          var d = (xx - cx) * (xx - cx) + (yy - cy) * (yy - cy);
          if (d < r * r && heat[yy * w + xx] < lvl) heat[yy * w + xx] = lvl;
        }
      });
      if (a.mt > 0.3) {                                      // a finger held: a torch where it is
        var tx = (1 + (a.mx || 0)) / 2 * w, ty = (1 + (a.my || 0)) / 2 * h, tr = 4 * k;
        for (var ty2 = Math.max(0, Math.floor(ty - tr)); ty2 < Math.min(h, ty + tr); ty2++) for (var tx2 = Math.max(0, Math.floor(tx - tr)); tx2 < Math.min(w, tx + tr); tx2++) {
          if ((tx2 - tx) * (tx2 - tx) + (ty2 - ty) * (ty2 - ty) < tr * tr) heat[ty2 * w + tx2] = 230 + 25 * rnd();
        }
      }
      var lean = Math.sin(a.t * 0.27 + ph) * 0.5 * (1 - Math.abs(a.mx || 0)) + 1.6 * (a.mx || 0), amp = (0.4 + 1.2 * a.mid * a.e) * k;   // the finger: the wind
      for (y = 0; y < h; y++) {
        var sway = Math.floor(Math.sin(a.t * 0.9 + y * 0.07) * amp + lean + rnd()), row = y * w, below = row + w;
        for (x = 0; x < w; x++) {
          var xm = x + sway, xl = xm - 1, xr = xm + 1;                // the three cells below, the row wrapping round
          if (xl < 0) xl += w; else if (xl >= w) xl -= w;
          if (xm < 0) xm += w; else if (xm >= w) xm -= w;
          if (xr < 0) xr += w; else if (xr >= w) xr -= w;
          rs ^= rs << 13; rs ^= rs >>> 17; rs ^= rs << 5;
          var v = (heat[below + xl] + 2 * heat[below + xm] + heat[below + xr]) * 0.25 - cool * 0.4 - cc * (rs >>> 8 & 255);
          heat[row + x] = v < 0 ? 0 : v;
        }
      }
      for (n = 0; n < w * h; n++) px[n] = p[heat[n]];
      for (n = sparks.length - 1; n >= 0; n--) {           // sparks over the flame, up and out
        var s = sparks[n], ag = a.t - s.t0;
        if (ag > s.l) { sparks.splice(n, 1); continue; }
        if (ag < 0) continue;
        var sx = Math.round(s.x + s.vx * ag), sy = Math.round(s.y + s.vy * ag + 20 * k * ag * ag), c = p[255 - Math.round(90 * ag / s.l)];
        if (sx >= 0 && sx < w - 1 && sy >= 0 && sy < h) { px[sy * w + sx] = c; px[sy * w + sx + 1] = c; }
      }
      lo.g.putImageData(lo.img, 0, 0);
      }
      g.globalCompositeOperation = "source-over";
      g.imageSmoothingEnabled = true;
      var z = 1 + 0.03 * a.kick * a.e;
      g.drawImage(lo.c, W / 2 - W * z / 2, H - H * z, W * z, H * z);
    } };
  } });

  // ---------------------------------------------------------------- Flame '04: a strange attractor
  // The Clifford attractor, x' = sin(a y) + c cos(a x), y' = sin(b x) + d cos(b y): dozens of points go round it
  // thousands of times a frame and the places they land are counted, so its filaments glow where many pass
  // (what the flame fractals of 2003 did). A bank of settings (found by search: chaotic, and filling the picture
  // well, and still when glided into from another: two that fell into a small loop that way were left out), glided between every eight bars in an order that never repeats, each in its own colour; the picture
  // turns slowly and breathes, with a wobble the music pushes. A pad drops a handful of bright comets on the
  // pad's spot, and ripples the shape.
  // Scene knob: which of the first six settings (0: it changes by itself, through all of them).
  var CLIFF = [[-1.4, 1.6, 1.0, 0.7], [1.6, -0.6, -1.2, 1.6], [1.7, 1.7, 0.6, 1.2], [1.5, -1.8, 1.6, 0.9], [-1.7, 1.3, -0.1, -1.2], [-1.7, 1.8, -1.9, -0.4]
,
    [-0.9, -1.7, -1.6, 1], [1.6, -0.9, 1.8, 1], [1.5, 2, 0.4, 0.9], [-1.8, -1.4, 1.2, -0.5], [-1, -1, 1.1, 1.9], [-1.2, -0.8, 1.9, 1.5],
    [1.8, -1.2, -0.1, -1.1], [1, 1.4, -1.4, 1], [-1.4, 1.7, 0.8, 0.6], [-1.6, -0.7, -1.7, 1.5], [-1, -1.4, -1.4, -1], [-2, -1.2, -0.7, 0.9]];
  S.push({ name: "Flame '04", short: "Flame04", make: function (W) {
    var w = W >= 2560 ? 640 : W >= 1280 ? 400 : W >= 640 ? 320 : 192, h = Math.round(w * 9 / 16), lo = pixels(w, h), cnt = new Uint16Array(w * h), hs = [], comets = [], i;
    var ratio = w * h / (320 * 180), gn = Math.pow(ratio, 0.7), boost = Math.min(1.25, Math.sqrt(ratio));
    var lut = new Uint8Array(4096);
    for (i = 0; i < 4096; i++) lut[i] = Math.min(255, Math.round(255 * Math.log(1 + i * gn / 3) / Math.log(1 + 4095 / 3)));
    var pal = palette(function (i, hue) {
      var t = i / 255;
      return rgba(hue + 250 + 120 * t, 0.9 - 0.5 * t * t, Math.pow(t, 0.85) * 0.9);
    });
    var P = 48, px = new Float32Array(P), py = new Float32Array(P);
    for (i = 0; i < P; i++) { px[i] = Math.random() - 0.5; py[i] = Math.random() - 0.5; }
    var cur = CLIFF[0].slice(), from = CLIFF[0].slice(), to = CLIFF[0], idx = 0, morph = 1, reach = 2.8, phrase = -1, hueOff = 0, ang = 0, br = 1;
    var jolt = 0, spin = 0, turn = 0, kicks = 0, barSeen = -1, hueKick = 0;
    var psc = 1, ca = 1, sa = 0, NG = 65536, PASSES = 4, gpu = null, tried = false, cbuf = new Float32Array(120 * 12 * 2);
    function extent(c) { return 1 + Math.max(Math.abs(c[2]), Math.abs(c[3])) + 0.1; }
    function plot(x, y, wgt) {                   // the point on the picture (turned, and as big as it breathes), counted
      var sx = Math.round(w / 2 + (x * ca - y * sa) * psc * 1.35), sy = Math.round(h / 2 + (x * sa + y * ca) * psc);
      if (sx >= 0 && sx < w && sy >= 0 && sy < h) { var k = sy * w + sx, c = cnt[k] + wgt; cnt[k] = c > 4095 ? 4095 : c; }
    }
    return { dispose: function () { if (gpu) gpu.dispose(); gpu = null; }, hit: function (p) {
      keep(hs, p);
      var sc = 0.48 * h / reach * br, X = (p.x - 0.5) * w / (sc * 1.35), Y = (p.y - 0.5) * h / sc, cs = Math.cos(ang), sn = Math.sin(ang);
      for (var k = 0; k < 20; k++) {             // the pad's spot, taken back through the turn into the attractor's own numbers
        var jx = X + (Math.random() - 0.5) * 0.3, jy = Y + (Math.random() - 0.5) * 0.3;
        comets.push({ x: jx * cs + jy * sn, y: -jx * sn + jy * cs, t0: p.t0, w: Math.round(120 + 180 * p.v) });
      }
      if (comets.length > 120) comets.splice(0, comets.length - 120);
    }, draw: function (g, W, H, a) {
      var k, n, c = cur;
      // the kick hits it: a jolt (the picture punches in, flares and the shape jerks) and a shove to the spin
      if (a.kickNew) { jolt = 1; spin += (kicks++ % 2 ? -1 : 1) * (0.5 + 1.6 * a.e); }
      jolt *= Math.exp(-a.dt / 0.13);
      spin *= Math.exp(-a.dt / 0.3);
      turn += a.dt * (0.05 + 0.35 * a.e * a.bass) + spin * a.dt;
      var bar = Math.floor(a.beat / a.bar);
      if (bar !== barSeen) { if (barSeen >= 0 && a.e > 0.55) hueKick = (hueKick + 25 + 50 * a.e) % 360; barSeen = bar; }   // hot: the colour steps each bar
      var J = jolt * (0.35 + 0.65 * a.e);
      var ph = Math.floor(a.beat / (a.bar * (a.e > 0.6 ? 4 : 8))), want = idx;   // a new shape every eight bars, four when hot
      if (a.p > 0) want = Math.min(5, Math.floor(a.p * 6));
      else if (phrase < 0) phrase = ph;                        // the first eight bars stay on the first one
      else if (ph !== phrase) { phrase = ph; want = (idx + 1 + Math.floor(Math.random() * (CLIFF.length - 1))) % CLIFF.length; }   // any but this one
      if (want !== idx) { idx = want; from = cur.slice(); to = CLIFF[idx]; morph = 0; }
      var mt = 2.5 - 1.8 * a.e;                               // the glide to it: 2.5 s calm, under a second hot
      if (morph < 1 && morph + a.dt / mt >= 1) {         // arrived: half the points start afresh, so none stay in a loop of the old shape
        for (k = 0; k < P; k += 2) { px[k] = Math.random() - 0.5; py[k] = Math.random() - 0.5; }
        if (gpu) gpu.scatter();
      }
      morph = Math.min(1, morph + a.dt / mt);
      var m = morph * morph * (3 - 2 * morph), wob = 0.02 + 0.08 * a.mid * a.e;
      for (k = 0; k < 4; k++) cur[k] = from[k] + (to[k] - from[k]) * m + wob * Math.sin(a.beat * 0.5 + k * 1.7) + (k >= 2 ? 0.12 * J * (k % 2 ? -1 : 1) * (kicks % 2 ? 1 : -1) : 0);   // the kick jerks c and d (a pad ripples a and b)
      var flare = 0;                                           // a pad: the shape ripples (its column says which way) and flares
      hits(hs, a, 1.2, function (q, age) {
        var r = q.v * 0.22 * Math.sin(age * Math.PI * 2) * (1 - age) * (q.col % 2 ? 1 : -1);
        cur[0] += r;
        cur[1] -= r;
        flare = Math.max(flare, (0.4 + 0.6 * q.v) * (1 - age) * (1 - age));
      });
      var lift = 1 + 1.5 * Math.max(J, flare);                 // the kick and the pads: brighter
      reach = extent(cur);
      ang = turn + 0.4 * Math.sin(a.t * 0.11) + 2.4 * (a.mx || 0);   // it turns (faster with the bass), and breathes; the finger turns it more, and up close
      br = (1 + 0.07 * Math.sin(a.t * 0.37) + 0.16 * J) * (1 - 0.35 * (a.my || 0));
      ca = Math.cos(ang);
      sa = Math.sin(ang);
      psc = 0.48 * h / reach * br;
      var hueWant = ((idx * 83 + hueKick) % 360 + 360 + 180) % 360 - 180;
      if (Math.abs(hueWant - hueOff) > 180) hueOff += hueWant > hueOff ? 360 : -360;
      hueOff += (hueWant - hueOff) * Math.min(1, a.dt * (0.8 + 6 * a.e * a.e));   // each setting its own colour, glided to (hot: snapped)
      var steps = Math.round((5000 + 7000 * a.e + 3000 * a.kick) * boost / P);
      if (!tried) { tried = true; gpu = flameGPU(NG); }
      if (gpu) {                                                // the GPU: many more points, at the deck's full size
        var nc = 0;
        for (i = comets.length - 1; i >= 0; i--) {
          var cg = comets[i];
          if (a.t - cg.t0 > 1) { comets.splice(i, 1); continue; }
          if (a.t < cg.t0) continue;
          for (n = 0; n < 12 && nc < cbuf.length; n++) {
            var gx = Math.sin(c[0] * cg.y) + c[2] * Math.cos(c[0] * cg.x), gy = Math.sin(c[1] * cg.x) + c[3] * Math.cos(c[1] * cg.y);
            cg.x = gx; cg.y = gy;
            cbuf[nc++] = gx; cbuf[nc++] = gy;
          }
        }
        // a point counts as much as the JS picture's would at the same density (its pixels are bigger); W wide, but the count picture at most 1920
        var gw = Math.min(1920, W), gh = H * gw / W, dens = gw * gh / (w * h) * steps * P / (NG * PASSES) * lift;
        if (gpu.frame(g, W, H, { cl: c, rot: [ca, sa], sc: [0.96 * 1.35 * (H / W) / reach * br, 0.96 / reach * br], passes: PASSES, wgt: dens,
                                 keep: Math.pow(0.875 - 0.1 * a.e, a.dt * 30), comets: cbuf.subarray(0, nc), cometW: 200 * gw * gh / (w * h), gn: gn, hue: a.hue + hueOff })) return;
        gpu = null;                                             // lost: JS from now on
      }
      for (i = 0; i < P; i++) {
        var x = px[i], y = py[i];
        for (n = 0; n < steps; n++) {
          var nx = Math.sin(c[0] * y) + c[2] * Math.cos(c[0] * x), ny = Math.sin(c[1] * x) + c[3] * Math.cos(c[1] * y);
          x = nx;
          y = ny;
          plot(x, y, 1);
        }
        px[i] = x;
        py[i] = y;
      }
      for (i = comets.length - 1; i >= 0; i--) {              // comets: bright, a few steps a frame, for a second
        var cm = comets[i];
        if (a.t - cm.t0 > 1) { comets.splice(i, 1); continue; }
        if (a.t < cm.t0) continue;
        for (n = 0; n < 12; n++) {
          var cx2 = Math.sin(c[0] * cm.y) + c[2] * Math.cos(c[0] * cm.x), cy2 = Math.sin(c[1] * cm.x) + c[3] * Math.cos(c[1] * cm.y);
          cm.x = cx2;
          cm.y = cy2;
          plot(cm.x, cm.y, cm.w);
        }
      }
      var pl = pal(a.hue + hueOff), out = lo.px;
      for (i = 0; i < w * h; i++) {                           // colour it (lifted), and let what was lit fade, in one pass
        var v = cnt[i];
        out[i] = pl[lut[lift > 1.01 ? Math.min(4095, (v * lift) | 0) : v]];
        if (v) cnt[i] = v - (v >> 3) - (v < 8 ? 1 : 0);
      }
      lo.g.putImageData(lo.img, 0, 0);
      g.globalCompositeOperation = "source-over";
      g.imageSmoothingEnabled = true;
      g.drawImage(lo.c, 0, 0, W, H);
    } };
  } });

  // ---------------------------------------------------------------- Life '70: Conway's Game of Life, on the pads
  // A grid of cells, one generation each 8th, 16th or 32nd (the energy), glowing as they're born and fading as
  // they die. Each pad seeds the grid where it is, in its own colour: a glider for a soft hit, a chaotic
  // R-pentomino for a medium one, a handful of random cells for a hard one; the colour is inherited, so a pad's
  // colony stays its colour. A kick on the bar sends a glider across. It starts again if it dies out or fills up.
  // Scene knob: the rules (1-5: Life, HighLife, Day and Night, Seeds, Maze); 0 is Life with changes now and then.
  var RULES = [{ b: [3], s: [2, 3] }, { b: [3, 6], s: [2, 3] }, { b: [3, 6, 7, 8], s: [3, 4, 6, 7, 8] }, { b: [2], s: [] }, { b: [3], s: [1, 2, 3, 4, 5] }]
    .map(function (r) { return { b: r.b.reduce(function (m, n) { return m | 1 << n; }, 0), s: r.s.reduce(function (m, n) { return m | 1 << n; }, 0) }; });
  var GLIDER = [[1, 0], [2, 1], [0, 2], [1, 2], [2, 2]], RPENT = [[1, 0], [2, 0], [0, 1], [1, 1], [1, 2]];
  S.push({ name: "Life '70", short: "Life70", make: function () {
    var cols = 64, rows = 36, N = cols * rows, cell = new Uint8Array(N), nxt = new Uint8Array(N), tint = new Uint8Array(N), nt = new Uint8Array(N);
    var glow = new Float32Array(N), born = new Float32Array(N), hs = [], gen = -1, bar = -1, key = NaN, i;
    var lo = pixels(cols, rows), pal16 = new Uint32Array(128);
    function put(pat, x0, y0, t) { for (var k = 0; k < pat.length; k++) { var j = ((y0 + pat[k][1] + rows) % rows) * cols + (x0 + pat[k][0] + cols) % cols; cell[j] = 1; tint[j] = t; born[j] = 1; } }
    function soup(x0, y0, r, t) {
      for (var y = -r; y <= r; y++) for (var x = -r; x <= r; x++) if (Math.random() < 0.5) put([[x, y]], x0, y0, t);
    }
    function step(rule) {
      var live = 0, x, y;
      for (y = 0; y < rows; y++) for (x = 0; x < cols; x++) {
        var n = 0, tt = 0, j = y * cols + x;
        for (var dy = -1; dy <= 1; dy++) for (var dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          var q = ((y + dy + rows) % rows) * cols + (x + dx + cols) % cols;
          if (cell[q]) { n++; tt = tint[q]; }
        }
        var alive = cell[j] ? (rule.s >> n & 1) : (rule.b >> n & 1);
        nxt[j] = alive;
        nt[j] = cell[j] ? tint[j] : tt;
        if (alive && !cell[j]) born[j] = 1;
        live += alive;
      }
      var sw = cell; cell = nxt; nxt = sw;
      sw = tint; tint = nt; nt = sw;
      return live;
    }
    return { hit: function (p) { keep(hs, p); }, draw: function (g, W, H, a) {
      var rule = RULES[a.p > 0 ? Math.min(RULES.length - 1, Math.floor(a.p * RULES.length)) : [0, 1, 0, 2][Math.floor(a.beat / (a.bar * 8)) % 4]];
      var div = a.e > 0.8 ? 0.125 : a.e > 0.4 ? 0.25 : 0.5, gnow = Math.floor(a.beat / div), x, y;
      for (i = hs.length - 1; i >= 0; i--) {                    // the pads that have landed: seed where they are
        var p = hs[i];
        if (a.t < p.t0) continue;
        hs.splice(i, 1);
        var cx = Math.floor(p.x * cols), cy = Math.floor(p.y * rows), t = p.col;
        if (p.v < 0.4) put(GLIDER, cx - 1, cy - 1, t); else if (p.v < 0.75) put(RPENT, cx - 1, cy - 1, t); else soup(cx, cy, 3, t);
      }
      if (a.mt > 0.5) {                                        // a finger held: it draws cells where it goes, in the colour of its column
        var fx = Math.floor((1 + (a.mx || 0)) / 2 * (cols - 1)), fy = Math.floor((1 + (a.my || 0)) / 2 * (rows - 1)), ft = Math.min(7, Math.floor((1 + (a.mx || 0)) * 4));
        put([[0, 0], [Math.floor(Math.random() * 3) - 1, Math.floor(Math.random() * 3) - 1]], fx, fy, ft);
      }
      var bn = Math.floor(a.beat / a.bar);
      if (a.kickNew && bn !== bar) { bar = bn; put(GLIDER, Math.floor(Math.random() * cols), Math.floor(Math.random() * rows), Math.floor(Math.random() * 8)); }
      if (gnow !== gen) {
        gen = gnow;
        var live = step(rule);
        if (live < N * 0.015) { put(RPENT, Math.floor(Math.random() * cols), Math.floor(Math.random() * rows), Math.floor(Math.random() * 8)); soup(Math.floor(Math.random() * cols), Math.floor(Math.random() * rows), 4, Math.floor(Math.random() * 8)); }
        else if (live > N * 0.6) for (i = 0; i < N; i++) if (Math.random() < 0.35) cell[i] = 0;
      }
      var fall = Math.exp(-a.dt * 7), hue = Math.round(a.hue / 3) * 3;
      if (hue !== key) {                                       // 8 colours x 16 levels, the last a white-hot birth
        key = hue;
        for (i = 0; i < 8; i++) for (var lv = 0; lv < 16; lv++) pal16[i * 16 + lv] = lv === 15 ? rgba(hue + COL_HUES[i], 0.5, 0.92) : rgba(hue + COL_HUES[i], 0.92, 0.1 + 0.5 * lv / 14);
      }
      var punch = 0.25 * a.kick * a.e, px = lo.px;
      for (i = 0; i < N; i++) {
        glow[i] = cell[i] ? 1 : glow[i] * fall;
        born[i] *= fall;
        var gl = glow[i];
        px[i] = gl < 0.04 ? 0xff000000 : pal16[(tint[i] & 7) * 16 + (born[i] > 0.35 ? 15 : Math.min(14, Math.round(gl * (0.7 + punch) * 14)))];
      }
      lo.g.putImageData(lo.img, 0, 0);
      g.globalCompositeOperation = "source-over";
      g.globalAlpha = 1;
      g.fillStyle = "#000";
      g.fillRect(0, 0, W, H);
      g.imageSmoothingEnabled = false;                         // the cells, square ...
      g.drawImage(lo.c, 0, 0, W, H);
      g.imageSmoothingEnabled = true;                          // ... and the same again soft, over them, for the glow
      g.globalCompositeOperation = "lighter";
      g.globalAlpha = 0.5 + 0.3 * a.bass;
      g.drawImage(lo.c, -W / cols, -H / rows, W + 2 * W / cols, H + 2 * H / rows);
      g.globalAlpha = 1;
      g.globalCompositeOperation = "source-over";
    } };
  } });

  // ================================================================ the vizz.fm set
  // Ten scenes after the visualisers of vizz.fm (a 3D, WebGL music visualiser), drawn again for a 2D canvas on a
  // Chromecast: vector lines and small per-pixel pictures scaled up. Each keeps the idea and the look of its
  // namesake; what needs the full spectrum or the waveform (which the Move doesn't send yet) is not here.

  // the three bands as a spectrum: f 0 (lowest) .. 1 (highest)
  function band(a, f) { return f < 0.5 ? a.bass + (a.mid - a.bass) * f * 2 : a.mid + (a.high - a.mid) * (f - 0.5) * 2; }
  // sine and cosine from a table (4096 steps a turn): for the per-pixel scenes, several times cheaper than Math.sin
  var SINT = new Float32Array(4096), SINK = 4096 / TAU;
  (function () { for (var i = 0; i < 4096; i++) SINT[i] = Math.sin(i / SINK); })();
  function fsin(x) { return SINT[((x * SINK) | 0) & 4095]; }
  function fcos(x) { return SINT[((x * SINK + 1024) | 0) & 4095]; }
  // a smooth, cheap wobble in 2D (sums of sines): about -1..1
  function wob(x, y, t) { return 0.5 * (Math.sin(x * 3.1 + t * 0.7) * Math.sin(y * 2.7 - t * 0.5) + Math.sin((x + y) * 1.7 + t * 0.3)); }

  // ---------------------------------------------------------------- the GPU: per-pixel scenes as fragment shaders
  // A Chromecast with Google TV has WebGL2 (its probe says so). The per-pixel scenes work out every pixel of the
  // picture in a fragment shader there, at the deck's full size, instead of a small picture in JS stretched up
  // (blurry). One WebGL canvas serves them all (a deck draws, then copies it into its own 2D canvas), so changing
  // scenes or sizes makes no new contexts. Without WebGL (or if a shader won't compile, or the context is lost) a
  // scene draws as before, in JS: gpu(...) returns false. self.TVGPU says how it went, for the stats line.
  var GL = null;
  function glCtx() {
    if (GL !== null) return GL;
    GL = false;
    try {
      var c = canvas(16, 16), o = { alpha: false, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: false, powerPreference: "high-performance" };
      var gl = c.getContext && (c.getContext("webgl2", o) || c.getContext("webgl", o));
      if (!gl) { self.TVGPU = "no WebGL: drawn in JS"; return GL; }
      var buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);   // one triangle over the screen
      var hp = gl.getShaderPrecisionFormat && gl.getShaderPrecisionFormat(gl.FRAGMENT_SHADER, gl.HIGH_FLOAT);
      GL = { c: c, gl: gl, buf: buf, progs: {}, prec: hp && hp.precision > 0 ? "highp" : "mediump", lost: false };
      if (c.addEventListener) {
        c.addEventListener("webglcontextlost", function (e) { e.preventDefault(); GL.lost = true; self.TVGPU = "GPU lost: drawn in JS"; });
      }
      self.TVGPU = (self.WebGL2RenderingContext && gl instanceof WebGL2RenderingContext ? "WebGL2" : "WebGL") + " " + GL.prec;
    } catch (e) { GL = false; self.TVGPU = "no WebGL: " + e.message; }
    return GL;
  }
  function compile(G, name, frag) {
    var gl = G.gl;
    function sh(type, src) {
      var o = gl.createShader(type);
      gl.shaderSource(o, src);
      gl.compileShader(o);
      if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) throw new Error(name + ": " + gl.getShaderInfoLog(o));
      return o;
    }
    var prog = gl.createProgram();
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, "attribute vec2 p;void main(){gl_Position=vec4(p,0.,1.);}"));
    gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, "precision " + G.prec + " float;\n" + GLSL_LIB + frag));
    gl.bindAttribLocation(prog, 0, "p");
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(name + ": " + gl.getProgramInfoLog(prog));
    return { prog: prog, loc: {} };
  }
  var GLSL_LIB = "uniform vec2 res;\n" +
    "vec3 hsl(float h,float s,float l){vec3 k=clamp(abs(mod(h/60.+vec3(0.,4.,2.),6.)-3.)-1.,0.,1.);return l+s*(k-.5)*(1.-abs(2.*l-1.));}\n";
  // a scene's shader: returns draw(g, W, H, set), true if it drew; set(u) gives the uniforms (u.f, u.f2, u.m3)
  function shader(name, frag) {
    var G = glCtx(), P = null;
    if (!G) return function () { return false; };
    return function (g, W, H, set) {
      if (!G || G.lost) return false;
      if (P === null) {
        P = G.progs[name];
        if (P === undefined) {
          try { P = G.progs[name] = compile(G, name, frag); }
          catch (e) { P = G.progs[name] = false; self.TVGPU = "shader failed: " + String(e.message).slice(0, 160); if (self.console) console.warn(e.message); }
        }
      }
      if (!P) return false;
      var gl = G.gl, w = Math.max(16, Math.round(W)), h = Math.max(9, Math.round(H));
      if (G.c.width !== w || G.c.height !== h) { G.c.width = w; G.c.height = h; }
      gl.viewport(0, 0, w, h);
      gl.useProgram(P.prog);
      gl.bindBuffer(gl.ARRAY_BUFFER, G.buf);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      function loc(n) { return n in P.loc ? P.loc[n] : (P.loc[n] = gl.getUniformLocation(P.prog, n)); }
      gl.uniform2f(loc("res"), w, h);
      set({ f: function (n, v) { gl.uniform1f(loc(n), v); }, f2: function (n, x, y) { gl.uniform2f(loc(n), x, y); },
            f4: function (n, x, y, z, w) { gl.uniform4f(loc(n), x, y, z, w); },
            m3: function (n, m) { gl.uniformMatrix3fv(loc(n), false, m); } });
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      g.globalCompositeOperation = "source-over";
      g.globalAlpha = 1;
      g.drawImage(G.c, 0, 0, W, H);
      return true;
    };
  }

  // Flame '04 on the GPU (WebGL2 only): N points go round the attractor in a buffer that never leaves the GPU
  // (transform feedback), each pass moving every point one step and counting where it lands (drawn as a point,
  // added into a half-float picture); the picture fades a little each frame and is coloured as the JS one is. A
  // few hundred thousand points a frame where the JS draws about ten thousand: sharp at the deck's full size.
  var FLAME_VS = "#version 300 es\nin vec2 p;out vec2 q;uniform vec4 cl;uniform float step;uniform vec2 rot,sc;" +
    "void main(){vec2 n=p;if(step>.5)n=vec2(sin(cl.x*p.y)+cl.z*cos(cl.x*p.x),sin(cl.y*p.x)+cl.w*cos(cl.y*p.y));q=n;" +
    "vec2 r=vec2(n.x*rot.x-n.y*rot.y,n.x*rot.y+n.y*rot.x);gl_Position=vec4(r.x*sc.x,-r.y*sc.y,0.,1.);gl_PointSize=1.;}";
  var FLAME_PS = "#version 300 es\nprecision highp float;uniform float wgt;out vec4 o;void main(){o=vec4(wgt);}";
  var FADE_FS = "uniform float keep;void main(){gl_FragColor=vec4(0.,0.,0.,keep);}";
  var FLAME_TONE_FS = "uniform sampler2D acc;uniform float gn,hue;" +
    "void main(){float v=min(4095.,texture2D(acc,gl_FragCoord.xy/res).r);float t=log(1.+v*gn/3.)/log(1.+4095./3.);" +
    "gl_FragColor=vec4(hsl(hue+250.+120.*t,.9-.5*t*t,pow(max(t,1e-4),.85)*.9),1.);}";
  function flameGPU(N) {
    var G = glCtx();
    if (!G || G.lost || !self.WebGL2RenderingContext || !(G.gl instanceof WebGL2RenderingContext)) return null;
    var gl = G.gl;
    if (!gl.getExtension("EXT_color_buffer_float") && !gl.getExtension("EXT_color_buffer_half_float")) return null;
    var step, fade, tone;
    try {
      if (!G.progs.flameStep) {
        var vs = gl.createShader(gl.VERTEX_SHADER), fs = gl.createShader(gl.FRAGMENT_SHADER), pr = gl.createProgram();
        gl.shaderSource(vs, FLAME_VS); gl.compileShader(vs);
        if (!gl.getShaderParameter(vs, gl.COMPILE_STATUS)) throw new Error("flame: " + gl.getShaderInfoLog(vs));
        gl.shaderSource(fs, FLAME_PS); gl.compileShader(fs);
        if (!gl.getShaderParameter(fs, gl.COMPILE_STATUS)) throw new Error("flame: " + gl.getShaderInfoLog(fs));
        gl.attachShader(pr, vs); gl.attachShader(pr, fs);
        gl.bindAttribLocation(pr, 0, "p");
        gl.transformFeedbackVaryings(pr, ["q"], gl.INTERLEAVED_ATTRIBS);
        gl.linkProgram(pr);
        if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) throw new Error("flame: " + gl.getProgramInfoLog(pr));
        G.progs.flameStep = { prog: pr, loc: {} };
      }
      step = G.progs.flameStep;
      fade = G.progs.fade || (G.progs.fade = compile(G, "fade", FADE_FS));
      tone = G.progs.flameTone || (G.progs.flameTone = compile(G, "flame tone", FLAME_TONE_FS));
    } catch (e) { self.TVGPU = "shader failed: " + String(e.message).slice(0, 160); return null; }
    function loc(P, n) { return n in P.loc ? P.loc[n] : (P.loc[n] = gl.getUniformLocation(P.prog, n)); }
    var start = new Float32Array(N * 2), i;
    for (i = 0; i < N * 2; i++) start[i] = Math.random() - 0.5;
    var bufs = [gl.createBuffer(), gl.createBuffer()], comet = gl.createBuffer(), tex = null, fbo = null, aw = 0, ah = 0, cur = 0;
    for (i = 0; i < 2; i++) { gl.bindBuffer(gl.ARRAY_BUFFER, bufs[i]); gl.bufferData(gl.ARRAY_BUFFER, start, gl.DYNAMIC_COPY); }
    function target(w, h) {                        // the count picture, made again at a new size
      if (w === aw && h === ah) return;
      aw = w; ah = h;
      if (tex) gl.deleteTexture(tex);
      if (fbo) gl.deleteFramebuffer(fbo);
      tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      fbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error("flame: no half-float picture");
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }
    function quad() { gl.bindBuffer(gl.ARRAY_BUFFER, G.buf); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0); gl.drawArrays(gl.TRIANGLES, 0, 3); }
    return {
      // o: cl (the four numbers), rot [cos, sin], sc [x, y] (attractor units to the picture, -1..1), passes, wgt (a point's
      // count), keep (what is left of the picture after this frame), comets (Float32Array x,y,...), cometW, gn, hue
      frame: function (g, W, H, o) {
        if (G.lost) return false;
        try { target(Math.min(1920, Math.max(16, Math.round(W))), Math.min(1080, Math.max(9, Math.round(H * Math.min(1, 1920 / W))))); }
        catch (e) { self.TVGPU = String(e.message); G.lost = true; return false; }
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.viewport(0, 0, aw, ah);
        gl.enable(gl.BLEND);
        gl.useProgram(fade.prog);                    // what was lit fades
        gl.uniform2f(loc(fade, "res"), aw, ah);
        gl.uniform1f(loc(fade, "keep"), o.keep);
        gl.blendFunc(gl.ZERO, gl.SRC_ALPHA);
        quad();
        gl.blendFunc(gl.ONE, gl.ONE);                // the points add up
        gl.useProgram(step.prog);
        gl.uniform4f(loc(step, "cl"), o.cl[0], o.cl[1], o.cl[2], o.cl[3]);
        gl.uniform2f(loc(step, "rot"), o.rot[0], o.rot[1]);
        gl.uniform2f(loc(step, "sc"), o.sc[0], o.sc[1]);
        gl.uniform1f(loc(step, "step"), 1);
        gl.uniform1f(loc(step, "wgt"), o.wgt);
        gl.enableVertexAttribArray(0);
        for (var k = 0; k < o.passes; k++) {
          gl.bindBuffer(gl.ARRAY_BUFFER, bufs[cur]);
          gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
          gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, bufs[1 - cur]);
          gl.beginTransformFeedback(gl.POINTS);
          gl.drawArrays(gl.POINTS, 0, N);
          gl.endTransformFeedback();
          gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, null);
          cur = 1 - cur;
        }
        if (o.comets && o.comets.length) {           // the pads' comets, worked out in JS: drawn where they are
          gl.bindBuffer(gl.ARRAY_BUFFER, comet);
          gl.bufferData(gl.ARRAY_BUFFER, o.comets, gl.STREAM_DRAW);
          gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
          gl.uniform1f(loc(step, "step"), 0);
          gl.uniform1f(loc(step, "wgt"), o.cometW);
          gl.drawArrays(gl.POINTS, 0, o.comets.length / 2);
        }
        gl.disable(gl.BLEND);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);    // coloured, onto the shared canvas, then the deck
        if (G.c.width !== Math.round(W) || G.c.height !== Math.round(H)) { G.c.width = Math.round(W); G.c.height = Math.round(H); }
        gl.viewport(0, 0, G.c.width, G.c.height);
        gl.useProgram(tone.prog);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.uniform1i(loc(tone, "acc"), 0);
        gl.uniform2f(loc(tone, "res"), G.c.width, G.c.height);
        gl.uniform1f(loc(tone, "gn"), o.gn);
        gl.uniform1f(loc(tone, "hue"), o.hue);
        quad();
        gl.bindTexture(gl.TEXTURE_2D, null);
        g.globalCompositeOperation = "source-over";
        g.globalAlpha = 1;
        g.drawImage(G.c, 0, 0, W, H);
        return true;
      },
      scatter: function () {                         // half the points start afresh (a new shape has come in)
        var half = new Float32Array(N);
        for (var j = 0; j < N; j++) half[j] = Math.random() - 0.5;
        gl.bindBuffer(gl.ARRAY_BUFFER, bufs[cur]);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, half);
      },
      dispose: function () {
        if (G.lost) return;
        gl.deleteBuffer(bufs[0]); gl.deleteBuffer(bufs[1]); gl.deleteBuffer(comet);
        if (tex) gl.deleteTexture(tex);
        if (fbo) gl.deleteFramebuffer(fbo);
      }
    };
  }

  // ---------------------------------------------------------------- Mesh Grid: a wireframe landscape
  // Rows of a wireframe land come toward you at the tempo, each raised where the music is: the bass in the middle,
  // the mids beside it, the top at the edges. Every eight bars it is either a wire grid or ridges that hide what
  // is behind them (as on the record sleeve). A pad raises a hill where it is.
  // Scene knob: how high the land rises (0: the music decides).
  S.push({ name: "Mesh Grid", short: "MeshGrid", make: function () {
    var NX = 40, NZ = 28, rows = [], hs = [], scroll = 0, sx = new Float32Array(NX), sy = new Float32Array(NX), k, i;
    for (k = 0; k < NZ; k++) rows.push(new Float32Array(NX));
    function fresh(row, a) {                    // the far row: what plays now
      for (var i = 0; i < NX; i++) {
        var u = i / (NX - 1) * 2 - 1, d = Math.abs(u);
        row[i] = (a.bass * Math.exp(-d * d / 0.06) * 1.1 + a.mid * Math.exp(-(d - 0.45) * (d - 0.45) / 0.025) * 0.7 +
                  a.high * Math.exp(-(d - 0.82) * (d - 0.82) / 0.015) * 0.5) * (0.7 + 0.3 * Math.random()) + (a.kickNew ? 0.45 * a.kick * Math.exp(-d * d / 0.02) : 0);
      }
    }
    return { hit: function (h) { keep(hs, h); }, draw: function (g, W, H, a) {
      scroll += a.dt * (a.run ? a.bpm / 60 : 2) * 1.5;
      while (scroll >= 1) { scroll -= 1; var r = rows.pop(); fresh(r, a); rows.unshift(r); }
      var gain = (a.p > 0 ? 0.3 + 1.7 * a.p : 0.5 + a.e) * 0.5, ridge = Math.floor(a.beat / (a.bar * 8)) % 2 === 1;
      // the finger flies the camera: left and right over the land, up and down above it
      var f = W * 0.55, camH = Math.max(0.15, 0.55 + 0.05 * Math.sin(a.t * 0.3) - 0.4 * (a.my || 0)), sway = 0.25 * Math.sin(a.t * 0.11) - 1.6 * (a.mx || 0), hor = H * 0.36;
      g.globalCompositeOperation = "source-over";
      g.globalAlpha = 1;
      g.fillStyle = "#000";
      g.fillRect(0, 0, W, H);
      g.lineWidth = Math.max(1, 1.3 * a.u);
      var colsX = [], colsY = [];
      for (k = NZ - 1; k >= 0; k--) {             // far to near, so a ridge hides the ones behind it
        var z = 0.7 + (k + scroll) * 0.32, depth = k / (NZ - 1), row = rows[k];
        for (i = 0; i < NX; i++) {
          var x = (i / (NX - 1) * 2 - 1) * 2.6 + sway, hgt = row[i] * gain;
          for (var j = 0; j < hs.length; j++) {
            var q = hs[j], age = (a.t - q.t0) / 1.5;
            if (age < 0 || age > 1) continue;
            var dx = (i / (NX - 1)) - q.x, dz = depth - q.y;
            hgt += q.v * 0.9 * Math.exp(-(dx * dx + dz * dz) / 0.012) * Math.sin(age * Math.PI) * gain;
          }
          sx[i] = W / 2 + x * f / z;
          sy[i] = hor + (camH - hgt) * f / z;
        }
        colsX.push(Array.prototype.slice.call(sx));
        colsY.push(Array.prototype.slice.call(sy));
        var fadeA = 0.15 + 0.85 * (1 - depth), hue = a.hue + 290 - 110 * depth;
        if (ridge) {
          g.beginPath();
          g.moveTo(sx[0], H);
          for (i = 0; i < NX; i++) g.lineTo(sx[i], sy[i]);
          g.lineTo(sx[NX - 1], H);
          g.closePath();
          g.fillStyle = "#000";
          g.fill();
        }
        g.beginPath();
        g.moveTo(sx[0], sy[0]);
        for (i = 1; i < NX; i++) g.lineTo(sx[i], sy[i]);
        g.strokeStyle = hsl(hue, 95, 55 + 15 * a.kick, fadeA);
        g.stroke();
      }
      if (!ridge) {                                // the wire grid: the lines across as well, fainter
        g.strokeStyle = hsl(a.hue + 220, 90, 50, 0.35);
        for (i = 0; i < NX; i += 2) {
          g.beginPath();
          g.moveTo(colsX[0][i], colsY[0][i]);
          for (k = 1; k < colsX.length; k++) g.lineTo(colsX[k][i], colsY[k][i]);
          g.stroke();
        }
      }
      hits(hs, a, 1.5, function () {});
      glow(g, W / 2 - 0.3 * W * (a.mx || 0), hor, H * (0.3 + 0.2 * a.bass), a.hue + 300, 90, 50, 0.08 + 0.15 * a.kick);   // the sun on the line
    } };
  } });

  // ---------------------------------------------------------------- Dot Grid: dots that answer the bands
  // A field of dots, low notes on the left and high on the right: either a plane seen from above, its dots lifted
  // by the music and a ripple from the middle, or a dot-matrix meter whose columns light up the band's level.
  // It changes every eight bars. A pad sends a ring through the dots from where it is.
  // Scene knob: 0 both in turn, up to a half the plane, above it the meter.
  S.push({ name: "Dot Grid", short: "DotGrid", make: function () {
    var C = 36, R = 20, hs = [], levels = new Float32Array(C), paths = [], k, i, j;
    for (k = 0; k < 6; k++) paths.push([]);
    return { hit: function (h) { keep(hs, h); }, draw: function (g, W, H, a) {
      var matrix = a.p > 0 ? a.p > 0.5 : Math.floor(a.beat / (a.bar * 8)) % 2 === 1;
      for (i = 0; i < C; i++) {                       // each column's level, quick up and slow down
        var want = Math.min(1, band(a, i / (C - 1)) * (0.6 + 0.8 * a.e) * (0.85 + 0.3 * Math.sin(i * 1.7 + a.t * 3)));
        levels[i] += (want - levels[i]) * Math.min(1, a.dt * (want > levels[i] ? 18 : 4));
      }
      for (k = 0; k < 6; k++) paths[k].length = 0;
      var u = a.u, live = [];
      hits(hs, a, 1.2, function (q, age) { live.push(q, age); });
      var fgx = (1 + (a.mx || 0)) / 2, fgy = (1 + (a.my || 0)) / 2, fgt = a.mt || 0;   // the finger
      for (j = 0; j < R; j++) for (i = 0; i < C; i++) {
        var fx = i / (C - 1), fy = j / (R - 1), x, y, size, b, ring = 0;
        for (k = 0; k < live.length; k += 2) {
          var q = live[k], d = Math.sqrt((fx - q.x) * (fx - q.x) * 3 + (fy - q.y) * (fy - q.y)), w = d - live[k + 1] * 1.4;
          ring += q.v * Math.exp(-w * w / 0.004) * (1 - live[k + 1]);
        }
        if (fgt > 0.01) ring += fgt * 0.8 * Math.exp(-((fx - fgx) * (fx - fgx) * 3 + (fy - fgy) * (fy - fgy)) / 0.01);
        if (matrix) {
          x = W * (0.06 + 0.88 * fx);
          y = H * (0.08 + 0.84 * fy);
          b = (1 - fy) < levels[i] ? 0.35 + 0.65 * (1 - fy) : 0.06;
          b = Math.min(1, b + ring);
          size = u * 2.2 * (0.6 + 0.6 * b);
        } else {                                       // a plane: rows further away are higher up and closer together
          var z = 1 + (1 - fy) * 2.2, cxp = fx * 2 - 1, cyp = fy * 2 - 1, rpx = cxp - (a.mx || 0), rpy = cyp - (a.my || 0);
          var rad = Math.sqrt(rpx * rpx + rpy * rpy), lift = levels[i] * 0.6 + 0.25 * a.bass * Math.sin(rad * 9 - a.t * 5) * a.e + ring * 0.5;
          x = W / 2 + cxp * W * 0.62 / z;
          y = H * 0.3 + (H * 0.75 - lift * H * 0.35) / z;
          b = Math.min(1, 0.15 + lift * 1.2 + ring);
          size = u * 2.6 * (0.5 + b) / z;
        }
        paths[Math.min(5, Math.floor(b * 6))].push(x, y, size);
      }
      g.globalCompositeOperation = "source-over";
      g.globalAlpha = 1;
      g.fillStyle = "#000";
      g.fillRect(0, 0, W, H);
      for (k = 0; k < 6; k++) {                        // one path of dots for each brightness
        var p = paths[k];
        if (!p.length) continue;
        g.beginPath();
        for (i = 0; i < p.length; i += 3) { g.moveTo(p[i] + p[i + 2], p[i + 1]); g.arc(p[i], p[i + 1], p[i + 2], 0, TAU); }
        g.fillStyle = hsl(a.hue + 170 + k * 22, 90, 12 + k * 11, 1);
        g.fill();
      }
    } };
  } });

  // ---------------------------------------------------------------- Topological: dithered contour rings
  // Rings around a slowly wandering eye, bent by a noise that the mids stir, in two or three inks with an
  // ordered dither, like a map printed on an old screen. A kick sends a ring out; a pad starts a second eye.
  // Scene knob: how close the rings are (0: the music decides).
  var BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
  S.push({ name: "Topological", short: "Topo", make: function (W) {
    var w = W >= 960 ? 192 : W >= 480 ? 144 : 96, h = Math.round(w * 9 / 16), lo = pixels(w, h), hs = [], kr = 9, ink = new Uint32Array(3), i;
    var cx1 = new Float32Array(w), cxa = new Float32Array(w), cxb = new Float32Array(w);
    var th = new Float32Array(16);
    for (i = 0; i < 16; i++) th[i] = (BAYER[i] + 0.5) / 16;
    return { hit: function (q) { keep(hs, q); if (hs.length > 3) hs.shift(); }, draw: function (g, W, H, a) {
      if (a.kickNew) kr = 0;
      kr += a.dt * 0.9;
      var freq = (a.p > 0 ? 10 + 40 * a.p : 18 + 10 * a.e) * (1 + 0.25 * a.bass), t = a.t * (0.4 + 0.6 * a.e), warp = 0.6 + 1.6 * a.mid * a.e;
      var ex = 0.5 + 0.18 * Math.sin(a.t * 0.13) * (1 - Math.abs(a.mx || 0)) + 0.4 * (a.mx || 0), ey = 0.5 + 0.15 * Math.cos(a.t * 0.11) * (1 - Math.abs(a.my || 0)) + 0.4 * (a.my || 0), asp = w / h, px = lo.px, x, y;
      ink[0] = rgba(a.hue + 230, 0.5, 0.06);
      ink[1] = rgba(a.hue + 190, 0.8, 0.38 + 0.1 * a.kick);
      ink[2] = rgba(a.hue + 160, 0.9, 0.78);
      var eyes = [];
      hits(hs, a, 3, function (q, age) { eyes.push(q.x, q.y, (1 - age) * q.v); });
      // wob(3fx, 3fy, t) split into what depends on the column and what on the row (sin(A+B) = sinA cosB + cosA sinB)
      for (x = 0; x < w; x++) { var X = x / w * 3; cx1[x] = Math.sin(X * 3.1 + t * 0.7); cxa[x] = Math.sin(X * 1.7 + t * 0.3); cxb[x] = Math.cos(X * 1.7 + t * 0.3); }
      for (y = 0; y < h; y++) {
        var fy = y / h, row = y * w, by = (y & 3) * 4, Y = fy * 3, ry1 = Math.sin(Y * 2.7 - t * 0.5), rya = Math.sin(Y * 1.7), ryb = Math.cos(Y * 1.7), t2 = t * 2;
        for (x = 0; x < w; x++) {
          var fx = x / w, dx = (fx - ex) * asp, dy = fy - ey, r = Math.sqrt(dx * dx + dy * dy);
          var n = 0.5 * (cx1[x] * ry1 + cxa[x] * ryb + cxb[x] * rya), v = 0.5 + 0.5 * fsin(r * freq - t2 + n * warp);
          var kd = r - kr;
          if (kd > -0.06 && kd < 0.06) v = Math.max(v, (1 - kd * kd / 0.0036) * Math.max(0, 1 - kr) * 1.2);
          for (var j = 0; j < eyes.length; j += 3) {
            var ddx = (fx - eyes[j]) * asp, ddy = fy - eyes[j + 1], rr = Math.sqrt(ddx * ddx + ddy * ddy);
            v = Math.max(v, (0.5 + 0.5 * fsin(rr * freq * 1.6 - t * 4)) * eyes[j + 2] * Math.max(0, 1 - rr * 2.2));
          }
          var tv = Math.min(1.999, v * 2), base = tv | 0;
          px[row + x] = ink[base + (tv - base > th[by + (x & 3)] ? 1 : 0)];
        }
      }
      lo.g.putImageData(lo.img, 0, 0);
      g.globalCompositeOperation = "source-over";
      g.globalAlpha = 1;
      g.imageSmoothingEnabled = false;                 // the dither is the look: big square pixels
      g.drawImage(lo.c, 0, 0, W, H);
      g.imageSmoothingEnabled = true;
    } };
  } });

  // ---------------------------------------------------------------- Polar Curves: glowing line art
  // A rose (r = cos kθ), a spirograph, a butterfly, a limaçon or a Lissajous figure, drawn as a line of light and
  // turning, its numbers gliding so it never quite closes the same way twice; a shadow of it, larger and fainter,
  // turns the other way. The family changes every eight bars. A pad blooms a little rose where it is.
  // Scene knob: which family (0: in turn).
  var CURVES = ["rose", "spiro", "butterfly", "limacon", "lissajous"];
  S.push({ name: "Polar Curves", short: "Polar", make: function () {
    var hs = [], N = 720, xs = new Float32Array(N + 1), ys = new Float32Array(N + 1);
    function curve(kind, s, k) {                      // fills xs, ys with the curve (about -1..1)
      var i, th, r;
      for (i = 0; i <= N; i++) {
        var u = i / N;
        switch (kind) {
          case "rose": th = u * TAU * 4; r = Math.cos(k * th); xs[i] = r * Math.cos(th); ys[i] = r * Math.sin(th); break;
          case "spiro": th = u * TAU * 7; var R = 1, rr = 0.31 + 0.1 * Math.sin(k), d = 0.55 + 0.3 * s;
            xs[i] = ((R - rr) * Math.cos(th) + d * Math.cos((R - rr) / rr * th)) / 1.4; ys[i] = ((R - rr) * Math.sin(th) - d * Math.sin((R - rr) / rr * th)) / 1.4; break;
          case "butterfly": th = u * TAU * 6; r = (Math.exp(Math.sin(th)) - 2 * Math.cos(4 * th) + Math.pow(Math.sin((2 * th - Math.PI) / 24), 5)) / 4.2;
            xs[i] = r * Math.sin(th); ys[i] = -r * Math.cos(th) + 0.15; break;
          case "limacon": th = u * TAU * 3; r = (0.4 + 0.6 * Math.cos(k * 0.5 * th)) * (0.75 + 0.25 * Math.cos(th * 3)); xs[i] = r * Math.cos(th); ys[i] = r * Math.sin(th); break;
          default: th = u * TAU * 3; xs[i] = Math.sin(3 * th + k) * 0.95; ys[i] = Math.sin((4 + Math.round(s * 2)) * th) * 0.95;
        }
      }
    }
    function stroke(g, cx, cy, sc, rot, hue, alpha, width, a) {
      var c = Math.cos(rot), s = Math.sin(rot), i, seg = N / 6;
      for (var p = 0; p < 6; p++) {                   // six pieces, the colour moving along the line
        g.beginPath();
        for (i = p * seg; i <= (p + 1) * seg; i++) {
          var x = cx + (xs[i] * c - ys[i] * s) * sc, y = cy + (xs[i] * s + ys[i] * c) * sc;
          if (i === p * seg) g.moveTo(x, y); else g.lineTo(x, y);
        }
        g.strokeStyle = hsl(hue + p * 24, 95, 60, alpha);
        g.lineWidth = width;
        g.stroke();
      }
    }
    return { hit: function (h) { keep(hs, h); if (hs.length > 6) hs.shift(); }, draw: function (g, W, H, a) {
      var kind = CURVES[a.p > 0 ? Math.min(CURVES.length - 1, Math.floor(a.p * CURVES.length)) : Math.floor(a.beat / (a.bar * 8)) % CURVES.length];
      var k = 2.5 + 1.5 * Math.sin(a.t * 0.05) + 0.3 * a.mid * a.e, sc = Math.min(W, H) * (0.36 + 0.06 * a.bass * a.e + 0.04 * a.kick);
      fade(g, W, H, 0.35 - 0.2 * a.e);
      g.globalCompositeOperation = "lighter";
      curve(kind, a.bass, k);
      var fx = W * (0.5 + 0.3 * (a.mx || 0)), fy = H * (0.5 + 0.3 * (a.my || 0));     // the finger: where it is; the shadow follows half as far
      stroke(g, (W / 2 + fx) / 2, (H / 2 + fy) / 2, sc * 1.35, -a.t * 0.11, a.hue + 200, 0.18, 4 * a.u, a);   // the shadow
      stroke(g, fx, fy, sc, a.t * 0.17 + a.beat * 0.05, a.hue + 300, 0.85, Math.max(1, 1.6 * a.u * (1 + a.kick)), a);
      hits(hs, a, 1.4, function (q, age) {
        var c = Math.cos(age * 2), sn = Math.sin(age * 2), r = Math.min(W, H) * 0.12 * (0.4 + age) * (0.5 + q.v), n = q.col + 2;
        g.beginPath();
        for (var i = 0; i <= 120; i++) {
          var th = i / 120 * TAU, rr = Math.cos(n * th) * r, x = rr * Math.cos(th), y = rr * Math.sin(th);
          var X = q.x * W + x * c - y * sn, Y = q.y * H + x * sn + y * c;
          if (i) g.lineTo(X, Y); else g.moveTo(X, Y);
        }
        g.strokeStyle = hsl(a.hue + COL_HUES[q.col], 95, 65, 0.9 * (1 - age));
        g.lineWidth = Math.max(1, 1.5 * a.u);
        g.stroke();
      });
      g.globalCompositeOperation = "source-over";
    } };
  } });

  // Monjori in GLSL, as in the JS below (and Mic's original): y up, 0..400 across and up
  var MONJORI_FS = [
    "uniform float g1,p1,p2,p3,t1,t2,ff,gain;uniform vec2 eye;uniform mat3 hm;",
    "void main(){",
    " vec2 uv=gl_FragCoord.xy/res;float px=-1.+2.*uv.x,py=-1.+2.*uv.y,posx=200.*(px+1.),posy=200.*(py+1.);",
    " float ex=eye.x+sin(posx*g1+p1)*20.,ey=eye.y+cos(posy*g1/2.)*18.+cos(posx*g1)*7.;",
    " float r=max(length(vec2(ex-posx,ey-posy)),1e-6),q=posy/r;",
    " float ec=r*cos(q),fs=r*sin(q),se=sin(ec*g1-t1),sf=sin(fs*g1-t1);",
    " float d=se*340.+r,hh=(fs+d)*g1;",
    " float ii=cos(hh+r*px/1.3)*2.*ec+cos(q*g1*6.)*(r+hh/3.);",
    " hh=sf*144.-se*212.*px;",
    " hh=(hh+(fs-ec)*q+sin(r-hh/7.-p2)*10.+ii/4.)*g1;",
    " ii+=cos(hh*2.3*sin(p3-q))*184.*sin(q-r*4.3*g1-t2)+sin(r*g1+hh)*184.;",
    " ii=mod(ii/5.6,256.)/64.;if(ii>=2.)ii=4.-ii;",
    " d=r/350.;d+=sin(d*d*8.)*.52;",
    " float m1=d*px,m2=d*(1.-px);",
    " vec3 c=vec3((ff*ii/1.6)*m1+(ii/1.3+d/8.)*m2,(ii/2.+d/13.)*m1+(ii/2.+d/18.)*m2,ii*m1+ii*m2)*gain;",
    " gl_FragColor=vec4(clamp(hm*c,0.,1.),1.);",
    "}"].join("\n");
  // Kali's fractal in GLSL, as Fractals' JS: y down, nine folds, the colour from how it ran
  var KALI_FS = [
    "uniform float zoom,hue;uniform vec2 rot,c;",
    "void main(){",
    " vec2 uv=gl_FragCoord.xy/res;vec2 f=vec2((uv.x-.5)*zoom*res.x/res.y,(.5-uv.y)*zoom);",
    " vec2 z=vec2(f.x*rot.x-f.y*rot.y,f.x*rot.y+f.y*rot.x);float acc=0.,prev=0.;",
    " for(int n=0;n<9;n++){z=abs(z);float m=dot(z,z)+1e-6;z=z/m-c;acc+=1./(1.+abs(m-prev)*6.);prev=m;}",
    " float t=min(1.,acc*32./255.);",
    " gl_FragColor=vec4(hsl(hue+180.+200.*t,.85,pow(t,1.3)*.75),1.);",
    "}"].join("\n");

  // ---------------------------------------------------------------- Monjori: the 2009 demoscene shader
  // Mic's Monjori (GLSL Sandbox), as vizz.fm has it, worked out per pixel at a small size and every other row a
  // frame: a psychedelic plasma that flows faster with the energy and the bass. A pad pushes it on and lights
  // a ring. Scene knob: how fine the pattern is (0: the original's).
  S.push({ name: "Monjori", short: "Monjori", make: function (W) {
    var w = W >= 960 ? 160 : W >= 480 ? 128 : 96, h = Math.round(w * 9 / 16), lo = pixels(w, h), hs = [], time = 0, push = 0, frame = 0;
    for (var i = 0; i < w * h; i++) lo.px[i] = 0xff000000;
    var gpu = shader("monjori", MONJORI_FS);
    return { hit: function (q) { keep(hs, q); push += 0.6 * q.v; }, draw: function (g, W, H, a) {
      var sp = 0.5 + 1.4 * a.e * (0.3 + a.bass) + 2 * a.kick * a.e + 3 * push;
      push *= Math.exp(-a.dt * 3);
      time += a.dt * sp;
      frame++;
      var cplx = a.p > 0 ? 20 + 60 * a.p : 40, g1 = 1 / cplx, A = time * cplx, p1 = A / 150, p2 = A / 7, p3 = A / 350;
      var ox = 200 + 130 * (a.mx || 0), oy = 200 - 130 * (a.my || 0);        // the finger: the pattern's eye (200, 200 in the original)
      var t1 = time / 2, t2 = time / 12, f = (Math.sin(time) + 1) / 2, gain = 0.9 + 0.5 * a.kick * a.e, px = lo.px;
      var hr = a.tinted ? a.hue * Math.PI / 180 : 0, ch = Math.cos(hr), sh = Math.sin(hr);
      // the colour knob: a turn of the hues (the usual YIQ-style rotation matrix)
      var m00 = 0.299 + 0.701 * ch + 0.168 * sh, m01 = 0.587 - 0.587 * ch + 0.330 * sh, m02 = 0.114 - 0.114 * ch - 0.497 * sh;
      var m10 = 0.299 - 0.299 * ch - 0.328 * sh, m11 = 0.587 + 0.413 * ch + 0.035 * sh, m12 = 0.114 - 0.114 * ch + 0.292 * sh;
      var m20 = 0.299 - 0.3 * ch + 1.25 * sh, m21 = 0.587 - 0.588 * ch - 1.05 * sh, m22 = 0.114 + 0.886 * ch - 0.203 * sh;
      var drawn = gpu(g, W, H, function (u) {       // the GPU: every pixel, at full size (phases wrapped: they only go into sines)
        u.f("g1", g1); u.f("p1", p1 % TAU); u.f("p2", p2 % TAU); u.f("p3", p3 % TAU); u.f("t1", t1 % TAU); u.f("t2", t2 % TAU);
        u.f("ff", f); u.f("gain", gain); u.f2("eye", ox, oy);
        u.m3("hm", hr ? [m00, m10, m20, m01, m11, m21, m02, m12, m22] : [1, 0, 0, 0, 1, 0, 0, 0, 1]);   // column by column
      });
      if (!drawn) {
      for (var y = frame & 1; y < h; y += 2) {
        var uy = 1 - (y + 0.5) / h, py = -1 + 2 * uy, posy = 200 * (py + 1), row = y * w;
        for (var x = 0; x < w; x++) {
          var ux = (x + 0.5) / w, pxx = -1 + 2 * ux, posx = 200 * (pxx + 1);
          var ex = ox + fsin(posx * g1 + p1) * 20, ey = oy + fcos(posy * g1 / 2) * 18 + fcos(posx * g1) * 7;
          var r = Math.sqrt((ex - posx) * (ex - posx) + (ey - posy) * (ey - posy)) || 1e-6, q = posy / r;
          var ec = r * fcos(q), fs = r * fsin(q), se = fsin(ec * g1 - t1), sf = fsin(fs * g1 - t1);
          var d = se * 340 + r, hh = (fs + d) * g1;
          var ii = fcos(hh + r * pxx / 1.3) * 2 * ec + fcos(q * g1 * 6) * (r + hh / 3);
          hh = sf * 144 - se * 212 * pxx;
          hh = (hh + (fs - ec) * q + fsin(r - hh / 7 - p2) * 10 + ii / 4) * g1;
          ii += fcos(hh * 2.3 * fsin(p3 - q)) * 184 * fsin(q - r * 4.3 * g1 - t2) + fsin(r * g1 + hh) * 184;
          ii = ii / 5.6;
          ii = (ii - 256 * Math.floor(ii / 256)) / 64;
          if (ii >= 2) ii = 4 - ii;
          d = r / 350;
          d += fsin(d * d * 8) * 0.52;
          var m1 = d * pxx, m2 = d * (1 - pxx);
          var R = ((f * ii / 1.6) * m1 + (ii / 1.3 + d / 8) * m2) * gain, G = ((ii / 2 + d / 13) * m1 + (ii / 2 + d / 18) * m2) * gain, B = (ii * m1 + ii * m2) * gain;
          if (hr) { var r2 = m00 * R + m01 * G + m02 * B, g2 = m10 * R + m11 * G + m12 * B; B = m20 * R + m21 * G + m22 * B; R = r2; G = g2; }
          R = R < 0 ? 0 : R > 1 ? 255 : R * 255; G = G < 0 ? 0 : G > 1 ? 255 : G * 255; B = B < 0 ? 0 : B > 1 ? 255 : B * 255;
          px[row + x] = (255 << 24 | B << 16 | G << 8 | R) >>> 0;
        }
      }
      lo.g.putImageData(lo.img, 0, 0);
      g.globalCompositeOperation = "source-over";
      g.globalAlpha = 1;
      g.imageSmoothingEnabled = true;
      g.drawImage(lo.c, 0, 0, W, H);
      }
      g.globalCompositeOperation = "lighter";
      hits(hs, a, 0.8, function (q, age) {
        glow(g, q.x * W, q.y * H, Math.min(W, H) * (0.1 + 0.4 * age), a.hue + COL_HUES[q.col], 90, 60, 0.5 * (1 - age) * q.v);
      });
      g.globalCompositeOperation = "source-over";
    } };
  } });

  // ---------------------------------------------------------------- Light Fall: streaks of light
  // Points of light fall and are swept round by a slow current, each leaving a streak that blooms where many cross.
  // The bass speeds them, the mids swirl them, a kick throws a gust. A pad bursts a spray of streaks from its
  // spot, in its column's colour, and pushes the others away.
  // Scene knob: how much they swirl (0: the music decides).
  S.push({ name: "Light Fall", short: "Lights", make: function () {
    var P = 240, x = new Float32Array(P), y = new Float32Array(P), vx = new Float32Array(P), vy = new Float32Array(P), hu = new Float32Array(P), i, k;
    var burst = [], segs = [];
    for (k = 0; k < 8; k++) segs.push([]);
    for (i = 0; i < P; i++) { x[i] = Math.random(); y[i] = Math.random(); hu[i] = Math.random() * 120; }
    return { hit: function (q) {
      for (var n = 0; n < 40; n++) {
        var ang = Math.random() * TAU, sp = (0.2 + Math.random() * 0.6) * (0.5 + q.v);
        burst.push({ x: q.x, y: q.y, vx: Math.cos(ang) * sp, vy: Math.sin(ang) * sp, hue: COL_HUES[q.col], l: 1 });
      }
      if (burst.length > 200) burst.splice(0, burst.length - 200);
      for (var j = 0; j < P; j++) {
        var dx = x[j] - q.x, dy = y[j] - q.y, d2 = dx * dx + dy * dy + 0.002;
        if (d2 < 0.08) { vx[j] += dx / d2 * 0.02 * q.v; vy[j] += dy / d2 * 0.02 * q.v; }
      }
    }, draw: function (g, W, H, a) {
      var swirl = a.p > 0 ? 3 * a.p : 0.5 + 1.8 * a.mid * a.e, speed = 0.12 + 0.35 * a.bass * a.e + 0.4 * a.kick * a.e, dt = Math.min(a.dt, 0.05), t = a.t;
      fade(g, W, H, 0.1 + 0.12 * (1 - a.e));
      for (k = 0; k < 8; k++) segs[k].length = 0;
      var lean = -0.9 * (a.mx || 0), fgx = (1 + (a.mx || 0)) / 2, fgy = (1 + (a.my || 0)) / 2, pull = (a.mt || 0) * 0.5;   // the finger: the wind, and held, a light that draws them in
      for (i = 0; i < P; i++) {
        var ang = Math.PI / 2 + lean + wob(x[i] * 2, y[i] * 2, t * 0.4) * swirl;
        vx[i] += (Math.cos(ang) * speed - vx[i]) * Math.min(1, dt * 3);
        vy[i] += (Math.sin(ang) * speed - vy[i]) * Math.min(1, dt * 3);
        if (pull > 0.01) {
          var px2 = fgx - x[i], py2 = fgy - y[i], pd = Math.sqrt(px2 * px2 + py2 * py2) + 0.05;
          vx[i] += (px2 / pd * 0.9 - py2 / pd * 0.6) * pull * dt * 6;     // in, and round
          vy[i] += (py2 / pd * 0.9 + px2 / pd * 0.6) * pull * dt * 6;
        }
        var ox = x[i], oy = y[i];
        x[i] += vx[i] * dt;
        y[i] += vy[i] * dt;
        if (y[i] > 1.05 || x[i] < -0.05 || x[i] > 1.05 || y[i] < -0.1) { x[i] = Math.random(); y[i] = -0.04; ox = x[i]; oy = y[i]; vx[i] = vy[i] = 0; }
        segs[(hu[i] / 15) | 0].push(ox * W, oy * H, x[i] * W, y[i] * H);
      }
      g.globalCompositeOperation = "lighter";
      for (k = 0; k < 8; k++) {
        var sg = segs[k];
        if (!sg.length) continue;
        g.beginPath();
        for (i = 0; i < sg.length; i += 4) { g.moveTo(sg[i], sg[i + 1]); g.lineTo(sg[i + 2], sg[i + 3]); }
        g.strokeStyle = hsl(a.hue + 180 + k * 15, 90, 55, 0.25);           // the bloom
        g.lineWidth = 5 * a.u * (1 + a.bass * a.e);
        g.stroke();
        g.strokeStyle = hsl(a.hue + 180 + k * 15, 80, 80, 0.9);
        g.lineWidth = Math.max(1, 1.2 * a.u);
        g.stroke();
      }
      for (i = burst.length - 1; i >= 0; i--) {
        var b = burst[i];
        b.l -= dt * 0.9;
        if (b.l <= 0) { burst.splice(i, 1); continue; }
        var bx = b.x, by = b.y;
        b.vy += dt * 0.5;
        b.x += b.vx * dt;
        b.y += b.vy * dt;
        g.beginPath();
        g.moveTo(bx * W, by * H);
        g.lineTo(b.x * W, b.y * H);
        g.strokeStyle = hsl(a.hue + b.hue, 95, 65, b.l);
        g.lineWidth = Math.max(1, 2 * a.u);
        g.stroke();
      }
      g.globalCompositeOperation = "source-over";
    } };
  } });

  // ---------------------------------------------------------------- Tornado Vortex: a funnel of particles
  // Particles go round a funnel, faster near its middle, rising and falling back in at the bottom; the funnel
  // sways with the mids and twists harder with the bass, and a kick swells it. Those in front are bigger and
  // brighter. A pad throws debris out of it where it is.
  // Scene knob: how wide the funnel is (0: the music decides).
  S.push({ name: "Tornado Vortex", short: "Tornado", make: function () {
    var N = 900, th = new Float32Array(N), yy = new Float32Array(N), rr = new Float32Array(N), deb = [], swell = 0, i, k, buckets = [];
    for (i = 0; i < N; i++) { th[i] = Math.random() * TAU; yy[i] = Math.random(); rr[i] = 0.25 + 0.75 * Math.sqrt(Math.random()); }
    for (k = 0; k < 4; k++) buckets.push([]);
    return { hit: function (q) {
      for (var n = 0; n < 50; n++) {
        var ang = Math.random() * TAU, sp = 0.3 + Math.random() * 0.7;
        deb.push({ x: q.x, y: q.y, vx: Math.cos(ang) * sp * (0.6 + q.v), vy: Math.sin(ang) * sp * 0.6 - 0.3, l: 1, hue: COL_HUES[q.col] });
      }
      if (deb.length > 250) deb.splice(0, deb.length - 250);
      swell = Math.min(1.5, swell + 0.5 * q.v);
    }, draw: function (g, W, H, a) {
      var dt = Math.min(a.dt, 0.05), twist = (2 + 5 * a.bass * a.e + 3 * a.kick * a.e) * (1 - 0.6 * (a.my || 0)), rise = 0.12 + 0.3 * a.e, width = a.p > 0 ? 0.3 + 0.8 * a.p : 0.7 + 0.3 * a.mid;
      if (a.kickNew) swell = Math.min(1.5, swell + 0.35 * a.e);
      swell *= Math.exp(-dt * 2.5);
      fade(g, W, H, 0.35);
      for (k = 0; k < 4; k++) buckets[k].length = 0;
      for (i = 0; i < N; i++) {
        var y = yy[i], R = (0.05 + 0.5 * Math.pow(y, 1.6)) * width * (1 + 0.3 * swell), r = rr[i] * R;
        th[i] += dt * twist / (0.15 + r * 2);
        yy[i] += dt * rise * (0.4 + rr[i]);
        if (yy[i] > 1) { yy[i] = 0; th[i] = Math.random() * TAU; }
        var off = 0.12 * Math.sin(y * 3 + a.t * 0.8) * (0.4 + a.mid) + 0.04 * Math.sin(a.t * 0.3) + (a.mx || 0) * (0.25 + 0.35 * y) * W / H;
        var z = Math.sin(th[i]), sx = W / 2 + (off + r * Math.cos(th[i])) * H * 0.95, sy = H * (0.97 - 0.92 * y) + z * r * H * 0.18;
        buckets[Math.min(3, Math.floor((z + 1) * 2))].push(sx, sy);
      }
      g.globalCompositeOperation = "lighter";
      for (k = 0; k < 4; k++) {                        // back to front: dim and small to bright and big
        var bk = buckets[k], s = Math.max(1, a.u * (0.8 + 0.5 * k));
        g.fillStyle = hsl(a.hue + 200 - 25 * k, 70, 30 + 14 * k, 0.5 + 0.15 * k);
        for (i = 0; i < bk.length; i += 2) g.fillRect(bk[i] - s / 2, bk[i + 1] - s / 2, s, s);
      }
      glow(g, W / 2 + (a.mx || 0) * 0.25 * W, H * 0.95, H * 0.25 * (1 + swell), a.hue + 200, 80, 40, 0.1 + 0.2 * a.bass);
      for (i = deb.length - 1; i >= 0; i--) {
        var d = deb[i];
        d.l -= dt * 0.8;
        if (d.l <= 0) { deb.splice(i, 1); continue; }
        d.vy += dt * 0.6;
        d.x += d.vx * dt;
        d.y += d.vy * dt;
        var ds = Math.max(1, 2.5 * a.u * d.l);
        g.fillStyle = hsl(a.hue + d.hue, 90, 65, d.l);
        g.fillRect(d.x * W - ds / 2, d.y * H - ds / 2, ds, ds);
      }
      g.globalCompositeOperation = "source-over";
    } };
  } });

  // ---------------------------------------------------------------- Unravel: a bundle of strands coming apart
  // Strands run across the screen as one tight bundle on the left and come apart toward the right as the music
  // builds, each strand carrying one band (low, middle or top), so the loud part of the sound unravels most.
  // A pad plucks the strands of its row, which ring and settle.
  // Scene knob: how far it unravels (0: the music decides).
  S.push({ name: "Unravel", short: "Unravel", make: function () {
    var S2 = 27, M = 64, hs = [], unr = 0.2, k1 = [], k2 = [], w1 = [], w2 = [], ph = [], j;
    for (j = 0; j < S2; j++) { k1.push(2 + Math.random() * 5); k2.push(5 + Math.random() * 9); w1.push(0.3 + Math.random()); w2.push(0.5 + Math.random() * 1.5); ph.push(Math.random() * TAU); }
    return { hit: function (q) { keep(hs, q); }, draw: function (g, W, H, a) {
      var want = a.p > 0 ? a.p : Math.min(1, 0.12 + 1.1 * (0.5 * a.bass + 0.3 * a.mid + 0.2 * a.high) * a.e + 0.3 * a.kick * a.e);
      unr += (want - unr) * Math.min(1, a.dt * (want > unr ? 3 : 0.5));
      var lvl = [a.bass, a.mid, a.high], plucks = [];
      hits(hs, a, 2, function (q, age) { plucks.push(q.row, q.v, age); });
      fade(g, W, H, 0.4);
      g.globalCompositeOperation = "lighter";
      var kx = 0.35 * (a.mx || 0), ky = 0.3 * (a.my || 0);   // the finger: where it comes apart (across), and the bundle's height
      for (j = 0; j < S2; j++) {
        var b = j % 3, amp = 0.04 + 0.28 * unr * (0.4 + 0.9 * lvl[b]), lane = (j / (S2 - 1) - 0.5) * 0.05;
        g.beginPath();
        for (var i = 0; i <= M; i++) {
          var fx = i / M, spread = 0.03 + smooth(0.08 + kx, 0.9 + 0.1 * kx, fx) * amp * 2.2;
          var y = 0.5 + ky + 0.07 * Math.sin(fx * 4 + a.t * 0.6) + lane * (1 + 6 * unr * fx) +
                  spread * (Math.sin(fx * k1[j] + a.t * w1[j] + ph[j]) * 0.7 + Math.sin(fx * k2[j] - a.t * w2[j]) * 0.3);
          for (var p = 0; p < plucks.length; p += 3) {
            if (Math.abs(j / S2 * 4 - plucks[p] - 0.5) < 1) y += plucks[p + 1] * 0.06 * Math.sin(fx * Math.PI * 3) * Math.cos(plucks[p + 2] * 40) * (1 - plucks[p + 2]);
          }
          if (i) g.lineTo(fx * W, y * H); else g.moveTo(fx * W, y * H);
        }
        var hue = a.hue + [200, 280, 160][b] + j * 3;
        g.strokeStyle = hsl(hue, 90, 55, 0.14);
        g.lineWidth = 5 * a.u;
        g.stroke();
        g.strokeStyle = hsl(hue, 85, 70, 0.75);
        g.lineWidth = Math.max(1, 1.1 * a.u);
        g.stroke();
      }
      g.globalCompositeOperation = "source-over";
    } };
  } });
  function smooth(e0, e1, x) { var t = clamp((x - e0) / (e1 - e0), 0, 1); return t * t * (3 - 2 * t); }

  // ---------------------------------------------------------------- Fractals: shapes that fold into themselves
  // Kali's fractal (p = |p| / p·p - c, again and again): every point is folded in on itself nine times and its
  // colour is how it ran, so shapes fold into smaller copies of themselves without end. c wanders slowly, the
  // bass breathes the zoom and a kick nudges it; worked out at a small size, every other row a frame. A pad pulls
  // c toward its own corner of the set for a moment.
  // Scene knob: c, by hand (0: it wanders).
  S.push({ name: "Fractals", short: "Fractals", make: function (W) {
    var w = W >= 960 ? 136 : W >= 480 ? 112 : 88, h = Math.round(w * 9 / 16), lo = pixels(w, h), hs = [], frame = 0, kick = 0, i;
    for (i = 0; i < w * h; i++) lo.px[i] = 0xff000000;
    var pal = palette(function (i, hue) { var t = i / 255; return rgba(hue + 180 + 200 * t, 0.85, Math.pow(t, 1.3) * 0.75); });
    var gpu = shader("kali", KALI_FS);
    return { hit: function (q) { keep(hs, q); }, draw: function (g, W, H, a) {
      frame++;
      kick += (a.kickNew ? 0.08 * a.e : 0) - kick * Math.min(1, a.dt * 3);
      var cx = a.p > 0 ? 0.3 + 0.6 * a.p : 0.62 + 0.16 * Math.sin(a.t * 0.043), cy = a.p > 0 ? 0.55 + 0.2 * Math.sin(a.p * 9) : 0.58 + 0.14 * Math.cos(a.t * 0.031);
      hits(hs, a, 1.5, function (q, age) { var s = Math.sin(age * Math.PI) * q.v * 0.12; cx += (q.x - 0.5) * s; cy += (q.y - 0.5) * s; });
      cx += kick + 0.3 * (a.mx || 0);                    // the finger moves c: the shapes fold another way
      cy += 0.3 * (a.my || 0);
      var zoom = 1.6 - 0.25 * a.bass * a.e + 0.2 * Math.sin(a.t * 0.07), rot = a.t * 0.03, cr = Math.cos(rot), sr = Math.sin(rot);
      if (gpu(g, W, H, function (u) { u.f("zoom", zoom); u.f2("rot", cr, sr); u.f2("c", cx, cy); u.f("hue", a.hue); })) return;   // the GPU: full size
      var p = pal(a.hue), px = lo.px, asp = w / h;
      for (var y = frame & 1; y < h; y += 2) {
        var row = y * w, fy = (y / h - 0.5) * zoom;
        for (var x = 0; x < w; x++) {
          var fx = (x / w - 0.5) * zoom * asp, zx = fx * cr - fy * sr, zy = fx * sr + fy * cr, acc = 0, prev = 0;
          for (var n = 0; n < 9; n++) {
            zx = zx < 0 ? -zx : zx;
            zy = zy < 0 ? -zy : zy;
            var m = zx * zx + zy * zy + 1e-6, inv = 1 / m;
            zx = zx * inv - cx;
            zy = zy * inv - cy;
            var d = m - prev;
            acc += 1 / (1 + (d < 0 ? -d : d) * 6);
            prev = m;
          }
          px[row + x] = p[Math.min(255, (acc * 32) | 0)];
        }
      }
      lo.g.putImageData(lo.img, 0, 0);
      g.globalCompositeOperation = "source-over";
      g.globalAlpha = 1;
      g.imageSmoothingEnabled = true;
      g.drawImage(lo.c, 0, 0, W, H);
    } };
  } });

  // ---------------------------------------------------------------- Nostalgia: the media players of the 2000s
  // A picture that feeds back into itself, a little bigger and turned each frame, with a line of the music drawn
  // into it: as the visualisers of the media players of the 2000s did. Four of their looks, in turn every eight
  // bars: a ring, two waves, a spiral and a starburst. A pad drops a star into the tunnel where it is.
  // Scene knob: which look (0: in turn).
  var RETRO = ["ring", "waves", "spiral", "burst"];
  S.push({ name: "Nostalgia", short: "Nostalg", make: function (W, H) {
    // at the deck's own size (at half it was blurry: the feedback is resampled every frame, then stretched twice)
    var fw = Math.max(64, Math.round(W)), fh = Math.max(36, Math.round(H)), fb = canvas(fw, fh), f = fb.getContext("2d"), tmp = canvas(fw, fh), tg = tmp.getContext("2d"), hs = [];
    f.fillStyle = "#000";
    f.fillRect(0, 0, fw, fh);
    function wave(s, a) {                             // a line of the music, from the three bands: about -1..1
      return a.bass * Math.sin(s * TAU * 2 + a.t * 3) * 0.55 + a.mid * Math.sin(s * TAU * 7 - a.t * 5) * 0.3 +
             a.high * Math.sin(s * TAU * 23 + a.t * 11) * 0.18 + a.kick * a.e * Math.sin(s * TAU * 3) * 0.3;
    }
    return { hit: function (q) { keep(hs, q); }, draw: function (g, W, H, a) {
      var look = RETRO[a.p > 0 ? Math.min(RETRO.length - 1, Math.floor(a.p * RETRO.length)) : Math.floor(a.beat / (a.bar * 8)) % RETRO.length];
      var z = Math.pow(1.025 + 0.03 * a.bass * a.e + 0.04 * a.kick * a.e, STEP), rot = (0.012 * Math.sin(a.t * 0.21) + (look === "spiral" ? 0.02 : 0)) * STEP, i, n = 160;
      tg.globalCompositeOperation = "source-over";
      tg.globalAlpha = 1;
      tg.drawImage(fb, 0, 0);                          // the last frame, zoomed and turned, a little darker
      f.globalCompositeOperation = "source-over";
      f.globalAlpha = 1;
      f.fillStyle = "#000";
      f.fillRect(0, 0, fw, fh);
      f.save();
      var ox = fw * (0.5 + 0.3 * (a.mx || 0)), oy = fh * (0.5 + 0.3 * (a.my || 0));   // the finger: where it all flows out of
      f.translate(ox, oy);
      f.rotate(rot);
      f.scale(z, z);
      f.globalAlpha = Math.pow(0.9 - 0.06 * (1 - a.e), STEP);
      f.drawImage(tmp, -ox, -oy);
      f.restore();
      f.globalAlpha = 1;
      f.globalCompositeOperation = "lighter";
      f.lineWidth = Math.max(1, fw / 220);
      var hue = a.hue + (a.t * 20) % 360;
      f.strokeStyle = hsl(hue, 95, 60, 0.9);
      f.beginPath();
      for (i = 0; i <= n; i++) {
        var s = i / n, w = wave(s, a), x, y, rr;
        if (look === "ring") { rr = fh * (0.22 + 0.1 * w); x = ox + Math.cos(s * TAU) * rr; y = oy + Math.sin(s * TAU) * rr; }
        else if (look === "waves") { x = s * fw; y = oy + fh * 0.22 * w; }
        else if (look === "spiral") { rr = fh * (0.05 + 0.4 * s) * (1 + 0.25 * w); x = ox + Math.cos(s * TAU * 3 + a.t) * rr; y = oy + Math.sin(s * TAU * 3 + a.t) * rr; }
        else { rr = fh * (0.08 + 0.35 * Math.abs(w)); x = ox + Math.cos(s * TAU) * (i & 1 ? rr : fh * 0.05); y = oy + Math.sin(s * TAU) * (i & 1 ? rr : fh * 0.05); }
        if (i) f.lineTo(x, y); else f.moveTo(x, y);
      }
      f.stroke();
      if (look === "waves") {                          // its mirror, the other colour
        f.strokeStyle = hsl(hue + 180, 95, 60, 0.8);
        f.beginPath();
        for (i = 0; i <= n; i++) { var s2 = i / n, y2 = oy - fh * 0.22 * wave(s2, a); if (i) f.lineTo(s2 * fw, y2); else f.moveTo(s2 * fw, y2); }
        f.stroke();
      }
      hits(hs, a, 0.25, function (q, age) {
        var r = fh * 0.05 * (0.5 + q.v), cx = q.x * fw, cy = q.y * fh;
        f.strokeStyle = hsl(a.hue + COL_HUES[q.col], 95, 70, 1 - age);
        f.beginPath();
        for (var k = 0; k < 10; k++) { var an = k / 10 * TAU, rr2 = k & 1 ? r * 0.4 : r; if (k) f.lineTo(cx + Math.cos(an) * rr2, cy + Math.sin(an) * rr2); else f.moveTo(cx + rr2, cy); }
        f.closePath();
        f.stroke();
      });
      f.globalCompositeOperation = "source-over";
      g.globalCompositeOperation = "source-over";
      g.globalAlpha = 1;
      g.imageSmoothingEnabled = true;
      g.drawImage(fb, 0, 0, W, H);
    } };
  } });

  // ---------------------------------------------------------------- Web Video: a YouTube playlist or a Vimeo video
  // The site's own embedded player plays under the picture (viz.js), as a page can't draw another site's video
  // into a canvas: this deck is see-through where the video is to show, and the mix, the merge and the crossfade
  // let it through. Nothing is drawn over it (no kick flash, no pad rings): the video plays clean. Until the video plays (a.ytWait) it is black, over
  // the player's own icons. With no video set (a.yt ""), or one that can't play (a.ytNote says why), it says where
  // to set one.
  S.push({ name: "Web Video", short: "WebVideo", layer: "web", make: function (W, H) {
    return {
      hit: function () {},                        // clean: the video as it is, no rings or flashes over it
      draw: function (g, W, H, a) {
        g.globalCompositeOperation = "source-over";
        g.globalAlpha = 1;
        if (!a.yt) {
          g.fillStyle = "#000";
          g.fillRect(0, 0, W, H);
          if (!g.fillText || a.ytWait) return;
          g.textAlign = "center";
          g.fillStyle = "rgba(255,255,255," + (0.55 + 0.25 * a.kick).toFixed(2) + ")";
          g.font = "bold " + Math.round(W / 26) + "px sans-serif";
          g.fillText(a.ytNote || "Web Video: no video yet", W / 2, H / 2 - W / 40);
          g.font = Math.round(W / 40) + "px sans-serif";
          g.fillText("Paste a YouTube or Vimeo link on your phone: " + (self.location && self.location.host ? self.location.host : "the Move") + "/r", W / 2, H / 2 + W / 30);
          return;
        }
        if (g.clearRect) g.clearRect(0, 0, W, H);
      } };
  } });

  // The Move's pads as fingertips, for the scenes you can touch (a.padNew: just hit, a.pads: held): what each does to
  // the picture this frame. { x, y (0..1, down), col, v (how hard), hit (1 as it lands .. 0), vx, vy (screens a
  // second) }. A pad hit just after another is a finger that slid there. B: { list: [] }, the scene's own.
  // The show's own playing comes as whole strokes (stroke()), each a path to follow, or as taps, like a pad's.
  function stroke(B, h) {
    if (h.tap) {
      if (!B.list.some(function (s) { return s.p === h; })) B.list.push({ p: h, len: 0.12 });
      return;
    }
    if (!B.list.some(function (s) { return s.path === h.path; })) B.list.push({ path: h.path, p: h, len: h.len || 1 });
  }
  function touches(B, a) {
    var out = [];
    B.list.forEach(function (s) { if (s.t0 === undefined) s.t0 = a.t; });
    (a.padNew || []).forEach(function (p) { B.list.push({ p: p, t0: a.t, len: p.from ? 0.18 : 0.12 }); });
    B.list = B.list.filter(function (s) { return a.t >= s.t0 && a.t - s.t0 < s.len; });
    B.list.forEach(function (s) {
      if (s.path) {
        var n = s.path.length - 1, at = (a.t - s.t0) / s.len, i = Math.min(n - 1, Math.floor(at * n)), q = s.path[i], r = s.path[i + 1], k = at * n - i;
        out.push({ x: q[0] + (r[0] - q[0]) * k, y: q[1] + (r[1] - q[1]) * k, col: s.p.col, hit: 0, vx: (r[0] - q[0]) * n / s.len, vy: (r[1] - q[1]) * n / s.len,
                   v: (0.45 + 0.45 * s.p.v) * Math.sqrt(Math.sin(Math.PI * clamp(at, 0.02, 0.98))) });
        return;
      }
      var p = s.p, u = (a.t - s.t0) / s.len, f = p.from || p, w = p.from ? u + (a.dt || 0) / s.len : 1;
      w = Math.min(1, w);
      out.push({ x: f.x + (p.x - f.x) * w, y: f.y + (p.y - f.y) * w, col: p.col, v: p.v, hit: 1 - u, vx: (p.x - f.x) / s.len, vy: (p.y - f.y) / s.len });
    });
    (a.pads || []).forEach(function (p) {
      if (!B.list.some(function (s) { return !s.path && s.p.x === p.x && s.p.y === p.y; })) out.push({ x: p.x, y: p.y, col: p.col, v: p.v, hit: 0, vx: 0, vy: 0 });
    });
    return out;
  }
  function rgbOf(h) {                         // a full colour
    h = (((h % 360) + 360) % 360) / 60;
    return [clamp(Math.abs(h - 3) - 1, 0, 1), clamp(2 - Math.abs(h - 2), 0, 1), clamp(2 - Math.abs(h - 4), 0, 1)];
  }

  // ---------------------------------------------------------------- MilkDrop '01: Winamp's visualiser
  // Ryan Geiss's MilkDrop and the presets people have written for it since 2001, run by Butterchurn (Jordan Berg's
  // MilkDrop for WebGL2, MIT). The engine and the list of presets (milk.js) are only fetched when the scene is first
  // shown, and each preset (milk/<id>.json) when it is wanted (milkText()): all at once are too much for the Move's
  // Wi-Fi and a Chromecast's memory. There is one engine for both decks: it draws at 30 a second whatever the page's rate,
  // as the presets move a step a frame, and gives up some of its pixels if the device is slow (milkPace()).
  // It moves with the sound itself (a.wave, the DSP's last 1024 samples; made up from the bands without it). The
  // preset only changes by itself while the Virtual VJ is on (a.vj); without it, the one that is on stays until the player
  // asks for another. The VJ's: every 32 bars or so (16 if they are slow: about a minute), dissolving, not in a build, and at once on a drop if it has been on a while and the device is quick enough
  // to build its shaders unseen. A pad kicks the sound in the preset and bends the picture like jelly (milkBends()); held, it paints light into the
  // preset's own picture, which carries it off (milkPaint()), and pulls like the finger: the centre and the flow. Without WebGL2: the same idea in 2D, a scope that feeds back into itself.
  // Which preset: the one picked on the phone page (a.milk, its id), else the scene knob (0: any).
  var MILK_STAY = 35;                         // s a preset has at least, unless the player asks for another
  var MILK_Q = [1, 0.8, 0.64, 0.5], MILK_MESH = [[32, 24], [24, 18]];   // its size, of the page's; its grid, as it is and for a slow device
  var MILK = { st: 0, qi: 0, mesh: 0, grid: 0, tried: 0, hold: -1e9, upAt: -1e9, upped: -1e9, wait: 30, tint: false, again: 0, lost: 0, t: -1e9, acc: 0, n: 0, load: 0, hits: [], w: new Uint8Array(1024), brush: { list: [] }, dabs: [], bends: [], px: 0, py: 0, pm: 0, files: {}, uses: 0, rest: 0, i: -1, next: -1, asked: -1, skipTo: -1 };   // st: 0 not asked for, 1 loading, 2 on, -1 no
  self.TVMilkNote = function () { return MILK.st === 2 ? "MilkDrop " + MILK.c.width + "x" + MILK.c.height + "  shaders " + MILK.load.toFixed(0) + " ms: " + MILK.name : MILK.why ? "MilkDrop " + MILK.why : ""; };
  self.TVMilkName = function () { return MILK.st === 2 && MILK.i >= 0 ? self.TVMilk[MILK.i].name : ""; };
  function milkLeast() { return self.TVSHARP ? 0 : MILK_Q.length - 1; }                 // the smallest it may go
  self.TVMilkRoom = function () { return MILK.st === 2 && MILK.qi < milkLeast() && MILK.t > MILK.hold; };   // it can still give up pixels of its own
  self.TVMilkId = function () { return MILK.st === 2 && MILK.i >= 0 ? self.TVMilk[MILK.i].id : ""; };
  function milkOff(why, again) { MILK.st = -1; MILK.v = MILK.park = null; MILK.why = why; MILK.again = again && ++MILK.lost < 4 ? performance.now() + 10000 : 0; }
  function milkStart() {
    if (!self.WebGL2RenderingContext) { milkOff("no WebGL2: drawn in 2D"); return; }
    MILK.st = 1;
    var left = 3;
    ["butterchurn.min.js", "milkfast.js", "milk.js"].forEach(function (f) {
      var sc = document.createElement("script");
      sc.src = "/static/" + f;
      sc.onload = function () { if (!--left) milkMake(); };
      sc.onerror = function () { milkOff("can't load " + f); };
      (document.head || document.body).appendChild(sc);
    });
  }
  function milkMake() {
    try {
      var B = self.butterchurn.default || self.butterchurn, c = canvas(640, 360);
      // our own context, so the picture is still there on the frames between its own
      var gl = c.getContext("webgl2", { alpha: false, antialias: false, depth: false, stencil: false, premultipliedAlpha: false, preserveDrawingBuffer: true, powerPreference: "high-performance" });
      if (!gl) throw new Error("no WebGL2");
      c.addEventListener("webglcontextlost", function (e) { e.preventDefault(); if (MILK.c === c) milkOff("GPU lost", true); });
      MILK.v = B.createVisualizer(null, c, { width: 640, height: 360, meshWidth: 32, meshHeight: 24, pixelRatio: 1 });
      var bw = MILK.v.renderer && MILK.v.renderer.basicWaveform, line = bw && bw.drawBasicWaveform;
      MILK.paint = MILK.bender = undefined; MILK.bends = [];
      if (line) bw.drawBasicWaveform = function () { line.apply(bw, arguments); if (MILK.dabs.length) milkPaint(MILK); };   // (into the picture the next frame is warped from)
      MILK.c = c; MILK.gl = gl; MILK.i = -1; MILK.st = 2; MILK.why = ""; MILK.grid = 0; MILK.turn = undefined; MILK.next = MILK.asked = MILK.skipTo = -1;
      var lv = MILK.v.renderer && MILK.v.renderer.audioLevels, up = lv && lv.updateAudioLevels;
      if (up) lv.updateAudioLevels = function () { up.apply(lv, arguments); milkSwing(lv, MILK.swing); milkLouder(MILK.v.renderer.audio, MILK.loud); };
      MILK.fast = self.TVMilkFast ? self.TVMilkFast(MILK.v) : null;   // (milkfast.js: the same pictures for a quarter of the work)
      if (!MILK.order) MILK.order = self.TVMilk.map(function (p, i) { return [Math.random(), i]; }).sort(function (x, y) { return x[0] - y[0]; }).map(function (x) { return x[1]; });
    } catch (e) { milkOff(String(e.message).slice(0, 60)); }
  }
  // A preset's text, or null: not here yet. One is fetched at a time, so a knob turned through them doesn't ask for them
  // all, and the last dozen are kept. One that can't be had is tried again after 3 s, and any other after 1.
  function milkText(i) {
    var M = MILK, id = self.TVMilk[i].id, f = M.files[id], now = performance.now(), x, k, old;
    if (f && f.text) { f.used = ++M.uses; return f.text; }
    if (M.getting || now < M.rest || (f && now < f.again)) return null;
    f = M.files[id] = { text: "", again: 0, used: ++M.uses };
    x = M.getting = new XMLHttpRequest();
    function over(ok) {
      if (M.getting !== x) return;
      M.getting = null;
      if (ok) f.text = x.responseText; else { f.again = performance.now() + 3000; M.rest = performance.now() + 1000; }
      while ((k = Object.keys(M.files)).length > 12) {
        old = k.reduce(function (a, b) { return M.files[b].used < M.files[a].used ? b : a; });
        delete M.files[old];
      }
    }
    x.onload = function () { over(x.status === 200 && x.responseText[0] === "{"); };
    x.onerror = x.ontimeout = function () { over(false); };
    x.open("GET", "/static/milk/" + id + ".json");
    x.timeout = 6000;
    x.send();
    return f.text || null;
  }
  function milkGone(i) { var f = MILK.files[self.TVMilk[i].id]; return !!f && f.again > performance.now(); }   // it couldn't be had
  // The next one is chosen early (milkSoon()) and its shaders built while this one plays, so it comes in without a stop.
  // One the player asks for is waited for: its file, then its shaders for up to 0.7 s.
  function milkSoon(out, a) {
    var M = MILK, all = self.TVMilk, p = all[M.next], want = a.mood === undefined ? 0.5 : a.mood, text;
    if (a.t - M.at < 3) return;
    if (M.next >= 0 && M.next === M.i && a.t - M.nextAt < 6) return;   // (there is no other)
    if (!(p && M.next !== M.i && !milkGone(M.next) && !out[p.id] && !(a.noflash && p.f) && (Math.abs((p.m === undefined ? 0.5 : p.m) - want) < 0.4 || a.t - M.nextAt < 6))) {
      M.next = milkNext(out, a);
      M.nextAt = a.t;
    }
    text = milkText(M.next);
    if (text && M.fast) M.fast.ahead(all[M.next].id, text);
  }
  function milkCue(a) {                       // the one lined up on the phone (sidecar/cue.go): built meanwhile, so it comes in on its bar line
    var M = MILK, all = self.TVMilk, i, text;
    if (M.park && M.park.id === a.milkCue) return true;
    for (i = 0; i < all.length && all[i].id !== a.milkCue; i++);
    if (i === all.length || i === M.i) return false;
    text = milkText(i);
    if (text && M.fast && a.t - M.at > 3) M.fast.ahead(a.milkCue, text);
    return true;
  }
  function milkTurnTo(i, blend, a, how) {     // the one asked for, as soon as it and its shaders are there; how: -1 cut to it, 1.. with that change
    var M = MILK, p = self.TVMilk[i], text;
    if (how < 0) blend = 0;
    if (M.park && M.park.i === i) { milkSwap(blend, a, how); return; }
    text = milkText(i);
    if (!text) return;
    if (M.fast && M.i >= 0 && (blend > 0 || how < 0)) {
      if (M.asked !== i) { M.asked = i; M.askedAt = a.t; M.next = -1; M.nextAt = a.t; M.fast.ahead(p.id, text); }
      if (!M.fast.ready(p.id) && Math.abs(a.t - M.askedAt) < 0.7) return;
    }
    milkLoad(i, text, blend, a, how);
  }
  function milkTake(out, a) {                 // the next in turn: the one that is ready, or another
    var n = MILK.next;
    MILK.next = -1;
    return n >= 0 && n !== MILK.i && !milkGone(n) && !out[self.TVMilk[n].id] && !(a.noflash && self.TVMilk[n].f) ? n : milkNext(out, a);
  }
  // How one preset gives way to the next: the engine's own dissolve, or as often one of the ways scenes change (fx.js),
  // from a still of the old one to the new one, which plays already. The player's choice of change counts here too
  // (a.trans: 0 any, 1 the dissolve, 2.. that one), unless one was picked for this preset (pick). A cut (blend 0) stays a
  // cut. own: not the engine's dissolve, which needs both presets in it; a plain one over the still instead.
  var MILK_SOFT = ["Ink", "Melt", "Warp", "Smear", "Burn", "Plasma", "Drop", "Ripple", "Blobs", "Morph", "Hexagons", "Lava", "Marble", "Kaleido"];
  function milkOver(blend, a, pick, own) {
    var all = self.TVChanges, how = (pick > 0 ? pick : a.trans | 0) - 1, from, W, H;
    MILK.over = null;
    if (!all || MILK.i < 0 || !(blend > 0) || (how === 0 && !own)) return blend;
    if (how < 0) {
      if (!own && Math.random() < 0.4) return blend;
      from = a.mood < 0.4 || a.mo === "break" ? all.filter(function (n) { return MILK_SOFT.indexOf(n) >= 0; }) : all.slice(1);
      how = all.indexOf(from[Math.floor(Math.random() * from.length)]);
    }
    if (a.noflash) how = self.TVChangeCalm(how);
    W = MILK.c.width; H = MILK.c.height;
    if (!MILK.still2) MILK.still2 = canvas(W, H);
    MILK.still2.width = W; MILK.still2.height = H;
    MILK.still2.getContext("2d").drawImage(MILK.c, 0, 0);
    self.TVChangeAhead(how);
    MILK.over = { how: how, at: a.t, len: blend > 1 ? 2 : 1.1, seed: Math.floor(a.t * 1000) % 100003 };
    return 0;
  }
  function milkCross(g, c, W, H, a) {         // the change under way, into g; false: there is none
    var o = MILK.over, p = o ? (a.t - o.at) / o.len : 1, A, B;
    if (p >= 1 || p < 0) { MILK.over = null; return false; }
    A = MILK.crossA || (MILK.crossA = canvas(W, H)); B = MILK.crossB || (MILK.crossB = canvas(W, H));
    if (B.width !== W || B.height !== H) { B.width = W; B.height = H; }
    if (A.width !== W || A.height !== H || MILK.crossAt !== o) { A.width = W; A.height = H; A.getContext("2d").drawImage(MILK.still2, 0, 0, W, H); MILK.crossAt = o; }
    B.getContext("2d").drawImage(c, 0, 0, W, H);
    if (!o.how) {
      g.drawImage(B, 0, 0);
      g.globalAlpha = 1 - p;
      g.drawImage(A, 0, 0);
      g.globalAlpha = 1;
      return true;
    }
    return self.TVChange(o.how, g, A, B, p * p * (3 - 2 * p), W, H, o.seed);
  }
  // Two presets to cut between (sidecar/cue.go: the one that leaves the TV is lined up again): the one off the TV is parked
  // whole, with its sums, its shaders and its picture, so it is back at once, where it was. Only one is kept.
  var MILK_OWN = /^(shaderProgram|userTextures)$|Loc(ation)?$/;   // what the engine's createShader() sets
  function milkShader(s, put) {               // a shader's own part: taken out, or put in
    var x = {}, k;
    if (put) { for (k in put) s[k] = put[k]; return; }
    for (k in s) if (Object.prototype.hasOwnProperty.call(s, k) && MILK_OWN.test(k)) x[k] = s[k];
    s.shaderProgram = null;                   // (whoever has it frees it)
    return x;
  }
  function milkPart(r) {
    return { i: MILK.i, id: self.TVMilk[MILK.i].id, preset: r.preset, eq: r.presetEquationRunner, vars: r.regVars, regs: r.regs, blurs: r.numBlurPasses, tex: r.targetTexture };
  }
  function milkUnpark() {
    var q = MILK.park, gl = MILK.gl;
    if (!q) return;
    MILK.park = null;
    [q.warp, q.comp].forEach(function (s) { milkFree(gl, s.shaderProgram); });
    gl.deleteTexture(q.tex);
  }
  function milkFree(gl, p) {
    if (!p) return;
    (gl.getAttachedShaders(p) || []).forEach(function (x) { gl.deleteShader(x); });
    gl.deleteProgram(p);
  }
  function milkSwap(blend, a, how) {          // the parked one on, the one on parked
    var M = MILK, r = M.v.renderer, gl = M.gl, q = M.park, was = milkPart(r);
    milkOver(blend, a, how, true);
    was.warp = milkShader(r.warpShader); was.comp = milkShader(r.compShader);
    milkShader(r.warpShader, q.warp); milkShader(r.compShader, q.comp);
    r.prevPreset = r.preset; r.prevPresetEquationRunner = r.presetEquationRunner;
    r.preset = q.preset; r.presetEquationRunner = q.eq; r.regVars = q.vars; r.regs = q.regs; r.numBlurPasses = q.blurs;
    r.blending = false;
    r.targetTexture = q.tex;
    gl.bindFramebuffer(gl.FRAMEBUFFER, r.targetFrameBuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, q.tex, 0);
    M.park = was;
    M.load = 0;
    milkNew(q.i, a);
  }
  function milkNew(i, a) {
    var M = MILK, p = self.TVMilk[i];
    M.asked = M.skipTo = -1;
    M.i = i; M.still = !!p.s; M.name = p.name; M.at = a.t; M.beat = a.beat;
    M.slow = 0; M.frames = 0; M.tried = 0;
  }
  function milkLoad(i, text, blend, a, how) {
    var r = MILK.v.renderer, gl = MILK.gl, t0 = performance.now(), park = null, tex;
    var pair = MILK.i >= 0 && !!a.milkCue && a.milkCue === self.TVMilk[MILK.i].id && !!r.resampleShader;
    milkUnpark();
    blend = milkOver(blend, a, how, pair);
    if (pair && !(blend > 0)) {               // the one that leaves is wanted again: its picture is its own from here, the new one starts from a copy
      park = milkPart(r);
      tex = gl.createTexture();
      r.bindFrameBufferTexture(r.targetFrameBuffer, tex);
      r.bindFrambufferAndSetViewport(r.targetFrameBuffer, r.texsizeX, r.texsizeY);
      r.resampleShader.renderQuadTexture(park.tex);
      r.targetTexture = tex;
    }
    // the engine makes new shaders for each preset and never frees the old: the ones it is about to drop go here
    [r.prevWarpShader, r.prevCompShader].forEach(function (s) { milkFree(gl, s && s.shaderProgram); });
    if (MILK.fast) MILK.fast.load(self.TVMilk[i].id, text, blend); else MILK.v.loadPreset(JSON.parse(text), blend);
    if (park) {
      park.warp = milkShader(r.prevWarpShader); park.comp = milkShader(r.prevCompShader);
      MILK.park = park;
    }
    MILK.load = performance.now() - t0;
    milkNew(i, a);
    // the finger: the centre it turns and zooms about, and a flow away from it, set after the preset's own sums
    var run = r.presetEquationRunner, eq = run.runFrameEquations;
    run.runFrameEquations = function (vars) {
      eq.call(run, vars);
      var f = run.mdVSFrame, x = MILK.mx, y = MILK.my;
      if (!x && !y) return;
      f.cx += 0.35 * x; f.cy += 0.35 * y;
      f.dx += 0.006 * x * (1 + 2 * MILK.mt); f.dy += 0.006 * y * (1 + 2 * MILK.mt);
      f.rot += 0.02 * x * MILK.mt;
    };
  }
  // The next preset: of the third of the shuffled order ahead, one of the few whose busyness (m, 0 calm .. 1 busy,
  // measured by scripts/milk.mjs's survey) is nearest the music's mood (a.mood). It takes the next place in the
  // order, so none comes back before most of the others. With no flashing, not one that flickers (f).
  function milkNext(out, a) {
    var L = MILK.order.length, all = self.TVMilk, near = [], k, j, p, want = a.mood === undefined ? 0.5 : a.mood;
    MILK.n = (MILK.n + 1) % L;
    for (k = 0; k < L && (k < L / 3 || !near.length); k++) {
      j = (MILK.n + k) % L;
      p = all[MILK.order[j]];
      if (!out[p.id] && !(a.noflash && p.f) && MILK.order[j] !== MILK.i && !milkGone(MILK.order[j])) near.push([Math.abs((p.m === undefined ? 0.5 : p.m) - want), j]);
    }
    if (near.length) {
      near.sort(function (x, y) { return x[0] - y[0]; });
      j = near[Math.floor(Math.random() * Math.min(near.length, 6))][1];
      k = MILK.order[j]; MILK.order[j] = MILK.order[MILK.n]; MILK.order[MILK.n] = k;
    } else if (MILK.i >= 0) return MILK.i;    // no other: it stays
    return MILK.order[MILK.n];
  }
  // The ones left out: all but the kept ones, or but those of one kind, if that is what the player wants played
  // (a.milkFrom: "", "keep" or a kind). If that leaves none, they all play.
  function milkOuts(a) {
    var M = MILK, from = a.milkFrom || "", keep = a.milkKeep || [], out = {}, some = false;
    if (!from) return out;
    if (M.outs && M.outs[0] === from && M.outs[1] === a.milkKeep) return M.outs[2];
    self.TVMilk.forEach(function (p) {
      if (from === "keep" ? keep.indexOf(p.id) < 0 : self.TVMilkKinds[p.k].toLowerCase() !== from) out[p.id] = true; else some = true;
    });
    M.outs = [from, a.milkKeep, some ? out : {}];
    return M.outs[2];
  }
  function milkPick(a, out) {                 // the preset asked for: by its id, or by the knob; -1: none
    var i, all = self.TVMilk, some = [];
    if (a.milk) for (i = 0; i < all.length; i++) if (all[i].id === a.milk) return i;
    if (!(a.p > 0)) return -1;
    for (i = 0; i < all.length; i++) if (!out[all[i].id]) some.push(i);
    return some.length ? some[Math.min(some.length - 1, Math.floor(a.p * some.length))] : -1;
  }
  // How far the presets' bass, middle and top swing with the beat, by the energy: hardly at 0, as they are at 60, twice
  // as far (squared) at 100. The engine gives each band against its own last few seconds, 1 the usual, so a louder
  // sound alone changed nothing: at 100 the beat moved the picture no more than at 60. With no flashing never further.
  function milkSwingBy(a) { var x = a.e <= 0.6 ? 0.25 + 1.25 * a.e : 1 + 2.5 * (a.e - 0.6); return a.noflash ? Math.min(1, x) : x; }
  function milkSwing(lv, x) {
    if (!(x >= 0) || x === 1) return;
    for (var i = 0; i < 3; i++) { lv.val[i] = Math.min(4, Math.pow(lv.val[i], x)); lv.att[i] = Math.min(4, Math.pow(lv.att[i], x)); }
  }
  // Over 60 the sound it measures gets no louder: it would be cut off at the top, which evens out the beat. The wave it
  // draws from the sound does.
  function milkGain(e, kick) { return 0.25 + 1.05 * e + 0.9 * e * kick; }
  function milkLouder(au, k) {
    if (!(k > 1) || !au || !au.timeArrayL) return;
    [au.timeArrayL, au.timeArrayR].forEach(function (t) { for (var i = 0; i < t.length; i++) t[i] = clamp(t[i] * k, -128, 127); });
  }
  function milkSound(a) {                     // the sound the engine hears: ours, as loud as the energy, more on a kick and a pad
    var w = MILK.w, gain = milkGain(Math.min(a.e, 0.6), a.kick), i, x, s, push = [];
    MILK.loud = milkGain(a.e, a.kick) / gain;
    hits(MILK.hits, a, 0.35, function (q, age) { push.push([(0.3 + 0.6 * q.v) * (1 - age), TAU * (60 + 45 * q.col) / 44100]); });
    for (i = 0; i < 1024; i++) {
      s = MILK.s = (MILK.s || 0) + 1;
      if (a.wave) x = (a.wave[i] - 128) / 128;
      else x = 0.5 * a.bass * Math.sin(s * 0.0085) + 0.25 * a.mid * Math.sin(s * 0.063) + 0.2 * a.high * (Math.random() * 2 - 1);
      x *= gain;
      for (var k = 0; k < push.length; k++) x += push[k][0] * Math.sin(i * push[k][1]);
      w[i] = clamp(128 + 127 * x, 0, 255);
    }
    return { timeByteArray: w, timeByteArrayL: w, timeByteArrayR: w };
  }
  // How it keeps up, every 45 of its frames, ms each on average: too slow, a size down. If that didn't help, the pixels
  // aren't what costs (the preset's own sums are): the size back up, a coarser grid instead, and no more tries for a
  // minute. With room again, a size up, after 30 s; twice as long each time that was too much at once.
  function milkPace(M, ms, t) {
    var was = M.tried;
    M.tried = 0;
    if (ms > 42) {
      if (was && ms > was * 0.93) { M.qi--; M.mesh = 1; M.hold = t + 60; M.upAt = t + M.wait; return; }
      if (M.qi >= milkLeast() || t < M.hold) return;
      if (t - M.upped < 10) M.wait = Math.min(240, M.wait * 2);
      M.qi++;
      M.tried = ms;
      M.upAt = t + M.wait;
    } else if (ms < 36 && M.qi > 0 && t > M.upAt) {
      M.qi--;
      M.upped = t;
      M.upAt = t + 15;
    }
  }
  // The colour knob: the engine's picture with its hues turned, in its own context (a canvas filter each frame is
  // slow on a Chromecast). The engine sets what it uses each frame; the vertex array and the sampler are put back.
  // False: it couldn't, and the filter does it. With pads bending the picture (M.bends), the same draw does both.
  function milkTurn(M, deg) {
    var gl = M.gl, T = M.turn, w = M.c.width, h = M.c.height, B = M.bends.length ? milkBender(M) : null;
    if (T === null) return false;
    try {
      if (!T) {
        T = { p: gl.createProgram(), t: gl.createTexture(), a: gl.createVertexArray(), w: 0, h: 0 };
        [[gl.VERTEX_SHADER, "void main(){gl_Position=vec4(gl_VertexID==1?3.:-1.,gl_VertexID==2?3.:-1.,0.,1.);}"],
         [gl.FRAGMENT_SHADER, "precision mediump float;uniform sampler2D s;uniform vec2 k;out vec4 o;void main(){vec3 c=texelFetch(s,ivec2(gl_FragCoord.xy),0).rgb;" +
           "float y=dot(c,vec3(.213,.715,.072));o=vec4(y+k.x*(c-y)+k.y*vec3(dot(c,vec3(-.213,-.715,.928)),dot(c,vec3(.143,.140,-.283)),dot(c,vec3(-.787,.715,.072))),1.);}"]].forEach(function (x) {
          var s = gl.createShader(x[0]);
          gl.shaderSource(s, "#version 300 es\n" + x[1]);
          gl.compileShader(s);
          gl.attachShader(T.p, s);
          gl.deleteShader(s);
        });
        gl.linkProgram(T.p);
        if (!gl.getProgramParameter(T.p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(T.p));
        T.k = gl.getUniformLocation(T.p, "k");
        T.s = gl.getUniformLocation(T.p, "s");
        M.turn = T;
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindSampler(0, null);
      gl.bindTexture(gl.TEXTURE_2D, T.t);
      if (T.w !== w || T.h !== h) {
        gl.copyTexImage2D(gl.TEXTURE_2D, 0, gl.RGB, 0, 0, w, h, 0);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.MIRRORED_REPEAT);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.MIRRORED_REPEAT);
        T.w = w; T.h = h;
      } else gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 0, 0, w, h);
      gl.useProgram((B || T).p);
      gl.uniform1i((B || T).s, 0);
      gl.uniform2f((B || T).k, Math.cos(deg * Math.PI / 180), Math.sin(deg * Math.PI / 180));
      gl.viewport(0, 0, w, h);
      gl.disable(gl.BLEND);
      gl.bindVertexArray(T.a);
      if (B) {
        gl.uniform1f(B.asp, w / h);
        gl.uniform4fv(B.b, B.bv);
        gl.uniform4fv(B.e, B.ev);
        gl.drawArrays(gl.TRIANGLES, 0, 6 * 64 * 36);
      } else gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.bindVertexArray(null);
      gl.bindTexture(gl.TEXTURE_2D, null);
      return true;
    } catch (e) { M.turn = null; if (self.console) console.warn("MilkDrop's hue: " + e.message); return false; }
  }
  // The pads bend the finished picture, whatever the preset does with their light: a bulge under each finger, dragged
  // along with it, that wobbles back like jelly when it lets go, and a ripple as it lands and lifts. Worked out at the
  // corners of a 64 x 36 grid, so a pixel costs no more than with the hue alone.
  var BENDS = 6;                              // the most at once
  function milkBender(M) {
    var gl = M.gl, T = M.bender;
    if (T === undefined) {
      try {
        T = { p: gl.createProgram(), bv: new Float32Array(4 * BENDS), ev: new Float32Array(4 * BENDS) };
        // b: where (0..1), the bulge, the ripple's height; e: the drag, the ripple's radius, how much light and shade
        [[gl.VERTEX_SHADER, "precision highp float;uniform vec4 b[6],e[6];uniform float asp;out vec2 u;out float l;void main(){int c=gl_VertexID/6,k=gl_VertexID%6;" +
           "vec2 p=vec2(c%64+(k==1||k>3?1:0),c/64+(k==2||k==3||k==5?1:0))/vec2(64.,36.),o=vec2(0.);l=0.;gl_Position=vec4(p*2.-1.,0.,1.);" +
           "for(int i=0;i<6;i++){if(e[i].w==0.)continue;vec2 d=(p-b[i].xy)*vec2(asp,1.);float r=length(d)+1e-4,f=exp(-r*r*14.),w=r-e[i].z,g=b[i].w*exp(-w*w*60.);" +
           "o-=d*b[i].z*f+e[i].xy*f+d/r*g*sin(w*26.);l+=e[i].w*dot(d,vec2(-.7,.7))*(4.*b[i].z*f+18.*g*cos(w*26.)/r);}" +
           "o.x/=asp;u=p+o;}"],
         [gl.FRAGMENT_SHADER, "precision mediump float;uniform sampler2D s;uniform vec2 k;in highp vec2 u;in float l;out vec4 o;void main(){vec3 c=texture(s,u).rgb;" +
           "float y=dot(c,vec3(.213,.715,.072));c=y+k.x*(c-y)+k.y*vec3(dot(c,vec3(-.213,-.715,.928)),dot(c,vec3(.143,.140,-.283)),dot(c,vec3(-.787,.715,.072)));o=vec4(c*(1.+clamp(l,-.5,.6)),1.);}"]].forEach(function (x) {
          var s = gl.createShader(x[0]);
          gl.shaderSource(s, "#version 300 es\n" + x[1]);
          gl.compileShader(s);
          gl.attachShader(T.p, s);
          gl.deleteShader(s);
        });
        gl.linkProgram(T.p);
        if (!gl.getProgramParameter(T.p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(T.p));
        ["s", "k", "b", "e", "asp"].forEach(function (n) { T[n] = gl.getUniformLocation(T.p, n); });
      } catch (e) { T = null; if (self.console) console.warn("MilkDrop's bend: " + e.message); }
      M.bender = T;
    }
    if (T) for (var i = 0; i < BENDS; i++) {
      var q = M.bends[i];
      T.bv.set(q ? [q.x, 1 - q.y, q.z, q.rip] : [0, 0, 0, 0], 4 * i);
      T.ev.set(q ? [q.ex, -q.ey, q.r, M.shade] : [0, 0, 0, 0], 4 * i);
    }
    return T;
  }
  // The fingers (M.dabs) as they press on the jelly: each is the nearest there was, moved on, or a new one. Springs,
  // so it gives, and wobbles back.
  function milkBends(M, a, dt) {
    var L = M.bends, W = M.c.width / M.c.height, K = 240, C = 15;
    M.shade = a.noflash ? 0.4 : 1;
    L.forEach(function (b) { b.on = false; });
    M.dabs.forEach(function (d) {
      var b = null, near = 0.14;
      L.forEach(function (x) { var m = Math.hypot((x.x - d.x) * W, x.y - d.y); if (!x.on && x.held && m < near) { near = m; b = x; } });
      if (!b) {
        if (L.length >= BENDS) L.splice(Math.max(0, L.findIndex(function (x) { return !x.held; })), 1);   // (let go already, or the oldest)
        L.push(b = { x: d.x, y: d.y, z: 0, vz: 0, ex: 0, ey: 0, vx: 0, vy: 0, r: 0, rip: 0.028 * d.v * Math.min(1, 2 * d.hit) });
      }
      b.on = b.held = true;
      b.to = (0.4 + 0.35 * d.v) / (1 + 0.25 * (M.dabs.length - 1));   // (less each with several: the bulges add up)
      b.tx = clamp((d.x - b.x) * W / dt * 0.07, -0.09, 0.09); b.ty = clamp((d.y - b.y) / dt * 0.07, -0.09, 0.09);
      b.x = d.x; b.y = d.y; b.v = d.v;
    });
    M.bends = L.filter(function (b) {
      if (!b.on && b.held) { b.held = false; b.r = 0; b.rip = 0.03 * b.v; }
      if (!b.on) b.to = b.tx = b.ty = 0;
      for (var n = 0; n < 2; n++) {           // (two steps: a spring this quick wants more than 30 a second)
        b.vz += ((b.to - b.z) * K - b.vz * C) * dt / 2; b.z = clamp(b.z + b.vz * dt / 2, -0.45, 0.85);
        b.vx += ((b.tx - b.ex) * K - b.vx * C) * dt / 2; b.ex += b.vx * dt / 2;
        b.vy += ((b.ty - b.ey) * K - b.vy * C) * dt / 2; b.ey += b.vy * dt / 2;
      }
      b.r += 0.9 * dt;
      b.rip *= Math.exp(-dt / 0.22);
      return b.on || Math.abs(b.z) + Math.abs(b.vz) / 15 + Math.abs(b.ex) + Math.abs(b.ey) + 10 * b.rip > 0.012;
    });
  }
  // The pads' light, in the picture the preset feeds back: a soft disc each. Not added but mixed, so a pad held stays
  // its colour and doesn't burn white. Fainter in a preset that doesn't carry it off (M.still): a plain disc there.
  function milkPaint(M) {
    var gl = M.gl, T = M.paint;
    if (T === null) return;
    try {
      if (!T) {
        T = { p: gl.createProgram(), a: gl.createVertexArray() };
        [[gl.VERTEX_SHADER, "uniform vec4 d;out vec2 q;void main(){q=vec2(gl_VertexID&1,gl_VertexID>>1)*2.-1.;gl_Position=vec4(d.xy+q*d.zw,0.,1.);}"],
         [gl.FRAGMENT_SHADER, "precision mediump float;uniform vec4 c;in vec2 q;out vec4 o;void main(){float f=max(0.,1.-dot(q,q));o=vec4(c.rgb,c.a*f*f);}"]].forEach(function (x) {
          var s = gl.createShader(x[0]);
          gl.shaderSource(s, "#version 300 es\n" + x[1]);
          gl.compileShader(s);
          gl.attachShader(T.p, s);
          gl.deleteShader(s);
        });
        gl.linkProgram(T.p);
        if (!gl.getProgramParameter(T.p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(T.p));
        T.d = gl.getUniformLocation(T.p, "d");
        T.c = gl.getUniformLocation(T.p, "c");
        M.paint = T;
      }
      gl.useProgram(T.p);
      gl.bindVertexArray(T.a);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      M.dabs.forEach(function (d) {
        var r = 0.09 + 0.1 * d.v + 0.09 * d.v * d.hit, k = rgbOf(COL_HUES[d.col]), dim = M.still ? 0.35 : 1, up = 0.35 * d.hit * dim;
        gl.uniform4fv(T.d, [d.x * 2 - 1, 1 - d.y * 2, 2 * r * M.c.height / M.c.width, 2 * r]);
        gl.uniform4fv(T.c, [k[0] + (1 - k[0]) * up, k[1] + (1 - k[1]) * up, k[2] + (1 - k[2]) * up, (0.12 + 0.3 * d.v + 0.45 * d.v * d.hit) * dim]);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      });
      gl.bindVertexArray(null);
    } catch (e) { M.paint = null; if (self.console) console.warn("MilkDrop's pads: " + e.message); }
  }
  function milkHands(M, a) {                  // the pads held, as one finger: where they are on the whole, eased
    M.dabs = touches(M.brush, a);
    var x = 0, y = 0, s = 0, v = 0, k;
    M.dabs.forEach(function (d) { var w = 0.2 + d.v; x += w * (d.x * 2 - 1); y += w * (d.y * 2 - 1); s += w; v = Math.max(v, 0.5 + 0.5 * d.v); });
    k = 1 - Math.exp(-(a.dt || 0) / (s ? 0.07 : 0.3));
    if (s) { M.px += (x / s - M.px) * (M.pm < 0.05 ? 1 : k); M.py += (y / s - M.py) * (M.pm < 0.05 ? 1 : k); }
    M.pm += (v - M.pm) * k;
  }
  function milkFrame(a, W, H) {               // the engine's canvas with this frame in it; null: it isn't there (yet)
    var M = MILK;
    if (M.st === 0) milkStart();
    if (M.st === -1 && M.again && performance.now() > M.again) milkMake();
    if (M.st !== 2) return null;
    if (M.t === a.t) return M.i < 0 ? null : M.c;   // the other deck has drawn it
    var away = Math.abs(a.t - M.t) > 5, first = M.i < 0;
    M.t = a.t;
    milkHands(M, a);
    M.acc += a.dt;
    if (M.acc < 1 / 30 - 0.003 && !first) return M.c;
    var took = M.acc, el = clamp(took, 1 / 30, 0.1);
    M.acc = 0;
    try {
      // (a preset's first second, while its shaders are built, doesn't count)
      if (++M.frames > 30 && !away) {
        M.slow += took;
        if (M.frames === 75) { milkPace(M, M.slow / 45 * 1000, a.t); M.slow = 0; M.frames = 30; }
      }
      var w = Math.max(64, Math.round(W * MILK_Q[M.qi])), h = Math.max(36, Math.round(H * MILK_Q[M.qi])), r = M.v.renderer;
      if (M.c.width !== w || M.c.height !== h || M.grid !== M.mesh) {
        var old = r.targetTexture;
        milkUnpark();                         // (its picture has the old size)
        M.c.width = w; M.c.height = h;
        M.v.setRendererSize(w, h, { meshWidth: MILK_MESH[M.mesh][0], meshHeight: MILK_MESH[M.mesh][1], pixelRatio: 1 });
        M.grid = M.mesh;
        if (r.targetTexture !== old) M.gl.deleteTexture(old);
      }
      var build = a.mo === "build" || a.mo === "gap", drop = a.t - (a.dropAge === undefined ? 1e6 : a.dropAge);
      var part = Math.floor(a.beat / (a.bar * (a.bar * 16 * 60 / (a.bpm || 120) > 42 ? 16 : 32))), hit = a.dropAge < 0.3 && Math.abs(drop - (M.drop || 0)) > 1;
      if (hit) M.drop = drop;
      var out = milkOuts(a), pick = milkPick(a, out);
      if (M.park && M.park.id !== a.milkCue && M.park.i !== pick) milkUnpark();
      var skip = M.skip !== undefined && a.milkSkip !== M.skip;   // the player asked for another
      M.skip = a.milkSkip;
      var turn = first || (away && a.vj) || skip || (!!out[self.TVMilk[M.i].id] && M.skipTo < 0), long = 0.7;
      if (!turn && a.vj && pick < 0 && a.t - M.at > MILK_STAY) {   // the show's own changes: on a drop, if the next is there already, and by the phrase
        if (hit && M.next >= 0 && milkText(M.next) && (M.fast ? M.fast.ready(self.TVMilk[M.next].id) : M.load < 50)) { turn = true; long = 0; }
        else if (part !== M.part && !build && M.skipTo < 0) { turn = true; long = 2.5; }
      }
      if (pick >= 0) { M.skipTo = -1; if (pick !== M.i) milkTurnTo(pick, first ? 0 : 0.7, a, a.milk ? a.milkHow | 0 : 0); else if (a.milkCue) milkCue(a); }
      else if (turn || M.skipTo >= 0) {
        if (M.skipTo >= 0 ? skip || milkGone(M.skipTo) : true) { M.skipTo = milkTake(out, a); if (turn) M.long = first || away ? 0 : long; }
        if (M.skipTo === M.i) { M.skipTo = -1; M.at = a.t; } else milkTurnTo(M.skipTo, M.long, a);
      }
      else if (!a.milkCue || !milkCue(a)) milkSoon(out, a);
      if (M.i < 0) return null;               // the first one isn't here yet
      if (M.fast) M.fast.step();
      if (!build) M.part = part;
      M.mx = (a.mx || 0) + (M.px - (a.mx || 0)) * M.pm; M.my = (a.my || 0) + (M.py - (a.my || 0)) * M.pm; M.mt = Math.max(a.mt || 0, M.pm);
      M.swing = milkSwingBy(a);
      M.v.render({ audioLevels: milkSound(a), elapsedTime: el });
      if (M.bends.length || M.dabs.length) milkBends(M, a, el);
      M.tint = (a.tinted || M.bends.length > 0) && milkTurn(M, a.tinted ? a.hue : 0) && !!a.tinted;
    } catch (e) { milkOff(String(e.message).slice(0, 60)); return null; }
    return M.c;
  }
  S.push({ name: "MilkDrop '01", short: "Milk01", whole: true, soft: MILK_SOFT, make: function (W, H) {
    var hs = [], fb = null, f, tmp, tg, fw, fh;
    function scope(s, a) {
      if (a.wave) return (a.wave[Math.min(1023, Math.floor(s * 1023))] - 128) / 128 * (0.5 + 0.7 * a.e);
      return a.bass * Math.sin(s * TAU * 2 + a.t * 4) * 0.5 + a.mid * Math.sin(s * TAU * 9 - a.t * 7) * 0.3 + a.high * Math.sin(s * TAU * 31 + a.t * 13) * 0.2 + a.kick * a.e * Math.sin(s * TAU * 4) * 0.3;
    }
    function flat(g, W, H, a) {               // no WebGL2, or not there yet
      if (!fb) {
        fw = Math.max(64, Math.round(W / 2)); fh = Math.max(36, Math.round(H / 2));
        fb = canvas(fw, fh); f = fb.getContext("2d"); tmp = canvas(fw, fh); tg = tmp.getContext("2d");
        f.fillStyle = "#000"; f.fillRect(0, 0, fw, fh);
      }
      var z = Math.pow(1.03 + 0.04 * a.kick * a.e, STEP), ox = fw * (0.5 + 0.35 * (a.mx || 0)), oy = fh * (0.5 + 0.35 * (a.my || 0)), i, k, n = 128;
      tg.drawImage(fb, 0, 0);
      f.globalCompositeOperation = "source-over";
      f.fillStyle = "#000"; f.fillRect(0, 0, fw, fh);
      f.save();
      f.translate(ox, oy); f.rotate(0.02 * Math.sin(a.t * 0.17) * STEP); f.scale(z, z);
      f.globalAlpha = Math.pow(0.93, STEP);
      f.drawImage(tmp, -ox, -oy);
      f.restore();
      f.globalAlpha = 1;
      f.globalCompositeOperation = "lighter";
      f.lineWidth = Math.max(1, fw / 200);
      for (k = 0; k < 2; k++) {               // the scope: a ring, and a line across it
        f.strokeStyle = hsl(a.hue + a.t * 15 + 150 * k, 90, 60, 0.8);
        f.beginPath();
        for (i = 0; i <= n; i++) {
          var s = i / n, v = scope(s, a), rr = fh * (0.2 + 0.14 * v * Math.sin(s * Math.PI));
          var x = k ? s * fw : ox + Math.cos(s * TAU) * rr, y = k ? oy + fh * 0.25 * v : oy + Math.sin(s * TAU) * rr;
          if (i) f.lineTo(x, y); else f.moveTo(x, y);
        }
        f.stroke();
      }
      g.imageSmoothingEnabled = true;
      g.drawImage(fb, 0, 0, W, H);
    }
    return { hit: function (q) {
      if (MILK.st !== 2) { keep(hs, q); return; }
      keep(MILK.hits, q);                     // (the sound's kick)
      if (q.path || q.tap) stroke(MILK.brush, q); else keep(hs, q);
    }, draw: function (g, W, H, a) {
      var c = milkFrame(a, W, H), m = Math.min(W, H);
      g.globalCompositeOperation = "source-over";
      g.globalAlpha = 1;
      if (c) {
        var tint = a.tinted && !MILK.tint && "filter" in g;   // (the engine has usually done it: milkTurn())
        if (tint) g.filter = "hue-rotate(" + Math.round(a.hue) + "deg)";
        if (tint || !milkCross(g, c, W, H, a)) g.drawImage(c, 0, 0, W, H);
        if (tint) g.filter = "none";
      } else flat(g, W, H, a);
      g.globalCompositeOperation = "lighter";
      hits(hs, a, 0.6, function (q, age) {    // a pad: a soft light; a ring from where it is if the picture can't bend there
        var x = q.x * W, y = q.y * H, hue = a.hue + COL_HUES[q.col], r = m * (0.04 + (0.2 + 0.3 * q.v) * Math.sqrt(age));
        if (c && MILK.bender && MILK.turn) { glow(g, x, y, m * 0.16, hue, 90, 60, 0.22 * (1 - age) * (0.4 + 0.6 * q.v)); return; }
        glow(g, x, y, r * 1.3, hue, 90, 60, 0.7 * (1 - age) * (0.4 + 0.6 * q.v));
        g.strokeStyle = hsl(hue, 95, 75, 1 - age);
        g.lineWidth = Math.max(1, m * 0.012 * (1 - age));
        g.beginPath();
        g.arc(x, y, r, 0, TAU);
        g.stroke();
      });
      g.globalCompositeOperation = "source-over";
    } };
  } });

  // ---------------------------------------------------------------- Ink: a tank of ink, stirred by the music
  // A real (if small) fluid: each frame the water carries itself and the ink along, its swirls are kept alive, and
  // the pressure that keeps it from piling up is worked out (Jos Stam's stable fluids, as everyone does it on a GPU),
  // on a grid of about 200 x 110; the ink itself is finer. Three jets go round and pour ink with the bass, middle and
  // top; a kick bursts, a pad bursts where it is in its colour, and the finger drags the water. The scene knob: from
  // syrup to a storm. Without WebGL2: soft clouds of light that feed back into themselves.
  var INK_N = 10;                             // the most that is poured in at once
  var INK = {
    move: "uniform sampler2D v,s;uniform vec2 k;uniform float keep;void main(){vec2 u=gl_FragCoord.xy/res;gl_FragColor=vec4(texture2D(s,u-k*texture2D(v,u).xy).rgb*keep,1.);}",
    pour: "uniform vec4 sp[" + INK_N + "],sv[" + INK_N + "];uniform float asp,ink;void main(){vec2 u=gl_FragCoord.xy/res;vec3 o=vec3(0.);" +
      "for(int i=0;i<" + INK_N + ";i++){vec2 d=(u-sp[i].xy)*vec2(asp,1.);float r=sp[i].z;if(r>0.){float g=exp(-dot(d,d)/(r*r));" +
      "o+=ink>.5?sv[i].xyz*g:vec3(sv[i].xy*g+d/r*sp[i].w*g,0.);}}gl_FragColor=vec4(o,0.);}",
    curl: "uniform sampler2D v;void main(){vec2 u=gl_FragCoord.xy/res,p=1./res;float c=texture2D(v,u+vec2(p.x,0.)).y-texture2D(v,u-vec2(p.x,0.)).y" +
      "-texture2D(v,u+vec2(0.,p.y)).x+texture2D(v,u-vec2(0.,p.y)).x;gl_FragColor=vec4(.5*c,0.,0.,1.);}",
    swirl: "uniform sampler2D v,c;uniform float k;void main(){vec2 u=gl_FragCoord.xy/res,p=1./res;float l=abs(texture2D(c,u-vec2(p.x,0.)).x),r=abs(texture2D(c,u+vec2(p.x,0.)).x)," +
      "b=abs(texture2D(c,u-vec2(0.,p.y)).x),t=abs(texture2D(c,u+vec2(0.,p.y)).x),m=texture2D(c,u).x;vec2 f=vec2(t-b,l-r);f/=length(f)+1e-4;" +
      "gl_FragColor=vec4(clamp(texture2D(v,u).xy+f*m*k,-2.,2.),0.,1.);}",
    div: "uniform sampler2D v;void main(){vec2 u=gl_FragCoord.xy/res,p=1./res;gl_FragColor=vec4(.5*(texture2D(v,u+vec2(p.x,0.)).x-texture2D(v,u-vec2(p.x,0.)).x" +
      "+texture2D(v,u+vec2(0.,p.y)).y-texture2D(v,u-vec2(0.,p.y)).y),0.,0.,1.);}",
    press: "uniform sampler2D q,d;void main(){vec2 u=gl_FragCoord.xy/res,p=1./res;gl_FragColor=vec4(.25*(texture2D(q,u+vec2(p.x,0.)).x+texture2D(q,u-vec2(p.x,0.)).x" +
      "+texture2D(q,u+vec2(0.,p.y)).x+texture2D(q,u-vec2(0.,p.y)).x-texture2D(d,u).x),0.,0.,1.);}",
    free: "uniform sampler2D v,q;void main(){vec2 u=gl_FragCoord.xy/res,p=1./res,w=smoothstep(vec2(0.),vec2(.05),min(u,1.-u));gl_FragColor=vec4(w*(texture2D(v,u).xy-.5*vec2(texture2D(q,u+vec2(p.x,0.)).x-texture2D(q,u-vec2(p.x,0.)).x," +
      "texture2D(q,u+vec2(0.,p.y)).x-texture2D(q,u-vec2(0.,p.y)).x)),0.,1.);}",   // (w: the water stops at the walls)
    // the ink as it looks: its own colour however thick (never white), lit from the top left as if it stood in folds
    show: "uniform sampler2D s;uniform vec2 px;uniform float up;float T(vec2 u){vec3 c=texture2D(s,u).rgb;return max(c.r,max(c.g,c.b));}void main(){vec2 u=mix(vec2(.06),vec2(.94),gl_FragCoord.xy/res);vec3 c=texture2D(s,u).rgb;float m=max(c.r,max(c.g,c.b));" +
      "vec2 n=vec2(T(u+vec2(px.x,0.))-T(u-vec2(px.x,0.)),T(u+vec2(0.,px.y))-T(u-vec2(0.,px.y)))/(m+.15);float l=clamp(.82+.7*dot(n,vec2(-.6,.8)),.45,1.35);" +
      "gl_FragColor=vec4(c/(m+1e-4)*(1.-exp(-1.5*m))*l*up,1.);}"
  };
  // For a slow device, a level down each time it can't keep up (it stays there): the passes, more than the pixels, are
  // what a Chromecast's GPU minds. press: the pressure's passes; rows: the water's grid; dye, of: the ink's width, at most and
  // of the page's.
  var INK_LV = [{ press: 14, rows: 108, dye: 960, of: 0.75 }, { press: 8, rows: 90, dye: 640, of: 0.75 }, { press: 5, rows: 72, dye: 480, of: 0.67 }];
  var INK_AT = { lv: 0, n: 0, sum: 0, bad: 0 };
  function inkPace(dt) {                      // two bad spells of 45 frames in a row: a level down
    INK_AT.sum += dt;
    if (++INK_AT.n < 45) return;
    INK_AT.bad = INK_AT.sum / 45 > 0.042 ? INK_AT.bad + 1 : 0;
    INK_AT.n = INK_AT.sum = 0;
    if (INK_AT.bad > 1 && INK_AT.lv < INK_LV.length - 1) { INK_AT.lv++; INK_AT.bad = 0; }
  }
  function phoneGPU(G) {                      // a phone's or a TV's GPU: start light, not after ten slow seconds (a Chromecast: level 2 runs 50 fps, 0 ran 10)
    try {
      var d = G.gl.getExtension("WEBGL_debug_renderer_info"), n = String(G.gl.getParameter(d ? d.UNMASKED_RENDERER_WEBGL : G.gl.RENDERER));
      return /Mali|Adreno|PowerVR|VideoCore|Vivante/i.test(n);
    } catch (e) { return false; }
  }
  self.TVInkNote = function () { return "Ink level " + INK_AT.lv; };
  function inkGPU() {
    var G = glCtx();
    if (!G || G.lost || G.prec !== "highp" || !self.WebGL2RenderingContext || !(G.gl instanceof WebGL2RenderingContext)) return null;
    if (!INK_AT.asked) { INK_AT.asked = true; if (phoneGPU(G)) INK_AT.lv = INK_LV.length - 1; }
    var gl = G.gl, P = {}, k, V = null, D = null, Q = null, C = null, B = null, size = "";
    if (!gl.getExtension("EXT_color_buffer_float") && !gl.getExtension("EXT_color_buffer_half_float")) return null;
    try { for (k in INK) P[k] = G.progs["ink " + k] || (G.progs["ink " + k] = compile(G, "ink " + k, INK[k])); }
    catch (e) { self.TVGPU = "shader failed: " + String(e.message).slice(0, 160); return null; }
    function loc(p, n) { return n in p.loc ? p.loc[n] : (p.loc[n] = gl.getUniformLocation(p.prog, n)); }
    function target(w, h) {
      var o = { w: w, h: h, t: gl.createTexture(), f: gl.createFramebuffer() };
      gl.bindTexture(gl.TEXTURE_2D, o.t);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.bindFramebuffer(gl.FRAMEBUFFER, o.f);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, o.t, 0);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error("ink: no half-float picture");
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      return o;
    }
    function pair(w, h) { return [target(w, h), target(w, h)]; }
    function free() { [V, D, Q, C && [C], B && [B]].forEach(function (l) { if (l) l.forEach(function (o) { gl.deleteTexture(o.t); gl.deleteFramebuffer(o.f); }); }); V = D = Q = C = B = null; }
    // one pass: the program, the pictures it reads by name, into `to` (null: the shared canvas)
    function pass(p, to, texs, set) {
      var i = 0, n;
      gl.useProgram(p.prog);
      for (n in texs) { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, texs[n].t); gl.uniform1i(loc(p, n), i++); }
      gl.bindFramebuffer(gl.FRAMEBUFFER, to ? to.f : null);
      gl.viewport(0, 0, to ? to.w : G.c.width, to ? to.h : G.c.height);
      gl.uniform2f(loc(p, "res"), to ? to.w : G.c.width, to ? to.h : G.c.height);
      if (set) set(p);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    var sp = new Float32Array(INK_N * 4), sv = new Float32Array(INK_N * 4), sc = new Float32Array(INK_N * 4);
    return {
      // drops: [{ x, y (0..1, up), r, vx, vy (heights a second), burst, ink: [r, g, b] }], the first INK_N; o: dt, keep (the ink's),
      // slow (the water's), swirl, up (brightness)
      frame: function (g, W, H, drops, o) {
        if (G.lost) return false;
        try {
          var L = INK_LV[INK_AT.lv], dw = Math.min(L.dye, Math.max(64, Math.round(W * L.of))), dh = Math.max(36, Math.round(dw * H / W)), sh = L.rows, sw = Math.round(sh * W / H), key = dw + "x" + dh + "x" + sh, old = null;
          if (key !== size) { if (D) { old = [V[0], D[0]]; V[0] = V[1]; D[0] = D[1]; V.length = D.length = 1; } free(); V = pair(sw, sh); D = pair(dw, dh); Q = pair(sw, sh); C = target(sw, sh); B = target(sw, sh); size = key; }
          gl.bindBuffer(gl.ARRAY_BUFFER, G.buf);
          gl.enableVertexAttribArray(0);
          gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
          gl.disable(gl.BLEND);
          var i, d, asp = W / H, kx = o.dt / asp;
          if (old) {                          // a new level: the water and the ink as they were
            [V, D].forEach(function (to, n) { pass(P.move, to[0], { v: old[0], s: old[n] }, function (p) { gl.uniform2f(loc(p, "k"), 0, 0); gl.uniform1f(loc(p, "keep"), 1); }); });
            old.forEach(function (x) { gl.deleteTexture(x.t); gl.deleteFramebuffer(x.f); });
          }
          pass(P.move, V[1], { v: V[0], s: V[0] }, function (p) { gl.uniform2f(loc(p, "k"), kx, o.dt); gl.uniform1f(loc(p, "keep"), o.slow); });
          V.reverse();
          for (i = 0; i < INK_N; i++) {
            d = drops[i];
            sp[i * 4] = d ? 0.06 + 0.88 * d.x : 0; sp[i * 4 + 1] = d ? 0.06 + 0.88 * d.y : 0;   // (the walls are just off the screen)
            sp[i * 4 + 2] = d ? d.r : 0; sp[i * 4 + 3] = d ? d.burst || 0 : 0;
            sv[i * 4] = d ? d.vx || 0 : 0; sv[i * 4 + 1] = d ? d.vy || 0 : 0;
            for (var j = 0; j < 3; j++) sc[i * 4 + j] = d ? d.ink[j] : 0;
          }
          gl.enable(gl.BLEND);
          gl.blendFunc(gl.ONE, gl.ONE);
          pass(P.pour, V[0], {}, function (p) { gl.uniform4fv(loc(p, "sp"), sp); gl.uniform4fv(loc(p, "sv"), sv); gl.uniform1f(loc(p, "asp"), asp); gl.uniform1f(loc(p, "ink"), 0); });
          gl.disable(gl.BLEND);
          pass(P.curl, C, { v: V[0] });
          pass(P.swirl, V[1], { v: V[0], c: C }, function (p) { gl.uniform1f(loc(p, "k"), o.swirl * o.dt); });
          V.reverse();
          pass(P.div, B, { v: V[0] });
          for (i = 0; i < L.press; i++) { pass(P.press, Q[1], { q: Q[0], d: B }); Q.reverse(); }
          pass(P.free, V[1], { v: V[0], q: Q[0] });
          V.reverse();
          pass(P.move, D[1], { v: V[0], s: D[0] }, function (p) { gl.uniform2f(loc(p, "k"), kx, o.dt); gl.uniform1f(loc(p, "keep"), o.keep); });
          D.reverse();
          gl.enable(gl.BLEND);
          pass(P.pour, D[0], {}, function (p) { gl.uniform4fv(loc(p, "sp"), sp); gl.uniform4fv(loc(p, "sv"), sc); gl.uniform1f(loc(p, "asp"), asp); gl.uniform1f(loc(p, "ink"), 1); });
          gl.disable(gl.BLEND);
          if (G.c.width !== Math.round(W) || G.c.height !== Math.round(H)) { G.c.width = Math.round(W); G.c.height = Math.round(H); }
          pass(P.show, null, { s: D[0] }, function (p) { gl.uniform2f(loc(p, "px"), 1.5 / dw, 1.5 / dh); gl.uniform1f(loc(p, "up"), o.up); });
          for (i = 0; i < 2; i++) { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, null); }
          gl.activeTexture(gl.TEXTURE0);
        } catch (e) {
          gl.bindFramebuffer(gl.FRAMEBUFFER, null);
          gl.disable(gl.BLEND);
          self.TVGPU = String(e.message).slice(0, 160);
          return false;
        }
        g.globalCompositeOperation = "source-over";
        g.globalAlpha = 1;
        g.drawImage(G.c, 0, 0, W, H);
        return true;
      },
      dispose: function () { if (!G.lost) free(); }
    };
  }
  S.push({ name: "Ink", short: "Ink", whole: true, make: function () {
    var gpu, tried = false, hs = [], brush = { list: [] }, turn = 0, way = 1, bars = -1, fx = 0, fy = 0, kicks = 0, burst = 0, fb = null, f, tmp, tg;
    function clouds(g, W, H, drops, a) {      // no WebGL2: the drops as soft lights, carried round by feedback
      var w = Math.max(64, Math.round(W / 3)), h = Math.max(36, Math.round(H / 3));
      if (!fb || fb.width !== w || fb.height !== h) {
        fb = canvas(w, h); f = fb.getContext("2d"); tmp = canvas(w, h); tg = tmp.getContext("2d");
        f.fillStyle = "#000"; f.fillRect(0, 0, w, h);
      }
      var z = Math.pow(1.012 + 0.03 * a.kick * a.e, STEP);
      tg.globalAlpha = 1;
      tg.drawImage(fb, 0, 0);
      f.globalCompositeOperation = "source-over";
      f.globalAlpha = 1;
      f.fillStyle = "#000";
      f.fillRect(0, 0, w, h);
      f.save();
      f.translate(w / 2, h / 2); f.rotate(0.012 * way * STEP); f.scale(z, z);
      f.globalAlpha = Math.pow(0.95, STEP);
      f.drawImage(tmp, -w / 2, -h / 2);
      f.restore();
      f.globalAlpha = 1;
      f.globalCompositeOperation = "lighten";
      drops.forEach(function (d) { glow(f, d.x * w, (1 - d.y) * h, h * d.r * (d.burst ? 3 : 2), d.h, 90, 55, clamp(d.v * 0.5, 0, 0.9)); });
      f.globalCompositeOperation = "source-over";
      g.globalCompositeOperation = "source-over";
      g.globalAlpha = 1;
      g.imageSmoothingEnabled = true;
      g.drawImage(fb, 0, 0, W, H);
    }
    return { dispose: function () { if (gpu) gpu.dispose(); gpu = null; }, hit: function (h) { if (h.path || h.tap) stroke(brush, h); else if (!h.live) keep(hs, h); }, draw: function (g, W, H, a) {   // (a hand's own hit: touches() did it at once)
      var drops = [], asp = W / H, dt = Math.min(a.dt, 0.05), wild = a.p > 0 ? a.p : 0.3 + 0.5 * a.e, i, k, x, y, h;
      if (!tried) { tried = true; INK_AT.n = INK_AT.sum = INK_AT.bad = 0; gpu = inkGPU(); }
      if (gpu) inkPace(a.dt);
      var bar = Math.floor(a.beat / a.bar / 8);
      if (bar !== bars) { if (bars >= 0) way = -way; bars = bar; }     // the other way round every eight bars
      turn += dt * way * (0.35 + 1.1 * a.e * (0.4 + a.bass));
      function drop(x, y, r, vx, vy, push, h, v) { drops.push({ x: x, y: y, r: r, vx: vx, vy: vy, burst: push, h: h, v: v, ink: rgbOf(h).map(function (c) { return c * v; }) }); }
      var cx = 0.5 + 0.3 * (a.mx || 0), cy = 0.5 - 0.3 * (a.my || 0);
      // the finger drags the water, with ink of its own, while it is down
      if (a.mt > 0.05) drop(0.5 + 0.5 * a.mx, 0.5 - 0.5 * a.my, 0.09, clamp((a.mx - fx) * 0.5 * asp / Math.max(dt, 0.01), -3, 3) * a.mt, clamp((fy - a.my) * 0.5 / Math.max(dt, 0.01), -3, 3) * a.mt, 0, a.hue + a.t * 40, 12 * a.mt * dt);
      fx = a.mx || 0; fy = a.my || 0;
      // the pads: fingertips. Hit, a splash at once; held, ink wells up, more the harder; from one to the next, a stroke
      touches(brush, a).forEach(function (d) {
        if (drops.length >= INK_N - 4) return;
        var slid = d.vx || d.vy;
        drop(d.x, 1 - d.y, 0.05 + 0.05 * d.v, slid ? clamp(d.vx * asp, -3, 3) * 0.5 : 0, slid ? clamp(-d.vy, -3, 3) * 0.5 : 0,
             (slid ? 0 : d.hit * 22 * (0.3 + d.v) + 2 + 5 * d.v) * dt, a.hue + COL_HUES[d.col] + (d.hit ? 0 : 25 * Math.sin(a.t * 3 + d.col)), (d.hit ? 34 : 9) * (0.4 + 0.6 * d.v) * dt);
      });
      // a kick: a burst near the middle; a hit of the show's: one where it is, in its column's colour (each let go over a few frames)
      if (a.kickNew) { burst = 1; kicks++; }
      if (burst > 0.05) drop(cx + 0.16 / asp * Math.cos(kicks * 2.4), cy + 0.16 * Math.sin(kicks * 2.4), 0.08 + 0.05 * a.e, 0, 0, burst * (3 + 9 * a.e) * dt * (0.5 + wild), a.hue + a.t * 9 + 200 + kicks * 25, burst * 30 * a.e * dt);
      burst *= Math.exp(-dt / 0.08);
      hits(hs, a, 0.35, function (q, age) { if (drops.length < INK_N - 3) drop(q.x, 1 - q.y, 0.07 + 0.05 * q.v, 0, 0, (1 - age) * 16 * q.v * dt, a.hue + COL_HUES[q.col], (1 - age) * 30 * (0.4 + 0.6 * q.v) * dt); });
      // the jets, round the middle, each pouring along its way
      var band = [a.bass, a.mid, a.high];
      for (k = 0; k < 3; k++) {
        h = turn * (1 + 0.17 * k) + k * TAU / 3 + 0.6 * Math.sin(a.t * 0.23 + k * 2);
        i = 0.24 + 0.09 * Math.sin(a.t * 0.31 + k * 1.7);
        var push = way * (1 + 4 * band[k]) * (1 + 3.5 * wild) * dt;
        x = cx + i * 1.35 * Math.cos(h) / asp; y = cy + i * Math.sin(h);
        drop(x, y, 0.05 + 0.04 * band[k], -Math.sin(h) * push, Math.cos(h) * push, 0,
             a.hue + a.t * 9 + [0, 45, 190][k], (1 + 6 * band[k] * band[k]) * dt * 3.2);
      }
      if (gpu && gpu.frame(g, W, H, drops, { dt: dt, keep: Math.exp(-dt * (0.16 + 0.2 * a.e)), slow: Math.exp(-dt * (1.3 - wild)), swirl: 3 + 15 * wild, up: 1 + 0.2 * a.kick * a.e })) return;
      clouds(g, W, H, drops, a);
    } };
  } });

  // every scene's draw sets STEP first (fade, perFrame: the same picture at 30 or 60 fps)
  S.forEach(function (sc) {
    var make = sc.make;
    sc.make = function (W, H) {
      var o = make.apply(this, arguments), draw = o.draw;
      o.draw = function (g, W, H, a) { STEP = clamp((a.dt || 1 / 30) * 30, 0.25, 4); return draw.apply(o, arguments); };
      return o;
    };
  });

  S.tour = TOUR;                             // for the tests
  S.mandel = mandel;
  self.TVScenes = S;
})();

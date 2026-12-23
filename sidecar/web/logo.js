// Copyright (c) 2026 Mathew Taylor — Licensed under GPL-3.0-only
// The TinyVisuals logo, as on a rave flyer of the nineties: slanted chrome letters with a neon edge that slam in one by
// one, a neon ring with a comet round them, and an acid smiley that bounces on the beat. The TV page shows it for ten
// seconds in the bottom right corner when the module opens (viz.js), on a canvas of its own over the picture, so neither
// the trails nor the mirror catch it. The recorder draws it too (scripts/record). The letters are shapes, not a font: a
// Chromecast has few. Nothing in it flashes.
(function () {
  "use strict";
  // each letter in a box 100 high: its width and its corners. The first V and the last S (v, z) have a spike.
  var SHAPES = {
    T: [80, "M0 0H80V25H53V100H27V25H0Z"], I: [27, "M0 0H27V100H0Z"], N: [82, "M0 100V0H27L55 50V0H82V100H56L27 49V100Z"],
    Y: [86, "M0 0H29L43 35L57 0H86L56 62V100H30V62Z"], v: [90, "M-40 0H29L45 64L61 0H90L58 100H32L7 22Z"],
    S: [80, "M16 0H80V24H30L27 27V36L30 39H64L80 55V84L64 100H0V76H50L53 73V64L50 61H16L0 45V16Z"],
    z: [80, "M16 0H124L82 24H30L27 27V36L30 39H64L80 55V84L64 100H0V76H50L53 73V64L50 61H16L0 45V16Z"],
    U: [82, "M0 0H27V70L33 76H49L55 70V0H82V84L66 100H16L0 84Z"], A: [90, "M32 0H58L90 100H61L57 84H33L29 100H0ZM45 28L37 63H53Z"], L: [70, "M0 0H27V76H70V100H0Z"]
  };
  var W = 850, H = 370, LONG = 10, SLANT = 0.24, PAD = 70, DEEP = 9;   // LONG: seconds on the TV; DEEP: how far back the letters go
  var letters = [];                                                    // { c, x, y, s, w, acid, back, front }: x, y the top left
  function line(word, s, x, y, acid) {
    for (var i = 0; i < word.length; i++) {
      letters.push({ c: word[i], x: x, y: y, s: s, w: SHAPES[word[i]][0], acid: acid, back: null, front: null });
      x += (SHAPES[word[i]][0] + 7) * s;
    }
  }
  line("vISUALz", 1.22, 72, 176, false);
  line("TINY", 0.8, 118, 74, true);
  var paths = {};

  function sheet(old, w, h) {
    if (!old || old.width !== w || old.height !== h) { old = document.createElement("canvas"); old.width = w; old.height = h; }
    var g = old.getContext("2d");
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, w, h);
    return old;
  }
  function fade(g, stops) {
    var f = g.createLinearGradient(0, 0, 0, 100);
    stops.forEach(function (q) { f.addColorStop(q[0], q[1]); });
    return f;
  }
  // a letter's edge and depth (these change colour), and its face; k pixels to a unit
  function paint(l, i, t, k, face) {
    var s = l.s * k, w = Math.ceil((l.w + 2 * PAD) * s), h = Math.ceil((100 + 2 * PAD) * s), p = paths[l.c] || (paths[l.c] = new Path2D(SHAPES[l.c][1])), n;
    var hue = 252 + 66 * Math.sin(t * 0.9 - i * 0.55), g;              // between cyan, UV and hot pink
    function at(dx, dy) { g.setTransform(s, 0, -SLANT * s, s, (PAD + SLANT * 50 + dx) * s, (PAD + dy) * s); }
    l.back = sheet(l.back, w, h);
    g = l.back.getContext("2d");
    g.lineJoin = "miter"; g.miterLimit = 3;
    for (n = DEEP; n >= 0; n--) { at(n * 1.1, n * 1.3); g.lineWidth = 15; g.strokeStyle = "#07020f"; g.stroke(p); }
    for (n = DEEP; n > 0; n--) { at(n * 1.1, n * 1.3); g.lineWidth = 7; g.strokeStyle = g.fillStyle = l.acid ? "hsl(318,100%," + (26 + 3 * (DEEP - n)) + "%)" : "hsl(" + (hue + 24) + ",95%," + (20 + 3 * (DEEP - n)) + "%)"; g.stroke(p); g.fill(p); }
    at(0, 0);
    g.lineWidth = 9; g.strokeStyle = l.acid ? "#ff2bd0" : "hsl(" + hue + ",100%,62%)"; g.stroke(p);
    if (!face) return;
    l.front = sheet(l.front, w, h);
    g = l.front.getContext("2d");
    g.lineJoin = "miter"; g.miterLimit = 3;
    at(0, 0);
    g.lineWidth = 3; g.strokeStyle = "#0a0416"; g.stroke(p);
    g.fillStyle = l.acid ? fade(g, [[0, "#fbff3a"], [0.5, "#c6ff1a"], [1, "#35f01c"]])
      : fade(g, [[0, "#2f6bff"], [0.2, "#9fd4ff"], [0.42, "#ffffff"], [0.5, "#f4fbff"], [0.52, "#1a0b3d"], [0.62, "#6a1fb8"], [0.82, "#ff7ad9"], [1, "#fff2fb"]]);   // chrome: a sky, a horizon, the ground
    g.fill(p);
  }
  function slam(x) { return x <= 0 ? 0 : x >= 1 ? 1 : 1 - Math.pow(2, -9 * x) * Math.cos(x * 8); }     // in, past, and back
  function gone(t, end, after, len) { return end === undefined ? 1 : Math.max(0, Math.min(1, (end - t - after) / len)); }
  function ring(g, t, from, to, up) {        // the neon ring from angle to angle, brighter behind the comet
    var N = 40, head = t * 2.3;
    g.lineCap = "butt";
    for (var i = 0; i < N; i++) {
      var a = from + (to - from) * i / N, b = from + (to - from) * (i + 1 + (i < N - 1 ? 0.2 : 0)) / N, behind = ((head - a) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI), q = Math.max(0.28, 1 - behind / 3.4);
      var hue = 185 + 130 * (0.5 + 0.5 * Math.cos(a));
      g.beginPath(); g.ellipse(0, 0, 392, 86, 0, a, b);
      g.lineWidth = (12 * q + 1) * up; g.strokeStyle = "hsl(" + hue + ",100%," + (22 + 34 * q) + "%)"; g.stroke();
      if (q > 0.4) { g.lineWidth = 4.5 * (q - 0.3) * up; g.strokeStyle = "hsl(" + hue + ",100%," + (60 + 36 * q) + "%)"; g.stroke(); }
    }
    g.globalAlpha = up;
    var h = (head % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
    if (h >= from && h < to) { g.fillStyle = "#fff"; star(g, 392 * Math.cos(h), 86 * Math.sin(h), 24, 0.12); }
    g.globalAlpha = 1;
  }
  function star(g, x, y, r, thin) {
    g.beginPath();
    for (var i = 0; i < 8; i++) { var a = i * Math.PI / 4, q = i & 1 ? r * thin : r; g.lineTo(x + Math.cos(a) * q, y + Math.sin(a) * q); }
    g.closePath(); g.fill();
  }
  function smiley(g, x, y, r, tilt, squash) {
    g.save();
    g.translate(x, y + r); g.scale(1 + squash * 0.7, 1 - squash); g.translate(0, -r); g.rotate(tilt); g.scale(r / 50, r / 50);
    g.beginPath(); g.arc(4, 5, 53, 0, 7); g.fillStyle = "#07020f"; g.fill();
    g.beginPath(); g.arc(0, 0, 50, 0, 7); g.fillStyle = "#ffe800"; g.fill();
    g.lineWidth = 5; g.strokeStyle = "#07020f"; g.stroke();
    g.fillStyle = "#07020f";
    g.beginPath(); g.ellipse(-15, -15, 6, 13, 0, 0, 7); g.fill();
    g.beginPath(); g.ellipse(15, -15, 6, 13, 0, 0, 7); g.fill();
    g.lineCap = "round"; g.lineWidth = 6;
    g.beginPath(); g.arc(0, 0, 32, 0.12 * Math.PI, 0.88 * Math.PI); g.stroke();
    g.beginPath(); g.moveTo(-35, 8); g.lineTo(-25, 14); g.moveTo(35, 8); g.lineTo(25, 14); g.stroke();
    g.restore();
  }

  // The logo w pixels wide at (0, 0), t seconds after it came; it goes at `end` (none: it stays). beat: beats so far.
  var turn = 0, made = 0;
  function draw(g, w, t, beat, end) {
    var k = w / W, f = beat - Math.floor(beat), hit = Math.exp(-5 * f), i, up = Math.min(1, Math.max(0, (t - 0.7) / 0.5)) * gone(t, end, 0.35, 0.35);
    if (made !== k || !letters[0].front) { made = k; letters.forEach(function (l, i) { paint(l, i, t, k, true); }); }
    else { turn = (turn + 1) % 7; paint(letters[turn], turn, t, k, false); }                  // one a frame: the neon goes round
    g.save();
    g.scale(k, k);
    function round(from, to) { if (up > 0) { g.save(); g.translate(420, 252); g.rotate(-0.11); ring(g, t, from, to, up); g.restore(); } }
    round(Math.PI, 2 * Math.PI);                                                              // its far half
    ["back", "front"].forEach(function (side) {
      letters.forEach(function (l, i) {
        var order = l.acid ? i - 7 : i + 3, s = slam((t - 0.05 - order * 0.065) / 0.7), out = gone(t, end, order * 0.03, 0.25);
        if (s <= 0 || out <= 0) return;
        var pw = l.back.width / k, ph = l.back.height / k, far = (1 - s) * 420 - (1 - out) * 500, big = 1 + 0.045 * hit;
        g.save();
        g.globalAlpha = Math.min(1, out * 2);
        g.translate(l.x + l.w * l.s / 2 + far, l.y + 100 * l.s);
        g.transform(big, 0, far * -0.002, big, 0, 0);
        g.drawImage(l[side], -pw / 2, -ph + PAD * l.s, pw, ph);
        g.restore();
      });
    });
    round(0, Math.PI);                                                                        // and the near one
    i = slam((t - 0.75) / 0.8) * gone(t, end, 0.2, 0.25);
    if (i > 0) smiley(g, 548, 104 - 26 * Math.sin(Math.PI * Math.min(1, f * 1.15)), 58 * i, 0.22 * Math.sin(Math.PI * beat), 0.16 * hit);
    // a glint that goes along the chrome
    var q = (t * 0.45) % 1, r = Math.sin(Math.PI * q) * 30 * up;
    if (r > 1) { g.fillStyle = "#fff"; star(g, 90 + 640 * q, 182, r, 0.09); }
    g.restore();
  }

  var on = null;
  function show(beats) {                     // on the TV; beats(): the beat now, or null
    if (on) return;
    var c = on = document.createElement("canvas"), g = c.getContext("2d"), from = performance.now(), last = -1e9;
    c.id = "logo";
    c.setAttribute("style", "position:fixed;right:1.5vw;bottom:2vh;width:32vw;height:" + (32 * H / W).toFixed(2) + "vw;pointer-events:none");
    c.width = Math.round(Math.max(200, Math.min(1100, innerWidth * 0.32 * (self.devicePixelRatio || 1))));
    c.height = Math.round(c.width * H / W);
    document.body.appendChild(c);
    (function frame() {
      var n = performance.now(), t = (n - from) / 1000;
      if (t >= LONG) { c.remove(); letters.forEach(function (l) { l.back = l.front = null; }); on = null; return; }
      requestAnimationFrame(frame);
      if (n - last < 28) return;             // 30 a second is enough, and leaves the picture its time
      last = n;
      var b = beats && beats();
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.clearRect(0, 0, c.width, c.height);
      draw(g, c.width, t, typeof b === "number" && isFinite(b) ? b : t * 2, LONG);
    })();
  }
  self.TVLOGO = { draw: draw, show: show, shape: H / W, seconds: LONG };
})();

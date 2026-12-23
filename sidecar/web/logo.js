// Copyright (c) 2026 Mathew Taylor — Licensed under GPL-3.0-only
// The TinyVisuals logo: fat striped letters that pop in, sway, and bob to the beat. The TV page shows it for ten seconds
// in the bottom right corner when the module opens (viz.js), on a canvas of its own over the picture, so neither the
// trails nor the mirror catch it. The recorder draws it too (scripts/record). The letters are lines, not a font: a
// Chromecast has few. Nothing in it flashes.
(function () {
  "use strict";
  // each letter's middle line in a box 100 high, and its width
  var LINES = {
    T: [70, "M0 0H70M35 0V100"], I: [0, "M0 0V100"], N: [62, "M0 100V0L62 100V0"], Y: [68, "M0 0L34 50L68 0M34 50V100"],
    V: [72, "M0 0L36 100L72 0"], S: [62, "M60 14C50 -7 2 -5 3 25C4 54 60 45 60 75C60 106 8 106 0 84"],
    U: [62, "M0 0V66C0 111 62 111 62 66V0"], A: [72, "M0 100L36 0L72 100M16 68H56"], L: [50, "M0 0V100H50"]
  };
  var FAT = 46, SMALL = 0.64, W = 790, H = 330, LONG = 10;      // LONG: seconds on the TV
  var letters = [];                                             // { c, x, y, s, w }: where each one's middle is
  function line(word, s, x, y) {
    for (var i = 0; i < word.length; i++) {
      var w = LINES[word[i]][0];
      letters.push({ c: word[i], x: x + (w + FAT) / 2 * s, y: y, s: s, w: w, pic: null });
      x += (w + FAT - 1) * s;
    }
  }
  line("TINY", SMALL, 52, 78);
  line("VISUALS", 1, 32, 214);
  var paths = {};

  // a letter as a picture: stripes from the outside in, k pixels to a unit
  function paint(l, hue, k) {
    var s = l.s * k, w = Math.ceil((l.w + FAT + 8) * s), h = Math.ceil((100 + FAT + 8) * s);
    if (!l.pic || l.pic.width !== w || l.pic.height !== h) { l.pic = document.createElement("canvas"); l.pic.width = w; l.pic.height = h; }
    var g = l.pic.getContext("2d"), p = paths[l.c] || (paths[l.c] = new Path2D(LINES[l.c][1]));
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, w, h);
    g.setTransform(s, 0, 0, s, (FAT / 2 + 4) * s, (FAT / 2 + 4) * s);
    g.lineCap = g.lineJoin = "round";
    [[FAT + 4, "#14081f"], [FAT - 5, "hsl(" + hue + ",92%,55%)"], [FAT - 17, "hsl(" + (hue + 42) + ",96%,60%)"], [FAT - 28, "hsl(" + (hue + 84) + ",96%,64%)"], [8, "#fff4d6"]].forEach(function (b) {
      g.lineWidth = b[0]; g.strokeStyle = b[1]; g.stroke(p);
    });
  }
  function pop(x) { return x <= 0 ? 0 : x >= 1 ? 1 : 1 - Math.pow(2, -9 * x) * Math.cos(x * 9); }     // in, past, and back
  function star(g, x, y, r) {
    g.beginPath();
    for (var i = 0; i < 8; i++) { var a = i * Math.PI / 4, q = i & 1 ? r * 0.3 : r; g.lineTo(x + Math.cos(a) * q, y + Math.sin(a) * q); }
    g.closePath(); g.fill();
  }

  // The logo w pixels wide at (0, 0), t seconds after it came; it goes at `end` (none: it stays). beat: beats so far.
  var turn = 0;
  function draw(g, w, t, beat, end) {
    var k = w / W, f = beat - Math.floor(beat), hit = Math.exp(-4.5 * f), all = !letters[0].pic || letters[0].k !== k;
    if (all) letters.forEach(function (l, i) { l.k = k; paint(l, 285 + i * 24 + t * 30, k); });
    else { turn = (turn + 1) % letters.length; paint(letters[turn], 285 + turn * 24 + t * 30, k); }      // one a frame: the colours go round
    g.save();
    g.scale(k, k);
    letters.forEach(function (l, i) {
      var s = pop((t - 0.1 - i * 0.07) / 0.9) * (end === undefined ? 1 : Math.max(0, Math.min(1, (end - t - (letters.length - i) * 0.04) / 0.3)));
      if (s <= 0) return;
      var pw = l.pic.width / k, ph = l.pic.height / k;
      g.save();
      g.translate(l.x, l.y + Math.sin(t * 2.1 + i * 0.7) * 7 + ph / 2);                       // (it stands on its foot)
      g.rotate(Math.sin(t * 1.6 + i * 1.9) * 0.05 + (i & 1 ? 0.045 : -0.045) * Math.cos(Math.PI * beat));
      g.scale(s * (1 + 0.05 * hit), s * (1 - 0.09 * hit));
      g.drawImage(l.pic, -pw / 2, -ph, pw, ph);
      g.restore();
    });
    g.fillStyle = "#fff4d6";
    [[372, 52, 20], [424, 92, 12], [470, 40, 9]].forEach(function (q, i) {
      var s = pop((t - 0.9 - i * 0.12) / 0.7) * (end === undefined ? 1 : Math.max(0, Math.min(1, (end - t - 0.4) / 0.3)));
      if (s > 0) star(g, q[0], q[1], q[2] * s * (1 + 0.18 * Math.sin(t * 2.4 + i * 2)));
    });
    g.restore();
  }

  var on = null;
  function show(beats) {                     // on the TV; beats(): the beat now, or null
    if (on) return;
    var c = on = document.createElement("canvas"), g = c.getContext("2d"), from = performance.now(), last = -1e9;
    c.id = "logo";
    c.setAttribute("style", "position:fixed;right:2vw;bottom:2.5vh;width:29vw;height:" + (29 * H / W).toFixed(2) + "vw;pointer-events:none");
    c.width = Math.round(Math.max(200, Math.min(1100, innerWidth * 0.29 * (self.devicePixelRatio || 1))));
    c.height = Math.round(c.width * H / W);
    document.body.appendChild(c);
    (function frame() {
      var n = performance.now(), t = (n - from) / 1000;
      if (t >= LONG) { c.remove(); letters.forEach(function (l) { l.pic = null; }); on = null; return; }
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

// Copyright (c) 2026 Mathew Taylor — Licensed under GPL-3.0-only
// What viz.js draws besides the scenes: the ways one gives way to the next, and the effects held on the pads.
(function () {
  "use strict";

  // a number 0..1 that n and the seed settle: the same for every frame of a change
  function rnd(n, seed) { var x = Math.sin(n * 127.1 + (seed % 10007) * 0.317) * 43758.5453; return x - Math.floor(x); }
  function clamp(x, lo, hi) { return x < lo ? lo : x > hi ? hi : x; }
  function smooth(x) { x = clamp(x, 0, 1); return x * x * (3 - 2 * x); }

  // canvases kept from frame to frame, made when first wanted, again when the picture's size changes
  var kept = {};
  function layer(name, w, h) {
    var l = kept[name];
    if (l && l.c.width === w && l.c.height === h) { l.fresh = false; return l; }
    l = kept[name] = { c: document.createElement("canvas"), fresh: true };
    l.c.width = w;
    l.c.height = h;
    l.g = l.c.getContext("2d");
    return l;
  }
  function copy(name, src, W, H) { var l = layer(name, W, H); l.g.globalAlpha = 1; l.g.globalCompositeOperation = "source-over"; l.g.drawImage(src, 0, 0); return l.c; }
  // img about the middle, z times as big, turned by r
  function about(g, img, W, H, z, r) {
    g.save();
    g.translate(W / 2, H / 2);
    if (r) g.rotate(r);
    g.scale(z, z);
    g.drawImage(img, -W / 2, -H / 2);
    g.restore();
  }
  // what is in g, in blocks of `px`
  function blocks(g, src, W, H, px) {
    var w = Math.max(2, Math.round(W / px)), h = Math.max(2, Math.round(H / px)), s = layer("small", Math.ceil(W / 2), Math.ceil(H / 2));
    w = Math.min(w, s.c.width);
    h = Math.min(h, s.c.height);
    s.g.drawImage(src, 0, 0, W, H, 0, 0, w, h);
    g.imageSmoothingEnabled = false;
    g.drawImage(s.c, 0, 0, w, h, 0, 0, W, H);
    g.imageSmoothingEnabled = true;
  }

  // ---------------------------------------------------------------- changes
  // From the scene going out (O) to the one coming in (I), p of the way (0..1), into g. The seed is the change's own.
  // The order is sidecar/trans.go's; 0 is the merge knob's own way (viz.js mix()).
  var CLOUD_W = 96, CLOUD_H = 54, cloud = null;
  function clouds(seed) {                     // smooth noise, spread evenly over 0..1
    var a = [], oct, i, x, y;
    for (i = 0; i < CLOUD_W * CLOUD_H; i++) a.push(0);
    for (oct = 0; oct < 3; oct++) {
      var c = [24, 12, 6][oct], amp = [1, 0.45, 0.2][oct];
      for (y = 0; y < CLOUD_H; y++) for (x = 0; x < CLOUD_W; x++) {
        var fx = x / c, fy = y / c, ix = Math.floor(fx), iy = Math.floor(fy), u = smooth(fx - ix), v = smooth(fy - iy), k = ix + iy * 57 + oct * 991;
        a[y * CLOUD_W + x] += amp * ((rnd(k, seed) * (1 - u) + rnd(k + 1, seed) * u) * (1 - v) + (rnd(k + 57, seed) * (1 - u) + rnd(k + 58, seed) * u) * v);
      }
    }
    var lo = Math.min.apply(null, a), hi = Math.max.apply(null, a);
    return { seed: seed, a: a.map(function (n) { return (n - lo) / (hi - lo); }) };
  }
  var CHANGES = [
    null,
    { name: "Zoom", draw: function (g, O, I, p, W, H) {          // through the old one into the new
      about(g, I, W, H, 1.35 - 0.35 * p, 0);
      g.globalAlpha = 1 - smooth(p * 1.15);
      about(g, O, W, H, 1 + 2.2 * p * p, 0);
    } },
    { name: "Melt", draw: function (g, O, I, p, W, H, seed) {    // strips of the old one run down the screen
      var n = 48, d = rnd(0, seed), i, x0, x1, q;
      g.drawImage(I, 0, 0);
      for (i = 0; i < n; i++) {
        d = clamp(d + (rnd(i + 1, seed) - 0.5) * 0.5, 0, 1);
        q = clamp((p - 0.4 * d) / 0.6, 0, 1);
        if (q >= 1) continue;
        x0 = Math.floor(i * W / n);
        x1 = Math.floor((i + 1) * W / n);
        g.drawImage(O, x0, 0, x1 - x0, H, x0, H * q * q, x1 - x0, H);
      }
    } },
    { name: "Blinds", draw: function (g, O, I, p, W, H, seed) {
      var n = 12, flip = rnd(1, seed) < 0.5, i, q, x0, w;
      g.drawImage(O, 0, 0);
      for (i = 0; i < n; i++) {
        q = smooth(p * 1.6 - 0.6 * (flip ? n - 1 - i : i) / (n - 1));
        x0 = Math.floor(i * W / n);
        w = Math.round(q * (Math.floor((i + 1) * W / n) - x0));
        if (w > 0) g.drawImage(I, x0, 0, w, H, x0, 0, w, H);
      }
    } },
    { name: "Circle", draw: function (g, O, I, p, W, H) {
      g.drawImage(O, 0, 0);
      g.save();
      g.beginPath();
      g.arc(W / 2, H / 2, p * Math.hypot(W, H) / 2, 0, 2 * Math.PI);
      g.closePath();
      g.clip();
      about(g, I, W, H, 1.2 - 0.2 * p, 0);
      g.restore();
    } },
    { name: "Push", draw: function (g, O, I, p, W, H, seed) {    // the new one shoves the old one off, from any side
      var s = Math.floor(rnd(2, seed) * 4), dx = [1, -1, 0, 0][s] * W, dy = [0, 0, 1, -1][s] * H;
      g.drawImage(O, -dx * p, -dy * p);
      g.drawImage(I, dx * (1 - p), dy * (1 - p));
    } },
    { name: "Glitch", draw: function (g, O, I, p, W, H, seed) {  // bands jump sideways, and one by one they are the new one
      var n = 18, st = Math.floor(p * 9), i, y0, y1, off, img;
      for (i = 0; i < n; i++) {
        y0 = Math.floor(i * H / n);
        y1 = Math.floor((i + 1) * H / n);
        img = p > 0.1 + 0.8 * rnd(i, seed) ? I : O;
        off = Math.round((rnd(i + 31 * st, seed + 7) - 0.5) * 0.5 * W * Math.sin(Math.PI * p));
        g.drawImage(img, 0, y0, W, y1 - y0, off, y0, W, y1 - y0);
        if (off) g.drawImage(img, 0, y0, W, y1 - y0, off - (off > 0 ? W : -W), y0, W, y1 - y0);
      }
    } },
    { name: "Pixels", draw: function (g, O, I, p, W, H) {        // into big blocks, and out of them as the new one
      var m = layer("mix", W, H), k = smooth((p - 0.3) / 0.4);
      m.g.globalAlpha = 1;
      m.g.drawImage(k < 1 ? O : I, 0, 0);
      if (k > 0 && k < 1) { m.g.globalAlpha = k; m.g.drawImage(I, 0, 0); }
      blocks(g, m.c, W, H, 1 + Math.pow(Math.sin(Math.PI * p), 1.5) * W / 26);
    } },
    { name: "Ink", draw: function (g, O, I, p, W, H, seed) {     // the new one soaks through in soft clouds
      if (!cloud || cloud.seed !== seed) cloud = clouds(seed);
      var s = layer("cloud", CLOUD_W, CLOUD_H), m = layer("soak", W, H), i, at = p * 1.3;
      if (!s.img) s.img = s.g.createImageData(CLOUD_W, CLOUD_H);
      for (i = 0; i < cloud.a.length; i++) s.img.data[i * 4 + 3] = 255 * smooth((at - cloud.a[i]) / 0.3);
      s.g.putImageData(s.img, 0, 0);
      m.g.globalCompositeOperation = "source-over";
      m.g.clearRect(0, 0, W, H);
      m.g.drawImage(s.c, 0, 0, CLOUD_W, CLOUD_H, 0, 0, W, H);
      m.g.globalCompositeOperation = "source-in";
      m.g.drawImage(I, 0, 0);
      g.drawImage(O, 0, 0);
      g.drawImage(m.c, 0, 0);
    } },
    { name: "Tiles", draw: function (g, O, I, p, W, H) {         // tiles turn over, corner to corner
      var nx = 8, ny = 5, x, y, q, z, x0, x1, y0, y1;
      g.fillStyle = "#000";
      g.fillRect(0, 0, W, H);
      for (y = 0; y < ny; y++) for (x = 0; x < nx; x++) {
        q = clamp(p * 1.8 - 0.8 * (x + y) / (nx + ny - 2), 0, 1);
        z = Math.abs(Math.cos(Math.PI * q));
        x0 = Math.floor(x * W / nx); x1 = Math.floor((x + 1) * W / nx);
        y0 = Math.floor(y * H / ny); y1 = Math.floor((y + 1) * H / ny);
        if (z > 0.01) g.drawImage(q < 0.5 ? O : I, x0, y0, x1 - x0, y1 - y0, (x0 + x1 - (x1 - x0) * z) / 2, y0, (x1 - x0) * z, y1 - y0);
      }
    } }
  ];
  // The rest are drawn on the GPU (glt.js: GL Transitions), in one WebGL canvas made when the first is wanted. Each
  // takes the two pictures as textures. Where that can't be, or is too slow, one of the above stands in (`as`).
  var GLT = self.TVGLT || [], GPU = null, WAITS = 60;   // WAITS: ms a frame, on average over a change, that is too slow
  function gpu() {
    var c = document.createElement("canvas"), gl, T;
    GPU = T = { c: c, gl: null, p: [], bad: "", n: -1, seed: -1, at: 0, sum: 0, count: 0, slow: 0 };
    try { gl = c.getContext && c.getContext("webgl", { alpha: false, antialias: false, depth: false, stencil: false, powerPreference: "high-performance" }); } catch (e) {}
    if (!gl || !gl.createProgram) { T.bad = "no WebGL"; return T; }
    c.addEventListener("webglcontextlost", function (e) { e.preventDefault(); if (GPU === T) GPU = null; });   // (the next change makes another)
    T.gl = gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    [0, 1].forEach(function (i) {
      gl.activeTexture(gl.TEXTURE0 + i);
      gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    });
    return T;
  }
  function program(T, n) {                    // built when it is first wanted, or ahead (TVChangeAhead); null: it can't be
    if (T.p[n] !== undefined) return T.p[n];
    var gl = T.gl, p = gl.createProgram();
    [[gl.VERTEX_SHADER, "attribute vec2 q;varying vec2 u_;void main(){u_=q*.5+.5;gl_Position=vec4(q,0.,1.);}"],
     [gl.FRAGMENT_SHADER, "#ifdef GL_FRAGMENT_PRECISION_HIGH\nprecision highp float;\n#else\nprecision mediump float;\n#endif\nvarying vec2 u_;uniform sampler2D from,to;uniform float progress,ratio;" +
      "vec4 getFromColor(vec2 u){return texture2D(from,u);}vec4 getToColor(vec2 u){return texture2D(to,u);}\n" + GLT[n].glsl + "\nvoid main(){gl_FragColor=vec4(transition(u_).rgb,1.);}"]].forEach(function (x) {
      var s = gl.createShader(x[0]);
      gl.shaderSource(s, x[1]);
      gl.compileShader(s);
      gl.attachShader(p, s);
      gl.deleteShader(s);                     // (it goes with the program)
    });
    gl.bindAttribLocation(p, 0, "q");
    gl.linkProgram(p);
    return (T.p[n] = { p: p, ok: undefined });
  }
  function glChange(n, g, O, I, p, W, H, seed) {
    var T = GPU || gpu(), gl = T.gl, P, now = performance.now(), gap;
    if (T.bad) return false;
    P = program(T, n);
    if (P.ok === undefined) {
      P.ok = !!gl.getProgramParameter(P.p, gl.LINK_STATUS);
      if (!P.ok && self.console) console.warn("change " + GLT[n].name + ": " + (gl.getAttachedShaders(P.p) || []).map(function (s) { return gl.getShaderInfoLog(s) || ""; }).join(""));
      ["progress", "ratio", "from", "to"].forEach(function (u) { P[u] = gl.getUniformLocation(P.p, u); });
    }
    if (!P.ok) return false;
    // how it goes: a change whose frames come too slowly counts against it, and two running are enough
    if (T.n !== n || T.seed !== seed) {
      if (T.count >= 8) T.slow = T.sum / T.count > WAITS ? T.slow + 1 : 0;
      if (T.slow >= 2) { T.bad = "slow"; return false; }
      T.n = n; T.seed = seed; T.sum = T.count = 0;
    } else { gap = now - T.at; if (gap < 1000) { T.sum += gap; T.count++; } }
    T.at = now;
    if (T.c.width !== W || T.c.height !== H) { T.c.width = W; T.c.height = H; }
    gl.viewport(0, 0, W, H);
    gl.useProgram(P.p);
    [O, I].forEach(function (img, i) {
      gl.activeTexture(gl.TEXTURE0 + i);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
    });
    gl.uniform1i(P.from, 0);
    gl.uniform1i(P.to, 1);
    gl.uniform1f(P.ratio, W / H);
    gl.uniform1f(P.progress, p);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    g.drawImage(T.c, 0, 0);
    return true;
  }
  var OWN = CHANGES.length;
  function indexOf(name) { for (var i = 1; i < OWN; i++) if (CHANGES[i].name === name) return i; return 1; }
  self.TVChanges = CHANGES.map(function (c) { return c ? c.name : "Merge"; }).concat(GLT.map(function (c) { return c.name; }));
  // with no flashing: that change, or one that doesn't flash
  self.TVChangeCalm = function (how) { return self.TVChanges[how] === "Glitch" || (GLT[how - OWN] && GLT[how - OWN].flash) ? indexOf("Ink") : how; };
  self.TVChangeNote = function () { return GPU ? GPU.bad : ""; };
  self.TVChangeAhead = function (how) {       // one that is coming: its shader now, so its first frame isn't late
    if (!GLT[how - OWN]) return;
    var T = GPU || gpu();
    if (!T.bad) program(T, how - OWN);
  };
  self.TVChange = function (how, g, O, I, p, W, H, seed) {
    var c = CHANGES[how], x = GLT[how - OWN];
    if (!c && !x) return false;
    p = clamp(p, 0, 1);
    g.globalCompositeOperation = "source-over";
    g.globalAlpha = 1;
    if (x) {
      if (p <= 0 || p >= 1) { g.drawImage(p <= 0 ? O : I, 0, 0); return true; }
      if (glChange(how - OWN, g, O, I, p, W, H, seed || 0)) return true;
      c = CHANGES[indexOf(x.as)];
    }
    c.draw(g, O, I, p, W, H, seed || 0);
    g.globalAlpha = 1;
    return true;
  };

  // ---------------------------------------------------------------- effects held on the pads
  // On the finished picture, cv, whose context is g; in this order, the held ones together. k is how strong (0..1,
  // eased on and off); v the pad's row (1 light .. 3 full), or the last one's as it lets go. None makes it brighter or
  // flash; stutter and slices move on the beat's 16ths at the quickest. The order is ui.js's (EFFECTS).
  var EFFECTS = [
    { name: "Echo", draw: function (g, cv, k, v, W, H, a) {      // the last frames stay, growing
      var l = layer("echo", W, H), st = clamp(a.dt * 30, 0.25, 4);
      if (this.on) {
        g.globalCompositeOperation = "lighten";
        g.globalAlpha = k * Math.pow(0.8 + 0.05 * v, st);
        about(g, l.c, W, H, Math.pow(1 + 0.012 * v, st), 0);
        g.globalAlpha = 1;
        g.globalCompositeOperation = "source-over";
      }
      l.g.drawImage(cv, 0, 0);
      this.on = true;
    } },
    { name: "Zoom", draw: function (g, cv, k, v, W, H, a) {      // streaks out from the middle, more on the kick
      var c = copy("copy", cv, W, H), d = k * (0.03 + 0.03 * v) * (1 + a.kick), i;
      for (i = 1; i <= 4; i++) { g.globalAlpha = 0.6 / (1 + i * 0.6) * k; about(g, c, W, H, 1 + d * i, 0); }
      g.globalAlpha = 1;
    } },
    { name: "Pixels", draw: function (g, cv, k, v, W, H) {
      blocks(g, cv, W, H, 1 + k * W / [0, 96, 48, 24][v]);
    } },
    { name: "Split", draw: function (g, cv, k, v, W, H, a) {     // red one way, green and blue the other
      var c = copy("copy", cv, W, H), l = layer("tint", W, H), d = W * k * 0.007 * v * (1 + a.kick), i;
      g.fillStyle = "#000";
      g.fillRect(0, 0, W, H);
      for (i = 0; i < 2; i++) {
        l.g.globalCompositeOperation = "source-over";
        l.g.drawImage(c, 0, 0);
        l.g.globalCompositeOperation = "multiply";
        l.g.fillStyle = i ? "#0ff" : "#f00";
        l.g.fillRect(0, 0, W, H);
        g.globalCompositeOperation = "lighter";
        g.drawImage(l.c, i ? 0 : -2 * d, 0, W + 2 * d, H);
      }
      g.globalCompositeOperation = "source-over";
    } },
    { name: "Slices", draw: function (g, cv, k, v, W, H, a) {    // bands slide sideways, a new way each 8th
      var c = copy("copy", cv, W, H), n = 14, st = Math.floor(a.beat * 2), i, y0, y1, off;
      for (i = 0; i < n; i++) {
        off = rnd(i, st) < 0.35 ? 0 : Math.round((rnd(i + 50, st) - 0.5) * 0.22 * v * W * k);
        if (!off) continue;
        y0 = Math.floor(i * H / n);
        y1 = Math.floor((i + 1) * H / n);
        g.drawImage(c, 0, y0, W, y1 - y0, off, y0, W, y1 - y0);
        g.drawImage(c, 0, y0, W, y1 - y0, off - (off > 0 ? W : -W), y0, W, y1 - y0);
      }
    } },
    { name: "Tunnel", draw: function (g, cv, k, v, W, H, a) {    // the picture in the picture in the picture
      var c = copy("copy", cv, W, H), n = [0, 2, 3, 5][v], z = [0, 0.7, 0.72, 0.76][v], r = 0.05 * v * Math.sin(a.beat * Math.PI / 8), i;
      g.globalAlpha = k;
      for (i = 1; i <= n; i++) about(g, c, W, H, Math.pow(z, i), r * i);
      g.globalAlpha = 1;
    } },
    { name: "Stutter", draw: function (g, cv, k, v, W, H, a) {   // one frame held, a new one each 16th, 8th or beat
      var l = layer("held", W, H), slot = v + ":" + Math.floor(a.beat * [0, 4, 2, 1][v]);
      if (l.fresh || !this.on || slot !== this.slot) { l.g.drawImage(cv, 0, 0); this.slot = slot; }
      else if (k > 0.5) g.drawImage(l.c, 0, 0);
      this.on = true;
    } },
    { name: "Colours", draw: function (g, cv, k, v, W, H, a) {   // every colour turned to one that goes round: 8, 4 or 2 bars
      g.globalCompositeOperation = "hue";
      g.globalAlpha = k;
      g.fillStyle = "hsl(" + Math.round((((a.beat * [0, 11.25, 22.5, 45][v]) % 360) + 360) % 360) + ",100%,50%)";
      g.fillRect(0, 0, W, H);
      g.globalAlpha = 1;
      g.globalCompositeOperation = "source-over";
    } }
  ];
  var FIRST = [6, 2, 4, 3, 1, 5, 7, 0];       // the order they are drawn in: what stops the picture first, the echo last
  var power = EFFECTS.map(function () { return { k: 0, v: 1 }; });
  self.TVEffects = EFFECTS.map(function (e) { return e.name; });
  // held: a row (1-3) or 0 for each. It says whether anything was drawn.
  self.TVEffect = function (held, g, cv, W, H, a) {
    var any = false;
    FIRST.forEach(function (i) {
      var e = EFFECTS[i], s = power[i], want = held && held[i] ? 1 : 0;
      if (want) s.v = clamp(held[i] | 0, 1, 3);
      s.k += (want - s.k) * (1 - Math.exp(-a.dt / (want ? 0.03 : 0.08)));
      if (s.k < 0.02) { s.k = 0; e.on = false; return; }
      any = true;
      g.globalAlpha = 1;
      g.globalCompositeOperation = "source-over";
      e.draw(g, cv, s.k, s.v, W, H, a);
    });
    return any;
  };
})();

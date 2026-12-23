// Butterchurn, quicker: the same sums as butterchurn.min.js (which stays as its author published it), done with less
// work, for a Chromecast's slow processor. scenes.js calls TVMilkFast(visualizer) once, on a new engine; it puts these in
// place of the engine's own methods. Parts are Butterchurn's own code rearranged (MIT, Copyright (c) 2013-2018 Jordan
// Berg: LICENSE-BUTTERCHURN.txt). tests/milkfast_test.mjs runs every preset through both and compares what reaches the GPU.
//
//  - A preset's sums work on one object with a few hundred named values, looked up by name each time. Those that run for
//    each point of the grid, each sample of a wave and each copy of a shape are compiled again here, with plain
//    variables, as one loop.
//  - Every preset, and each wave and shape of it, got its own memory of a million numbers; almost none use it.
//  - The names it carries from frame to frame (q1-q32, t1-t8, reg00-reg99) are only those the preset uses.
//  - The sound is one channel here: one spectrum a frame, not three.
//  - The warp's four waves over the grid are products of a row's and a column's sines, not four sines a point.
//  - Copies of a shape are drawn together, and those that can't be seen aren't.
//  - The GPU isn't told what it already knows (lean()): the engine sets everything again for each thing it draws.
//  - The next preset's shaders can be built while this one plays (ahead()), so the change doesn't stop the picture.
(function () {
  "use strict";
  var NONE = [];
  function buffer(used) { return used ? new Float64Array(1048576) : NONE; }
  function pick(o, keys) { var r = {}; for (var i = 0; i < keys.length; i++) r[keys[i]] = o[keys[i]]; return r; }
  function others(o, not) { var s = new Set(not); return Object.keys(o).filter(function (k) { return !s.has(k); }); }

  // ---------------------------------------------------------------- a preset's sums, as loops with plain variables
  var NAME = /(?<![\w$.])a(?:\.([A-Za-z_$][\w$]*)|\["([^"]+)"\])/g;
  var SET = /(?<![\w$.])a(?:\.([A-Za-z_$][\w$]*)|\["([^"]+)"\])\s*(?:=(?!=)|[-+*\/%&|^]=|\+\+|--)/g;
  function names(re, text) { var m, s = new Set(); re.lastIndex = 0; while ((m = re.exec(text))) s.add(m[1] || m[2]); return s; }
  // text run n times: before each, `from` (numbers in I, a stride apart; the loop's number is `loop`) and `again` (what
  // they were at the start) are set; after each, `to` go to O. `keep`: which end up in the object again.
  function compile(text, from, again, to, keep, loop) {
    var all = names(NAME, text), set = names(SET, text), src = "", i = 0;
    from.concat(again, loop ? [loop] : []).forEach(function (k) { set.add(k); });
    set.forEach(function (k) { all.add(k); });
    to.forEach(function (k) { all.add(k); });
    all.forEach(function (k) { src += "var $" + k + "=a[" + JSON.stringify(k) + "];"; });
    again.forEach(function (k) { src += "var $$" + k + "=$" + k + ";"; });
    src += "for(var _i=0,_p=0,_o=0;_i<n;_i++){";
    from.forEach(function (k) { src += "$" + k + "=I[_p+" + i++ + "];"; });
    if (i) src += "_p+=" + i + ";";
    if (loop) src += "$" + loop + "=_i;";
    again.forEach(function (k) { src += "$" + k + "=$$" + k + ";"; });
    src += text.replace(NAME, function (m, x, y) { return "$" + (x || y); }) + "\n;";
    i = 0;
    to.forEach(function (k) { src += "O[_o+" + i++ + "]=$" + k + ";"; });
    src += "_o+=" + i + ";}";
    set.forEach(function (k) { if (keep(k)) src += "a[" + JSON.stringify(k) + "]=$" + k + ";"; });
    return new Function("a", "n", "I", "O", src);
  }
  var MOVES = ["zoom", "zoomexp", "rot", "warp", "cx", "cy", "dx", "dy", "sx", "sy"], POINT = ["x", "y", "r", "g", "b", "a"];
  var SHAPE = ["x", "y", "rad", "ang", "r", "g", "b", "a", "r2", "g2", "b2", "a2", "border_r", "border_g", "border_b", "border_a", "thickoutline", "textured", "tex_zoom", "tex_ang", "additive"];
  function yes() { return true; }
  function isReg(k) { return /^reg\d\d$/.test(k); }
  function prepare(p) {                       // a preset just given to the renderer
    if (p.fast) return p.fast;
    var parts = [p.init_eqs_str, p.frame_eqs_str, p.pixel_eqs_str];
    p.waves.concat(p.shapes).forEach(function (w) { parts.push(w.init_eqs_str, w.frame_eqs_str, w.point_eqs_str); });
    var text = parts.join("\n"), used = Array.from(names(NAME, text)).sort();
    var f = p.fast = { qs: used.filter(function (k) { return /^q([1-9]|[12]\d|3[0-2])$/.test(k); }), ts: used.filter(function (k) { return /^t[1-8]$/.test(k); }), regs: used.filter(isReg),
                       g: /\bgmegabuf\b/.test(text), own: /\bmegabuf\b/.test(parts.slice(0, 3).join("\n")), pixel: null };
    if (p.pixel_eqs !== "" && p.pixel_eqs_str) f.pixel = compile(p.pixel_eqs_str, ["x", "y", "rad", "ang"], MOVES, MOVES, isReg);
    p.waves.forEach(function (w) {
      w.own = /\bmegabuf\b/.test([w.init_eqs_str, w.frame_eqs_str, w.point_eqs_str].join("\n"));
      if (w.baseVals.enabled !== 0 && w.point_eqs) w.run = compile(w.point_eqs_str, ["sample", "value1", "value2", "x", "y"], ["r", "g", "b", "a"], POINT, yes);
    });
    p.shapes.forEach(function (s) {
      s.own = /\bmegabuf\b/.test([s.init_eqs_str, s.frame_eqs_str].join("\n"));
      if (s.baseVals.enabled !== 0) s.run = compile(s.frame_eqs_str || "", [], SHAPE, ["sides"].concat(SHAPE), yes, "instance");
    });
    return f;
  }

  // ---------------------------------------------------------------- the preset's state (PresetEquationRunner)
  function initializeEquations(gv) {
    var p = this.preset, f = prepare(p), i, self = this;
    this.qs = f.qs; this.ts = f.ts; this.regs = f.regs;
    this.runVertEQs = p.pixel_eqs !== "";
    this.gmegabuf = buffer(f.g);
    var base = { frame: gv.frame, time: gv.time, fps: gv.fps, bass: gv.bass, bass_att: gv.bass_att, mid: gv.mid, mid_att: gv.mid_att, treb: gv.treb, treb_att: gv.treb_att,
                 meshx: this.mesh_width, meshy: this.mesh_height, aspectx: this.invAspectx, aspecty: this.invAspecty, pixelsx: this.texsizeX, pixelsy: this.texsizeY, gmegabuf: this.gmegabuf };
    function four() { return new Float32Array([Math.random(), Math.random(), Math.random(), Math.random()]); }
    this.mdVS = Object.assign({}, p.baseVals, base);
    this.mdVS.megabuf = buffer(f.own);
    this.mdVS.rand_start = four();
    this.mdVS.rand_preset = four();
    var not = this.qs.concat(this.regs, Object.keys(this.mdVS)), o = p.init_eqs(Object.assign({}, this.mdVS));
    this.mdVSQInit = pick(o, this.qs);
    this.mdVSRegs = pick(o, this.regs);
    var user = pick(o, others(o, not));
    user.megabuf = o.megabuf;
    user.gmegabuf = o.gmegabuf;
    this.mdVSFrame = p.frame_eqs(Object.assign({}, this.mdVS, this.mdVSQInit, this.mdVSRegs, user));
    this.mdVSUserKeys = others(this.mdVSFrame, not);
    this.mdVSFrameMap = pick(this.mdVSFrame, this.mdVSUserKeys);
    this.mdVSQAfterFrame = pick(this.mdVSFrame, this.qs);
    this.mdVSRegs = pick(this.mdVSFrame, this.regs);
    function each(list, all, ts, keys, map) {
      for (i = 0; i < list.length; i++) {
        var w = list[i], b = w.baseVals;
        if (b.enabled === 0) { all.push({}); ts.push({}); keys.push([]); map.push({}); continue; }
        var v = Object.assign({}, b, base), no = self.qs.concat(self.ts, self.regs, Object.keys(v));
        Object.assign(v, self.mdVSQAfterFrame, self.mdVSRegs);
        v.megabuf = buffer(w.own);
        if (w.init_eqs) {
          v = w.init_eqs(v);
          self.mdVSRegs = pick(v, self.regs);
          Object.assign(v, b);
        }
        all.push(v);
        ts.push(pick(v, self.ts));
        keys.push(others(v, no));
        map.push(pick(v, keys[i]));
      }
    }
    each(p.waves || [], this.mdVSWaves = [], this.mdVSTWaveInits = [], this.mdVSUserKeysWaves = [], this.mdVSFrameMapWaves = []);
    each(p.shapes || [], this.mdVSShapes = [], this.mdVSTShapeInits = [], this.mdVSUserKeysShapes = [], this.mdVSFrameMapShapes = []);
  }

  // ---------------------------------------------------------------- the grid (Renderer.runPixelEquations)
  function grid(r) {                          // what depends only on the grid and the picture's shape
    var gx = r.mesh_width, gz = r.mesh_height, ax = r.aspectx, ay = r.aspecty, G = r.fastGrid;
    if (G && G.gx === gx && G.gz === gz && G.ax === ax && G.ay === ay) return G;
    var n = (gx + 1) * (gz + 1), i = 0, ix, iz;
    G = r.fastGrid = { gx: gx, gz: gz, ax: ax, ay: ay, n: n, x: new Float64Array(gx + 1), y: new Float64Array(gz + 1), at: new Float64Array(4 * n), out: new Float64Array(10 * n),
                       cs: new Float64Array(8 * (gx + 1)), rs: new Float64Array(8 * (gz + 1)) };
    for (ix = 0; ix <= gx; ix++) G.x[ix] = ix / gx * 2 - 1;
    for (iz = 0; iz <= gz; iz++) G.y[iz] = iz / gz * 2 - 1;
    for (iz = 0; iz <= gz; iz++) for (ix = 0; ix <= gx; ix++) {
      var x = G.x[ix], y = G.y[iz], ang = iz === gz / 2 && ix === gx / 2 ? 0 : Math.atan2(y * ay, x * ax);
      G.at[i++] = x * 0.5 * ax + 0.5;
      G.at[i++] = y * -0.5 * ay + 0.5;
      G.at[i++] = Math.sqrt(x * x * ax * ax + y * y * ay * ay);
      G.at[i++] = ang < 0 ? ang + 2 * Math.PI : ang;
    }
    return G;
  }
  function runPixelEquations(preset, F, runVertEQs, blending) {
    var G = grid(this), gx = G.gx + 1, gz = G.gz + 1, ax = G.ax, ay = G.ay, X = G.x, Y = G.y, at = G.at, out = G.out, cs = G.cs, rs = G.rs;
    var T = this.time * F.warpanimspeed, s = 1 / F.warpscale, i, k, x, y;
    var f0 = 11.68 + 4 * Math.cos(T * 1.413 + 10), f1 = 8.77 + 3 * Math.cos(T * 1.113 + 7), f2 = 10.54 + 3 * Math.cos(T * 1.233 + 3), f3 = 11.49 + 4 * Math.cos(T * 0.933 + 5);
    var each = runVertEQs && !!preset.fast.pixel, v = F;
    if (each) { v = Object.assign({}, F); preset.fast.pixel(v, G.n, at, out); }
    this.mdVSVertex = v;
    var zoom = +F.zoom, zx = +F.zoomexp, rot = +F.rot, warp = +F.warp, cx = +F.cx, cy = +F.cy, dx = +F.dx, dy = +F.dy, sx = +F.sx, sy = +F.sy;
    var turned = NaN, co = Math.cos(rot), si = Math.sin(rot);
    if (each || warp !== 0) {
      for (i = 0; i < gx; i++) {              // sin and cos of each of the four, the column's part and the row's
        x = X[i]; k = 8 * i;
        y = T * 0.333 + s * x * f0; cs[k] = Math.sin(y); cs[k + 1] = Math.cos(y);
        y = T * 0.375 - s * x * f2; cs[k + 2] = Math.sin(y); cs[k + 3] = Math.cos(y);
        y = T * 0.753 - s * x * f1; cs[k + 4] = Math.sin(y); cs[k + 5] = Math.cos(y);
        y = T * 0.825 + s * x * f0; cs[k + 6] = Math.sin(y); cs[k + 7] = Math.cos(y);
      }
      for (i = 0; i < gz; i++) {
        y = Y[i]; k = 8 * i;
        x = -s * y * f3; rs[k] = Math.sin(x); rs[k + 1] = Math.cos(x);
        x = -s * y * f1; rs[k + 2] = Math.sin(x); rs[k + 3] = Math.cos(x);
        x = s * y * f2; rs[k + 4] = Math.sin(x); rs[k + 5] = Math.cos(x);
        x = s * y * f3; rs[k + 6] = Math.sin(x); rs[k + 7] = Math.cos(x);
      }
    }
    var uv = this.warpUVs, col = this.warpColor, A = this.blendPattern.vertInfoA, C = this.blendPattern.vertInfoC, prog = this.blendProgress, n = 0, o = 0, w = 0, c = 0;
    for (var iz = 0; iz < gz; iz++) {
      var hy = -Y[iz] * 0.5 * ay, R = 8 * iz;
      for (var ix = 0; ix < gx; ix++, n++) {
        if (each) {
          zoom = out[o]; zx = out[o + 1]; rot = out[o + 2]; warp = out[o + 3]; cx = out[o + 4]; cy = out[o + 5]; dx = out[o + 6]; dy = out[o + 7]; sx = out[o + 8]; sy = out[o + 9];
          o += 10;
          if (rot !== turned) { turned = rot; co = Math.cos(rot); si = Math.sin(rot); }
        }
        var inv = 1 / (zx === 1 ? zoom : Math.pow(zoom, Math.pow(zx, at[4 * n + 2] * 2 - 1)));
        var u = X[ix] * 0.5 * ax * inv + 0.5, t = hy * inv + 0.5;
        u = (u - cx) / sx + cx;
        t = (t - cy) / sy + cy;
        if (warp !== 0) {
          var q = warp * 0.0035, K = 8 * ix;
          u += q * (cs[K] * rs[R + 1] + cs[K + 1] * rs[R]);
          t += q * (cs[K + 3] * rs[R + 3] - cs[K + 2] * rs[R + 2]);
          u += q * (cs[K + 5] * rs[R + 5] - cs[K + 4] * rs[R + 4]);
          t += q * (cs[K + 6] * rs[R + 7] + cs[K + 7] * rs[R + 6]);
        }
        var u2 = u - cx, t2 = t - cy;
        u = u2 * co - t2 * si + cx - dx;
        t = u2 * si + t2 * co + cy - dy;
        u = (u - 0.5) / ax + 0.5;
        t = (t - 0.5) / ay + 0.5;
        col[c] = col[c + 1] = col[c + 2] = 1;
        if (blending) {
          var m = Math.min(1, Math.max(0, A[n] * prog + C[n]));
          uv[w] = uv[w] * m + u * (1 - m);
          uv[w + 1] = uv[w + 1] * m + t * (1 - m);
          col[c + 3] = m;
        } else {
          uv[w] = u;
          uv[w + 1] = t;
          col[c + 3] = 1;
        }
        w += 2;
        c += 4;
      }
    }
  }

  // ---------------------------------------------------------------- the sound (AudioProcessor): the same array for both sides
  function updateAudio(all, left, right) {
    if (all !== left || all !== right) return this.slowAudio(all, left, right);
    var n = this.fftSize, T = this.timeArray, L = this.timeArrayL, was = all[0] - 128, i, x;
    for (i = 0; i < n; i++) {
      T[i] = x = all[i] - 128;
      if (!(i & 1)) L[i >> 1] = 0.5 * (x + was);
      was = x;
    }
    this.timeArrayR.set(L);
    this.freqArray = this.freqArrayL = this.freqArrayR = spectrum(this.fft, T);
  }
  var FT = null;
  function spectrum(F, wave) {                // FFT.timeToFrequencyDomain, its turns worked out once and its arrays kept
    var n = F.NFREQ, half, size, i, j, m, t, k = 0, wr, wi, a, b;
    if (!FT || FT.n !== n) {
      FT = { n: n, re: new Float32Array(n), im: new Float32Array(n), w: new Float64Array(2 * n), out: new Float32Array(F.samplesOut) };
      for (size = 2, t = 0; size <= n; size <<= 1, t++)
        for (m = 0, wr = 1, wi = 0; m < size >> 1; m++) {
          FT.w[k++] = wr; FT.w[k++] = wi;
          a = wr;
          wr = a * F.cossintable[0][t] - wi * F.cossintable[1][t];
          wi = wi * F.cossintable[0][t] + a * F.cossintable[1][t];
        }
    }
    var re = FT.re, im = FT.im, w = FT.w, out = FT.out, rev = F.bitrevtable, eq = F.equalizeArr;
    for (i = 0; i < n; i++) re[i] = rev[i] < F.samplesIn ? wave[rev[i]] : 0;
    im.fill(0);
    for (size = 2, k = 0; size <= n; size <<= 1) {
      half = size >> 1;
      for (m = 0; m < half; m++) {
        wr = w[k++]; wi = w[k++];
        for (i = m; i < n; i += size) {
          j = i + half;
          a = wr * re[j] - wi * im[j];
          b = wr * im[j] + wi * re[j];
          re[j] = re[i] - a;
          im[j] = im[i] - b;
          re[i] += a;
          im[i] += b;
        }
      }
    }
    for (i = 0; i < out.length; i++) out[i] = (F.equalize ? eq[i] : 1) * Math.sqrt(re[i] * re[i] + im[i] * im[i]);
    return out;
  }

  // ---------------------------------------------------------------- the presets' own waves (CustomWaveform)
  var IN = new Float64Array(5 * 512), OUT = new Float64Array(22 * 1024);
  function generateWaveform(timeL, timeR, freqL, freqR, gv, run, eqs, alpha) {
    if (eqs.baseVals.enabled === 0 || !(timeL.length > 0)) return false;
    var me = this.index, max = 512, j;
    var v = eqs.frame_eqs(Object.assign({}, run.mdVSWaves[me], run.mdVSFrameMapWaves[me], run.mdVSQAfterFrame, run.mdVSTWaveInits[me], gv));
    var n = Object.prototype.hasOwnProperty.call(v, "samples") ? v.samples : max;
    n = Math.floor(n > max ? max : n);
    var sep = Math.floor(v.sep), dots = v.usedots, spec = v.spectrum !== 0;
    n -= sep;
    this.samples = n;
    if (!(n >= 2 || (dots !== 0 && n >= 1))) return false;
    var scale = (spec ? 0.15 : 0.004) * v.scaling * run.mdVS.wave_scale, L = spec ? freqL : timeL, R = spec ? freqR : timeR;
    var j0 = spec ? 0 : Math.floor((max - n) / 2 - sep / 2), j1 = spec ? 0 : Math.floor((max - n) / 2 + sep / 2), t = spec ? (max - sep) / n : 1;
    var m1 = Math.pow(v.smoothing * 0.98, 0.5), m2 = 1 - m1, P = this.pointsData[0], Q = this.pointsData[1];
    P[0] = L[j0];
    Q[0] = R[j1];
    for (j = 1; j < n; j++) {
      P[j] = L[Math.floor(j * t + j0)] * m2 + P[j - 1] * m1;
      Q[j] = R[Math.floor(j * t + j1)] * m2 + Q[j - 1] * m1;
    }
    for (j = n - 2; j >= 0; j--) {
      P[j] = P[j] * m2 + P[j + 1] * m1;
      Q[j] = Q[j] * m2 + Q[j + 1] * m1;
    }
    for (j = 0; j < n; j++) { P[j] *= scale; Q[j] *= scale; }
    var pos = this.positions, col = this.colors, ix = this.invAspectx, iy = this.invAspecty, i = 0, o = 0;
    if (eqs.run) {
      for (j = 0; j < n; j++, i += 5) { IN[i] = j / (n - 1); IN[i + 1] = P[j]; IN[i + 2] = Q[j]; IN[i + 3] = 0.5 + P[j]; IN[i + 4] = 0.5 + Q[j]; }
      eqs.run(v, n, IN, OUT);
      for (j = 0; j < n; j++, o += 6) {
        pos[j * 3] = (OUT[o] * 2 - 1) * ix; pos[j * 3 + 1] = (OUT[o + 1] * -2 + 1) * iy; pos[j * 3 + 2] = 0;
        col[j * 4] = OUT[o + 2]; col[j * 4 + 1] = OUT[o + 3]; col[j * 4 + 2] = OUT[o + 4]; col[j * 4 + 3] = OUT[o + 5] * alpha;
      }
    } else {
      for (j = 0; j < n; j++) {
        pos[j * 3] = ((0.5 + P[j]) * 2 - 1) * ix; pos[j * 3 + 1] = ((0.5 + Q[j]) * -2 + 1) * iy; pos[j * 3 + 2] = 0;
        col[j * 4] = v.r; col[j * 4 + 1] = v.g; col[j * 4 + 2] = v.b; col[j * 4 + 3] = v.a * alpha;
      }
    }
    run.mdVSFrameMapWaves[me] = pick(v, run.mdVSUserKeysWaves[me]);
    this.mdVSWaveFrame = v;
    if (dots === 0) smooth(pos, col, this.smoothedPositions, this.smoothedColors, n);
    return true;
  }
  var SUM = 1 / (-0.15 + 1.15 + 1.15 + -0.15);
  function smooth(p, c, ps, cs, n) {          // a point more between each two, on a curve
    var j = 0, lo = 0, hi, hi2 = 1, i, k, a, b;
    for (i = 0; i < n - 1; i++) {
      hi = hi2;
      hi2 = Math.min(n - 1, i + 2);
      a = j * 3; b = i * 3;
      ps[a] = p[b]; ps[a + 1] = p[b + 1]; ps[a + 2] = p[b + 2];
      ps[a + 3] = (-0.15 * p[lo * 3] + 1.15 * p[b] + 1.15 * p[hi * 3] + -0.15 * p[hi2 * 3]) * SUM;
      ps[a + 4] = (-0.15 * p[lo * 3 + 1] + 1.15 * p[b + 1] + 1.15 * p[hi * 3 + 1] + -0.15 * p[hi2 * 3 + 1]) * SUM;
      ps[a + 5] = 0;
      a = j * 4; b = i * 4;
      for (k = 0; k < 4; k++) cs[a + k] = cs[a + 4 + k] = c[b + k];
      lo = i;
      j += 2;
    }
    for (k = 0; k < 3; k++) ps[j * 3 + k] = p[(n - 1) * 3 + k];
    for (k = 0; k < 4; k++) cs[j * 4 + k] = c[(n - 1) * 4 + k];
  }

  // ---------------------------------------------------------------- the presets' shapes (CustomShape)
  // Copies in a row that need the same settings go to the GPU as one list of triangles; one with a border goes as before.
  var MAXV = 8192, B = { p: new Float32Array(3 * MAXV), c: new Float32Array(4 * MAXV), u: new Float32Array(2 * MAXV), i: new Uint16Array(6 * MAXV), nv: 0, ni: 0, tex: false, add: false };
  function flush(S, tex) {
    if (!B.ni) return;
    var gl = S.gl, F = S.fastBufs || (S.fastBufs = [gl.createBuffer(), gl.createBuffer(), gl.createBuffer(), gl.createBuffer()]);
    function put(buf, data, loc, size) {
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STREAM_DRAW);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
      gl.enableVertexAttribArray(loc);
    }
    gl.useProgram(S.shaderProgram);
    put(F[0], B.p.subarray(0, 3 * B.nv), S.aPosLocation, 3);
    put(F[1], B.c.subarray(0, 4 * B.nv), S.aColorLocation, 4);
    put(F[2], B.u.subarray(0, 2 * B.nv), S.aUvLocation, 2);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, F[3]);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, B.i.subarray(0, B.ni), gl.STREAM_DRAW);
    gl.uniform1f(S.texturedLoc, B.tex ? 1 : 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.bindSampler(0, S.mainSampler);
    gl.uniform1i(S.textureLoc, 0);
    gl.blendFunc(gl.SRC_ALPHA, B.add ? gl.ONE : gl.ONE_MINUS_SRC_ALPHA);
    gl.drawElements(gl.TRIANGLES, B.ni, gl.UNSIGNED_SHORT, 0);
    B.nv = B.ni = 0;
  }
  function drawCustomShape(blend, gv, run, eqs, tex) {
    if (eqs.baseVals.enabled === 0) return;
    var me = this.index, gl = this.gl, v = Object.assign({}, run.mdVSShapes[me], run.mdVSFrameMapShapes[me], run.mdVSQAfterFrame, run.mdVSTShapeInits[me], gv);
    var n = Math.ceil(Math.min(1024, Math.max(1, v.num_inst))), wrap = run.mdVSFrame.wrap !== 0 ? gl.REPEAT : gl.CLAMP_TO_EDGE, QP = Math.PI * 0.25, ay = this.aspecty, ready = false, j, k, o = 0;
    if (!(n > 0)) n = 0;                      // (not a number: none, as the engine's own loop)
    gl.samplerParameteri(this.mainSampler, gl.TEXTURE_WRAP_S, wrap);
    gl.samplerParameteri(this.mainSampler, gl.TEXTURE_WRAP_T, wrap);
    eqs.run(v, n, null, OUT);
    B.nv = B.ni = 0;
    for (j = 0; j < n; j++, o += 22) {
      var sides = Math.floor(Math.min(100, Math.max(3, OUT[o]))), x = OUT[o + 1] * 2 - 1, y = OUT[o + 2] * -2 + 1, rad = OUT[o + 3], ang = OUT[o + 4];
      var a = OUT[o + 8] * blend, a2 = OUT[o + 12] * blend, edge = OUT[o + 16] * blend, textured = Math.abs(OUT[o + 18]) >= 1, tz = OUT[o + 19], ta = OUT[o + 20], add = Math.abs(OUT[o + 21]) >= 1;
      if (edge > 0) {                         // with a border: as the engine does it, one at a time
        flush(this, tex);
        this.fastSlow(OUT, o, blend, tex, run, !ready);
        ready = true;
        continue;
      }
      if (a <= 0 && a2 <= 0) continue;        // not to be seen
      if (B.ni && (B.tex !== textured || B.add !== add || B.nv + sides + 2 > MAXV)) flush(this, tex);
      B.tex = textured;
      B.add = add;
      var P = B.p, C = B.c, U = B.u, I = B.i, v0 = B.nv, q = v0;
      P[3 * q] = x; P[3 * q + 1] = y; P[3 * q + 2] = 0;
      C[4 * q] = OUT[o + 5]; C[4 * q + 1] = OUT[o + 6]; C[4 * q + 2] = OUT[o + 7]; C[4 * q + 3] = a;
      U[2 * q] = U[2 * q + 1] = 0.5;
      for (k = 1; k <= sides + 1; k++) {
        var p2 = (k - 1) / sides * 2 * Math.PI, as = p2 + ang + QP;
        q = v0 + k;
        P[3 * q] = x + rad * Math.cos(as) * ay; P[3 * q + 1] = y + rad * Math.sin(as); P[3 * q + 2] = 0;
        C[4 * q] = OUT[o + 9]; C[4 * q + 1] = OUT[o + 10]; C[4 * q + 2] = OUT[o + 11]; C[4 * q + 3] = a2;
        if (textured) {
          as = p2 + ta + QP;
          U[2 * q] = 0.5 + 0.5 * Math.cos(as) / tz * ay; U[2 * q + 1] = 0.5 + 0.5 * Math.sin(as) / tz;
        }
        if (k > 1) { I[B.ni++] = v0; I[B.ni++] = q - 1; I[B.ni++] = q; }
      }
      B.nv = q + 1;
    }
    flush(this, tex);
    run.mdVSFrameMapShapes[me] = pick(v, run.mdVSUserKeysShapes[me]);
  }
  function fastSlow(O, o, blend, tex, run, first) {   // one copy with a border: the engine's own arrays and drawing
    if (first) this.setupShapeBuffers(run.mdVSFrame);
    var sides = Math.floor(Math.min(100, Math.max(3, O[o]))), x = O[o + 1] * 2 - 1, y = O[o + 2] * -2 + 1, rad = O[o + 3], textured = Math.abs(O[o + 18]) >= 1, P = this.positions, C = this.colors, U = this.uvs, E = this.borderPositions, k;
    this.borderColor = [O[o + 13], O[o + 14], O[o + 15], O[o + 16] * blend];
    P[0] = x; P[1] = y; P[2] = 0;
    C[0] = O[o + 5]; C[1] = O[o + 6]; C[2] = O[o + 7]; C[3] = O[o + 8] * blend;
    if (textured) U[0] = U[1] = 0.5;
    for (k = 1; k <= sides + 1; k++) {
      var p2 = (k - 1) / sides * 2 * Math.PI, as = p2 + O[o + 4] + Math.PI * 0.25;
      E[(k - 1) * 3] = P[k * 3] = x + rad * Math.cos(as) * this.aspecty; E[(k - 1) * 3 + 1] = P[k * 3 + 1] = y + rad * Math.sin(as); E[(k - 1) * 3 + 2] = P[k * 3 + 2] = 0;
      C[k * 4] = O[o + 9]; C[k * 4 + 1] = O[o + 10]; C[k * 4 + 2] = O[o + 11]; C[k * 4 + 3] = O[o + 12] * blend;
      if (textured) {
        as = p2 + O[o + 20] + Math.PI * 0.25;
        U[k * 2] = 0.5 + 0.5 * Math.cos(as) / O[o + 19] * this.aspecty; U[k * 2 + 1] = 0.5 + 0.5 * Math.sin(as) / O[o + 19];
      }
    }
    this.drawCustomShapeInstance(tex, sides, textured, true, Math.abs(O[o + 17]) >= 1, Math.abs(O[o + 21]) >= 1);
  }

  // ---------------------------------------------------------------- the GPU, told only what is new
  // In place of the context's own calls, so everything that uses it goes through these. What a call set is kept, on
  // the thing itself where there is one; the texture unit is only switched when something is done to it.
  function lean(gl) {
    if (gl.lean) return;
    gl.lean = true;
    var unit = 0, real = -1, tex = {}, smp = [], prog = null, bufs = {}, open = {}, own = {};
    function was(k) { return own[k] = gl[k].bind(gl); }
    function at() { if (real !== unit) { own.activeTexture(gl.TEXTURE0 + unit); real = unit; } }
    ["activeTexture", "bindTexture", "bindSampler", "samplerParameteri", "useProgram", "bindBuffer", "bufferData", "enableVertexAttribArray", "deleteTexture", "deleteBuffer"].forEach(was);
    gl.activeTexture = function (u) { unit = u - gl.TEXTURE0; };
    gl.bindTexture = function (t, x) {
      var k = t + ":" + unit;
      if (tex[k] === x) return;
      tex[k] = x;
      at();
      own.bindTexture(t, x);
    };
    gl.deleteTexture = function (x) { tex = {}; own.deleteTexture(x); };
    ["texImage2D", "texImage3D", "texSubImage2D", "texParameteri", "texParameterf", "generateMipmap", "copyTexImage2D", "copyTexSubImage2D"].forEach(function (k) {
      if (!gl[k]) return;
      was(k);
      gl[k] = function () { at(); return own[k].apply(null, arguments); };
    });
    gl.bindSampler = function (u, s) { if (smp[u] !== s) { smp[u] = s; own.bindSampler(u, s); } };
    gl.samplerParameteri = function (s, k, v) { var o = s.set || (s.set = {}); if (o[k] !== v) { o[k] = v; own.samplerParameteri(s, k, v); } };
    gl.useProgram = function (p) { if (prog !== p) { prog = p; own.useProgram(p); } };
    gl.bindBuffer = function (t, b) { if (bufs[t] !== b) { bufs[t] = b; own.bindBuffer(t, b); } };
    gl.deleteBuffer = function (b) { bufs = {}; own.deleteBuffer(b); };
    gl.bufferData = function (t, d, how) {    // (d.still: an array that is never written again, already in this buffer)
      var b = bufs[t];
      if (b && d && d.still && b.has === d) return;
      if (b) b.has = d;
      own.bufferData(t, d, how);
    };
    gl.enableVertexAttribArray = function (i) { if (!open[i]) { open[i] = true; own.enableVertexAttribArray(i); } };
    ["uniform1i", "uniform1f"].forEach(function (k) {
      was(k);
      gl[k] = function (l, v) { if (l && l.has !== v) { l.has = v; own[k](l, v); } };
    });
    ["uniform2fv", "uniform3fv", "uniform4fv"].forEach(function (k) {
      was(k);
      gl[k] = function (l, v) { if (l) own[k](l, v); };
    });
  }
  function still(r) {                         // the grid's corners: the same until the size changes, when they are new arrays
    [r.warpShader, r.prevWarpShader, r.compShader, r.prevCompShader].forEach(function (s) { if (s) [s.indices, s.vertices].forEach(function (x) { if (x) x.still = true; }); });
  }

  // ---------------------------------------------------------------- the next preset's shaders, built meanwhile
  // The engine writes a shader's text and builds it in one go, waiting for it. Here its own method runs first with a
  // stand-in for the context that starts the building and asks nothing; then, when the preset is loaded, with one that
  // hands it the finished program.
  function builder(gl, out) {
    var o = Object.create(null);
    ["createShader", "shaderSource", "compileShader", "attachShader", "linkProgram"].forEach(function (k) { o[k] = gl[k].bind(gl); });
    o.VERTEX_SHADER = gl.VERTEX_SHADER;
    o.FRAGMENT_SHADER = gl.FRAGMENT_SHADER;
    o.createProgram = function () { return out.prog = gl.createProgram(); };
    o.getAttribLocation = o.getUniformLocation = function () { return null; };
    return o;
  }
  function finished(gl, prog) {
    var o = Object.create(null);
    ["createShader", "shaderSource", "compileShader", "attachShader", "linkProgram"].forEach(function (k) { o[k] = function () { return null; }; });
    o.createProgram = function () { return prog; };
    o.getAttribLocation = gl.getAttribLocation.bind(gl);
    o.getUniformLocation = gl.getUniformLocation.bind(gl);
    return o;
  }
  function drop(gl, prog) {
    (gl.getAttachedShaders(prog) || []).forEach(function (x) { gl.deleteShader(x); });
    gl.deleteProgram(prog);
  }

  // ---------------------------------------------------------------- in place of the engine's own
  // Returns { ahead(id, text): start building that preset (only one is kept): its shaders now, its sums at the next step();
  // ready(id): both are done; load(id, text, blend): show it, built or not }.
  self.TVMilkFast = function (vis) {
    var r = vis.renderer, load = r.loadPreset, size = r.setRendererSize, gl = r.gl, next = null, par = gl.getExtension("KHR_parallel_shader_compile");
    lean(gl);
    still(r);
    function make(s, text) {
      var o = { kind: Object.getPrototypeOf(s), text: text, prog: null }, x = Object.create(o.kind);
      x.gl = builder(gl, o);
      x.floatPrecision = s.floatPrecision;
      x.createShader(text);
      return o;
    }
    function updateShader(text) {
      var kind = Object.getPrototypeOf(this), m = next && next.all.filter(function (x) { return x.prog && x.kind === kind && x.text === text; })[0];
      if (m) this.gl = finished(gl, m.prog);
      try { this.createShader(text); } finally { this.gl = gl; }
      if (m) m.prog = null;                   // (the shader's now)
    }
    on(r.warpShader, { updateShader: updateShader });
    on(r.compShader, { updateShader: updateShader });
    function on(o, m) { var p = Object.getPrototypeOf(o); for (var k in m) p[k] = m[k]; }
    on(r.presetEquationRunner, { initializeEquations: initializeEquations });
    var au = Object.getPrototypeOf(r.audio);
    if (!au.slowAudio) { au.slowAudio = au.updateAudio; au.updateAudio = updateAudio; }
    on(r.customWaveforms[0], { generateWaveform: generateWaveform });
    on(r.customShapes[0], { drawCustomShape: drawCustomShape, fastSlow: fastSlow });
    prepare(r.preset);
    if (r.prevPreset) prepare(r.prevPreset);
    r.runPixelEquations = runPixelEquations;
    r.loadPreset = function (p, blend) { this.regs = prepare(p).regs; return load.call(this, p, blend); };
    r.setRendererSize = function (w, h, o) { still(this); var x = size.call(this, w, h, o); still(this); return x; };
    function full(text) {                     // the preset as the engine gives it to its renderer, its sums compiled
      var got = null;
      vis.renderer = { loadPreset: function (p) { got = p; } };
      try { vis.loadPreset(JSON.parse(text), 0); } finally { vis.renderer = r; }
      prepare(got);
      return got;
    }
    return {
      ahead: function (id, text) {
        var p;
        if (next && next.id === id) return;
        if (next) next.all.forEach(function (x) { if (x.prog) drop(gl, x.prog); });
        p = JSON.parse(text);
        next = { id: id, text: text, full: null, at: performance.now(), done: false, all: [make(r.warpShader, p.warp.trim()), make(r.compShader, p.comp.trim())] };
      },
      step: function () { if (next && next.text && !next.full && performance.now() - next.at > 30) next.full = full(next.text); },
      load: function (id, text, blend) {
        var p = next && next.id === id && next.full;
        if (p) { next.full = next.text = null; r.loadPreset(p, blend); } else vis.loadPreset(JSON.parse(text), blend);
      },
      ready: function (id) {
        if (!next || next.id !== id) return false;
        if (!next.done) next.done = par ? next.all.every(function (x) { return !x.prog || gl.getProgramParameter(x.prog, par.COMPLETION_STATUS_KHR); }) : performance.now() - next.at > 1500;
        return next.done && !!(next.full || !next.text);
      },
      parallel: !!par
    };
  };
})();

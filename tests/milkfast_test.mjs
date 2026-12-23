// milkfast.js against the engine as published: every preset through both, with the same sound and the same random
// numbers, and each thing drawn compared (its program, its settings and every corner of it), a shape's copies as the
// triangles they are, those that can't be seen left out. `node tests/milkfast_test.mjs all`: more frames of each.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import vm from "node:vm";

const web = f => fs.readFileSync(new URL("../sidecar/web/" + f, import.meta.url), "utf8");
const list = vm.runInNewContext(web("milk.js") + ";self.TVMilk", { self: {} });
const FRAMES = process.argv[2] === "all" ? 40 : 7;
// a thousand presets take a while: shared out among a few of these
const [PART, PARTS] = workerData || [0, isMainThread ? Math.max(1, Math.min(4, os.availableParallelism() >> 1)) : 1];
const presets = isMainThread ? [] : list.map((p, k) => ({ k, id: p.id, name: p.name, preset: web("milk/" + p.id + ".json") })).filter(p => p.k % PARTS === PART);

const ids = {}, loc = {};
let nums = 100;
// a GPU that only keeps what it is told: its buffers, its settings, and at each draw the corners it would get
function engine(fast) {
    let seed = 1;
    const c2 = { measureText: t => ({ width: t.length * 5 }), fillText() {}, clearRect() {} };
    const win = vm.createContext({ console, performance: { now: () => 0 }, document: { createElement: () => ({ width: 0, height: 0, getContext: () => c2 }) }, Image: class { set src(v) {} } });
    win.window = win.self = win;
    vm.runInContext("Math.random = () => rnd()", Object.assign(win, { rnd: () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; } }));
    vm.runInContext(web("butterchurn.min.js"), win);
    const st = { attr: {}, u: {}, prog: 0, has: [], blend: "" }, draws = [];
    let array = null, elems = null, made = 0, texs = 0, smps = 0, unit = 0;
    const bound = {};
    const vec = (n, v) => { (st.u[st.prog] ||= {})[n] = Array.from(typeof v === "number" ? [v] : v); };
    const known = {
        getShaderPrecisionFormat: () => ({ precision: 23 }), getExtension: () => null, getParameter: () => 16, getShaderParameter: () => true, getProgramParameter: () => true,
        createProgram: () => ({ id: ++made, has: [], u: {} }), createBuffer: () => ({}), createTexture: () => ({ id: ++texs }), createSampler: () => ({ id: ++smps, p: {} }),
        activeTexture: u => { unit = u - gl.TEXTURE0; }, bindTexture: (t, x) => { bound[unit + (t === gl.TEXTURE_3D ? "v" : "")] = x; }, bindSampler: (u, s) => { bound["s" + u] = s; },
        samplerParameteri: (s, k, v) => { s.p[k] = v; },
        getAttribLocation: (p, n) => { p.has.push(loc[n] ??= Object.keys(loc).length); return loc[n]; }, getUniformLocation: (p, n) => p.u[n] ??= { n },
        useProgram: p => { st.prog = p.id; st.has = p.has; },
        bindBuffer: (t, b) => { if (t === gl.ARRAY_BUFFER) array = b; else elems = b; },
        bufferData: (t, d) => { (t === gl.ARRAY_BUFFER ? array : elems).d = d.slice(); },
        bufferSubData: (t, o, d) => { array.d.set(d, o / 4); },
        vertexAttribPointer: (l, size) => { st.attr[l] = [array, size]; },
        blendFunc: (a, b) => { st.blend = a + "," + b; },
        drawArrays: (m, first, n) => draw(m, Array.from({ length: n }, (_, i) => i + first)),
        drawElements: (m, n, type, o) => draw(m, Array.from(elems.d.subarray(o / 2, o / 2 + n))),
    };
    for (const k of ["1f", "1i", "2f", "3f", "4f"]) known["uniform" + k] = (l, ...v) => vec(l.n, v);
    for (const k of ["1fv", "2fv", "3fv", "4fv"]) known["uniform" + k] = (l, v) => vec(l.n, v);
    // (what it is told to set on the context itself comes first: milkfast.js puts its own calls there)
    const gl = new Proxy({}, { get: (o, k) => o[k] ?? known[k] ?? (k === "lean" ? undefined :  (/^[A-Z0-9_]+$/.test(k) ? ids[k] ??= nums++ : /^create/.test(k) ? () => ({}) : () => {})) });
    function draw(mode, list) {
        if (mode === gl.TRIANGLE_FAN) { const f = []; for (let i = 2; i < list.length; i++) f.push(list[0], list[i - 1], list[i]); list = f; mode = gl.TRIANGLES; }
        const shape = !!(st.u[st.prog] || {}).uTextured;
        const at = (l, i) => { const [b, n] = st.attr[l]; return b.d.subarray(i * n, i * n + n); };
        const A = shape && !st.u[st.prog].uTextured[0] ? [loc.aPos, loc.aColor] : st.has;
        const key = [st.prog, mode, st.blend, JSON.stringify(Object.keys(st.u[st.prog] || {}))].join("|"), nums = [], u = Object.values(st.u[st.prog] || {}).flat();
        if (!shape) { let max = 0; for (const i of list) max = Math.max(max, i); for (const l of A) { const [b, n] = st.attr[l]; for (const x of b.d.subarray(0, (max + 1) * n)) nums.push(x); } }
        else for (let t = 0; t < list.length; t += 3) {
            if (list.slice(t, t + 3).every(i => !(at(loc.aColor, i)[3] > 0))) continue;   // unseen
            for (const i of list.slice(t, t + 3)) for (const l of A) for (const x of at(l, i)) nums.push(x);
        }
        if (shape && !nums.length) return;
        // the pictures it reads, and how
        for (const [n, v] of Object.entries(st.u[st.prog] || {})) if (/^(sampler_|uTexture$)/.test(n)) { const x = bound[v[0]], y = bound[v[0] + "v"], s = bound["s" + v[0]]; u.push(x ? x.id : 0, y ? y.id : 0, s ? s.id : 0, s ? JSON.stringify(s.p).length + Object.values(s.p).reduce((a, b) => a * 31 + b, 0) % 1e6 : 0); }
        const last = draws.at(-1);
        if (shape && last && last.shape && last.key === key && String(last.u) === String(u)) { for (const x of nums) last.nums.push(x); return; }
        draws.push({ key, u, nums, shape });
    }
    const B = win.butterchurn.default || win.butterchurn;
    const v = B.createVisualizer(null, { getContext: () => gl, width: 640, height: 360 }, { width: 640, height: 360, meshWidth: 32, meshHeight: 24, pixelRatio: 1 });
    let now = 0, api = null;
    win.performance.now = () => now;
    if (fast) { vm.runInContext(web("milkfast.js"), win); api = win.TVMilkFast(v); }
    if (fast) assert.equal(gl.lean, true);
    return {
        run(p, k, cut) {
            const out = [], blend = !cut && k % 3 ? 0.2 : 0;
            seed = k + 1;
            v.setRendererSize(640, 360, { meshWidth: 32, meshHeight: 24, pixelRatio: 1 });
            if (api && k & 1) {                // built ahead, as scenes.js does
                api.ahead(p.id, p.preset);
                assert.ok(!api.ready(p.id), "not at once");
                now += 2000;
                api.step();
                assert.ok(api.ready(p.id), "built after a while");
            }
            seed = k + 1;
            if (api) api.load(p.id, p.preset, blend); else v.loadPreset(JSON.parse(p.preset), blend);
            for (let f = 0; f < FRAMES; f++) {
                const w = new Uint8Array(1024);
                for (let i = 0; i < 1024; i++) { const s = (f + k * 7) * 1470 + i; w[i] = 128 + 50 * Math.sin(s * 0.0085) * (1 - (f % 15) / 15) + 25 * Math.sin(s * 0.063) + 15 * Math.sin(s * 1.7 + Math.sin(s * 0.31) * 3); }
                if (f === FRAMES - 2) v.setRendererSize(512, 288, { meshWidth: k & 1 ? 24 : 32, meshHeight: k & 1 ? 18 : 24, pixelRatio: 1 });
                draws.length = 0;
                v.render({ audioLevels: { timeByteArray: w, timeByteArrayL: w, timeByteArrayR: w }, elapsedTime: 1 / 30 });
                out.push(draws.slice());
            }
            return out;
        }
    };
}

const slow = isMainThread ? null : engine(false), quick = isMainThread ? null : engine(true), bad = [];
let compared = 0, worst = 0;
const far = (x, y) => { if (x === y || (x !== x && y !== y)) return 0; const d = Math.abs(x - y) / Math.max(1, Math.abs(x)); return d === d ? d : Infinity; };
presets.forEach((p, n) => {
    // (the first of each thread cuts in: the engine's own blank preset has its sums as functions, not text, and milkfast.js
    // leaves them out)
    const k = p.k, a = slow.run(p, k, !n), b = quick.run(p, k, !n);
    let why = "", off = 0;
    for (let f = 0; f < FRAMES && !why; f++) {
        if (a[f].length !== b[f].length) { why = `frame ${f}: ${a[f].length} things drawn, not ${b[f].length}`; break; }
        a[f].forEach((x, i) => {
            const y = b[f][i];
            if (why) return;
            if (x.key !== y.key) { why = `frame ${f}, draw ${i}: ${x.key} / ${y.key}`; return; }
            if (x.nums.length !== y.nums.length || x.u.length !== y.u.length) { why = `frame ${f}, draw ${i}: ${x.nums.length} numbers, not ${y.nums.length}`; return; }
            for (const [s, t] of [[x.u, y.u], [x.nums, y.nums]]) for (let j = 0; j < s.length; j++) { const d = far(s[j], t[j]); compared++; if (d > off) { off = d; if (d > 1e-6) { why = `frame ${f}, draw ${i} (${x.key}), number ${j}: ${s[j]}, not ${t[j]}`; return; } } }
        });
    }
    worst = Math.max(worst, off);
    if (why) bad.push(p.name + ": " + why);
});
if (!isMainThread) parentPort.postMessage({ bad, compared, worst });
else {
    const got = await Promise.all(Array.from({ length: PARTS }, (_, i) => new Promise((yes, no) => {
        const w = new Worker(new URL(import.meta.url), { workerData: [i, PARTS], argv: process.argv.slice(2) });
        w.on("message", yes); w.on("error", no);
    })));
    for (const x of got) { bad.push(...x.bad); compared += x.compared; worst = Math.max(worst, x.worst); }
    assert.equal(bad.length, 0, bad.length + " presets differ:\n" + bad.slice(0, 20).join("\n"));
    assert.ok(compared > 1e6, "it did compare: " + compared);
    console.log(`milkfast: ok (${list.length} presets, ${(compared / 1e6).toFixed(0)} million numbers, the furthest off by ${worst.toExponential(1)})`);
}

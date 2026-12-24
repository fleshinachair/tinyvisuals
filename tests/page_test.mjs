// Copyright (c) 2026 Mathew Taylor — Licensed under GPL-3.0-only
// The TV page (sidecar/web/viz.js) outside a browser: a stand-in DOM, canvas, clock, timers, EventSource and
// fetch, the way a Chromecast has it (no WebGL). Checks that what was scheduled lands when it should, after
// the TV's delay, that the flash test flashes on the beat, that the page reports itself, and that a device
// too slow to keep up gets fewer pixels. Run by scripts/test.sh, in two halves side by side ("scenes" and "page"; with
// no word after it, all of it).
import fs from "node:fs";
import vm from "node:vm";
import assert from "node:assert/strict";

const PART = process.argv[2] || "";
const src = fs.readFileSync(new URL("../sidecar/web/viz.js", import.meta.url), "utf8");
const scenesSrc = fs.readFileSync(new URL("../sidecar/web/scenes.js", import.meta.url), "utf8");

let t = 1000;                          // the page's performance.now()
const serverOffset = 50000;            // the service's clock runs this far ahead
let slow = 0;                          // ms each fillRect costs (a slow device)
let bigCost = 0;                       // ms each fill or copy costs when the screen is over 960 wide
let bigFrame = 0, frameN = 0, chargedN = -1;   // ms each frame costs (its first fill or copy) over 960 wide
const timers = [];
let raf = [], es = null;
const probes = [];
const draws = { stops: [], fills: [], arcs: 0, clears: 0, main: [] };   // main: the picture's own fills, [style, alpha]
let lastImg = null;
let rec = null;                        // when set, a running hash of everything drawn (the finger test)
const mix = x => { rec.h = (Math.imul(rec.h, 31) + Math.round(x * 64)) | 0; };

// Web Workers as a browser has them: the worker's own source in its own sandbox, messages a turn later
const blobs = {}, workerLog = { made: 0, jobs: 0, replies: 0 };
let blobN = 0;
class FakeBlob { constructor(parts) { this.text = parts.join(""); } }
class FakeWorker {
    constructor(url) {
        workerLog.made++;
        const self = this;
        this.ctx = vm.createContext({ Math, Uint16Array, postMessage: d => { workerLog.replies++; setImmediate(() => self.onmessage && self.onmessage({ data: d })); } });
        vm.runInContext(blobs[url], this.ctx);
    }
    postMessage(d) { workerLog.jobs++; setImmediate(() => this.ctx.onmessage({ data: d })); }
}
const puts = [];

// a <video> as far as the page uses one (the keep-awake video)
const videos = [], texts = [];
class FakeVideo {
    constructor() { this.style = {}; this.paused = true; this.readyState = 0; this.videoWidth = 0; this.videoHeight = 0; this.width = 0; this.playbackRate = 1; this._src = ""; this.parentNode = null; videos.push(this); }
    get src() { return this._src; }
    set src(v) { this._src = v; this.readyState = 0; this.width = 0; }
    setAttribute() {}
    removeAttribute(k) { if (k === "src") this._src = ""; }
    play() { this.paused = false; return Promise.resolve(); }
    pause() { this.paused = true; }
    load() {}
    loads(w = 1280, h = 720) { this.readyState = 4; this.videoWidth = this.width = w; this.videoHeight = h; }
}

// the Web Video layer: elements, YouTube's IFrame API, Vimeo's player window, as far as viz.js uses them
const scripts = [], ytPlayers = [];
class El {
    constructor(tag) { this.tag = tag; this.style = {}; this.attrs = {}; this.children = []; this.parentNode = null; this.posts = [];
                       const el = this; this.contentWindow = { postMessage(m, o) { el.posts.push([m, o]); } }; }
    setAttribute(k, v) { this.attrs[k] = v; }
    appendChild(c) { c.parentNode = this; this.children.push(c); if (c.tag === "script") scripts.push(c); return c; }
    removeChild(c) { this.children.splice(this.children.indexOf(c), 1); c.parentNode = null; return c; }
    get firstChild() { return this.children[0]; }
}
class FakeYTPlayer {
    constructor(el, o) { ytPlayers.push(this); this.el = el; this.o = o; this.calls = []; this.n = 5; setImmediate(() => o.events.onReady({ target: this })); }
    mute() { this.muted = true; } setLoop() {}
    playVideo() { this.calls.push("play"); this.o.events.onStateChange({ data: 1 }); }
    pauseVideo() { this.calls.push("pause"); this.o.events.onStateChange({ data: 2 }); }
    getPlaylist() { return Array(this.n).fill("x"); }
    nextVideo() { this.calls.push("next"); }
    playVideoAt(k) { this.calls.push("at " + k); }
    destroy() { this.calls.push("destroy"); }
}
const web = new El("div");
let onMessage = null;                  // the page's "message" listener (Vimeo's player talks back through it)

const OPS = new Set(["source-over", "lighter", "screen", "multiply", "difference", "lighten", "color", "hue", "source-in", "color-dodge", "color-burn"]);
function ctx2d(c) {
    let op = "source-over", alpha = 1;
    const num = (...v) => v.forEach(x => { assert.ok(Number.isFinite(x), "a number that isn't: " + v.join(",")); if (rec) mix(x); });
    return {
        canvas: c, fillStyle: "", strokeStyle: "", lineWidth: 1, imageSmoothingEnabled: true,
        get globalCompositeOperation() { return op; },
        set globalCompositeOperation(v) { assert.ok(OPS.has(v), "composite " + v); op = v; },
        get globalAlpha() { return alpha; },
        set globalAlpha(v) { num(v); alpha = v; },
        fillRect(x, y, w, h) { num(x, y, w, h); if (c.width !== 2) draws.fills.push(this.fillStyle);   // (not the 2 px canvas the keep-awake video shows)
            if (c === main) { draws.main.push([this.fillStyle, alpha]); main.white = this.fillStyle === "#fff" ? alpha : 0; main.lit.push([this.fillStyle, x, y, w, h, op]); }
            t += slow + (main.width > 960 ? bigCost : 0) + frameCost(); },
        createRadialGradient: (...v) => { num(...v); return { addColorStop: (o, col) => { assert.match(col, /^hsla\(\d+,\d+%,[\d.]+%,[\d.]+\)$/); draws.stops.push(col); } }; },
        createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
        clearRect(...v) { num(...v); draws.clears++; if (c === main) { main.white = 0; main.lit = []; } },
        putImageData(img) { assert.ok(img.data.length > 0); puts.push(img.width); lastImg = img; if (rec) for (let i = 0; i < img.data.length; i += 13) mix(img.data[i]); },
        drawImage(img, ...v) { num(...v); assert.ok(img && img.width > 0, "drawImage of nothing"); if (c === main) { main.white = 0; main.lit = []; main.img = img; } else c.copies = (c.copies || 0) + 1; t += slow + (main.width > 960 ? bigCost : 0) + frameCost(); },
        save() {}, restore() {}, setTransform(...v) { num(...v); }, transform(...v) { num(...v); }, ellipse(...v) { num(...v); },
        createLinearGradient: (...v) => { num(...v); return { addColorStop(o) { num(o); } }; }, translate(...v) { num(...v); }, rotate(r) { num(r); }, scale(...v) { num(...v); },
        beginPath() {}, closePath() {}, clip() {}, moveTo(...v) { num(...v); }, lineTo(...v) { num(...v); },
        arc(...v) { num(...v); draws.arcs++; }, stroke() {}, fill() {},
        font: "", textAlign: "", fillText(tx, ...v) { num(...v); texts.push(tx); },
    };
}
const shown = [];                      // what the page put on itself
function canvas() {
    const c = { width: 300, height: 150, style: {}, setAttribute() {}, remove() { shown.splice(shown.indexOf(c), 1); }, getContext: k => (k === "2d" ? (c.cx ||= ctx2d(c)) : null), captureStream: () => ({}) };
    return c;
}
const main = canvas(), hud = { textContent: "" }, big = { textContent: "" }, warn = { textContent: "" }, note = { textContent: "" };
main.lit = [];                         // what is painted on the picture since it was drawn
const g = {
    performance: { now: () => t },
    location: { search: "?tv=abc" },
    innerWidth: 1280, innerHeight: 720,
    addEventListener(k, f) { if (k === "message") onMessage = f; },
    navigator: { userAgent: "test", hardwareConcurrency: 4 },
    Worker: FakeWorker, Blob: FakeBlob, URL: { createObjectURL: b => { const id = "blob:" + blobN++; blobs[id] = b.text; return id; } },
    document: {
        getElementById: id => ({ c: main, hud, big, warn, web, note })[id],
        createElement: k => (k === "canvas" ? canvas() : k === "video" ? new FakeVideo() : /^(iframe|script|div)$/.test(k) ? new El(k) : { setAttribute() {}, style: {}, play: () => Promise.resolve() }),
        body: { appendChild(e) { shown.push(e); }, style: {} },
        head: new El("head"),
    },
    requestAnimationFrame: f => { raf.push(f); }, Path2D: class {},
    setTimeout: (f, ms) => timers.push({ f, at: t + ms, every: 0 }),
    setInterval: (f, ms) => timers.push({ f, at: t + ms, every: ms }),
    fetch: (url, o) => {
        if (url === "/api/clock") return Promise.resolve({ json: () => Promise.resolve({ t: t + serverOffset }) });
        if (url === "/api/probe") probes.push(JSON.parse(o.body));
        return Promise.resolve({ json: () => Promise.resolve({}) });
    },
    EventSource: class { constructor() { es = this; this.l = {}; } addEventListener(k, f) { this.l[k] = f; } },
    JSON, Math, String, Promise, atob,
};
g.globalThis = g;
g.self = g;
vm.createContext(g);
vm.runInContext(scenesSrc, g);
for (const f of ["glt.js", "fx.js"]) vm.runInContext(fs.readFileSync(new URL("../sidecar/web/" + f, import.meta.url), "utf8"), g);
vm.runInContext(fs.readFileSync(new URL("../sidecar/web/logo.js", import.meta.url), "utf8"), g);
vm.runInContext(src, g);

const send = (k, v) => es.l[k]({ data: JSON.stringify(v) });
const settle = () => new Promise(r => setImmediate(r));
function frameCost() {
    if (!bigFrame || main.width <= 960 || chargedN === frameN) return 0;
    chargedN = frameN;
    return bigFrame;
}
async function run(ms) {                        // the screen refreshes at 60 Hz
    for (const end = t + ms; t < end;) {
        t = bigFrame ? (Math.floor(t * 60 / 1000 + 1e-6) + 1) * 1000 / 60 : t + 1000 / 60;   // (a long frame waits for the next refresh)
        for (const x of timers.slice()) if (x.at <= t) { x.f(); x.every ? (x.at += x.every) : timers.splice(timers.indexOf(x), 1); }
        const f = raf;
        raf = [];
        frameN++;
        for (const x of f) x(t);
        await settle();
    }
}
const server = () => t + serverOffset;
let state = { grid: { run: true, b0: 0, bpm: 120 }, bar: 4, flash: false, delay: 0, lead: 200, quant: 0.5, open: true };

es.onopen && es.onopen();
const logos = () => shown.filter(e => e.id === "logo").length;
send("state", state);
await run(1000);
assert.equal(logos(), 1, "the logo comes when the module opens");
assert.ok(Math.abs(server() - (t + serverOffset)) < 1, "clock");

// frames: a kick every half second rings out from the middle
for (let i = 0, k = 0; i < 100; i++) {
    const at = server() - 100 + i * 10;
    send("f", [[at, i % 50 < 5 ? 250 : 40, 100, 60, (k += i % 50 === 0 ? 1 : 0), 100]]);
}
draws.arcs = 0;
await run(1000);
assert.ok(draws.arcs > 0, "a kick draws a ring");

// a hit: not before its time, then drawn by the scene on show (Glow's bloom has the only 30% saturated colour)
const core = () => draws.stops.filter(c => /^hsla\(\d+,30%,95%,/.test(c)).length;
let at = server() + 300;
send("ev", { id: 1, kind: "burst", x: 0.9375, y: 0.125, vel: 100, at, beat: -1 });
draws.stops.length = 0;
await run(250);
assert.equal(core(), 0, "a hit is not drawn early");
await run(200);
assert.ok(core() > 0, "a hit is drawn at its time");

await run(800);                               // the first one has faded (700 ms)

// the TV's delay: drawn that much early
state = { ...state, delay: 200 };
send("state", state);
at = server() + 300;
send("ev", { id: 2, kind: "burst", x: 0.5, y: 0.5, vel: 127, at, beat: -1 });
draws.stops.length = 0;
await run(60);
assert.equal(core(), 0, "not yet");
await run(100);
assert.ok(core() > 0, "drawn 200 ms early for the TV's delay");

// the flash test: white for about 70 ms on each beat as the TV shows it, the beat's number in the bar
state = { ...state, delay: 0, flash: true, grid: { run: true, b0: server() - 10000, bpm: 120 } };
send("state", state);
const whites = [];
for (let i = 0; i < 120; i++) {               // two seconds: four beats
    draws.fills.length = 0;
    await run(1000 / 60);
    if (draws.fills.includes("#fff")) whites.push(server());
}
assert.ok(whites.length >= 4 && whites.length <= 12, "white on the beats only: " + whites.length + " frames");
for (const w of whites) {
    const into = (w - state.grid.b0) % 500;
    assert.ok(into < 110, "a white frame " + into.toFixed(0) + " ms after its beat");
}
assert.match(big.textContent, /^[1-4]$/, "the beat in the bar shows");
state = { ...state, flash: false };
send("state", state);

// every scene draws, on its own, for a while (a broken one would only go black on the page): stopped and
// playing, quiet and loud, every colour
const scenes = g.TVScenes;
assert.ok(scenes.length >= 9, "scenes " + scenes.length);
if (PART !== "page") for (const sc of scenes) {
    const layer = canvas();
    layer.width = 320; layer.height = 180;
    const inst = sc.make(320, 180), lg = layer.getContext("2d");
    assert.equal(typeof inst.hit, "function", sc.name + " answers pad hits");
    for (let i = 0; i < 400; i++) {
        const loud = i % 100 > 50, beat = i * 0.04;
        if (i % 9 === 0) {                     // pads all over, soft and hard, now and then several at once
            for (let k = 0; k < 1 + (i % 4); k++) {
                const col = (i + k * 3) % 8, row = (i >> 2) % 4;
                inst.hit({ x: (col + 0.5) / 8, y: (row + 0.5) / 4, v: ((i + k) % 5) / 4, col, row, t0: i / 30 });
            }
        }
        inst.draw(lg, 320, 180, { t: i / 30, dt: 1 / 30, beat, ph: beat % 1, bar: 4, bpm: 120, bass: loud ? 0.9 : 0, mid: loud ? 0.7 : 0,
                                  high: loud ? 0.5 : 0, kick: i % 15 === 0 ? 1 : 0.3, kickNew: i % 15 === 0, e: (i % 7) / 6,
                                  hue: (i * 7) % 360, tinted: i % 2 === 0, run: true, u: i % 2 ? 1 : 4 });
    }
}

// the three procedural scenes show something, with the scene knob at 0 and at its ends: some of the picture lit,
// not all of it; and a pad makes it brighter (fire: more heat; flame: bright comets); life: more cells lit
if (PART !== "page") {
    const lit = img => { const px = new Uint32Array(img.data.buffer); let n = 0; for (const v of px) if ((v & 0xffffff) !== 0) n++; return n / px.length; };
    const bright = img => { const d = img.data; let n = 0; for (let i = 0; i < d.length; i += 4) n += d[i] + d[i + 1] + d[i + 2]; return n / (d.length / 4) / 765; };
    const A = (i, p, e = 0.7) => ({ t: i / 30, dt: 1 / 30, beat: i / 15, ph: (i / 15) % 1, bar: 4, bpm: 120, bass: 0.5, mid: 0.5, high: 0.5,
                                    kick: i % 15 === 0 ? 1 : 0.2, kickNew: i % 15 === 0, e, hue: 0, tinted: false, run: true, u: 2, p });
    for (const [name, lo, hi] of [["Fire '93", 0.03, 0.9], ["Flame '04", 0.004, 0.7]]) {
        const sc = scenes.find(x => x.name === name);
        for (const p of [0, 0.01, 0.5, 1]) {
            const layer = canvas();
            layer.width = 640; layer.height = 360;
            const inst = sc.make(640, 360), lg = layer.getContext("2d");
            lastImg = null;
            for (let i = 0; i < 90; i++) inst.draw(lg, 640, 360, A(i, p));
            const f = lit(lastImg);
            assert.ok(f > lo && f < hi, name + " scene knob " + p + ": " + (f * 100).toFixed(1) + "% lit");
        }
        // a pad hit lights more of the picture than the same scene without one
        const layer = canvas(), withHit = sc.make(640, 360), without = sc.make(640, 360), lg = layer.getContext("2d");
        layer.width = 640; layer.height = 360;
        let on = 0, off = 0;
        for (let i = 0; i < 75; i++) {
            if (i === 60) withHit.hit({ x: 0.5, y: 0.5, v: 1, col: 3, row: 1, t0: 60 / 30 });
            withHit.draw(lg, 640, 360, A(i, 0));
            if (i >= 60) on += bright(lastImg);
            without.draw(lg, 640, 360, A(i, 0));
            if (i >= 60) off += bright(lastImg);
        }
        assert.ok(on > off * 1.02, name + ": a pad should brighten it: " + on.toFixed(3) + " vs " + off.toFixed(3));
    }
    {   // life: cells are drawn as rectangles; a pad's colony is its own colour and grows more cells than before
        const sc = scenes.find(x => x.name === "Life '70"), layer = canvas();
        layer.width = 640; layer.height = 360;
        const inst = sc.make(640, 360), lg = layer.getContext("2d");
        const count = i => { inst.draw(lg, 640, 360, A(i, 0)); return lit(lastImg); };
        let quiet = 0;
        for (let i = 0; i < 30; i++) quiet = count(i);
        inst.hit({ x: 0.2, y: 0.3, v: 0.9, col: 1, row: 1, t0: 30 / 30 });
        let more = 0;
        for (let i = 30; i < 34; i++) more = Math.max(more, count(i));
        assert.ok(quiet > 0.002 && more > quiet, "life: " + quiet + " lit, " + more + " after a hard pad");
        for (let p of [0, 0.1, 0.3, 0.5, 0.7, 0.99]) for (let i = 34; i < 300; i++) { inst.draw(lg, 640, 360, A(i, p, i % 3 ? 1 : 0.1)); }
    }
}

// the phone's touch pad: every scene draws something else with the finger off the middle (a.mx, a.my; a.mt held)
if (PART !== "page") {
    const realRandom = Math.random;
    function picture(sc, f) {                   // a hash of what the scene draws, the same random numbers each time
        let seed = 12345;
        Math.random = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed / 4294967296; };
        const layer = canvas();
        layer.width = 640; layer.height = 360;
        const inst = sc.make(640, 360), lg = layer.getContext("2d");
        for (let i = 0; i < 40; i++) {
            if (i === 30) rec = { h: 7 };
            inst.draw(lg, 640, 360, { t: i / 30, dt: 1 / 30, beat: i / 15, ph: (i / 15) % 1, bar: 4, bpm: 120, bass: 0.5, mid: 0.5, high: 0.5,
                                      kick: 0.3, kickNew: false, e: 0.7, hue: 0, tinted: false, run: true, u: 2, p: 0, ...f });
        }
        const h = rec.h;
        rec = null;
        Math.random = realRandom;
        return { h, inst };
    }
    for (const sc of scenes) {
        if (sc.name === "Web Video") continue;  // the page moves its video (CSS): the Web Video test below
        if (sc.name === "Fractal '94") {        // its picture comes from workers: where the view goes, instead
            const still = picture(sc, { mx: 0.8, my: 0.8, mt: 0 }).inst.where(), flown = picture(sc, { mx: 0.8, my: 0.8, mt: 1 }).inst.where();
            assert.ok(flown.cx > still.cx && flown.cy > still.cy, "Fractal '94: a finger held right and down flies the view that way: " + JSON.stringify([still, flown]));
            continue;
        }
        const a = picture(sc, {}).h, a2 = picture(sc, { mx: 0, my: 0, mt: 0 }).h, b = picture(sc, { mx: 0.7, my: -0.5, mt: 1 }).h;
        assert.equal(a, a2, sc.name + ": no finger is the middle (and the test sees the same picture twice)");
        assert.notEqual(a, b, sc.name + " doesn't move with the finger");
    }
}

// MilkDrop '01: with WebGL2 it fetches its engine once, draws once a frame for both decks and 30 times a second,
// hears the DSP's sound when its time comes, changes preset by the bar and on a drop but not in a build, frees the
// old shaders, and falls back to 2D when the GPU is lost
if (PART !== "page") {
    const milk = vm.runInNewContext(fs.readFileSync(new URL("../sidecar/web/milk.js", import.meta.url), "utf8") + ";for (const p of self.TVMilk) p.kind = self.TVMilkKinds[p.k];self.TVMilk", { self: {} });
    const wide = JSON.stringify;               // each has its own file, which says what the engine needs
    for (const p of milk) { p.preset = fs.readFileSync(new URL("../sidecar/web/milk/" + p.id + ".json", import.meta.url), "utf8"); assert.ok(p.kind && p.preset === wide(JSON.parse(p.preset)), p.name); }
    const net = { asked: [], ever: new Set(), down: false, wait: false, later: [] };
    g.XMLHttpRequest = class {
        open(m, url) { this.url = url; }
        send() {
            net.asked.push(this.url); net.ever.add(this.url);
            const go = () => { if (net.down) return this.onerror(); this.status = 200; this.responseText = milk.find(p => this.url === "/static/milk/" + p.id + ".json").preset; this.onload(); };
            if (net.wait) net.later.push(go); else go();
        }
    };
    assert.ok(milk.length >= 24 && milk.every(p => { const x = JSON.parse(p.preset); return p.name && /^[0-9a-f]{6}$/.test(p.id) && x.warp !== undefined && x.comp !== undefined && x.waves && x.shapes; }), "the presets: " + milk.length);
    const log = { loads: [], renders: [], freed: 0, sizes: [], lines: 0, dabs: [], ends: [] }, made = [];
    const gl = { getAttachedShaders: p => [p + "v", p + "f"], deleteShader() {}, deleteProgram() { log.freed++; }, deleteTexture() {} };
    const oldEl = g.document.createElement;
    g.document.createElement = k => {
        const c = oldEl(k);
        if (k === "canvas") { const two = c.getContext; c.on = {}; c.getContext = x => (x === "webgl2" ? (made.push(c), gl) : two(x)); c.addEventListener = (n, f) => { c.on[n] = f; }; }
        return c;
    };
    g.WebGL2RenderingContext = class {};
    Object.assign(gl, { createProgram: () => ({}), createVertexArray: () => ({}), createShader: () => ({}), getProgramParameter: () => true, getUniformLocation: (p, n) => n, drawArrays: (k, from, n) => (n === 4 ? log.dabs : log.ends).push({ ...gl.u, b: gl.u.b && Array.from(gl.u.b), n }) });
    for (const n of ["shaderSource", "compileShader", "attachShader", "linkProgram", "useProgram", "blendFunc", "bindFramebuffer", "activeTexture", "bindSampler", "bindTexture", "texParameteri", "copyTexImage2D", "copyTexSubImage2D", "uniform1i", "uniform1f", "uniform2f", "viewport", "disable"]) gl[n] = () => {};
    gl.createTexture = () => ({});
    gl.bindVertexArray = v => { gl.vao = v; };
    gl.uniform4fv = (n, v) => { gl.u = { ...gl.u, [n]: v }; };
    let frame = null;
    const engine = { createVisualizer: () => {
        const r = { audio: { timeArrayL: new Float32Array(2), timeArrayR: new Float32Array(2) }, audioLevels: { val: [1, 1, 1], att: [1, 1, 1], updateAudioLevels(v) { this.val = v.slice(); this.att = v.slice(); } }, basicWaveform: { drawBasicWaveform() { log.lines++; } }, prevWarpShader: { shaderProgram: "w" }, prevCompShader: { shaderProgram: "c" }, targetTexture: 1 };
        log.r = r;
        return { renderer: r, setRendererSize: (w, h, o) => { log.sizes.push([w, h]); log.mesh = o.meshWidth; },
                 loadPreset: (p, blend) => { log.loads.push([JSON.stringify(p), blend]); r.presetEquationRunner = { runFrameEquations() { this.mdVSFrame = frame = { cx: 0.5, cy: 0.5, dx: 0, dy: 0, rot: 0 }; } }; },
                 render: o => { r.presetEquationRunner.runFrameEquations({}); r.basicWaveform.drawBasicWaveform(); log.renders.push([o.elapsedTime, Array.from(o.audioLevels.timeByteArray)]); } };
    } };
    const was = g.TVScenes;
    vm.runInContext(scenesSrc, g);             // the scenes afresh: the ones above found no WebGL2
    const M = g.TVScenes[22], A = M.make(640, 360), B = M.make(640, 360), lg = canvas().getContext("2d");
    const n0 = scripts.length;
    const t0 = t;
    let i = 0;
    const step = (n, o = {}, fps = 60) => { for (const e = i + n; i < e; i++) { const s = 1000 + i / fps, beat = s * 2;
        const a = { t: s, dt: 1 / fps, beat, ph: beat % 1, bar: 4, bpm: 120, bass: 0.5, mid: 0.5, high: 0.5, kick: 0, kickNew: false, e: 0.7, hue: 0, tinted: false, run: true, u: 2, p: 0, mo: "groove", dropAge: 99, vj: true, trans: 1, ...o };
        A.draw(lg, 640, 360, a); B.draw(lg, 640, 360, a); } };
    step(3);
    const asked = scripts.slice(n0);
    assert.deepEqual(asked.map(x => x.src), ["/static/butterchurn.min.js", "/static/milkfast.js", "/static/milk.js"], "the engine and the presets, fetched once");
    g.butterchurn = engine; g.TVMilk = milk; g.TVMilkKinds = vm.runInNewContext(fs.readFileSync(new URL("../sidecar/web/milk.js", import.meta.url), "utf8") + ";self.TVMilkKinds", { self: {} });
    asked.forEach(x => x.onload());
    assert.deepEqual(net.asked, [], "no preset fetched before it is wanted");
    net.down = true;                           // the Move doesn't answer: the 2D scope meanwhile, and no storm of asking
    step(120);
    assert.ok(log.loads.length === 0 && log.renders.length === 0 && net.asked.length === 1, "it isn't there: " + net.asked.length);
    t += 1100;
    step(30);
    assert.ok(net.asked.length === 2 && net.asked[0] !== net.asked[1], "another, a second later");
    net.down = false;
    t += 3100;
    net.asked.length = 0;
    step(120);
    assert.equal(net.asked.length, 1, "the first is fetched, and nothing else yet");
    assert.equal(made.length, 1, "one engine for both decks");
    assert.ok(Math.abs(log.renders.length - 60) <= 2, "30 a second at 60 fps, once for both decks: " + log.renders.length);
    assert.deepEqual(log.sizes, [], "already the size");
    assert.equal(log.loads.length, 1);
    assert.equal(frame.cx, 0.5, "no finger: the preset's own centre");
    const wave = new Uint8Array(1024).fill(200);
    // the energy: how far the presets' bass swings with the beat (3 on it, 0.5 between, for the engine)
    const answer = (e, o) => { step(4, { e, ...o }); log.r.audioLevels.updateAudioLevels([3, 0.5, 1]); return [...log.r.audioLevels.val]; }, spread = v => v[0] - v[1];
    assert.deepEqual(answer(0.6), [3, 0.5, 1], "at 60 as the engine has it");
    assert.ok(spread(answer(0)) < 0.6 && spread(answer(0.3)) < 1.6 && spread(answer(0.3)) > 0.9, "low: it hardly answers: " + answer(0));
    assert.ok(answer(1)[0] === 4 && Math.abs(answer(1)[1] - 0.25) < 1e-9 && spread(answer(0.8)) > 2.6, "high: much more, but never past 4: " + answer(1));
    assert.deepEqual(answer(1, { noflash: true }), [3, 0.5, 1], "no flashing: no more than at 60");
    assert.ok(spread(answer(0, { noflash: true })) < 0.6);
    // the sound it measures is never cut off at the top by the energy; the wave it draws grows
    const loud = e => { step(4, { e, wave: new Uint8Array(1024).fill(228) }); const au = log.r.audio; au.timeArrayL.set([20, -100]); au.timeArrayR.set([20, -100]); log.r.audioLevels.updateAudioLevels([1, 1, 1]);
        return [log.renders.at(-1)[1][0], Math.round(au.timeArrayL[0]), Math.round(au.timeArrayR[1])]; };
    const at60 = loud(0.6), at100 = loud(1);
    assert.ok(at60[0] === at100[0] && at60[0] < 230 && at60[1] === 20 && at60[2] === -100, "at 60: " + at60);
    assert.deepEqual(at100.slice(1), [30, -128], "at 100: a half more, within its range");
    step(4, { wave, mx: 0.5, my: -0.5, mt: 1 });
    assert.ok(log.renders.at(-1)[1].every(x => x > 180), "the DSP's sound reaches it");
    assert.ok(frame.cx > 0.5 && frame.cy < 0.5 && frame.dx > 0 && frame.dy < 0, "the finger pulls it: " + JSON.stringify(frame));
    A.hit({ x: 0.5, y: 0.5, v: 1, col: 3, row: 1, t0: 1000 + i / 60 });
    const quiet = new Uint8Array(1024).fill(128), swing = w => Math.max(...w) - Math.min(...w);
    step(6, { wave: quiet });
    assert.ok(swing(log.renders.at(-1)[1]) > 30, "a pad kicks the sound");
    step(60 * 160);                            // 160 s at 120 bpm: a 32-bar line every 64 s
    const n1 = log.loads.length;
    assert.ok(n1 === 3 || n1 === 4, "a new preset every 32 bars: " + n1);
    assert.equal(new Set(log.loads.map(x => x[0])).size, n1, "each another one");
    assert.ok(log.loads[1][1] > 1, "dissolving");
    assert.equal(log.freed, 2 * n1, "the old shaders freed");
    step(60 * 70, { mo: "build" });
    assert.equal(log.loads.length, n1, "none in a build");
    step(5, { mo: "drop", dropAge: 0.05 });
    assert.ok(log.loads.length === n1 + 1 && log.loads.at(-1)[1] === 0, "a cut on the drop, once");
    step(60 * 20, { mo: "groove" });
    step(5, { mo: "drop", dropAge: 0.05 });
    assert.equal(log.loads.length, n1 + 1, "another drop soon after: the preset is new itself, and stays");
    {   // one preset gives way to the next as a scene does: the old one's last picture, over the new one, which starts at once
        const real = g.TVChange, calm = g.TVChangeCalm, seen = [], names = g.TVChanges, n = log.loads.length, pick = k => ({ mo: "groove", milk: milk[k].id });
        assert.ok(names.length > 40, "the page has the changes: " + names.length);
        g.TVChange = (how, c, from, to, p) => { seen.push([how, p, from !== to]); return true; };
        const how = names.indexOf("Plasma");
        step(60 * 8, { ...pick(21), trans: how + 1 });
        assert.ok(log.loads.length === n + 1 && log.loads.at(-1)[1] === 0, "the engine doesn't dissolve as well");
        assert.ok(seen.length > 20 && seen.every(x => x[0] === how && x[2]), "the one the player chose: " + seen.length);
        assert.ok(seen[0][1] < 0.1 && seen.at(-1)[1] > 0.9 && seen.every((x, k) => !k || x[1] >= seen[k - 1][1]), "from the old to the new");
        const n2 = seen.length;
        step(60 * 5, { ...pick(21), trans: how + 1 });
        assert.equal(seen.length, n2, "and it is over");
        step(60 * 8, { ...pick(22), trans: 1 });
        assert.ok(seen.length === n2 && log.loads.at(-1)[1] > 0, "or the engine's own dissolve");
        seen.length = 0;
        const flash = names.indexOf("Moire");
        assert.ok(flash > 0 && calm(flash) !== flash && calm(how) === how);
        step(60 * 8, { ...pick(24), trans: flash + 1, noflash: true });
        assert.ok(seen.length && seen.every(x => x[0] === calm(flash)), "no flashing: a calm one for one that flashes");
        for (const x of vm.runInContext("TVScenes[22].soft", g)) assert.ok(names.includes(x), "a change of that name: " + x);
        g.TVChange = real;
        step(60 * 40, { milk: "" });
    }
    {   // no Virtual VJ: the one that is on stays, drop or not, and after another scene; one asked for comes, and stays
        const n = log.loads.length, id = g.TVMilkId();
        step(60 * 200, { vj: false });
        step(5, { vj: false, mo: "drop", dropAge: 0.05 });
        i += 60 * 20;
        step(60, { vj: false });
        assert.ok(log.loads.length === n && g.TVMilkId() === id, "by hand it doesn't change by itself");
        step(5, { vj: false, milkSkip: 0 }); step(5, { vj: false, milkSkip: 1 });
        assert.ok(log.loads.length === n + 1 && g.TVMilkId() !== id, "another, asked for");
        step(60 * 200, { vj: false, milkSkip: 1 });
        assert.equal(log.loads.length, n + 1, "and that one stays");
    }
    step(10, { p: 1 });
    assert.equal(log.loads.at(-1)[0], milk.at(-1).preset, "the scene knob picks");
    step(10, { p: 1, milkFrom: "keep", milkKeep: [milk[2].id, milk[6].id] });
    assert.equal(log.loads.at(-1)[0], milk[6].preset, "among those that may play");
    step(10, { p: 1, milk: milk[3].id, milkFrom: "keep", milkKeep: [milk[2].id] });
    assert.ok(log.loads.at(-1)[0] === milk[3].preset && g.TVMilkId() === milk[3].id, "the phone page's pick comes first, kept or not");
    const n2 = log.loads.length;
    step(60 * 40, { milk: milk[3].id });
    assert.equal(log.loads.length, n2, "and stays");
    {   // a knob turned through them: one is fetched at a time, and the last one asked for is the one that comes
        net.wait = true;
        net.asked.length = 0;
        const n = log.loads.length;
        const far = milk.filter(p => !net.ever.has("/static/milk/" + p.id + ".json")).slice(0, 40), last = far.at(-1);
        for (const p of far) step(2, { milk: p.id });
        assert.equal(net.asked.length, 1, "one at a time: " + net.asked.length);
        assert.equal(log.loads.length, n, "the old one plays on meanwhile");
        net.later.shift()();
        step(2, { milk: last.id });
        assert.equal(net.asked.at(-1), "/static/milk/" + last.id + ".json");
        net.later.shift()();
        net.wait = false;
        step(4, { milk: last.id });
        assert.ok(log.loads.length === n + 1 && g.TVMilkId() === last.id && net.asked.length === 2, "only the last: " + net.asked.length);
    }
    {   // only one kind, or only the kept ones, when none is picked
        const kind = milk.find(p => p.id === g.TVMilkId()).kind, other = milk.find(p => p.kind !== kind).kind, keep = [milk[7].id, milk[9].id], nokeep = [];
        const at = () => milk.find(p => p.id === g.TVMilkId());
        step(10, { milkFrom: other.toLowerCase(), milkKeep: keep });
        assert.equal(at().kind, other, "another kind wanted: it goes at once, for one of those");
        for (let k = 1; k <= 12; k++) { step(4, { milkFrom: other.toLowerCase(), milkKeep: keep, milkSkip: 700 + k }); assert.equal(at().kind, other); }
        step(10, { milkFrom: "keep", milkKeep: keep, milkSkip: 712 });
        const seen = new Set();
        for (let k = 1; k <= 6; k++) { step(4, { milkFrom: "keep", milkKeep: keep, milkSkip: 720 + k }); seen.add(at().id); }
        assert.deepEqual([...seen].sort(), [...keep].sort(), "the two kept, in turn");
        const n = log.loads.length;
        step(60 * 200, { milkFrom: "keep", milkKeep: nokeep, milkSkip: 726 });
        assert.ok(log.loads.length > n + 1, "none kept: any of them");
    }
    const only = { milkFrom: "keep", milkKeep: [milk[5].id] };
    step(10, only);
    assert.equal(g.TVMilkId(), milk[5].id, "in turn, one no longer kept goes at once, for one that is");
    step(60 * 80, only);
    assert.equal(g.TVMilkId(), milk[5].id);
    // asked for another: one that suits the music (m: how busy it is), never one that flickers with no flashing on
    milk.forEach((p, k) => { p.m = k % 10 / 10; p.f = k % 3 === 0 ? 1 : 0; });
    step(5, { milkSkip: 0 });                  // (what it was when the page came: not an asking)
    const at = () => milk.find(p => p.id === g.TVMilkId());
    for (const [mood, ok] of [[0.05, m => m < 0.35], [0.9, m => m > 0.65]]) for (let k = 1; k <= 6; k++) {
        const n = log.loads.length;
        step(5, { mood, noflash: true, milkSkip: k + mood * 100 });
        assert.ok(log.loads.length === n + 1 && ok(at().m) && !at().f, "mood " + mood + ": " + at().m + " " + at().f);
    }
    {
        const n = log.loads.length;
        step(60, { milkSkip: 96 });
        assert.ok(log.loads.length <= n + 1, "once each time it is asked");
        const seen = [];
        for (let k = 0; k < 60; k++) { step(3, { mood: 0.5, milkSkip: 1000 + k }); seen.push(g.TVMilkId()); }
        assert.equal(new Set(seen).size, 60, "none again before most of the others");
    }
    // keeping up: fewer pixels when that helps, and back when there is room; if it doesn't help, the size stays and the grid is coarser
    {
        let s = 5000;
        const size = () => made[0].width, run = (secs, ms) => { for (const e = s + secs; s < e;) { const dt = ms() / 1000; s += dt;
            A.draw(lg, 640, 360, { t: s, dt, beat: 0, ph: 0, bar: 4, bpm: 120, bass: 0.5, mid: 0.5, high: 0.5, kick: 0, kickNew: false, e: 0.7, hue: 0, tinted: false, run: true, u: 2, p: 0, mo: "groove", dropAge: 99, milk: milk[3].id }); } };
        run(5, () => 33.4);
        assert.equal(size(), 640);
        run(8, () => size() > 520 ? 50 : 34);
        assert.equal(size(), 512, "too many pixels: a size down");
        assert.ok(log.mesh !== 24, "the grid as it was");
        run(60, () => 33.4);
        assert.equal(size(), 640, "room again: back up");
        const n = log.sizes.length;
        run(50, () => 50);
        assert.equal(size(), 640, "fewer pixels didn't help: the size it was");
        assert.equal(log.mesh, 24, "a coarser grid");
        assert.ok(log.sizes.length - n <= 3, "and no hunting: " + (log.sizes.length - n));
    }
    const before = log.renders.length;
    made[0].on.webglcontextlost({ preventDefault() {} });
    step(30);
    assert.equal(log.renders.length, before, "the GPU lost: drawn in 2D");
    assert.match(g.TVMilkNote(), /GPU lost/);
    t += 11000;
    const F = { ahead: [], loads: [], built: false };
    g.TVMilkFast = () => ({ ahead: id => { if (F.ahead.at(-1) !== id) F.ahead.push(id); }, step() {}, ready: id => F.built && id === F.ahead.at(-1), load: (id, text, blend) => { F.loads.push([id, blend]); engineLoad(JSON.parse(text), blend); } });
    let engineLoad = null;
    const make = engine.createVisualizer;
    engine.createVisualizer = () => { const v = make(); engineLoad = v.loadPreset; return v; };
    step(30);
    assert.ok(made.length === 2 && log.renders.length > before, "and the engine again after a while");
    // with milkfast.js: the next preset is built while this one plays, and one asked for comes when it is built, or after 0.7 s
    const base = { mood: 0.5, milkSkip: 5000 };
    step(60 * 5, base);
    let n3 = F.loads.length;
    assert.equal(F.ahead.length, 1, "the next, chosen early: " + F.ahead);
    F.built = true;
    step(60 * 100, base);
    assert.ok(F.loads.length > n3 && F.loads[n3][0] === F.ahead[0], "and that is the one that comes in");
    F.built = false;
    n3 = F.loads.length;
    step(20, { ...base, milk: milk[7].id });
    assert.ok(F.loads.length === n3 && F.ahead.at(-1) === milk[7].id, "one asked for: being built, the old one still on");
    F.built = true;
    step(4, { ...base, milk: milk[7].id });
    assert.deepEqual([F.loads.length, F.loads.at(-1)[0]], [n3 + 1, milk[7].id], "built: there it is");
    {   // one lined up (sidecar/cue.go): built meanwhile; the one on stays, and the show's next waits
        const on = { ...base, milk: milk[7].id, milkCue: milk[30].id }, n = F.loads.length;
        step(60 * 5, on);
        assert.ok(F.ahead.at(-1) === milk[30].id && F.loads.length === n && g.TVMilkId() === milk[7].id, "built, not shown");
        step(60 * 3, { ...base, milk: milk[7].id });
        // to and fro between two (Cut): the one that leaves is kept whole, and comes back without being built again, with its own picture
        const r = log.r, real = engineLoad, keep = Object.keys(r), sh = n => ({ shaderProgram: "p" + n, timeLoc: "t" + n, positions: 1 });
        let made = 0, dropped = [];
        const del = gl.deleteProgram, tex = gl.deleteTexture;
        gl.deleteProgram = p => dropped.push(p); gl.deleteTexture = x => dropped.push(x.n);
        gl.createTexture = () => ({ n: "tex" + ++made }); gl.framebufferTexture2D = (a, b, c, x) => { r.bound = x; };
        Object.assign(r, { warpShader: sh("w7"), compShader: sh("c7"), prevWarpShader: sh("w0"), prevCompShader: sh("c0"), preset: "7", regVars: { of: 7 }, numBlurPasses: 1, targetTexture: { n: "tex0" }, texsizeX: 640, texsizeY: 360,
            resampleShader: { renderQuadTexture(x) { r.copied = x.n; } }, bindFrameBufferTexture(f, x) { r.bound = x; }, bindFrambufferAndSetViewport() {} });
        engineLoad = (p, blend) => {           // (as the engine does: the two shaders change places, and the new one is made in the old one's)
            real(p, blend);
            r.blending = true;
            [r.warpShader, r.prevWarpShader, r.compShader, r.prevCompShader] = [r.prevWarpShader, r.warpShader, r.prevCompShader, r.compShader];
            const k = ++made; Object.assign(r.warpShader, sh("w" + k)); Object.assign(r.compShader, sh("c" + k));
            r.preset = "new" + k; r.regVars = { of: k }; r.numBlurPasses = 0;
        };
        const state = () => [g.TVMilkId(), r.warpShader.shaderProgram, r.compShader.timeLoc, r.preset, r.regVars.of, r.numBlurPasses, r.targetTexture.n], eq7 = r.presetEquationRunner, s7 = state();
        F.built = true;
        const X = { ...base, milk: milk[7].id, milkCue: milk[30].id, milkHow: -1 }, Y = { ...base, milk: milk[30].id, milkCue: milk[7].id, milkHow: -1 };
        step(4, Y);
        const s30 = state(), eq30 = r.presetEquationRunner, loads = F.loads.length;
        assert.ok(F.loads.at(-1)[0] === milk[30].id && F.loads.at(-1)[1] === 0 && loads === n + 1, "a cut, not a dissolve");
        assert.ok(r.copied === "tex0" && s30[6] !== "tex0" && eq30 !== eq7, "it starts from a copy of the old one's picture");
        assert.deepEqual(dropped.splice(0), ["pw0", "pc0"], "only what neither needs is freed");
        for (let k = 0; k < 6; k++) {
            step(4, k % 2 ? Y : X);
            assert.deepEqual([state(), r.presetEquationRunner === (k % 2 ? eq30 : eq7), r.bound.n, r.blending], [k % 2 ? s30 : s7, true, (k % 2 ? s30 : s7)[6], false], "cut " + k);
        }
        assert.ok(F.loads.length === loads && !dropped.length, "nothing built, nothing freed");
        const seen = [], change = g.TVChange;
        g.TVChange = (how, c, from, to, p) => { seen.push(how); return true; };
        step(30, { ...X, milkHow: 5 });
        g.TVChange = change;
        assert.ok(g.TVMilkId() === milk[7].id && seen.length > 5 && seen.every(x => x === 4) && F.loads.length === loads, "Fade, with the change picked: " + seen);
        step(4, { ...base, milk: milk[7].id });
        assert.deepEqual(dropped.splice(0), [s30[1], s30[2].replace("t", "p"), s30[6]], "nothing lined up any more: the one kept is freed");
        step(4, X); step(4, Y);
        assert.equal(F.loads.length, loads + 1, "and is built again if it is wanted");
        dropped.length = 0;
        engineLoad = real; gl.deleteProgram = del; gl.deleteTexture = tex; gl.createTexture = () => ({});
        F.built = false;
        step(60 * 5, { ...base, milk: milk[7].id });
        for (const k of Object.keys(r)) if (!keep.includes(k)) delete r[k];
        F.built = true; step(60, { ...base, milk: milk[7].id });
        assert.equal(g.TVMilkId(), milk[7].id);
    }
    F.built = false;
    step(20, { ...base, milk: milk[8].id });
    assert.equal(g.TVMilkId(), milk[7].id);
    step(40, { ...base, milk: milk[8].id });
    assert.equal(g.TVMilkId(), milk[8].id, "never built: after 0.7 s all the same");
    step(10, { ...base, milkSkip: 5001 });
    assert.equal(g.TVMilkId(), milk[8].id);
    F.built = true;
    step(4, { ...base, milkSkip: 5001 });
    assert.ok(g.TVMilkId() !== milk[8].id && g.TVMilkId() === F.ahead.at(-1), "another, asked for on the pad");
    const hold = { ...base, milkSkip: 5001, milk: milk[9].id };
    step(60, hold);
    // the Move's pads: held, they paint where they are in their colour, and pull like the finger; let go, they stop
    step(30, hold);
    assert.ok(log.lines > 0 && !log.dabs.length, "the preset's own line is drawn, and nothing painted with no pad held");
    assert.ok(!log.ends.length, "and no pass over the finished picture");
    const top = { x: 0.9375, y: 0.125, col: 0, v: 1 };
    step(2, { ...hold, padNew: [{ ...top, from: null }] });
    step(20, { ...hold, pads: [top] });
    const dab = log.dabs.at(-1);
    assert.ok(Math.abs(dab.d[0] - 0.875) < 1e-6 && Math.abs(dab.d[1] - 0.75) < 1e-6, "where the pad is, up the right way: " + dab.d);
    assert.ok(dab.c[0] === 1 && dab.c[1] < 0.01 && dab.c[3] < 0.5, "red, and mixed in, not solid: " + dab.c);
    assert.ok(log.dabs[0].c[3] > dab.c[3], "stronger as it lands");
    assert.equal(gl.vao, null, "the engine's vertex state left as it was");
    assert.ok(frame.cx > 0.6 && frame.cy < 0.45, "it pulls the picture: " + JSON.stringify(frame));
    step(120, hold);
    // the finished picture bends under it, more as it is held, wobbles back when let go, and then costs nothing
    {
        const z = log.ends.map(x => x.b[2]), n = log.ends.length;
        assert.ok(log.ends.every(x => x.n === 6 * 64 * 36 && x.b.length === 24), "the bend's own draw");
        assert.ok(Math.abs(log.ends[0].b[0] - 0.9375) < 1e-6 && Math.abs(log.ends[0].b[1] - 0.875) < 1e-6, "where the pad is: " + log.ends[0].b);
        assert.ok(Math.max(...z) > 0.6 && Math.max(...z) <= 0.85 && Math.min(...z) < -0.02, "in, and a wobble back: " + z.map(x => x.toFixed(2)));
        step(60, hold);
        assert.ok(log.ends.length === n && n < 60, "over in a second or so: " + n);
    }
    const nd = log.dabs.length;
    step(30, hold);
    assert.ok(log.dabs.length === nd && Math.abs(frame.cx - 0.5) < 0.01, "let go: all over");
    // the show's own playing: a whole stroke, followed to its end, once for both decks; and the same in Ink
    {
        const path = Array.from({ length: 17 }, (_, k) => [0.1 + 0.05 * k, 0.2]), h = { x: 0.1, y: 0.2, v: 0.8, col: 0, row: 0, live: false, path, len: 1 };
        step(150, hold);
        const n0 = log.dabs.length;
        A.hit(h); B.hit(h);
        step(80, hold);
        const p = log.dabs.slice(n0).map(x => x.d);
        assert.ok(p.length >= 28 && p.length <= 32, "a second of it at 30 a second, one finger: " + p.length);
        assert.ok(p[0][0] < -0.7 && p.at(-1)[0] > 0.7 && p.every((d, j) => Math.abs(d[1] - 0.6) < 0.01 && (!j || d[0] > p[j - 1][0])), "along its way, unbroken: " + p.map(d => d[0].toFixed(2)));
        // its taps (sidecar/taps.go): a fingertip where each lands, as a pad's
        const n1 = log.dabs.length, tap = x => ({ x, y: 0.625, v: 0.7, col: Math.floor(x * 8), row: 2, live: false, tap: true, len: 0 }), two = [tap(0.1875), tap(0.8125)];
        two.forEach(q => { A.hit(q); B.hit(q); });
        step(30, hold);
        const at = log.dabs.slice(n1).map(x => x.d[0].toFixed(3));
        assert.ok(at.length >= 6 && at.length <= 10 && at.filter(x => x === "-0.625").length === at.length / 2 && at.filter(x => x === "0.625").length === at.length / 2, "two taps, mirrored: " + at);
        const I = g.TVScenes[23].make(640, 360);
        I.hit(h);
        I.draw(lg, 640, 360, { t: 1, dt: 1 / 60, beat: 0, ph: 0, bar: 4, bpm: 120, bass: 0.5, mid: 0.5, high: 0.5, kick: 0, kickNew: false, e: 0.7, hue: 0, run: true, u: 2, p: 0 });
        const from = log.dabs.length;
        step(60, hold);
        assert.equal(log.dabs.length, from, "and then the finger is up");
    }
    engine.createVisualizer = make;
    delete g.TVMilkFast;
    made[1].on.webglcontextlost({ preventDefault() {} });
    g.document.createElement = oldEl;
    delete g.WebGL2RenderingContext;
    g.TVScenes = was;
    t = t0;                                    // (the page itself didn't sit through that)
}
if (PART === "scenes") { console.log("page (scenes): ok"); process.exit(0); }

// the Move's pads as fingers: a hit reaches the scene once, at once; held for as long as it is; a quick tap that was
// over before the page heard of it still counts; a hit soon after another slides from it; ones from before don't
{
    const sc = g.TVScenes[0], make = sc.make, got = { n: [], held: [] };
    const look = o => ({ a: 0, b: 1, xf: 0, mode: 0, hue: 0, energy: 60, trails: 0, kal: 0, param: 0, ...o });
    sc.make = function () { const o = make.apply(this, arguments), draw = o.draw; o.draw = function (c, W, H, a) { got.n.push(...a.padNew); got.held = a.pads; return draw.apply(o, arguments); }; return o; };
    const t1 = p => send("t", { x: 500, y: 500, on: false, at: server(), p });
    send("state", { ...state, look: look({ a: 1, b: 2 }) });
    await run(200);
    send("state", { ...state, look: look({ a: 0, b: 1 }) });
    await run(200);
    t1();                                      // (the service says where they are as the page comes)
    t1([[31, 100, 1, 127]]);
    await run(100);
    assert.ok(got.n.length === 1 && got.n[0].x === 0.9375 && got.n[0].y === 0.125 && got.n[0].v === 1 && !got.n[0].from, "top right, once: " + JSON.stringify(got));
    assert.ok(got.held.length === 1 && Math.abs(got.held[0].v - 100 / 127) < 1e-9, "and held");
    t1([[31, 0, 1, 127], [0, 0, 1, 60]]);
    await run(100);
    assert.ok(got.n.length === 2 && got.n[1].y === 0.875 && got.n[1].from.x === 0.9375 && !got.held.length, "a tap already over, slid to: " + JSON.stringify(got));
    t1();
    await run(600);
    t1([[0, 90, 2, 90]]);
    await run(100);
    assert.ok(got.n.length === 3 && !got.n[2].from, "a while later: no slide");
    send("state", { ...state, noflash: true, look: look({ a: 0, b: 1 }) });
    await run(100);
    assert.ok(Math.abs(got.held[0].v - 45 / 127) < 1e-9, "no flashing: half as strong");
    t1();
    sc.make = make;
    send("state", { ...state, look: look({ a: 1, b: 2 }) });
    await run(200);
}

// the sound itself reaches the scene when its time comes (the frame's own, and the buffer's 20-80 ms), and not once it is old
{
    let got = "none";
    const sc = scenes[22], make = sc.make;
    sc.make = () => ({ draw: (lg, W, H, a) => { got = a.wave; } });
    send("state", { ...state, open: true, look: { a: 22, b: 0, xf: 0, mode: 0, hue: 0, energy: 60, trails: 0, kal: 0, param: 0 } });
    await run(100);
    assert.equal(got, null, "nothing sent yet");
    send("w", { at: t + serverOffset + 140, v: Buffer.from(new Uint8Array(1024).fill(77)).toString("base64") });
    await run(120);
    assert.equal(got, null, "not before its time");
    await run(120);
    assert.ok(got && got.length === 1024 && got[0] === 77 && got[1023] === 77);
    await run(600);
    assert.equal(got, null, "no sound for a while: the scene makes its own");
    sc.make = make;
}

// how late the sound shows: the levels as far behind as the link needs, no more; a kick as soon as it is heard, and
// on a steady beat when it is due, once, ahead by the TV's lag. A kick that stops is one pulse too many, not more
{
    const before = state, sc = scenes[22], make = sc.make, look = { a: 22, b: 0, xf: 0, mode: 0, hue: 0, energy: 60, trails: 0, kal: 0, param: 0 };
    let struck = [], n = 0, gap = 20, has = () => true, fed = Math.ceil(server() / 10) * 10, off = 12, per = 500, b0 = 0;
    send("state", { ...state, look: { ...look, a: 1 } });   // (so the deck makes its scene again)
    await run(100);
    sc.make = () => ({ draw: (lg, W, H, a) => { if (a.kickNew) struck.push(server()); } });
    // frames 100 a second, sent every `gap` ms, 10 ms on the way; a kick on each beat that `has` one, `off` ms after it
    const play = async ms => {
        for (const end = t + ms; t < end;) {
            const l = [];
            for (; Math.ceil(fed / gap) * gap + 10 <= server(); fed += 10) {
                const i = Math.floor((fed - b0 - off) / per);
                if (fed - 10 < b0 + off + i * per && has(i)) n++;
                l.push([fed, 100, 100, 100, n, 150, 0]);
            }
            if (l.length) send("f", l);
            await run(1);
        }
    };
    const behind = () => +/sound (\d+) ms behind/.exec(hud.textContent)[1];
    // each kick drawn: how long after its beat (ms), and which beat
    const seen = () => struck.map(s => { const i = Math.round((s - b0 - 30) / per); return [i, s - b0 - i * per]; });
    const once = l => assert.equal(new Set(l.map(x => x[0])).size, l.length, "each beat once: " + JSON.stringify(l));
    const go = async o => { state = { ...state, open: true, screen: 2, look, ...o }; send("state", state); await play(50); };

    await go({ grid: { run: false, b0: 0, bpm: 120 }, delay: 0 });
    await play(9000);
    assert.ok(behind() >= 20 && behind() <= 45, "a good link: under 45 ms behind, not 80: " + behind());
    assert.match(hud.textContent, /kicks as heard/);
    struck = [];
    await play(4000);
    let l = seen();
    once(l);
    assert.ok(l.length >= 7 && l.every(x => x[1] > off && x[1] < off + 75), "no beat known: drawn once heard, no buffer: " + l.map(x => x[1].toFixed(0)));
    gap = 80;
    await play(5000);
    assert.ok(behind() > 50 && behind() <= 80, "a poor link: more, so the picture moves evenly: " + behind());
    gap = 300;
    await play(5000);
    assert.equal(behind(), 80, "never more than 80");
    gap = 20;
    await play(9000);
    assert.ok(behind() < 45, "and back: " + behind());

    // Move's beat: after a bar of kicks they are drawn when they are due
    b0 = 0;
    await go({ grid: { run: true, b0: 0, bpm: 120 } });
    await play(3500);
    struck = [];
    await play(4000);
    l = seen();
    once(l);
    assert.ok(l.length >= 7 && l.every(x => x[1] >= off - 1 && x[1] < off + 36), "on time, a frame at most: " + l.map(x => x[1].toFixed(0)));
    assert.match(hud.textContent, /kicks on time/);
    await go({ delay: 120 });
    await play(1000);
    struck = [];
    await play(4000);
    l = seen().map(([i, d]) => d > per / 2 ? [i + 1, d - per] : [i, d]);
    once(l);
    assert.ok(l.length >= 7 && l.every(x => x[1] >= off - 121 && x[1] < off - 84), "a TV 120 ms late: drawn 120 ms ahead: " + l.map(x => x[1].toFixed(0)));

    // the kick stops: one pulse too many, then none; it comes back as heard, then on time again
    await go({ delay: 0 });
    await play(1000);
    let stop = Math.ceil(server() / per) + 2, back = stop + 8;
    has = i => i < stop || i >= back;
    struck = [];
    await play((back - 1) * per - server());
    l = seen();
    once(l);
    assert.deepEqual(l.map(x => x[0]).filter(i => i >= stop), [stop], "one pulse too many: " + JSON.stringify(l));
    struck = [];
    await play(4500);
    l = seen();
    once(l);
    assert.equal(l[0][0], back, "back with the first kick");
    assert.ok(l.slice(-3).every(x => x[1] < off + 36), "on time again: " + l.map(x => x[1].toFixed(0)));

    // a kick on 1 and 3 only: nothing on 2 and 4; and one off the beat is drawn as heard
    has = i => i % 2 === 0;
    await play(6000);
    struck = [];
    await play(6000);
    l = seen();
    once(l);
    assert.ok(l.length >= 5 && l.every(x => x[0] % 2 === 0 && x[1] >= off - 1 && x[1] < off + 36), "1 and 3, on time: " + JSON.stringify(l));

    // the beat heard in the music counts as well; a grid that starts again doesn't stop them
    has = () => true;
    b0 = 170;
    per = 60000 / 97;
    await go({ grid: { run: false, b0: 0, bpm: 120 }, heard: { run: true, b0, bpm: 97 } });
    await play(5000);
    struck = [];
    await play(4000);
    l = seen();
    once(l);
    assert.ok(l.length >= 6 && l.every(x => x[1] >= off - 1 && x[1] < off + 46), "the heard beat: on time: " + l.map(x => x[1].toFixed(0)));
    b0 = Math.ceil(server() / 10) * 10;
    per = 500;
    await go({ grid: { run: true, b0, bpm: 120 }, heard: { run: false, b0: 0, bpm: 0 } });
    await play(4000);
    struck = [];
    await play(2000);
    l = seen();
    assert.ok(l.length >= 3 && l.every(x => x[1] < off + 36), "started again: on time: " + l.map(x => x[1].toFixed(0)));
    sc.make = make;
    state = before;
    send("state", state);
    await run(300);
}

// following Move's tracks: a light for each that is heard, in its colour, and the lean to the selected or soloed one
{
    const lights = () => [...new Set(draws.stops.filter(c => /,62%,/.test(c)).map(c => +/^hsla\((\d+)/.exec(c)[1]))].sort((x, y) => x - y);
    const leans = () => [...new Set(draws.main.map(x => x[0]).filter(c => /^hsl\(/.test(c)))];
    const at = async (follow, tracks) => { send("state", { ...state, open: true, follow, tracks, look: { a: 13, b: 0, xf: 0, mode: 0, hue: 0, energy: 60, trails: 0, kal: 0, param: 0 } });
        await run(3000); draws.stops.length = draws.main.length = 0; await run(200); };
    const col = [14, 22, 19, 26], all = [100, 100, 100, 100];                      // red, blue, green, pink
    await at(0, { lv: all, col, sel: 0, root: 0 });
    assert.ok(!lights().length && !leans().length, "off: nothing");
    await at(1, null);
    assert.ok(!lights().length, "not told yet: nothing");
    await at(1, { lv: all, col, sel: 0, root: 0 });
    assert.deepEqual(lights(), [0, 101, 200, 313], "four lights, their colours: " + lights());
    assert.deepEqual(leans(), ["hsl(0,79%,50%)"], "leaning to the selected track's");
    await at(1, { lv: [0, 0, 100, 0], col, sel: 0, root: 0 });
    assert.deepEqual(lights(), [101], "a solo: only that light");
    assert.match(leans().at(-1), /^hsl\(10[01],/, "and its colour");
    await at(2, { lv: [100, 100, 0, 100], col, sel: 0, root: 7 });
    assert.deepEqual(lights(), [0, 200, 313], "a mute: its light is out");
    assert.match(leans().at(-1), /^hsl\((29|30),/, "G: a fifth from C, 30 degrees: " + leans());
    send("state", state);
    await run(100);
}

// no flashing: nothing white, the pad's strobe and the drop with a show too; the flash test shows only its number
{
    const look = { a: 13, b: 0, xf: 0, mode: 0, hue: 0, energy: 100, trails: 0, kal: 0, param: 0, show: 1 };
    const grid = { run: true, b0: server(), bpm: 128 };
    const white = async noflash => {
        send("state", { ...state, open: true, noflash, look, grid, fx: { strobe: true } });
        await run(300);
        draws.main.length = 0;
        send("m", { s: "drop", p: 0, r: 0, i: 1, drop: server(), at: server() });
        await run(3000);
        return draws.main.filter(x => x[0] === "#fff").length;
    };
    assert.ok(await white(false) > 0, "(it does flash otherwise)");
    assert.equal(await white(true), 0, "no flashing: nothing white");
    send("state", { ...state, open: true, noflash: true, look, grid, flash: true });
    draws.main.length = 0;
    await run(1000);
    assert.ok(!draws.main.some(x => x[0] === "#fff") && /^[1-4]$/.test(big.textContent), "the flash test: the number alone");
    send("m", { s: "groove", p: 0, r: 0, i: 0.75, drop: 0, at: server() });
    send("state", state);
    await run(300);
}

// the strobe a player opted in to: club speeds on the beat, by the screen's refresh and not the picture's 30 a second,
// each flash as long as the next and none run together; the safe one never over 3 a second; the room is told
{
    const was = g.location.search, look = { a: 13, b: 0, xf: 0, mode: 0, hue: 0, energy: 60, trails: 0, kal: 0, param: 0, show: 0 };
    const set = (rate, o) => ({ rate, hz: 30, colour: 0, shape: 0, pattern: 0, length: 35, level: 100, fast: true, ...o }), safe = o => set(0, { fast: false, ...o });
    const go = o => send("state", { ...state, open: true, noflash: false, strobe: safe(), look, grid: { run: true, b0: server(), bpm: 130 }, ...o });
    const flashes = async (o, ms = 3000) => {           // the screen, refresh by refresh: how long each flash and each gap is
        go({ fx: { strobe: true }, ...o });
        await run(100);
        const on = [], gaps = [], drawn = [];
        let was = null, len = 0, al = 0;
        for (let i = 0; i < ms * 60 / 1000; i++) {
            await run(1000 / 60 - 1e-3);
            const w = main.lit.length > 0;                  // (what was painted on the picture since it was drawn)
            if (w) { al = main.white; if (!was) drawn.push(main.lit.slice()); }
            if (w === was) len++;
            else { if (was !== null) (was ? on : gaps).push(len); was = w; len = 1; }
        }
        return { n: on.length / (ms / 1000), on: on.slice(1), gaps: gaps.slice(1), al, drawn };
    };
    const near = (r, want, what) => assert.ok(Math.abs(r.n - want) <= 0.7, `${what}: ${want.toFixed(1)} a second, not ${r.n.toFixed(1)}`);
    const even = (r, n, what) => assert.ok(r.on.every(x => x === n) && r.gaps.every(x => x >= 1), `${what}: each ${n} refreshes long: ${r.on} / ${r.gaps}`);
    go({});
    await run(9000);
    assert.equal(note.textContent, "", "the safe one: nothing to say");
    let r = await flashes({});
    assert.ok(r.n <= 3 && r.n >= 1.9, "safe: quarters at 130 bpm: " + r.n);
    for (const slow of [false, true]) {
        g.location.search = slow ? "?tv=abc&fps=30" : "?tv=abc";
        const what = slow ? "at 30 pictures a second: " : "";
        if (slow) await run(5000);                      // (it goes back to 30 at the next look at how it does)
        go({ strobe: set(4) });
        await run(200);
        assert.equal(note.textContent, "Fast strobe lighting in use", "the room is told");
        r = await flashes({ strobe: set(4) });
        near(r, 130 / 60 * 4, what + "16ths");
        if (!slow) even(r, 2, "16ths");
        r = await flashes({ strobe: set(6) });
        if (slow) assert.ok(r.n <= 15.1 && r.n > 10 && r.gaps.every(x => x >= 2), "32nds as far as 30 a second goes: " + r.n);
        else { near(r, 130 / 60 * 8, "32nds"); even(r, 1, "32nds"); }
        if (slow) continue;
        near(await flashes({ strobe: set(6), grid: { run: true, b0: server(), bpm: 200 } }), 200 / 60 * 6, "32nds at 200 bpm would be 27 a second: 16th triplets");
        near(await flashes({ strobe: set(1, { level: 40 }) }), 130 / 60, "quarters");
        r = await flashes({ strobe: set(2, { level: 40 }) });
        assert.ok(Math.abs(r.al - 0.4) < 1e-9, "as bright as it is set: " + r.al);
        near(r, 130 / 60 * 2, "8ths");
        // over a frozen picture too, which isn't left white
        r = await flashes({ strobe: set(4), fx: { strobe: true, freeze: true } });
        near(r, 130 / 60 * 4, "over a frozen picture");
        for (let i = 0; i < 20 && !main.white; i++) await run(1000 / 60 - 1e-3);
        assert.ok(main.white, "(let go in a flash)");
        go({ strobe: set(4), fx: { freeze: true } });
        await run(100);
        assert.ok(!main.white, "let go: the frozen picture, not white");
        assert.equal((await flashes({ strobe: set(6), fx: { strobe: true, black: true } }, 1000)).drawn.flat().filter(x => x[0] !== "#000").length, 0, "a blackout: black");
        assert.equal((await flashes({ strobe: set(6), noflash: true }, 1000)).n, 0, "no flashing: none");
        assert.equal(note.textContent, "", "and nothing to say");
        go({ strobe: set(6), fx: {} });
        await run(200);
        assert.ok(note.textContent && !main.white, "on again: said again");
        await run(8500);
        assert.equal(note.textContent, "", "for eight seconds");

        // by Hz, whatever the beat is
        const hz = (v, o) => set(7, { hz: v, ...o }), off = async () => { go({ strobe: set(6), fx: {} }); await run(500); };
        near(await flashes({ strobe: hz(125) }), 12.5, "12.5 a second");
        await off();
        near(await flashes({ strobe: hz(250), grid: { run: false, b0: 0, bpm: 0 } }), 25, "25 a second, Move stopped");
        await off();
        // the patterns
        r = await flashes({ strobe: set(4, { pattern: 1 }) }, 4000);
        assert.ok(r.n > 130 / 60 * 2 - 0.8 && r.n < 130 / 60 * 2 + 0.8 && r.gaps.filter(x => x > 20).length >= 3, "bursts: a beat on, a beat off: " + r.n + " / " + r.gaps);
        await off();
        r = await flashes({ strobe: set(6, { pattern: 2 }) }, 4000);
        assert.ok(r.gaps[0] > 15 && r.gaps[2] > 6 && r.gaps[2] < 12 && Math.max(...r.gaps.slice(-8)) <= 4, "a build: faster and faster: " + r.gaps);
        await off();
        r = await flashes({ strobe: hz(200, { pattern: 3 }) });
        assert.ok(r.n > 7 && r.n < 15 && new Set(r.gaps).size > 2, "random: about half of them: " + r.n + " / " + r.gaps);
        await off();
        // longer and shorter flashes, but never without the picture in between
        r = await flashes({ strobe: hz(50, { length: 70 }) });
        const longer = r.on[1], full = (await flashes({ strobe: set(6, { length: 70 }) }));
        assert.ok(longer >= 6 && (await flashes({ strobe: hz(50, { length: 5 }) })).on.every(x => x === 1) && full.gaps.every(x => x >= 1), "the length: " + longer + " / " + full.gaps);
        // the colours and the shapes
        const one = async o => (await flashes({ strobe: hz(100, o) }, 1500)).drawn.slice(1);
        assert.ok((await one({ colour: 1 })).every(f => f.length === 1 && f[0][0] === "#ff1818" && f[0][5] === "source-over"), "red");
        assert.ok((await one({ colour: 6 })).every(f => f[0][0] === "#000"), "black");
        assert.equal(new Set((await one({ colour: 7 })).map(f => f[0][0])).size, 5, "the colours in turn");
        assert.ok((await one({ colour: 6, shape: 3 })).every(f => f[0][0] === "#fff" && f[0][5] === "difference"), "the negative");
        const stark = await one({ shape: 4 }), tinted = await one({ shape: 4, colour: 1, level: 100 }), ops = f => f.map(x => x[5]).join();
        assert.ok(stark.every((f, i) => ops(f).startsWith("color,color-dodge,color-burn") && (i < 1 || (f.length === 4) !== (stark[i - 1].length === 4))), "black and white, and its negative in turn: " + stark.map(ops).join(" / "));
        assert.ok(tinted.every(f => f.at(-1)[5] === "multiply" && f.at(-1)[0] === "#ff1818"), "or black and red");
        const sides = (await one({ shape: 1 })).map(f => f[0][1]);
        assert.ok(sides.every((x, i) => i < 1 || (x === 0) !== (sides[i - 1] === 0)), "the halves take turns: " + sides);
        const squares = await one({ shape: 2 });
        assert.ok(squares.every((f, i) => f.length === 9 && (i < 1 || f[0][1] !== squares[i - 1][0][1])), "nine squares, then the other nine");
        near(await flashes({ strobe: hz(15) }, 4000), 1.5, "a slow one");
        // stop motion: black, and in each flash one still, the same all through it and another in the next
        await off();
        go({ strobe: hz(60, { shape: 5, colour: 1, level: 80 }), fx: { strobe: true } });
        await run(300);
        const seen = [];
        for (let i = 0; i < 180; i++) {
            await run(1000 / 60 - 1e-3);
            const l = main.lit.map(x => x[0] + x[5]).join();
            assert.ok(l === "#000source-over" || l === "#ff1818multiply,#000source-over", "black, or a still in red and a little darker, never the moving picture: " + l);
            const k = l[1] === "0" ? 0 : main.img.copies;
            if (k !== seen.at(-1)?.[0]) seen.push([k, 0]);
            seen.at(-1)[1]++;
        }
        const stills = seen.slice(1, -1).filter(x => x[0]);
        assert.ok(stills.length >= 16 && stills.length <= 19 && seen.every((x, i) => !i || !x[0] !== !seen[i - 1][0]), "six a second, dark between: " + JSON.stringify(seen));
        assert.ok(stills.every((x, i) => x[1] >= 3 && x[1] <= 4 && (!i || x[0] === stills[i - 1][0] + 1)), "each held: " + JSON.stringify(stills));
        // the strobe alone: the colour on black, no visuals, whatever it shapes from the picture; let go, they are back
        const alone = o => ({ strobe: hz(100, o), fx: { strobe: true, only: true } });
        for (const [o, want] of [[{ colour: 1 }, 1], [{ colour: 4, shape: 4 }, 1], [{ colour: 0, shape: 5 }, 1], [{ colour: 2, shape: 1 }, 1], [{ colour: 3, shape: 2 }, 9]]) {
            await off();
            go(alone(o));
            await run(200);
            let n = 0;
            for (let i = 0; i < 90; i++) {
                await run(1000 / 60 - 1e-3);
                const [bg, ...f] = main.lit;
                assert.ok(bg && bg[0] === "#000" && bg[1] === 0 && bg[3] === main.width && bg[4] === main.height && bg[5] === "source-over", "black under it, no picture: " + JSON.stringify(main.lit));
                assert.ok(!f.length || f.length === want && f.every(x => x[0] === ["#fff", "#ff1818", "#ff9a00", "#00ff50", "#1838ff"][o.colour] && x[5] === "source-over"), JSON.stringify(o) + ": " + JSON.stringify(f));
                if (f.length) n++;
            }
            assert.ok(n > 15 && n < 60, "flashes: " + n + " refreshes of 90");
        }
        go({ strobe: hz(100, { colour: 4, shape: 1 }), fx: {} });
        await run(100);
        assert.ok(!main.lit.length, "let go: the visuals");
        r = await flashes({ strobe: hz(100, { colour: 6 }), fx: { strobe: true, only: true } }, 1500);
        assert.ok(r.drawn.slice(1).every(f => f.length === 1), "black alone would be nothing: over the picture");
        near(await flashes({ strobe: safe({ colour: 1 }), fx: { strobe: true, only: true } }), 130 / 60, "locked: the plain one");
        await off();
        go({ strobe: hz(60, { shape: 5 }), fx: { strobe: true, freeze: true } });
        await run(500);
        for (let i = 0; i < 30 && !main.lit.length; i++) await run(1000 / 60 - 1e-3);
        assert.ok(main.lit.length, "(let go in the dark)");
        go({ strobe: hz(60, { shape: 5 }), fx: { freeze: true } });
        await run(100);
        assert.ok(!main.lit.length, "let go over a frozen picture: it is back");
        // locked: white, whole, on the beat, 3 a second at most, whatever else is set, and however often it is pressed; only as bright as it is set
        for (const o of [{ rate: 7, hz: 250 }, { rate: 6, colour: 7, shape: 1, pattern: 3, level: 50 }]) {
            await off();
            r = await flashes({ strobe: safe(o) }, 4000);
            near(r, 130 / 60, "locked: " + JSON.stringify(o));
            assert.ok(r.n <= 3 && r.al === (o.level || 100) / 100 && r.drawn.every(f => f.length === 1 && f[0][0] === "#fff" && f[0][1] === 0 && f[0][3] === main.width), "white, whole: " + JSON.stringify(r.drawn[0]));
        }
        let n = 0;
        const t0 = t;
        for (let i = 0; i < 40; i++) {                  // tapped nine or ten times a second
            go({ strobe: safe(), fx: { strobe: true } });
            for (let k = 0, lit = false; k < 3; k++, await run(1000 / 60 - 1e-3)) { if (main.lit.length && !lit) n++; lit = main.lit.length > 0; }
            go({ strobe: safe(), fx: {} });
            await run(50);
        }
        assert.ok(n <= Math.floor((t - t0) / 330) + 1 && n >= 6, `tapped fast: ${n} in ${((t - t0) / 1000).toFixed(1)} s`);
    }
    g.location.search = was;
    send("state", state);
    await run(300);
}

// Web Video: YouTube's or Vimeo's own player under the canvas, which is see-through where the deck shows
{
    const WV = scenes.findIndex(x => x.name === "Web Video");
    assert.equal(WV, 21, "Web Video is scene 21 (sidecar/remote.go ytScene)");
    assert.equal(scenes.findIndex(x => x.name === "MilkDrop '01"), 22, "and MilkDrop 22 (milkScene)");
    const look = o => ({ a: WV, b: 0, xf: 0, mode: 0, hue: 0, energy: 60, trails: 0, kal: 0, param: 0, ...o });
    const at = (yt, o, more) => send("state", { ...state, open: true, yt, look: look(o), ...more });
    texts.length = 0;
    at("", {});
    await run(300);
    assert.ok(texts.some(x => /no video yet/.test(x)) && texts.some(x => /YouTube or Vimeo link on your phone/.test(x)), "with nothing set, where to set it: " + texts.slice(-3));
    assert.equal(web.children.length, 0, "no player");
    assert.equal(web.style.visibility, "hidden");

    // the scene plays the video clean: a pad and a kick draw nothing over it
    {
        const sc = scenes.find(x => x.name === "Web Video").make(640, 360), did = [];
        const g = new Proxy({}, { get: (o, k) => k in o ? o[k] : typeof k === "string" ? (...x) => did.push(k) : undefined, set: (o, k, v) => { o[k] = v; return true; } });
        sc.hit({ x: 0.5, y: 0.5, v: 1, col: 3, row: 1, t0: 0 });
        sc.draw(g, 640, 360, { t: 0.1, dt: 1 / 30, beat: 0, bar: 4, kick: 1, e: 1, hue: 0, u: 2, yt: "vimeo:1" });
        assert.deepEqual(did, ["clearRect"], "only cleared: " + did);
    }

    // Vimeo: its player, muted and looping; black over it until it says it plays, then the canvas see-through
    at("vimeo:163535912/0123abcdef", {});
    draws.clears = 0;
    await run(400);
    const f = web.children[0];
    assert.ok(f && f.tag === "iframe", "a Vimeo player");
    assert.match(f.src, /^https:\/\/player\.vimeo\.com\/video\/163535912\?h=0123abcdef&autoplay=1&muted=1&loop=1/);
    assert.equal(draws.clears, 0, "black over the player while it starts (its own icons don't show)");
    assert.equal(web.style.visibility, "visible", "(though there, under the black, so it plays)");
    const vimeo = d => onMessage({ origin: "https://player.vimeo.com", source: f.contentWindow, data: JSON.stringify(d) });
    onMessage({ origin: "https://evil.example", source: f.contentWindow, data: JSON.stringify({ event: "playing" }) });
    vimeo({ event: "ready" });
    assert.ok(f.posts.some(x => /"addEventListener".*"playing"/.test(x[0])), "it asks to hear when it plays");
    await run(300);
    assert.equal(draws.clears, 0, "another site's message changes nothing");
    vimeo({ event: "playing" });
    await run(300);
    assert.ok(draws.clears > 0, "playing: the canvas is cleared, not painted");
    assert.equal(web.style.visibility, "visible");
    assert.equal(web.style.opacity, "1.00");
    assert.equal(main.style.mixBlendMode, "normal");
    assert.ok(f.posts.some(x => x[0] === '{"method":"play"}'), "told to play: " + f.posts.map(x => x[0]));
    assert.equal(f.posts.at(-1)[1], "https://player.vimeo.com");
    // stretched to the screen: laid out at the video's shape (16:9 until it says), as wide as the screen, and as high
    assert.equal(f.style.width, "1280px");
    assert.equal(f.style.transform, "scaleY(1.0000)", "a 16:9 video on a 16:9 screen: as it is");
    assert.ok(f.posts.some(x => x[0] === '{"method":"getVideoWidth"}'), "it asks the video's shape");
    vimeo({ method: "getVideoWidth", value: 1440 });
    vimeo({ method: "getVideoHeight", value: 1080 });
    await run(100);
    assert.equal(f.style.height, "960.0px", "a 4:3 video: laid out 4:3 ...");
    assert.equal(f.style.top, "-120.0px");
    assert.equal(f.style.transform, "scaleY(0.7500)", "... and squeezed to the screen's height: no bars");
    at("vimeo:163535912/0123abcdef", { a: 0, b: 1 });
    await run(300);
    assert.match(f.posts.at(-1)[0], /"pause"/, "off the decks: paused");
    assert.equal(web.style.visibility, "hidden", "and hidden");

    // a player that stops (or never starts) isn't left on the TV as a still picture: black, then made again, and the
    // third time a line saying so; off the deck and back, another go
    {
        const say = d => onMessage({ origin: "https://player.vimeo.com", source: web.children[0].contentWindow, data: JSON.stringify(d) });
        at("vimeo:163535912/0123abcdef", {});
        await run(300);
        const v = web.children[0];
        say({ event: "playing" });
        for (let s = 1; s <= 20; s++) { say({ event: "timeupdate", data: { seconds: s / 4 } }); await run(250); }
        draws.clears = 0;
        await run(300);
        assert.ok(draws.clears > 0 && web.children[0] === v, "moving: it shows");
        for (let s = 0; s < 18; s++) { say({ event: "timeupdate", data: { seconds: 5 } }); await run(250); }
        draws.clears = 0;
        await run(300);
        assert.ok(draws.clears === 0 && web.children[0] === v, "stuck for 4 s: black, not a still");
        await run(4500);
        assert.ok(web.children.length === 1 && web.children[0] !== v, "then the player is made again");
        for (let k = 0; k < 2; k++) { say({ event: "ready" }); await run(9500); }
        texts.length = 0;
        await run(300);
        assert.ok(web.children.length === 0 && texts.some(x => /isn't playing this one/.test(x)), "it never plays: it says so: " + texts.slice(-3));
        at("vimeo:163535912/0123abcdef", { a: 0, b: 1 });
        await run(300);
        at("vimeo:163535912/0123abcdef", {});
        await run(300);
        assert.equal(web.children.length, 1, "back on the deck: another go");
        at("vimeo:163535912/0123abcdef", { a: 0, b: 1 });
        await run(300);
    }

    // YouTube: the API comes when a deck shows it; on B in a blend, the browser blends the canvas with the video
    at("PLWCZsXXifZmYDqhIMionUg4MK-oUgShKK", { a: 0, b: WV, xf: 30, mode: 2 });
    await run(300);
    assert.equal(web.children.length, 0, "the Vimeo player has gone");
    assert.equal(scripts.at(-1).src, "https://www.youtube.com/iframe_api");
    g.YT = { Player: FakeYTPlayer };
    g.onYouTubeIframeAPIReady();
    await run(600);
    const p = ytPlayers.at(-1);
    assert.notEqual(main.style.mixBlendMode, "screen", "playing, but still covered for a moment (its start-up icons)");
    await run(1500);
    assert.ok(p, "a YouTube player");
    assert.equal(p.o.playerVars.list, "PLWCZsXXifZmYDqhIMionUg4MK-oUgShKK");
    assert.equal(p.o.playerVars.listType, "playlist");
    assert.ok(p.o.playerVars.mute === 1 && p.o.playerVars.controls === 0 && p.muted, "muted, no controls");
    assert.ok(p.calls.includes("play"), p.calls.join());
    assert.equal(main.style.mixBlendMode, "screen", "Screen merge: the canvas screens the video");
    assert.equal(web.style.opacity, "0.60", "30% over to the video: A alone fades as the video comes (blend at 50%)");
    at("PLWCZsXXifZmYDqhIMionUg4MK-oUgShKK", { a: 0, b: WV, xf: 80, mode: 0 });
    await run(300);
    assert.equal(main.style.mixBlendMode, "normal", "Fade: the canvas fades");
    assert.equal(web.style.opacity, "1.00");

    // eight bars on: the next video while a show runs, the same one without; the knob picks one
    const nexts = () => p.calls.filter(c => c === "next").length, n0 = nexts();
    send("state", { ...state, open: true, yt: "PLWCZsXXifZmYDqhIMionUg4MK-oUgShKK", grid: { run: true, b0: state.grid.b0 - 16000, bpm: 120 }, look: look({ a: 0, b: WV, xf: 100 }) });
    await run(300);
    assert.equal(nexts(), n0, "no show: it stays on this one: " + p.calls.join());
    send("state", { ...state, open: true, yt: "PLWCZsXXifZmYDqhIMionUg4MK-oUgShKK", grid: { run: true, b0: state.grid.b0 - 32000, bpm: 120 }, look: look({ a: 0, b: WV, xf: 100, show: 2 }) });
    await run(300);
    assert.ok(nexts() > n0, "the next video, every 8 bars: " + p.calls.join());
    at("PLWCZsXXifZmYDqhIMionUg4MK-oUgShKK", { a: 0, b: WV, xf: 100, param: 50 });
    await run(300);
    assert.ok(p.calls.includes("at 2"), "the knob at 50%: the third of five: " + p.calls.join());

    // the colour knob and the finger reach the video; freeze pauses it
    send("t", { x: 1000, y: 500, on: true, at: server() });
    at("PLWCZsXXifZmYDqhIMionUg4MK-oUgShKK", { a: 0, b: WV, xf: 100, hue: 50 });
    await run(600);
    assert.equal(web.style.filter, "hue-rotate(180deg)");
    assert.match(web.style.transform, /^translate\(-\d+\.\dvw,-?0\.0vh\) scale\(1\.3\d\d\)$/, "held right: zoomed in, the right of it shows: " + web.style.transform);
    send("t", { x: 500, y: 500, on: false, at: server() });
    at("PLWCZsXXifZmYDqhIMionUg4MK-oUgShKK", { a: 0, b: WV, xf: 100 }, { fx: { freeze: true } });
    await run(600);
    assert.ok(!p.calls.includes("pause"), "frozen, the video plays on (a paused player shows its play button): " + p.calls.join());
    at("PLWCZsXXifZmYDqhIMionUg4MK-oUgShKK", { a: 0, b: 1, xf: 0 });
    await run(600);
    assert.ok(!p.calls.includes("pause"), "off the decks, YouTube's plays on (told to play again, it shows its play button): " + p.calls.join());
    assert.ok(web.style.visibility === "visible" && web.style.opacity === "1", "there, under the solid picture");
    at("PLWCZsXXifZmYDqhIMionUg4MK-oUgShKK", { a: 0, b: WV, xf: 100 });
    await run(300);
    assert.equal(p.calls.filter(c => c === "play").length, 1, "back on a deck: no play again, so no icon: " + p.calls.join());

    // a video that won't play: the next one; for one video, the deck says so
    p.o.events.onError({ data: 150 });
    assert.equal(p.calls.at(-1), "next");
    at("v:dQw4w9WgXcQ", { a: 0, b: WV, xf: 100 });
    await run(300);
    const q = ytPlayers.at(-1);
    assert.ok(p.calls.includes("destroy") && q !== p, "a new video: a new player");
    assert.ok(q.o.videoId === "dQw4w9WgXcQ" && q.o.playerVars.playlist === "dQw4w9WgXcQ", "one video, looped");
    texts.length = 0;
    q.o.events.onError({ data: 150 });
    await run(300);
    assert.ok(texts.some(x => /owner doesn't let it play here/.test(x)), "it says why: " + texts.slice(-3));

    at("", { a: 0, b: 1 });
    await run(300);
    assert.ok(q.calls.includes("destroy") && web.children.length === 0 && web.style.visibility === "hidden", "cleared: no player");
}

// the fractal works its pictures out in workers, at the size it's drawn (here 640 wide)
{
    const sc = scenes.find(x => x.name === "Fractal '94"), layer = canvas();
    layer.width = 640; layer.height = 360;
    const inst = sc.make(640, 360), lg = layer.getContext("2d");
    puts.length = 0;
    for (let i = 0; i < 90; i++) {
        inst.draw(lg, 640, 360, { t: i / 30, dt: 1 / 30, beat: i / 15, ph: (i / 15) % 1, bar: 4, bpm: 120, bass: 0.5, mid: 0.5, high: 0.5,
                                  kick: 0.5, kickNew: false, e: 0.7, hue: 0, tinted: false, run: true, u: 2 });
        if (i === 40) inst.hit({ x: 0.3, y: 0.6, v: 1, col: 2, row: 2, t0: i / 30 });
        await new Promise(r => setImmediate(r));
        await new Promise(r => setImmediate(r));
    }
    assert.ok(workerLog.made >= 1 && workerLog.jobs > 3 && workerLog.replies === workerLog.jobs, JSON.stringify(workerLog));
    assert.ok(puts.length > 30 && Math.max(...puts) >= 400, "pictures coloured, wide enough: " + puts.length + " up to " + Math.max(...puts));
}

// the tour's places (remembered coordinates) each still show detail, at every half-level (10^-1.5 ...) down to where
// the tour dives there: some of the picture inside the set, some escaping at counts that vary
function detail(cx, cy, s, w = 64, h = 36) {
    const r = scenes.mandel({ w, h, s, cx, cy, maxIt: Math.min(4000, Math.round(120 + 60 * Math.log2(3.2 / s))), k: 48, y0: 0, y1: h, e2: (s / h * 0.01) ** 2 });
    return !(r.inside > 0.8 * w * h || r.hi - r.lo < 24 || r.inside === w * h);
}
for (const [x, y, e] of scenes.tour) {
    for (let k = 1.5; k <= e + 0.01; k += 0.5) assert.ok(detail(x, y, Math.pow(10, -k)), "the tour's " + x + "," + y + " is dull at 1e-" + k);
}

// it steers itself: it dives (about 20 levels in this run), to a place on the set's edge, and when it is deep it
// is not lost in the set or out in the plain
{
    const sc = scenes.find(x => x.name === "Fractal '94"), layer = canvas();
    layer.width = 160; layer.height = 90;
    const inst = sc.make(160, 90), lg = layer.getContext("2d");
    let deepest = 3.2, checks = 0, tours = 0;
    for (let i = 0; i < 220; i++) {
        const t = i * 0.25, beat = t * 4;
        inst.draw(lg, 160, 90, { t, dt: 0.25, beat, ph: beat % 1, bar: 4, bpm: 240, bass: 0.5, mid: 0.5, high: 0.5,
                                 kick: 0, kickNew: false, e: 1, hue: 0, tinted: false, run: true, u: 1 });
        const w = inst.where();
        assert.ok(Number.isFinite(w.cx) && Number.isFinite(w.cy) && w.zb >= 0, "where: " + JSON.stringify(w));
        deepest = Math.min(deepest, w.s);
        if (w.s < 2e-2 && !w.out && i % 12 === 0) {
            checks++;
            assert.ok(detail(w.cx, w.cy, 0.8 * w.s), "lost: " + JSON.stringify(w));
        }
        await new Promise(r => setImmediate(r));
        await new Promise(r => setImmediate(r));
    }
    assert.ok(deepest < 1e-3, "it dives: down to " + deepest + " high");
    assert.ok(checks >= 3, "and was checked deep " + checks + " times");
}

// and without workers (an old browser): small pictures, a few rows a frame, still a picture
{
    const g2 = { ...g, Worker: undefined, Blob: undefined };
    g2.self = g2;
    g2.globalThis = g2;
    vm.createContext(g2);
    vm.runInContext(scenesSrc, g2);
    const sc = g2.TVScenes.find(x => x.name === "Fractal '94"), layer = canvas();
    layer.width = 320; layer.height = 180;
    const inst = sc.make(320, 180), lg = layer.getContext("2d");
    puts.length = 0;
    for (let i = 0; i < 120; i++) inst.draw(lg, 320, 180, { t: i / 30, dt: 1 / 30, beat: i / 15, ph: (i / 15) % 1, bar: 4, bpm: 120, bass: 0.5, mid: 0.5,
                                                            high: 0.5, kick: 0, kickNew: false, e: 0.5, hue: 0, tinted: false, run: true, u: 1 });
    assert.ok(puts.length > 50 && Math.max(...puts) <= 320, "without workers: " + puts.length + " pictures, up to " + Math.max(...puts));
}

// and mixed: every merge, both ways through the crossfade, every mirror, an auto fade, trails on and off
for (let mode = 0; mode < 8; mode++) {
    for (const xf of [0, 30, 70, 100]) {
        state = { ...state, look: { a: mode, b: (mode + 3) % scenes.length, xf, mode, hue: mode * 10, energy: 80, trails: mode % 2 ? 0 : 60, kal: mode % 9 } };
        send("state", state);
        await run(100);
    }
}
state = { ...state, look: { ...state.look, auto: { from: 0, to: 1, start: server() + 100, len: 400 } } };
send("state", state);
await run(700);
// a fade drawn as a change: from the deck showing to the other, once through; turned back, the same one going back
{
    const real = g.TVChange, seen = [];
    g.TVChange = (how, ctx, O, I, p, ...r) => { seen.push([how, O, I, p]); return real(how, ctx, O, I, p, ...r); };
    const go = async (auto, xf, o = {}) => { seen.length = 0; send("state", { ...state, ...o, look: { ...state.look, a: 13, b: 0, xf, auto: { start: server() + 100, len: 400, ...auto } } }); await run(700); };
    await go({ from: 0, to: 1, how: 0 }, 100);
    assert.equal(seen.length, 0, "the merge knob's way");
    await go({ from: 0, to: 1, how: 2 }, 100);
    const [A, B] = seen[0].slice(1);
    assert.ok(seen.length > 5 && seen.every((s, i) => s[0] === 2 && s[1] === A && s[2] === B && (!i || s[3] >= seen[i - 1][3])) && seen[0][3] < 0.2 && seen.at(-1)[3] > 0.8, "A to B: " + seen.map(s => s[3].toFixed(2)));
    await go({ from: 1, to: 0, how: 3 }, 0);
    assert.ok(seen.length > 5 && seen.every(s => s[1] === B && s[2] === A) && seen[0][3] < 0.2, "B to A");
    await go({ from: 0.5, to: 0, how: 2, rev: true }, 0);
    assert.ok(seen.every(s => s[1] === A && s[2] === B) && seen[0][3] < 0.55 && seen.at(-1)[3] < 0.2, "turned back: " + seen.map(s => s[3].toFixed(2)));
    await go({ from: 0, to: 1, how: 6 }, 100, { noflash: true });
    assert.ok(seen.every(s => g.TVChanges[s[0]] === "Ink"), "no flashing: ink for a glitch");
    g.TVChange = real;
    for (let how = 1; how < g.TVChanges.length; how++) await go({ from: 0, to: 1, how }, 100);
    // the effects, one at a time and all at once; the size stays, whatever they cost
    for (const held of [[3, 0, 0, 0, 0, 0, 0, 0], [0, 0, 0, 2, 0, 0, 1, 0], [3, 3, 3, 3, 3, 3, 3, 3], [0, 0, 0, 0, 0, 0, 0, 0]]) { send("state", { ...state, fx: { held } }); await run(400); }
}
state = { ...state, look: { a: 0, b: 1, xf: 0, mode: 0, hue: 0, energy: 60, trails: 30, kal: 0, show: 0, param: 0 } };   // the scenes the device tests were measured with
send("state", state);

// the performance holds (scene-mode pads): black draws only black, freeze draws nothing new, strobe flashes white
// on the 8ths and nothing else on these scenes does
const real = () => draws.fills.filter(f => f !== "#020202");     // (the keep-awake nudge isn't a picture)
const fxState = fx => { state = { ...state, fx }; send("state", state); };
fxState({ black: true, strobe: false, freeze: false });
await run(300);
draws.fills.length = 0;
await run(500);
assert.ok(real().length > 0 && real().every(f => f === "#000"), "black: " + [...new Set(real())]);
fxState({ black: false, strobe: false, freeze: false });
await run(500);
fxState({ black: false, strobe: false, freeze: true });
await run(200);
draws.fills.length = 0;
await run(600);
assert.equal(real().length, 0, "frozen: nothing new drawn");
fxState({ black: false, strobe: true, freeze: false });
await run(300);
draws.fills.length = 0;
await run(1200);
assert.ok(draws.fills.includes("#fff"), "strobe: white");
fxState({ black: false, strobe: false, freeze: false });
await run(300);
draws.fills.length = 0;
await run(1200);
assert.ok(!draws.fills.includes("#fff"), "no strobe once released: " + [...new Set(draws.fills)].slice(0, 5));

// it says how it does: about 30 fps (it skips every other refresh), no WebGL, from the TV
await run(6000);
const p = probes.at(-1);
assert.ok(p && p.tv === true && p.gl === false && p.gl2 === false, "probe: " + JSON.stringify(p));
assert.ok(p.rate === 30 ? p.fps > 25 && p.fps < 35 : p.fps > 55, "about 30 fps (60 once at the screen's size): " + p.rate + " " + p.fps);
assert.ok(main.width > 640 && main.width <= 1280, "a quick device steps up from 640, to the screen's 1280 at most: " + main.width);
await run(6000);
assert.equal(main.width, 1280, "and stays at the screen's size");
// at the screen's size with room to spare: the screen's own rate, 60; too busy for it: 30 again, the size kept
await run(6000);
assert.ok(probes.at(-1).rate === 60 && probes.at(-1).fps > 55, "60 fps: " + JSON.stringify(probes.at(-1)));
bigFrame = 12;                         // 12 ms a frame: fine at 30 fps, too much at 60
await run(15000);                      // (two of the page's looks at it, then a whole report's time at 30)
assert.ok(probes.at(-1).rate === 30 && probes.at(-1).fps > 25 && probes.at(-1).fps < 35, "back to 30: " + JSON.stringify(probes.at(-1)));
assert.equal(main.width, 1280, "the size kept");
bigFrame = 0;
g.location.search = "?tv=abc&fps=30";   // the rest at 30 fps (what they count assumes it)
await run(4000);
const quickTier = probes.at(-1).tier, quickW = main.width;

// quick at 960, too slow above: it falls back to 960, tries 1280 again after 30 s, falls back at once, and then
// stays at 960 (it doesn't restart the scenes every half minute)
bigFrame = 20;                         // 20 ms a frame over 960 wide (the page's limit is 18)
const widths = [];
for (let i = 0; i < 100; i++) { await run(1000); widths.push(main.width); }
const ups = widths.filter((w, i) => i && w > widths[i - 1]).length;
assert.equal(ups, 1, "one more try at 1280, not more: " + widths.join(","));
assert.equal(widths.at(-1), 960);
bigFrame = 0;
// on screen: what the VJ is doing, and what drops out
{
    const lines = () => hud.textContent.split("\n");
    assert.equal(lines().length, 3, hud.textContent);
    assert.match(lines()[0], /MANUAL.*120 bpm  bar \d+  beat [1-4]\/4/, "the mode, the tempo, the bar and the beat: " + lines()[0]);
    assert.match(lines()[1], /Glow   \(B: Acid '89\)/, "the scene on screen: " + lines()[1]);
    assert.match(lines()[2], /Colour own  .*Energy 60%  .*Trails 30%  .*Mirror off  .*Scene knob auto/, lines()[2]);
    assert.ok(!hud.textContent.includes("\u25b8"), "nothing marked when nothing moved");
    assert.match(warn.textContent, /No sound data from the Move/, "the Move's frames stopped long ago: " + warn.textContent);
    state = { ...state, padAuto: true, fx: { strobe: true }, look: { ...state.look, show: 1, vhits: 2, xf: 40, mode: 2, energy: 85, kal: 2 } };
    send("state", state);
    for (let i = 0; i < 20; i++) send("f", [[server() + i, 40, 40, 40, 0, 0]]);
    await run(600);
    assert.match(lines()[0], /VIRTUAL VJ  Techno  · pads: Virtual VJ .*STROBE/, lines()[0]);
    assert.match(lines()[1], /Glow ▸─*●─* [ ▸]Acid '89  ▸Screen/, "the crossfade and the merge: " + lines()[1]);
    assert.match(lines()[2], /▸Energy 85% .*▸Mirror 4-way/, "the knobs just turned are marked: " + lines()[2]);
    assert.match(lines()[2], / Trails 30%/, "and the others aren't");
    await run(4000);
    assert.ok(!lines()[2].includes("▸"), "the marks go after a few seconds");
    state = { ...state, padAuto: false, fx: {}, look: { ...state.look, show: 0, xf: 0, mode: 0, energy: 60, kal: 0 } };
    send("state", state);
    // the setting: nothing on the TV (a show), then the device's numbers
    state = { ...state, screen: 1 };
    send("state", state);
    await run(600);
    assert.equal(hud.textContent + warn.textContent, "", "nothing over the picture");
    state = { ...state, screen: 2 };
    send("state", state);
    await run(600);
    assert.ok(hud.textContent.includes("no WebGL") && warn.textContent === "", "debug: " + hud.textContent);
    state = { ...state, screen: 0 };
    send("state", state);
    // late hits: a warning that says what to do
    send("ev", { id: 99, kind: "burst", x: 0.5, y: 0.5, vel: 90, at: server() - 200, beat: -1 });
    await run(300);
    assert.match(warn.textContent, /Pad hits late by \d+ ms: raise the lead/, warn.textContent);
}

// where the music is (sidecar/moment.go "m"): a build pushes in, the gap goes dark; never white without a show.
// With the Virtual VJ on, the roll and the drop flash, the drop strobes and the picture punches in on its kicks
// (it never wanders)
{
    const lines = () => hud.textContent.split("\n");
    let hits = 0, kicks = 0;
    const frames = (ms, o = {}) => {                    // frames at 100 a second: hits (a roll) and kicks as asked
        const l = [];
        for (let i = 0; i < ms / 10; i++) {
            if (o.roll && i % 5 === 0) hits++;
            if (o.kick && i % 50 === 0) kicks++;
            l.push([server() + i * 10, 150, 150, 150, kicks, o.kick && i % 50 === 0 ? 200 : 0, hits]);
        }
        send("f", l);
    };
    const m = (s, o = {}) => send("m", { s, p: 0, r: 0, i: 0.75, drop: 0, at: server(), ...o });
    state = { ...state, look: { ...state.look, show: 0, trails: 0, kal: 0 } };
    send("state", state);
    m("build", { p: 0.8, r: 0.7 });
    frames(600, { roll: true });
    draws.fills.length = 0;
    await run(600);
    assert.match(lines()[0], /music: BUILD 80% roll/, lines()[0]);
    assert.ok(!draws.fills.includes("#fff"), "no white without a show, not even with the roll");
    m("gap", { p: 0.9 });
    await run(150);                                     // (it comes with its frame, 80 ms behind)
    draws.fills.length = 0;
    await run(300);
    assert.match(lines()[0], /music: GAP/);
    assert.ok(draws.fills.includes("#000") && !draws.fills.includes("#fff"), "the gap: dark");
    const at = server() + 20;
    m("drop", { drop: at, at });
    frames(1000, { kick: true });
    draws.fills.length = 0;
    await run(400);                                     // (the stats refresh 4 times a second)
    assert.match(lines()[0], /music: DROP/);
    assert.ok(!draws.fills.includes("#fff"), "the drop: no flash without a show");
    assert.equal(main.style.transform || "", "", "no punch without the Virtual VJ: " + main.style.transform);
    await run(6000);
    m("break");
    await run(400);
    assert.match(lines()[0], /music: breakdown/);
    // the MilkDrop preset that shows, by name, in the stats and the debug text
    {
        const was = g.TVMilkName, note = g.TVMilkNote;
        g.TVMilkName = () => "Geiss - Spiral";
        g.TVMilkNote = () => "MilkDrop 960x540  shaders 9 ms: Geiss - Spiral";
        send("state", { ...state, milk: "0f62b4", look: { ...state.look, a: 22, b: 0, xf: 0 } });
        await run(400);
        assert.equal(lines()[2], "MilkDrop preset: Geiss - Spiral  (picked)", lines().join(" / "));
        send("state", { ...state, milk: "", screen: 2, look: { ...state.look, a: 22, b: 0, xf: 0 } });
        await run(400);
        assert.equal(lines().at(-1), "MilkDrop preset: Geiss - Spiral", lines().join(" / "));
        send("state", { ...state, milk: "" });
        await run(400);
        assert.ok(!lines().some(l => /preset/.test(l)), "another scene: nothing");
        g.TVMilkName = was; g.TVMilkNote = note;
    }
    // the Virtual VJ: the roll flashes, and it strobes the drop's first bar (not soon after the player's own strobing: above)
    t += 46000;
    state = { ...state, look: { ...state.look, show: 1 } };
    send("state", state);
    m("build", { p: 0.8, r: 0.7 });
    frames(600, { roll: true });
    draws.fills.length = 0;
    await run(600);
    assert.ok(draws.fills.includes("#fff"), "with the Virtual VJ the roll flashes");
    m("drop", { drop: server() + 20, at: server() + 20 });
    frames(2000, { kick: true });
    await run(100);
    let punched = false;
    const flashes = [];
    for (let i = 0; i < 120; i++) {                     // a frame is a flash when the picture is painted white, mostly
        draws.main.length = 0;
        await run(1000 / 60);
        flashes.push(draws.main.some(([f, al]) => f === "#fff" && al >= 0.5) ? 1 : 0);
        const tr = main.style.transform || "";
        assert.ok(!/translate/.test(tr), "it doesn't wander: " + tr);
        if (/scale/.test(tr)) punched = true;
    }
    assert.ok(punched, "the Virtual VJ punches in on the drop's kicks");
    const onAt = flashes.map((x, i) => x && !flashes[i - 1] && !flashes[i - 2] ? i : -1).filter(i => i >= 0);   // (it draws every other refresh)
    assert.ok(onAt.length >= 2 && onAt.length <= 6, "strobed in quarters at 120 bpm, the flash of the drop first: " + onAt.length + " in 2 s: " + flashes.join(""));
    assert.ok(onAt.every(x => onAt.filter(y => y >= x && y < x + 60).length <= 3), "no more than 3 flashes in any second: " + onAt.join(" "));
    // a second drop in the next minute: it flashes, but there is no strobed bar (one burst in 45 s)
    m("groove");
    await run(300);
    m("drop", { drop: server() + 20, at: server() + 20 });
    frames(2000, { kick: true });
    await run(100);
    const again = [];
    for (let i = 0; i < 120; i++) {
        draws.main.length = 0;
        await run(1000 / 60);
        again.push(draws.main.some(([f, al]) => f === "#fff" && al >= 0.5) ? 1 : 0);
    }
    assert.ok(again.filter((x, i) => x && !again[i - 1] && !again[i - 2]).length <= 1, "the second drop: its flash only: " + again.join(""));
    // House and Rock: a drop is a flash, never a strobed bar
    for (const show of [2, 4]) {
        state = { ...state, look: { ...state.look, show } };
        send("state", state);
        m("groove");
        await run(300);
        m("drop", { drop: server() + 20, at: server() + 20 });
        frames(2000, { kick: true });
        await run(100);
        const f = [];
        for (let i = 0; i < 120; i++) {
            draws.main.length = 0;
            await run(1000 / 60);
            f.push(draws.main.some(([c, al]) => c === "#fff" && al >= 0.5) ? 1 : 0);
        }
        assert.ok(f.filter((x, i) => x && !f[i - 1] && !f[i - 2]).length <= 1, "show " + show + ": the drop flashes once, no strobed bar: " + f.join(""));
    }
    // with the fast strobe unlocked the Virtual VJ presses it, as the player has set it: at the end of 32 bars and on a
    // drop, in any show but Chill, once in 45 s, and not right after the player's own
    {
        const red = { rate: 3, hz: 100, colour: 1, shape: 0, pattern: 0, length: 35, level: 100, fast: true };
        const lit = async (ms, o, at = 0) => {              // the red flashes, when each began (ms); at: the beat it begins on
            state = { ...state, noflash: false, strobe: red, fx: {}, ...o, look: { ...state.look, ...(o.look || {}) }, grid: { run: true, b0: server() - at * 500, bpm: 120 } };
            send("state", state);
            const l = [];
            for (let i = 0, was = -9; i < ms * 60 / 1000; i++) {
                draws.main.length = 0;
                await run(1000 / 60 - 1e-3);
                if (!draws.main.some(x => x[0] === "#ff1818")) continue;
                if (i - was > 2) l.push(Math.round(i * 1000 / 60));     // (it draws every other refresh)
                was = i;
            }
            return l;
        };
        const later = async () => { t += 46000; await run(500); };
        const END = 31 * 4 + 1;                             // a beat into the 32nd bar
        await later();
        m("groove");
        let l = await lit(4000, { look: { show: 2 } }, END);
        assert.ok(l.length >= 5 && l.length <= 7 && l[0] > 350 && l.at(-1) < 1700, "House, the end of a phrase: two beats of 8th triplets: " + l);
        assert.deepEqual(await lit(4000, {}, END), [], "and not again within 45 s");
        await later();
        assert.deepEqual(await lit(4000, {}, 8 * 4), [], "nor in the middle of a phrase");
        m("peak");
        l = await lit(4000, {}, END - 1);
        assert.ok(l.length >= 11 && l.length <= 13 && l.at(-1) < 2200, "at a peak the whole bar: " + l);
        await later();
        m("groove");
        await run(300);
        m("drop", { drop: server() + 20, at: server() + 20 });
        frames(2000, { kick: true });
        l = await lit(4000, { look: { show: 4 } });
        assert.ok(l.length >= 9 && l.length <= 13 && l.at(-1) < 2300, "Rock, a drop: its first bar: " + l);
        m("groove");
        for (const [what, o] of [["Chill", { look: { show: 5 } }], ["no show", { look: { show: 0 } }], ["no flashing", { noflash: true, look: { show: 1 } }],
                                 ["locked", { strobe: { ...red, fast: false }, look: { show: 1 } }]]) {
            await later();
            assert.deepEqual(await lit(3000, o, END), [], what + ": never");
        }
        await later();
        assert.ok((await lit(1000, { fx: { strobe: true }, look: { show: 2 } })).length >= 4, "the player's own");
        assert.deepEqual(await lit(3000, {}, END), [], "the VJ leaves it alone for a while after that");
        state = { ...state, noflash: false, strobe: { ...red, colour: 0, rate: 0, fast: false }, fx: {} };
    }
    m("groove");
    state = { ...state, look: { ...state.look, show: 0 } };
    send("state", state);
    await run(300);
}

// Move stopped, a tune through it at 88 bpm: the strobe pad flashes on its 8ths, from its kicks, not at 120 bpm
{
    const per = 60000 / 88;
    state = { ...state, grid: { run: false, b0: 0, bpm: 120 }, fx: {} };
    send("state", state);
    let kicks = 0, next = server();
    const feed = ms => {                                // frames at 100 a second, a kick every beat
        const l = [], end = server() + ms;
        for (let at = server(); at < end; at += 10) {
            let k = 0;
            if (at >= next) { kicks++; k = 200; next += per; }
            l.push([at, 150, 150, 150, kicks, k, 0]);
        }
        send("f", l);
    };
    for (let i = 0; i < 10; i++) { feed(1000); await run(1000); }
    state = { ...state, fx: { strobe: true } };
    send("state", state);
    feed(3000);
    await run(100);
    const ons = [], seen = [];
    for (let i = 0; i < 150; i++) {                     // (it draws every other refresh: an on is one after two offs)
        draws.main.length = 0;
        await run(1000 / 60);
        const on = draws.main.some(([f, al]) => f === "#fff" && al >= 0.5);
        if (on && !seen[i - 1] && !seen[i - 2]) ons.push(server() + state.delay);
        seen.push(on);
    }
    const half = per / 2, off = ons.map(o => { const k = ((o - (next - 30 * per)) % half + half) % half; return k > half / 2 ? k - half : k; });
    assert.ok(ons.length >= 5 && ons.length <= 9, "8ths of 88 bpm: about 7 in 2.4 s: " + ons.length);
    assert.ok(off.every(o => Math.abs(o) < 90), "each on an 8th of the tune (ms off): " + off.map(Math.round).join(" "));
    assert.match(hud.textContent.split("\n")[0], /Move stopped  ~88 bpm \(kicks\)  bar \d+  beat [1-4]\/4/, "the stats say the tempo found: " + hud.textContent.split("\n")[0]);

    // the module's tempo tracker hears 97 bpm (the service's heard grid): that leads, over the kicks
    const hb0 = server() + 123, hper = 60000 / 97;
    state = { ...state, heard: { run: true, b0: hb0, bpm: 97 } };
    send("state", state);
    feed(3000);
    await run(2500);
    const hons = [], hseen = [];
    for (let i = 0; i < 150; i++) {
        draws.main.length = 0;
        await run(1000 / 60);
        const on = draws.main.some(([f, al]) => f === "#fff" && al >= 0.5);
        if (on && !hseen[i - 1] && !hseen[i - 2]) hons.push(server() + state.delay);
        hseen.push(on);
    }
    const hh = hper, hoff = hons.map(o => { const k = ((o - hb0) % hh + hh) % hh; return k > hh / 2 ? k - hh : k; });
    assert.ok(hons.length >= 3 && hons.length <= 6, "quarters of 97 bpm (8ths would be over 3 a second): about 4 in 2.5 s: " + hons.length);
    assert.ok(hoff.every(o => Math.abs(o) < 60), "each on a beat of the heard grid (ms off): " + hoff.map(Math.round).join(" "));
    const hb = Math.floor((server() + state.delay - hb0) / hper);
    assert.match(hud.textContent.split("\n")[0], /Move stopped  ~97 bpm \(heard\)  bar \d+  beat [1-4]\/4/, "the stats say it was heard: " + hud.textContent.split("\n")[0]);
    const m = hud.textContent.split("\n")[0].match(/bar (\d+)  beat (\d)/);
    assert.ok(Math.abs((+m[1] - 1) * 4 + (+m[2] - 1) - hb) <= 1, "the heard grid's count: beat " + hb + ", shown " + m[0]);

    state = { ...state, grid: { run: true, b0: 0, bpm: 120 }, heard: { run: false, b0: 0, bpm: 0 }, fx: {} };
    send("state", state);
    await run(300);
}

// too slow (3 ms a fill or copy, 30 ms or more a frame): fewer pixels
slow = 3;
await run(11000);
assert.ok(main.width < 960, "stepped down to " + main.width + " wide");
assert.match(warn.textContent, /Frames dropped: \d+ in 5 s/, "a device that can't keep up says so: " + warn.textContent);
assert.ok(probes.at(-1).tier > quickTier, "probes: " + probes.map(p => p.tier + "@" + p.w + " " + p.draw.toFixed(1) + "ms").join(", "));

// the logo again: for ten seconds each time the module opens
slow = 0;
assert.equal(logos(), 0, "the logo has gone");
send("state", { ...state, open: false });
await run(300);
assert.equal(logos(), 0, "no logo while the module isn't open");
send("state", state);
await run(9500);
send("state", state);
assert.equal(logos(), 1, "it stays ten seconds");
await run(1000);
assert.equal(logos(), 0, "then it goes, and doesn't come back while the module stays open");

// the phone's preview (/?cue=1): the scene lined up alone, whatever the TV shows; black with none; and it isn't the TV, so it reports nothing
{
    const g2 = { ...g, location: { search: "?cue=1&hud=0&logo=0&fps=30" }, EventSource: class { constructor(url) { es = this; this.url = url; this.l = {}; } addEventListener(k, f) { this.l[k] = f; } } };
    g2.globalThis = g2.self = g2;
    vm.createContext(g2);
    for (const s of [scenesSrc, ...["glt.js", "fx.js", "logo.js"].map(f => fs.readFileSync(new URL("../sidecar/web/" + f, import.meta.url), "utf8"))]) vm.runInContext(s, g2);
    const drawn = new Set();
    g2.TVScenes.forEach((s, i) => { s.make = () => ({ draw(c, W, H, a) { drawn.add(i); assert.ok(a.e > 0); }, hit() {} }); });
    raf = []; timers.length = 0;                // (the TV's page is done)
    vm.runInContext(src, g2);
    assert.equal(es.url, "/api/events?cue=1", "the service knows it for one");
    const said = probes.length, tv = { ...state, look: { a: 22, b: 0, xf: 0, mode: 3, hue: 0, energy: 60, trails: 30, kal: 0, param: 0, show: 3, vhits: 0 }, fx: { black: true } };
    send("state", { ...tv, cue: { scene: 5, milk: "" } });
    await run(7000);
    assert.deepEqual([...drawn], [5], "what is lined up, not what the TV shows");
    assert.equal(probes.length, said, "no reports");
    assert.equal(logos(), 0);
}

console.log(PART ? "page (the rest): ok" : "page: ok");

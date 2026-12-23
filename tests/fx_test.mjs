// Copyright (c) 2026 Mathew Taylor — Licensed under GPL-3.0-only
// sidecar/web/fx.js: every way a scene changes starts as the old one and ends as the new one, and every effect draws
// only while it is held (and a moment after), within the picture's own canvases. Run by scripts/test.sh.
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

// a canvas that only knows, for each cell of a 16 x 9 grid, whose picture is there: enough for whole and cut copies
const GX = 16, GY = 9, W = 1280, H = 720;
let made = 0;
function canvas(tag) {
    const c = { width: 300, height: 150, tag, cells: null, log: [] };
    const g = {
        canvas: c, fillStyle: "", globalAlpha: 1, globalCompositeOperation: "source-over", imageSmoothingEnabled: true, m: [1, 0, 0, 1, 0, 0], st: [],
        save() { this.st.push(this.m.slice()); }, restore() { this.m = this.st.pop(); this.clipR = null; },
        translate(x, y) { ok(x, y); this.m[4] += this.m[0] * x; this.m[5] += this.m[3] * y; }, scale(x, y) { ok(x, y); this.m[0] *= x; this.m[3] *= y; }, rotate(r) { ok(r); this.turned = r; },
        beginPath() {}, closePath() {}, arc(x, y, r) { ok(x, y, r); this.r = r; }, clip() { this.clipR = this.r; },
        clearRect() { c.cells = Array(GX * GY).fill(""); },
        fillRect(x, y, w, h) { ok(x, y, w, h); c.log.push(["fill", this.fillStyle, this.globalAlpha, this.globalCompositeOperation]); if (this.globalCompositeOperation === "source-over") paint(this, x, y, w, h, () => "black"); },
        createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
        putImageData(img) { c.alpha = img.data.filter((_, i) => i % 4 === 3); },
        drawImage(img, ...v) {
            ok(...v);
            assert.ok(img && img.width > 0);
            c.log.push(["draw", img.tag || "own", this.globalAlpha, this.globalCompositeOperation]);
            const [sx, sy, sw, sh, x, y, w, h] = v.length === 8 ? v : [0, 0, img.width, img.height, v[0], v[1], v[2] ?? img.width, v[3] ?? img.height];
            if (this.globalCompositeOperation === "source-in") {      // (Ink: I through the clouds' alpha)
                const mean = img.tag ? this.soak : 0;
                c.cells = Array(GX * GY).fill(mean > 0.98 ? img.tag : mean < 0.02 ? "" : "?");
                return;
            }
            if (img.alpha) { this.soak = img.alpha.reduce((p, q) => p + q, 0) / img.alpha.length / 255; return; }
            if (this.globalAlpha < 0.02) return;
            const cell = (px, py) => (img.tag ? img.tag : img.cells ? img.cells[Math.min(GY - 1, Math.max(0, Math.floor((sy + (py - y) / h * sh) / img.height * GY))) * GX + Math.min(GX - 1, Math.max(0, Math.floor((sx + (px - x) / w * sw) / img.width * GX)))] : "");
            paint(this, x, y, w, h, this.globalAlpha > 0.98 ? cell : () => "?");
        },
    };
    function paint(self, x, y, w, h, what) {
        c.cells ||= Array(GX * GY).fill("");
        for (let j = 0; j < GY; j++) for (let i = 0; i < GX; i++) {
            const X = (i + 0.5) * c.width / GX, Y = (j + 0.5) * c.height / GY, px = (X - self.m[4]) / self.m[0], py = (Y - self.m[5]) / self.m[3];
            if (px < x || px >= x + w || py < y || py >= y + h) continue;
            if (self.clipR != null && Math.hypot(X - W / 2, Y - H / 2) > self.clipR) continue;
            const v = what(px, py);
            if (v) c.cells[j * GX + i] = v;
        }
    }
    c.getContext = () => g;
    return c;
}
const ok = (...v) => v.forEach(x => assert.ok(Number.isFinite(x), "not a number: " + v));
let now = 0, gpu = null;                    // gpu: what the canvases give for "webgl" (null: there is none)
const box = { document: { createElement: () => { made++; const c = canvas(), two = c.getContext; c.on = {}; c.addEventListener = (n, f) => { c.on[n] = f; }; c.getContext = k => (k === "webgl" ? gpu && gpu(c) : two()); return c; } }, Math, performance: { now: () => now } };
box.self = box;
vm.createContext(box);
for (const f of ["glt.js", "fx.js"]) vm.runInContext(fs.readFileSync(new URL("../sidecar/web/" + f, import.meta.url), "utf8"), box);
const pic = tag => { const c = canvas(tag); c.width = W; c.height = H; return c; };

const O = pic("old"), I = pic("new");
assert.equal(box.TVChanges[0], "Merge");
assert.equal(box.TVChange(0, null, O, I, 0.5, W, H, 1), false, "0 is the merge knob's");
assert.equal(box.TVChange(99, null, O, I, 0.5, W, H, 1), false, "none such");
for (let how = 1; how < box.TVChanges.length; how++) for (const seed of [0, 7, 12345, 99999]) {
    const name = box.TVChanges[how], at = p => { const F = pic(); assert.ok(box.TVChange(how, F.getContext("2d"), O, I, p, W, H, seed)); return F; };
    assert.ok(at(0).cells.every(x => x === "old"), name + " starts as the old one: " + at(0).cells.join());
    assert.ok(at(1).cells.every(x => x === "new"), name + " ends as the new one: " + at(1).cells.join());
    for (let p = 0.05; p < 1; p += 0.05) assert.ok(!at(p).cells.includes(""), name + " leaves a hole at " + p);
    const g = at(0.5).getContext("2d");
    assert.ok(g.globalAlpha === 1 && g.globalCompositeOperation === "source-over" && !g.st.length, name + " leaves the context as it was");
}
assert.equal(box.TVChangeNote(), "no WebGL", "so far each was drawn by the one that stands in for it");

// the changes on the GPU (glt.js): both pictures go up, the shader is told how far on it is, and its picture comes back
{
    const own = box.TVChanges.indexOf("Warp"), all = [...box.TVGLT];
    assert.ok(own === 10 && all.length === box.TVChanges.length - own && all.every(x => x.by && x.glsl.includes("transition(") && !/uniform|\/\//.test(x.glsl)), "each with its author, its settings filled in");
    assert.ok(all.every(x => { const i = box.TVChanges.indexOf(x.as); return i > 0 && i < own; }), "each with a stand-in");
    const calm = n => box.TVChanges[box.TVChangeCalm(box.TVChanges.indexOf(n))];
    assert.deepEqual([calm("Glitch"), calm("Speed"), calm("Stripes"), calm("Warp"), calm("Melt")], ["Ink", "Ink", "Ink", "Warp", "Melt"], "no flashing");
    const web = () => {                        // the page afresh, on a device with a GPU
        const log = { up: [], u: {}, draws: 0, built: 0, link: true, c: null };
        const gl = { createProgram: () => (log.built++, {}), getProgramParameter: () => log.link, getUniformLocation: (p, n) => n, uniform1f: (n, v) => { log.u[n] = v; }, uniform1i: (n, v) => { log.u[n] = v; }, texImage2D: (...v) => log.up.push(v.at(-1).tag), drawArrays: () => { log.draws++; log.c.tag = "gpu"; }, getAttachedShaders: () => [] };
        const known = new Proxy(gl, { get: (o, k) => o[k] ?? (/^[A-Z0-9_]+$/.test(k) ? 1 : () => ({})) });
        gpu = c => { log.c = c; return known; };
        const page = vm.createContext({ ...box, Math });
        page.self = page;
        for (const f of ["glt.js", "fx.js"]) vm.runInContext(fs.readFileSync(new URL("../sidecar/web/" + f, import.meta.url), "utf8"), page);
        return { page, log, at: (how, p, seed) => { const F = pic(); assert.ok(page.TVChange(how, F.getContext("2d"), O, I, p, W, H, seed)); return F; } };
    };
    const { page, log, at } = web();
    page.TVChangeAhead(own);
    assert.ok(log.built === 1 && !log.draws, "its shader ahead of time");
    assert.ok(at(own, 0, 1).cells.every(x => x === "old") && at(own, 1, 1).cells.every(x => x === "new") && !log.draws, "the ends are the pictures themselves");
    now += 33;
    assert.ok(at(own, 0.25, 1).cells.every(x => x === "gpu"), "between them, the GPU's");
    assert.deepEqual([log.up, log.u, log.built], [["old", "new"], { from: 0, to: 1, ratio: W / H, progress: 0.25 }, 1]);
    // too slow twice running: the stand-ins from then on
    for (let seed = 2; seed < 5; seed++) for (let k = 1; k < 12; k++) { now += seed === 2 ? 34 : 90; at(own + 1, k / 12, seed); }
    now += 90;
    assert.equal(page.TVChangeNote(), "", "one slow change isn't enough, nor a gap between two");
    const n = log.draws;
    at(own, 0.5, 6);
    assert.ok(page.TVChangeNote() === "slow" && log.draws === n, "two are");
    const two = web();                         // a shader this device can't build: its stand-in
    two.log.link = false;
    assert.ok(at !== two.at && !two.at(own + 2, 0.5, 1).cells.includes("gpu") && !two.log.draws);
    two.log.link = true;
    assert.ok(two.at(own + 3, 0.5, 1).cells.every(x => x === "gpu"), "the others go on");
    two.log.c.on.webglcontextlost({ preventDefault() {} });
    assert.ok(two.at(own + 3, 0.6, 1).cells.every(x => x === "gpu") && two.log.built === 3, "the GPU lost: made again");
    gpu = null;
}

// the effects
const N = box.TVEffects.length, cv = pic(), g = cv.getContext("2d");
const a = { dt: 1 / 30, beat: 0, kick: 0.4 };
const frame = held => { a.beat += 1 / 15; cv.log.length = 0; return box.TVEffect(held, g, cv, W, H, a); };
assert.ok(N === 8 && !frame([0, 0, 0, 0, 0, 0, 0, 0]) && !frame(undefined) && !cv.log.length, "none held: nothing drawn");
for (let i = 0; i < N; i++) for (const v of [1, 2, 3]) {
    const held = Array(N).fill(0);
    held[i] = v;
    let drew = 0;
    for (let k = 0; k < 40; k++) { assert.ok(frame(held)); drew += cv.log.length; }
    assert.ok(drew > 0, box.TVEffects[i] + " draws");
    assert.ok(!cv.log.some(l => l[0] === "fill" && /fff|white/.test(l[1]) && l[1] !== "#0ff"), "no white");
    assert.ok(g.globalAlpha === 1 && g.globalCompositeOperation === "source-over" && g.imageSmoothingEnabled && !g.st.length, box.TVEffects[i] + " leaves the context as it was");
    let k = 0;
    while (frame(Array(N).fill(0))) assert.ok(++k < 20, box.TVEffects[i] + " lets go");
}
const before = made;
for (let k = 0; k < 60; k++) frame([3, 3, 3, 3, 3, 3, 3, 3]);
assert.equal(made, before, "all of them at once, and no canvas made each frame");
// stutter: one frame a beat at full, so 30 frames of 2 beats take two pictures or three
while (frame(Array(N).fill(0)));
let took = 0;
for (let k = 0; k < 30; k++) { frame([0, 0, 0, 0, 0, 0, 3, 0]); if (!cv.log.some(l => l[1] === "own")) took++; }
assert.ok(took >= 2 && took <= 5, "stutter: new pictures " + took);
console.log("fx: ok");

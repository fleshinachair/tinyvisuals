// The TV page's mirror (viz.js mirrored()): the 6 and 8 way wedges must cover every sector of the screen exactly
// once (an odd wedge used to land on the sector before it, leaving every other one black), and a splice alternates
// the two decks wedge by wedge.
import assert from "node:assert/strict";
import fs from "node:fs";

const src = fs.readFileSync(new URL("../sidecar/web/viz.js", import.meta.url), "utf8");
const a = src.indexOf("function mirrored("), b = src.indexOf("// The beat while Move is stopped");
assert.ok(a > 0 && b > a, "mirrored() found");

// a canvas context that keeps the transform, and notes each clipped sector (as screen angles) and what was drawn in it
function run(k, under, beat) {
    let m = [1, 0, 0, 1, 0, 0];                       // a b c d e f
    const stack = [], clips = [], pt = (x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
    let path = null;
    const mul = n => { m = [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
                            m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]]; };
    const cx = {
        save() { stack.push(m.slice()); }, restore() { m = stack.pop(); },
        translate(x, y) { mul([1, 0, 0, 1, x, y]); }, scale(x, y) { mul([x, 0, 0, y, 0, 0]); },
        rotate(t) { mul([Math.cos(t), Math.sin(t), -Math.sin(t), Math.cos(t), 0, 0]); },
        beginPath() { path = {}; }, moveTo() {}, closePath() {},
        arc(x, y, r, a0, a1) { const p0 = pt(r * Math.cos(a0), r * Math.sin(a0)), p1 = pt(r * Math.cos(a1), r * Math.sin(a1)); path = { a0: Math.atan2(p0[1] - m[5], p0[0] - m[4]), a1: Math.atan2(p1[1] - m[5], p1[0] - m[4]) }; },
        clip() { clips.push({ ...path, img: null }); },
        drawImage(img) { if (clips.length && !clips.at(-1).img) clips.at(-1).img = img; },
    };
    const W = 1280, H = 720;
    new Function("cx", "W", "H", src.slice(a, b) + ";return mirrored;")(cx, W, H)("MIX", k, { beat }, under);
    return clips;
}

const TAU = Math.PI * 2, norm = x => ((x % TAU) + TAU) % TAU;
for (const k of [6, 8]) for (const beat of [0, 3.7, 20, 41.2]) {
    const clips = run(k, "OTHER", beat), w = TAU / k, spin = beat * Math.PI / 32;
    assert.equal(clips.length, k, k + " wedges");
    // each wedge's middle, as a sector number from the spin
    const sector = clips.map(c => { const mid = norm((c.a0 + c.a1 + (Math.abs(c.a1 - c.a0) > Math.PI ? TAU : 0)) / 2); return Math.floor(norm(mid - spin) / w); });
    assert.deepEqual([...sector].sort((x, y) => x - y), [...Array(k).keys()], k + "-way, beat " + beat + ": every sector painted once: " + sector);
    assert.deepEqual(clips.map(c => c.img), clips.map((c, i) => sector[i] % 2 ? "OTHER" : "MIX").map((_, i) => ["MIX", "OTHER"][clips.findIndex((c2, j) => j === i) & 1]),
        k + "-way splice: the decks take turns");
}
console.log("mirror: ok");

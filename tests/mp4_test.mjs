// Copyright (c) 2026 Mathew Taylor — Licensed under GPL-3.0-only
// scripts/record/mp4.js: the boxes add up, every sample is where the file says, and the times are the ones given.
// Run by scripts/test.sh.
import assert from "node:assert/strict";
import { mp4 } from "../scripts/record/mp4.js";

const sample = (n, v) => new Uint8Array(n).fill(v);
const video = { width: 960, height: 840, avcC: Uint8Array.of(1, 100, 0, 40), chunks: [0, 1, 2, 4, 5].map((k, i) => ({ data: sample(10 + i, 1 + i), at: k / 30, key: i === 0 || i === 3 })) };
const audio = { rate: 44100, channels: 2, asc: Uint8Array.of(0x12, 0x10), skip: 7, chunks: Array.from({ length: 9 }, (_, i) => ({ data: sample(20 + i, 100 + i) })) };
const f = mp4({ video, audio, seconds: 0.2 }), v = new DataView(f.buffer);
const name = at => String.fromCharCode(...f.slice(at + 4, at + 8));
const INSIDE = new Set(["moov", "trak", "mdia", "minf", "stbl", "edts"]);
function boxes(from, to) {
    const out = [];
    for (let at = from; at < to;) {
        const n = v.getUint32(at);
        assert.ok(n >= 8 && at + n <= to, name(at) + " fits");
        out.push({ type: name(at), at: at + 8, end: at + n, in: INSIDE.has(name(at)) ? boxes(at + 8, at + n) : [] });
        at += n;
    }
    return out;
}
const top = boxes(0, f.length), find = (b, ...p) => p.reduce((x, t) => x.in.find(y => y.type === t), b);
assert.deepEqual(top.map(b => b.type), ["ftyp", "moov", "mdat"], "what a player needs comes first");
const traks = top[1].in.filter(b => b.type === "trak");
assert.equal(traks.length, 2);
traks.forEach((t, k) => {
    const s = find(t, "mdia", "minf", "stbl"), list = (type, skip = 0) => { const b = find(s, type), n = v.getUint32(b.at + 4 + skip); return Array.from({ length: n }, (_, i) => v.getUint32(b.at + 8 + skip + 4 * i)); };
    const sizes = list("stsz", 4), at = list("stco"), given = [video, audio][k].chunks;
    assert.equal(sizes.length, given.length);
    given.forEach((c, i) => assert.deepEqual(f.slice(at[i], at[i] + sizes[i]), c.data, "sample " + i + " of track " + k));
    const b = find(s, "stts"), spans = [];
    for (let i = 0; i < v.getUint32(b.at + 4); i++) for (let n = v.getUint32(b.at + 8 + 8 * i); n--;) spans.push(v.getUint32(b.at + 12 + 8 * i));
    assert.deepEqual(spans, k ? Array(9).fill(1024) : [3000, 3000, 6000, 3000, 3000], "how long each lasts");
    if (!k) assert.deepEqual(list("stss"), [1, 4], "where it can start");
    assert.equal(v.getUint32(find(t, "edts", "elst").at + 12), k ? 7 : 0, "what is left out at the start");
});
console.log("mp4: ok");

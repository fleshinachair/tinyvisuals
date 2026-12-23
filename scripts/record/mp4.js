// Copyright (c) 2026 Mathew Taylor — Licensed under GPL-3.0-only
// An MP4 file from encoded H.264 and AAC: everything a player needs first (moov, then mdat), which Discord and phones
// play and preview at once. (Chrome's own recorder writes the fragmented kind.) Times are in seconds.
//   video: { width, height, avcC, chunks: [{ data, at, key }] }   in the order they are shown (no B-frames)
//   audio: { rate, channels, asc, chunks: [{ data }], skip }      1024 samples each; skip: samples to leave out at the start
const u8 = (...b) => Uint8Array.from(b), u16 = n => u8(n >> 8 & 255, n & 255), u32 = n => u8(n >>> 24, n >>> 16 & 255, n >>> 8 & 255, n & 255);
const text = s => Uint8Array.from(s, c => c.charCodeAt(0)), zero = n => new Uint8Array(n);
function join(...parts) {
    parts = parts.flat(9);
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) { out.set(p, at); at += p.length; }
    return out;
}
function box(type, ...body) { const b = join(...body); return join(u32(b.length + 8), text(type), b); }
const full = (type, version, flags, ...body) => box(type, u32(version << 24 | flags), ...body);
const MATRIX = [0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000].map(u32);
const desc = (tag, ...body) => { const b = join(...body); return join(u8(tag, 0x80, 0x80, 0x80, b.length), b); };   // (short ones only)

function runs(list) {                                 // equal ones in a row, counted: [[count, value]]
    const out = [];
    for (const v of list) if (out.length && out.at(-1)[1] === v) out.at(-1)[0]++; else out.push([1, v]);
    return out;
}

function track(id, t, seconds) {
    const { scale, sizes, spans, entry, media, keys, video, skip = 0 } = t, all = spans.reduce((a, b) => a + b, 0), ms = Math.round(seconds * 1000);
    const table = (type, list, ...head) => full(type, 0, 0, ...head, u32(list.length), list.map(u32));
    const stbl = at => box("stbl", full("stsd", 0, 0, u32(1), entry),
        full("stts", 0, 0, u32(runs(spans).length), runs(spans).map(r => [u32(r[0]), u32(r[1])])),
        keys ? table("stss", keys) : [],
        full("stsc", 0, 0, u32(1), u32(1), u32(1), u32(1)),
        full("stsz", 0, 0, u32(0), u32(sizes.length), sizes.map(u32)),
        table("stco", at));
    return at => box("trak",
        full("tkhd", 0, 3, u32(0), u32(0), u32(id), u32(0), u32(ms), zero(8), u16(0), u16(0), u16(video ? 0 : 0x100), u16(0), MATRIX,
             u32(video ? video.width * 65536 : 0), u32(video ? video.height * 65536 : 0)),
        box("edts", full("elst", 0, 0, u32(1), u32(ms), u32(skip), u16(1), u16(0))),
        box("mdia", full("mdhd", 0, 0, u32(0), u32(0), u32(scale), u32(all), u16(0x55c4), u16(0)),
            full("hdlr", 0, 0, u32(0), text(video ? "vide" : "soun"), zero(12), text(video ? "Video\0" : "Sound\0")),
            box("minf", media, box("dinf", full("dref", 0, 0, u32(1), full("url ", 0, 1))), stbl(at))));
}

export function mp4({ video, audio, seconds }) {
    const V = 90000, vAt = video.chunks.map(c => Math.round(c.at * V));
    const tracks = [{
        video, scale: V, sizes: video.chunks.map(c => c.data.length), data: video.chunks.map(c => c.data), when: video.chunks.map(c => c.at),
        spans: vAt.map((t, i) => Math.max(1, (i + 1 < vAt.length ? vAt[i + 1] : Math.max(t + 1, Math.round(seconds * V))) - t)),
        keys: video.chunks.flatMap((c, i) => c.key ? [i + 1] : []),
        media: full("vmhd", 0, 1, zero(8)),
        entry: box("avc1", zero(6), u16(1), zero(16), u16(video.width), u16(video.height), u32(0x480000), u32(0x480000), u32(0), u16(1), zero(32), u16(24), u16(0xffff), box("avcC", video.avcC)),
    }];
    if (audio && audio.chunks.length) tracks.push({
        scale: audio.rate, sizes: audio.chunks.map(c => c.data.length), data: audio.chunks.map(c => c.data), when: audio.chunks.map((c, i) => i * 1024 / audio.rate),
        spans: audio.chunks.map(() => 1024), skip: audio.skip || 0,
        media: full("smhd", 0, 0, zero(4)),
        entry: box("mp4a", zero(6), u16(1), zero(8), u16(audio.channels), u16(16), zero(4), u32(audio.rate * 65536),
            full("esds", 0, 0, desc(3, u16(1), u8(0), desc(4, u8(0x40, 0x15), zero(3), u32(0), u32(0), desc(5, audio.asc)), desc(6, u8(2))))),
    });
    // the picture and the sound side by side in the file, in the order they play
    const order = tracks.flatMap((t, k) => t.data.map((d, i) => ({ k, i, at: t.when[i], d }))).sort((a, b) => a.at - b.at || a.k - b.k);
    const make = tracks.map((t, k) => track(k + 1, t, seconds));
    const ftyp = box("ftyp", text("isom"), u32(0x200), text("isomiso2avc1mp41"));
    const moov = at => box("moov", full("mvhd", 0, 0, u32(0), u32(0), u32(1000), u32(Math.round(seconds * 1000)), u32(0x10000), u16(0x100), zero(10), MATRIX, zero(24), u32(tracks.length + 1)),
        make.map((m, k) => m(at[k])));
    const where = tracks.map(t => t.sizes.map(() => 0));
    let at = ftyp.length + moov(where).length + 8;
    for (const o of order) { where[o.k][o.i] = at; at += o.d.length; }
    return join(ftyp, moov(where), box("mdat", order.map(o => o.d)));
}

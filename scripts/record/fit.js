// Copyright (c) 2026 Mathew Taylor — Licensed under GPL-3.0-only
// Makes a recording fit in so many bytes. Encoding for a size while recording gave every second the same, so the busy
// ones broke up into blocks. Here the recording is kept at a high quality and encoded again afterwards at one quality all
// through (an H.264 quantizer, 0-51: the higher, the coarser): the bytes go where the picture needs them. If the size
// asks for a quantizer that shows blocks, the picture is made smaller instead: soft looks better than blocky.
const COARSE = 33, SCALES = [1, 0.75, 0.5];
const data = c => { const b = new Uint8Array(c.byteLength); c.copyTo(b); return b; };
const nap = ms => new Promise(r => setTimeout(r, ms));
const STUCK = 20000;                                      // ms without one more picture: the graphics chip isn't answering
export const about = m => m && m.decoderConfig ? { ...m.decoderConfig, description: m.decoderConfig.description && new Uint8Array(m.decoderConfig.description.slice(0)) } : null;

// how to ask an encoder for a quantizer, or null where it can't. Kept: asking can take seconds
const asked = {};
export const quantized = (w, h, fps) => asked[[w, h, fps]] = asked[[w, h, fps]] || ask(w, h, fps);
async function ask(width, height, fps) {
    for (const codec of ["avc1.640033", "avc1.640028", "avc1.4d0028", "avc1.42e028"]) for (const hardwareAcceleration of ["prefer-hardware", "no-preference"]) {
        const c = { codec, width, height, framerate: fps, hardwareAcceleration, bitrateMode: "quantizer", avc: { format: "avc" } };
        try { if ((await VideoEncoder.isConfigSupported(c)).supported) return c; } catch {}
    }
    return null;
}

// the pictures `list` (whole groups, each from a key picture on) encoded again, `scale` as large, at quantizer q, or (q
// null) at so many bits a second
async function again(from, list, scale, q, bits, fps, tell) {
    const w = Math.round(from.config.codedWidth * scale / 16) * 16, h = Math.round(from.config.codedHeight * scale / 8) * 8;
    const c = new OffscreenCanvas(w, h), g = c.getContext("2d", { alpha: false }), out = { width: w, height: h, avcC: null, chunks: [], bytes: 0 };
    g.imageSmoothingQuality = "high";
    let fail = null, done = 0, group = -1, moved = performance.now();
    const enc = new VideoEncoder({ error: e => { fail = fail || e; }, output: (k, m) => {
        moved = performance.now();
        const a = about(m);
        if (a && a.description) out.avcC = a.description;
        out.bytes += k.byteLength;
        out.chunks.push({ data: data(k), at: k.timestamp / 1e6, key: k.type === "key" });
    } });
    const config = q === null ? { codec: "avc1.640028", width: w, height: h, framerate: fps, bitrate: Math.round(bits), bitrateMode: "variable", avc: { format: "avc" } } : await quantized(w, h, fps);
    enc.configure(config);
    const dec = new VideoDecoder({ error: e => { fail = fail || e; }, output: f => {
        moved = performance.now();
        if (enc.state !== "configured") return f.close();
        g.drawImage(f, 0, 0, w, h);
        const n = new VideoFrame(c, { timestamp: f.timestamp, duration: Math.round(1e6 / fps) }), at = Math.floor(f.timestamp / 6e6 + 1e-6);
        f.close();
        // a key picture every 6 s (they are large), and where the list jumps
        enc.encode(n, { keyFrame: at !== group || jumps.has(n.timestamp), ...(q === null ? {} : { avc: { quantizer: q } }) });
        n.close();
        group = at;
        done++;
        if (tell) tell(done / list.length);
    } });
    const jumps = new Set();
    list.forEach((k, i) => { if (k.key && (!i || k.i !== list[i - 1].i + 1)) jumps.add(Math.round(k.at * 1e6)); });
    dec.configure(from.config);
    let give = null;
    const stuck = new Promise((_, no) => { give = no; });
    stuck.catch(() => {});
    const watch = setInterval(() => { if (performance.now() - moved > STUCK) { fail = fail || new Error("the encoder stopped"); give(fail); } }, 500);
    for (const k of list) {
        while (!fail && dec.decodeQueueSize + enc.encodeQueueSize > 10) await nap(2);
        if (fail) break;
        dec.decode(new EncodedVideoChunk({ type: k.key ? "key" : "delta", timestamp: Math.round(k.at * 1e6), data: k.data }));
    }
    try { if (!fail) await Promise.race([dec.flush().then(() => enc.flush()), stuck]); } catch (e) { fail = fail || e; }
    clearInterval(watch);
    if (dec.state !== "closed") dec.close();
    if (enc.state !== "closed") enc.close();
    if (fail) throw fail;
    return out;
}

// from: { config (the decoder's), chunks: [{ data, at, key }] }. Gives { width, height, avcC, chunks, q } in at most
// `room` bytes, or the nearest it can. tell(text, how far: 0-1) says how it goes.
export async function fit(from, room, seconds, fps, tell) {
    const all = from.chunks.map((k, i) => ({ ...k, i })), groups = [];
    for (const k of all) if (k.key) groups.push([k]); else groups.at(-1).push(k);
    if (!await quantized(from.config.codedWidth, from.config.codedHeight, fps)) {
        const bits = room * 8 / seconds;
        return again(from, all, bits > 3.6e6 ? 1 : bits > 1.8e6 ? 0.75 : 0.5, null, bits * 0.9, fps, u => tell(`Making it fit: ${Math.floor(u * 100)}%`, u));
    }
    // a few seconds from all over say what a quantizer costs: six coarser is about half the bytes
    const n = Math.min(Math.ceil(groups.length / 3), 5), some = Array.from({ length: n }, (_, i) => groups[Math.floor((i + 0.5) * groups.length / n)]).flat();
    let scale = 1, q = 0;
    for (const s of SCALES) {
        tell("Looking at the clip...", 0);
        const t = await again(from, some, s, 30, 0, fps, u => tell("Looking at the clip...", u));
        scale = s;
        q = Math.round(30 + 6 * Math.log2(t.bytes * all.length / some.length * 0.95 / room));
        if (q <= COARSE) break;
    }
    let best = null, tried = new Set();
    q = Math.max(14, Math.min(50, q));
    for (let pass = 1; pass <= 4 && !tried.has(q); pass++) {
        tried.add(q);
        const r = await again(from, all, scale, q, 0, fps, u => tell(`Making it fit, go ${pass}: ${Math.floor(u * 100)}%`, u));
        r.q = q;
        if (!best || (r.bytes <= room ? best.bytes > room || r.bytes > best.bytes : r.bytes < best.bytes)) best = r;
        if (r.bytes <= room && (r.bytes > room * 0.86 || q === 14)) break;
        const step = 6 * Math.log2(r.bytes / room);
        q = Math.max(14, Math.min(50, q + (step > 0 ? Math.max(1, Math.ceil(step)) : Math.min(-1, Math.ceil(step)))));
    }
    return best;
}

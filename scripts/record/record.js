// Copyright (c) 2026 Mathew Taylor — Licensed under GPL-3.0-only
// The recorder's page (scripts/record.mjs serves it): the TV page in a frame, the Move under it (move.js), both on one
// canvas, and the Move's sound as it is sent, into an MP4 (mp4.js).
//
// TIME. Everything is put where it happened, by this page's clock. The TV page shows what was heard 80 ms late (its
// JITTER), and record.mjs gives it a delay of -80 ms, so all of it is 80 ms behind: a picture drawn at t shows t - LATE.
// The Move's screen and lights wait as long. The sound has its own count of samples, which comes as it plays; the
// quickest arrival of the last while says when each was heard. The samples themselves come at the end: the Move's Wi-Fi
// can't carry them and the picture's data at once (hear.py).
import { drawnMove } from "/rec/live.js";
import { mp4 } from "/rec/mp4.js";
import { strip } from "/rec/move.js";
import { about, fit, quantized } from "/rec/fit.js";

const LATE = 80, FPS = 30, W = 1280, TVH = 720, H = TVH + strip.h, RATE = 44100;
const $ = id => document.getElementById(id), out = $("out"), g = out.getContext("2d", { alpha: false }), tv = $("tv");
const auto = +new URLSearchParams(location.search).get("go") || 0;
let rec = null, frames = 0, level = 0, busy = false, held = false;
const say = t => { $("say").textContent = t; };
// after a recording: over the picture, which stands still then and looked as if it hung
const far = (t, u) => { say(t); $("step").textContent = t; if (u === undefined) $("far").removeAttribute("value"); else $("far").value = u; };

// ---------------------------------------------------------------- what the Move sends
const live = drawnMove(LATE, peak => { level = Math.max(level * 0.8, peak); });

// ---------------------------------------------------------------- the picture
// The logo: on the TV's picture for its ten seconds when a recording starts (and when the module opens, as on the TV);
// when it goes, the small one lands beside the Move. The TV page's own copy draws the big one, so each keeps its letters.
let logoFrom = -1e9, drawn = 1e9;                         // drawn: the narrowest the TV page drew
const small = performance.now();
function logos(now) {
    const L = tv.contentWindow && tv.contentWindow.TVLOGO, b = L && L.beats ? L.beats() : null;
    if (L && L.came && L.came !== logos.came) { logos.came = L.came; if (now - logoFrom > 10000) logoFrom = L.came - performance.timeOrigin; }
    const t = (now - logoFrom) / 1000, beat = typeof b === "number" && isFinite(b) ? b : now / 500, long = TVLOGO.seconds;
    if (L && L.draw && t >= 0 && t < long) {
        const w = W * 0.32;
        g.save(); g.translate(W * 0.985 - w, TVH * 0.98 - w * L.shape); L.draw(g, w, t, beat, long); g.restore();
    }
    return t < long - 0.3 ? null : { t: Math.min(t - long + 0.3, (now - small) / 1000), beat };
}
function paint(now) {
    g.fillStyle = "#000"; g.fillRect(0, 0, W, TVH);
    try {
        const c = tv.contentDocument.getElementById("c");
        if (c && c.width) { drawn = Math.min(drawn, c.width); g.imageSmoothingQuality = "high"; g.drawImage(c, 0, 0, W, TVH); }
    } catch {}
    const logo = logos(now);
    g.save(); g.translate(0, TVH);
    live.draw(g, now, logo);
    g.restore();
}
let last = -1;
function tick() {
    const now = performance.now(), n = Math.floor(now * FPS / 1000);
    if (n !== last && !held) { last = n; paint(now); frames++; if (rec) rec.picture(now); }
    requestAnimationFrame(tick);
}
requestAnimationFrame(tick);

// ---------------------------------------------------------------- the recording
async function pick(list, Kind) { for (const c of list) try { if ((await Kind.isConfigSupported(c)).supported) return c; } catch {} return null; }

quantized(W, H, FPS);                                     // (asked now, so Record starts at once)
async function start(seconds, mb) {
    // recorded at a high quality; made to fit in mb afterwards (fit.js)
    const soundRate = mb && mb * 8e6 / seconds < 2e6 ? 96000 : 128000, w = W, h = H, base = { width: w, height: h, framerate: FPS, avc: { format: "avc" } };
    const qc = await quantized(w, h, FPS);
    const vc = qc || await pick(["avc1.640033", "avc1.640028", "avc1.4d0028", "avc1.42e028"].map(codec => ({ ...base, codec, bitrate: 20e6, bitrateMode: "variable" })), VideoEncoder);
    const ac = await pick([{ codec: "mp4a.40.2", sampleRate: RATE, numberOfChannels: 2, bitrate: soundRate }], AudioEncoder);
    if (!vc || !ac) throw new Error("this browser can't write MP4: use Chrome or Edge");
    let video = { width: w, height: h, avcC: null, chunks: [] }, audio = { rate: RATE, channels: 2, asc: null, chunks: [], skip: 0 };
    let unfit = false, fail = null, done = null, shown = -1, begun = 0, fed = 0, skipped = 0, peak = 0, config = null;
    const bad = e => { fail = fail || e; };
    const data = c => { const b = new Uint8Array(c.byteLength); c.copyTo(b); return b; };
    const ve = new VideoEncoder({ error: bad, output: (c, m) => {
        const a = about(m);
        if (a) { config = { ...a, codedWidth: w, codedHeight: h }; video.avcC = a.description; }
        video.chunks.push({ data: data(c), at: c.timestamp / 1e6, key: c.type === "key" });
    } });
    const ae = new AudioEncoder({ error: bad, output: (c, m) => {
        if (m && m.decoderConfig && m.decoderConfig.description) audio.asc = new Uint8Array(m.decoderConfig.description.slice(0));
        audio.chunks.push({ data: data(c) });
    } });
    ve.configure(vc); ae.configure(ac);
    const put = pcm => {                                     // stereo samples to the encoder
        const n = pcm.length / 2;
        const d = new AudioData({ format: "s16", sampleRate: RATE, numberOfFrames: n, numberOfChannels: 2, timestamp: Math.round(fed / RATE * 1e6), data: pcm });
        ae.encode(d); d.close(); fed += n;
        for (const v of pcm) peak = Math.max(peak, Math.abs(v));
    };
    const ended = new Promise(r => { done = r; });
    const check = () => { if (fail || shown >= seconds * FPS - 1) done(); };
    begun = performance.now() - LATE;
    live.watch();
    drawn = 1e9;
    logoFrom = performance.now() + 150;
    rec = {
        seconds, at: () => Math.max(0, (performance.now() - LATE - begun) / 1000),
        picture(now) {
            const k = Math.round((now - LATE - begun) * FPS / 1000);
            if (k <= shown || k >= seconds * FPS) return check();
            if (ve.encodeQueueSize > 8) { skipped++; return; }
            const f = new VideoFrame(out, { timestamp: Math.round(k / FPS * 1e6), duration: Math.round(1e6 / FPS) });
            ve.encode(f, { keyFrame: shown < 0 || Math.floor(k / 60) !== Math.floor(shown / 60), ...(qc ? { avc: { quantizer: 21 } } : {}) });
            f.close();
            shown = k;
            check();
        },
        stop() { seconds = this.seconds = Math.max(1, Math.min(seconds, Math.floor(this.at()))); done(); },
    };
    const guard = setTimeout(() => done(), (seconds + 2) * 1000);   // (the last pictures were skipped)
    await ended;
    clearTimeout(guard);
    const stall = live.stalled();
    rec = null;
    if (fail) throw fail;
    $("go").disabled = true; $("go").textContent = "Saving";
    far("Fetching the sound...");
    $("wait").hidden = false;
    // the sound of the same time, from the Move
    const whole = Math.round(seconds * RATE), first = Math.max(0, Math.round(live.sampleAt(begun)));
    const lost = new AbortController();
    const gone = () => lost.abort(new Error("the sound stopped coming from the Move"));
    let quiet = setTimeout(gone, 20000);
    const r = await fetch(`/move/sound?from=${first}&n=${whole}`, { signal: lost.signal });
    if (!r.ok) throw new Error("the sound didn't come");
    let rest = new Uint8Array(0);
    for (const from = r.body.getReader(); ;) {
        const { done: over, value } = await from.read();
        clearTimeout(quiet);
        if (over) break;
        quiet = setTimeout(gone, 20000);
        const all = new Uint8Array(rest.length + value.length);
        all.set(rest); all.set(value, rest.length);
        const n = all.length >> 2;
        if (n) put(new Int16Array(all.buffer.slice(0, n * 4)));
        rest = all.slice(n * 4);
        far(`Fetching the sound: ${Math.floor(fed / whole * 100)}%`, fed / whole);
    }
    if (fed < whole) throw new Error("the sound didn't all come");
    await Promise.all([ve.flush(), ae.flush()]);
    ve.close(); ae.close();
    video.chunks = video.chunks.filter(c => c.at < seconds);
    audio.chunks = audio.chunks.slice(0, Math.ceil(seconds * RATE / 1024) + 2);
    if (!video.chunks.length) throw new Error("no picture came");
    let file = mp4({ video, audio, seconds });
    const most = mb * 1e6 * 0.985;
    if (mb && file.length > most) {
        const over = file.length - video.chunks.reduce((n, c) => n + c.data.length, 0);      // the sound and the tables
        hold(true);
        try { video = await fit({ config, chunks: video.chunks }, most - over, seconds, FPS, far); } catch (e) { console.error(e); unfit = true; } finally { hold(false); }      // (better too large than lost)
        file = mp4({ video, audio, seconds });
    }
    return { file, w: video.width, h: video.height, q: video.q, frames: video.chunks.length, seconds, skipped, stall, drawn, unfit, peak: peak / 32768 };
}

// the TV page stands still while the clip is made to fit, which needs the graphics chip
function hold(on) {
    const v = tv.contentWindow;
    if (v && v.TVHOLD) v.TVHOLD(on);
    held = on;
}

async function record(seconds, mb) {
    busy = true;
    $("go").textContent = "Stop"; $("go").disabled = $("len").disabled = $("size").disabled = true;
    say("Starting...");
    try {
        const r = await start(seconds, mb);
        far("Writing the file...");
        const q = await fetch("/rec/save", { method: "POST", headers: { "X-TinyVisuals": "1", "Content-Type": "video/mp4" }, body: r.file });
        if (!q.ok) throw new Error("couldn't save it");
        const { path } = await q.json(), size = r.file.length / 1e6;
        say(`Saved: ${path} (${size.toFixed(1)} MB, ${r.seconds} s, ${r.w}x${r.h})` + (mb && size > mb ? `. It is over ${mb} MB` + (r.unfit ? ", as the graphics chip stopped answering: record again" : ": try a shorter one") : "") + (r.peak < 0.001 ? ". There was no sound" : "") + (r.frames < r.seconds * FPS * 0.85 ? `. This PC was busy, so it only drew ${Math.round(r.frames / r.seconds)} pictures a second: close what you can and record again for a smoother one` : "") + (r.stall > 0.4 ? `. The Move's Wi-Fi stalled for ${r.stall.toFixed(1)} s: record again if it shows` : ""));
        return { ...r, file: undefined, path, size, ok: true };
    } catch (e) { say("That didn't work: " + e.message); return { ok: false, error: e.message }; }
    finally { rec = null; busy = false; $("wait").hidden = true; $("go").textContent = "Record"; $("len").disabled = $("size").disabled = false; }
}
$("go").onclick = () => { if (rec) rec.stop(); else record(+$("len").value, +$("size").value); };

setInterval(() => {
    $("level").value = level;
    const ok = live.ok();
    $("go").disabled = !rec && (busy || !ok);
    if (rec) say("Recording " + rec.at().toFixed(0) + " of " + rec.seconds + " s");
    else if (busy) return;
    else if (!ok) say("Waiting for the Move: is it on, with Schwung's Display Mirror on?");
    else if (/^(Waiting|Connecting)/.test($("say").textContent)) say("Ready. The files go to your Videos folder, in TinyVisuals.");
}, 200);
if (auto) {
    const mb = +(new URLSearchParams(location.search).get("mb") || 10), t0 = performance.now();
    const wait = setInterval(async () => {                // the picture needs a few seconds to reach its size
        const up = performance.now() - t0;
        if (up < 8000 || (!live.ok() && up < 20000)) return;
        clearInterval(wait);
        const r = live.ok() ? await record(auto, mb) : { ok: false, error: "nothing came from the Move" };
        fetch("/rec/done", { method: "POST", headers: { "X-TinyVisuals": "1" }, body: JSON.stringify(r) });
    }, 200);
}

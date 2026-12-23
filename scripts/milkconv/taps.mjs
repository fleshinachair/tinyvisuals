// How well each MilkDrop preset answers a tap:  node scripts/milkconv/taps.mjs <out.jsonl> [windows] [pictures' folder] [id ...]
// Each plays three times in Chrome with the same sound and the same random numbers: left alone, tapped on the beat in four
// places with the light the pads paint (scenes.js milkPaint(); not their pull on the whole picture, which moves any preset a
// little and shows in none), and touched too faintly to see (a preset where that alone changes the picture would have
// changed anyway). A line each: { id, a, f, t }: a, f: what the taps and the faint touch changed, on a blurred picture:
// [in the tap's own disc, just round it, further off] 4, 10 and 14 frames after the first, then all over the picture
// 12 frames after the fourth: 0 nothing .. 1 all of it. w: how much of the picture is white, left alone and with the most the
// Virtual VJ taps (four at once on every beat, two bars of them; sidecar/taps.go), over the second bar. t: 1 if it answers well
// (good(), below). It carries on where it stopped.
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";

const [outFile, windows = "3", pictures = "", ...ids] = process.argv.slice(2);
if (!outFile) { console.error("node scripts/milkconv/taps.mjs <out.jsonl> [windows] [pictures' folder] [id ...]"); process.exit(1); }
const web = f => fs.readFileSync(new URL("../../sidecar/web/" + f, import.meta.url), "utf8");
const all = vm.runInNewContext(web("milk.js") + ";self.TVMilk", { self: {} });
const lines = fs.existsSync(outFile) ? fs.readFileSync(outFile, "utf8").trim().split("\n").filter(Boolean).map(l => JSON.parse(l)) : [];
const done = new Set(lines.map(x => x.id)), todo = all.filter(p => !done.has(p.id) && (!ids.length || ids.includes(p.id)));
const out = fs.createWriteStream(outFile, { flags: "a" }), lent = new Map(), T0 = Date.now();

const page = `<!doctype html><meta charset="utf-8"><script src="/butterchurn.min.js"></script><script src="/milkfast.js"></script><script>
const W = 320, H = 180, SPOTS = [[0.3, 0.35], [0.7, 0.65], [0.7, 0.35], [0.3, 0.65]], START = 60, BEAT = 15, COLOURS = [[1, 0.2, 0.2], [0.2, 1, 0.5], [0.3, 0.5, 1], [1, 0.8, 0.2]];
let sd = 1; Math.random = () => { sd = sd * 16807 % 2147483647; return sd / 2147483647; };
const c = document.createElement("canvas"); c.width = W; c.height = H;
c.getContext("webgl2", { alpha: false, antialias: false, depth: false, stencil: false, premultipliedAlpha: false, preserveDrawingBuffer: true });
const v = (butterchurn.default || butterchurn).createVisualizer(null, c, { width: W, height: H, meshWidth: 32, meshHeight: 24, pixelRatio: 1 }), r = v.renderer, raw = r.gl, prog = raw.createProgram();
[[raw.VERTEX_SHADER, "uniform vec4 d;out vec2 q;void main(){q=vec2(gl_VertexID&1,gl_VertexID>>1)*2.-1.;gl_Position=vec4(d.xy+q*d.zw,0.,1.);}"],
 [raw.FRAGMENT_SHADER, "precision mediump float;uniform vec4 c;in vec2 q;out vec4 o;void main(){float f=max(0.,1.-dot(q,q));o=vec4(c.rgb,c.a*f*f);}"]].forEach(x => {
    const s = raw.createShader(x[0]); raw.shaderSource(s, "#version 300 es\\n" + x[1]); raw.compileShader(s); raw.attachShader(prog, s); });
raw.linkProgram(prog);
const vao = raw.createVertexArray(), D = raw.getUniformLocation(prog, "d"), C = raw.getUniformLocation(prog, "c"), F = TVMilkFast(v), gl = r.gl, bw = r.basicWaveform, line = bw.drawBasicWaveform;
let dabs = [], dim = 1;
bw.drawBasicWaveform = function () {
    line.apply(bw, arguments);
    if (!dabs.length) return;
    gl.useProgram(prog); gl.bindVertexArray(vao); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    dabs.forEach(d => {
        const k = COLOURS[d.i], up = 0.35 * d.hit * dim, R = 0.09 + 0.1 * d.v + 0.09 * d.v * d.hit;
        gl.uniform4fv(D, [d.x * 2 - 1, 1 - d.y * 2, 2 * R * H / W, 2 * R]);
        gl.uniform4fv(C, [k[0] + (1 - k[0]) * up, k[1] + (1 - k[1]) * up, k[2] + (1 - k[2]) * up, d.faint ? 0.02 : (0.12 + 0.3 * d.v + 0.45 * d.v * d.hit) * dim]);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    });
    gl.bindVertexArray(null);
};
const wav = new Uint8Array(1024);
function sound(n) {
    const b = n % BEAT, k = Math.exp(-b / 4), q = Math.floor(n / BEAT) % 4, h = Math.exp(-(n % 8) / 2) * 0.5, bass = [55, 55, 65.4, 49][q];
    for (let i = 0; i < 1024; i++) { const T = (n * 1470 + i) / 44100; wav[i] = Math.max(0, Math.min(255, 128 + 70 * k * Math.sin(6.283 * (50 + 40 * k) * T) + 28 * Math.sin(6.283 * bass * 2 * T) * (b > 5 ? 1 : 0.4) + 20 * h * (Math.random() * 2 - 1) + 14 * Math.sin(6.283 * 440 * T) * (q % 2))); }
    return { timeByteArray: wav, timeByteArrayL: wav, timeByteArrayR: wav };
}
function begin(p) {
    sd = 5 + parseInt(p.id, 16) % 1e6; dabs = [];
    [r.prevWarpShader, r.prevCompShader].forEach(x => { const q = x && x.shaderProgram; if (!q) return; (gl.getAttachedShaders(q) || []).forEach(y => gl.deleteShader(y)); gl.deleteProgram(q); });
    F.load(p.id, p.text, 0);
    [r.prevFrameBuffer, r.targetFrameBuffer].forEach(f => { gl.bindFramebuffer(gl.FRAMEBUFFER, f); gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT); });
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    r.frameNum = 0; r.time = 0;
}
function step(n, how) {                                      // how: 0 left alone, 1 tapped, 2 touched faintly, 3 the most the VJ does
    const at = n - START, i = Math.floor(at / BEAT), age = at % BEAT;
    dabs = [];
    if (how === 3 && at >= 0 && age < 4) for (let j = 0; j < 4; j++) dabs.push({ i: j & 1 ? 3 - i % 4 : i % 4, x: j & 1 ? 0.9375 - 0.125 * (i % 3) : 0.0625 + 0.125 * (i % 3), y: j & 2 ? 0.625 : 0.375, hit: 1 - age / 4, v: 0.5 });
    else if (how && at >= 0 && i < 4 && age < 4) dabs.push({ i, x: SPOTS[i][0], y: SPOTS[i][1], hit: 1 - age / 4, v: 0.8, faint: how === 2 });
    sd = 4000 + n; const a = sound(n); sd = 1000 + n;
    v.render({ audioLevels: a, elapsedTime: 1 / 30 });
}
const KEEP = [START + 4, START + 10, START + 14, START + 3 * BEAT + 12], LAST = START + 8 * BEAT - 1;
const whiteAt = n => n >= START + 4 * BEAT && n % 5 === 0;
const pix = () => { const d = new Uint8Array(W * H * 4); gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, d); return d; };
function play(p, how, end) {                                 // (first a while for the sound: what the engine keeps of it settles to the same each time)
    const got = [], w = [];
    begin(p); for (let n = 0; n < 40; n++) step(n, 0);
    begin(p); for (let n = 0; n <= end; n++) {
        step(n, how);
        if (KEEP.includes(n)) got.push(pix());
        if (end === LAST && whiteAt(n)) w.push(white(pix()));
    }
    got.w = w.length ? +(w.reduce((x, y) => x + y, 0) / w.length).toFixed(3) : 0;
    return got;
}
const Q = 10;                                                // the blur: squares of 10 pixels
function blur(d) {
    const o = new Float32Array(W / Q * (H / Q) * 3);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) for (let k = 0; k < 3; k++) o[(Math.floor(y / Q) * W / Q + Math.floor(x / Q)) * 3 + k] += d[(y * W + x) * 4 + k] / 255 / Q / Q;
    return o;
}
function white(d) {                                          // how much of it is near enough white
    const b = blur(d); let n = 0;
    for (let i = 0; i < b.length; i += 3) n += Math.min(b[i], b[i + 1], b[i + 2]) > 0.75 ? 1 : 0;
    return n / (b.length / 3);
}
function differ(a, b, last) {
    const s = [0, 0, 0], m = [0, 0, 0];
    a = blur(a); b = blur(b);
    for (let y = 0; y < H / Q; y++) for (let x = 0; x < W / Q; x++) {
        const i = (y * W / Q + x) * 3, d = Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2])), w = Math.max(0, Math.min(1, (d - 0.06) / 0.24));
        const q = last ? 0 : Math.hypot(((x + 0.5) * Q / W - SPOTS[0][0]) * W / H, 1 - (y + 0.5) * Q / H - SPOTS[0][1]), z = q < 0.2 ? 0 : q < 0.5 ? 1 : 2;
        s[z] += w; m[z]++;
    }
    return last ? +(s[0] / m[0]).toFixed(3) : s.map((x, i) => +(x / m[i]).toFixed(3));
}
function one(p) {
    dim = p.s ? 0.35 : 1;
    const end = KEEP[3], A = play(p, 0, end), B = play(p, 1, end), C2 = play(p, 2, end), o = { id: p.id, a: [], f: [], w: [play(p, 0, LAST).w, play(p, 3, LAST).w] };
    KEEP.forEach((n, i) => { o.a.push(differ(A[i], B[i], i === 3)); o.f.push(differ(A[i], C2[i], i === 3)); });
    if (p.pictures) {                                        // alone and tapped, a third of a second after the first and the fourth
        const t = document.createElement("canvas"); t.width = 2 * W; t.height = 2 * H; const g = t.getContext("2d"), s = document.createElement("canvas"); s.width = W; s.height = H;
        [[A[1], 0, 0], [B[1], 1, 0], [A[3], 0, 1], [B[3], 1, 1]].forEach(([d, x, y]) => { const im = new ImageData(W, H); for (let j = 0; j < H; j++) im.data.set(d.subarray((H - 1 - j) * W * 4, (H - j) * W * 4), j * W * 4); for (let j = 3; j < im.data.length; j += 4) im.data[j] = 255; s.getContext("2d").putImageData(im, 0, 0); g.drawImage(s, x * W, y * H); });
        o.jpg = t.toDataURL("image/jpeg", 0.75).slice(23);
    }
    return o;
}
(async () => {
    for (let i = 0; i < 40; i++) {
        const q = await fetch("/next"); if (q.status !== 200) return;
        const p = await q.json(); let o;
        try { o = one(p); } catch (e) { o = { id: p.id, bad: String(e).slice(0, 140) }; }
        if (gl.isContextLost()) o = { id: p.id, bad: "lost" };
        await fetch("/got", { method: "POST", body: JSON.stringify(o) });
        if (o.bad === "lost") break;
    }
    location.reload();
})();
</script>`;

// It answers well: the light goes on past the tap's own disc, near it or (which counts for more) further off, and after four taps the
// picture has changed, more than a touch nobody sees changes it. The marks were set by looking: of the 888, sorted by this sum, the
// first third or so bloom, mirror the tap or carry it round; those after are mostly a disc that fades. Nor one that goes white
// under the Virtual VJ's taps: seconds of white are no fun.
export function good(o) {
    if (o.bad) return 0;
    const past = j => (o.a[1][j] + o.a[2][j] - o.f[1][j] - o.f[2][j]) / 2, whole = o.a[3] - o.f[3];
    return o.w[1] < 0.3 && o.w[1] - o.w[0] < 0.12 && whole >= 0.07 && past(1) + 1.5 * past(2) + whole >= 0.4 ? 1 : 0;
}

const kids = [], prof = fs.mkdtempSync(path.join(os.tmpdir(), "tinyvisuals-taps-"));
let at = 0, n = 0;
const chrome = [process.env.CHROME, "C:/Program Files/Google/Chrome/Application/chrome.exe", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].find(f => f && fs.existsSync(f));
const stop = () => {
    console.log(`${n} of ${todo.length} in ${((Date.now() - T0) / 1000).toFixed(0)} s`);
    kids.forEach(k => k.kill()); srv.close(); srv.closeAllConnections();
    out.end(() => setTimeout(() => { fs.rmSync(prof, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); process.exit(0); }, 1000));
};
const got = o => { if (!lent.delete(o.id)) return; o.t = good(o); out.write(JSON.stringify(o) + "\n"); if (++n >= todo.length) stop(); };
const srv = http.createServer((q, s) => {
    const u = q.url.slice(1);
    if (/^(butterchurn\.min|milkfast)\.js$/.test(u)) { s.setHeader("Content-Type", "text/javascript"); return s.end(web(u)); }
    if (u === "next") {
        const p = todo[at++];
        if (!p) { s.statusCode = 204; return s.end(); }
        lent.set(p.id, Date.now());
        return s.end(JSON.stringify({ id: p.id, s: p.s, pictures: !!pictures, text: web("milk/" + p.id + ".json") }));
    }
    if (u === "got") {
        let b = "";
        q.on("data", d => { b += d; }).on("end", () => {
            s.end();
            const o = JSON.parse(b);
            if (o.jpg) { fs.writeFileSync(path.join(pictures, o.id + ".jpg"), Buffer.from(o.jpg, "base64")); delete o.jpg; }
            got(o);
        });
        return;
    }
    s.setHeader("Content-Type", "text/html"); s.end(page);
});
console.log(todo.length, "to do,", done.size, "done already");
if (!todo.length) process.exit(0);
if (pictures) fs.mkdirSync(pictures, { recursive: true });
srv.listen(0, "127.0.0.1", () => {
    for (let i = 0; i < +windows; i++) kids.push(spawn(chrome, ["--headless=new", "--user-data-dir=" + path.join(prof, String(i)), "--no-first-run", "--disable-background-networking", "--disable-component-update", `http://127.0.0.1:${srv.address().port}/`, "--remote-debugging-port=0"], { stdio: "ignore" }));
});
setInterval(() => { for (const [id, t] of lent) if (Date.now() - t > 30000) got({ id, bad: "stuck" }); }, 3000);

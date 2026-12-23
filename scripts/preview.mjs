// Copyright (c) 2026 Mathew Taylor — Licensed under GPL-3.0-only
// The TV page on this PC, without the Move: a stand-in for the service, with made-up music at 120 bpm.
//   node scripts/preview.mjs [port]     then http://127.0.0.1:8095/       go through the MilkDrop presets (keep, bin), by kind, and try the ways they change
//                                            http://127.0.0.1:8095/tv     the TV page alone
// The sorting is saved in scripts/milk-picks.json as it is made; "node scripts/milk.mjs" then takes the binned out.
// POST /set merges its JSON into the state the TV page gets (a look, say), for trying things; POST /touch sends it as
// the finger and the pads ({ x, y, on, p: [[pad, how hard, hits so far, how hard hit]] }), and POST /hit a show's own hit ({ x, y, vel }). This PC only.
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import vm from "node:vm";

const here = import.meta.dirname, web = path.join(here, "../sidecar/web"), port = +(process.argv[2] || 8095);
const picksFile = path.join(here, "milk-picks.json");
const box = { self: {} };
vm.runInNewContext(fs.readFileSync(path.join(web, "milknames.js"), "utf8"), box);
for (const f of ["glt.js", "fx.js"]) vm.runInNewContext(fs.readFileSync(path.join(web, f), "utf8"), Object.assign(box, { document: {} }));
const names = box.self.TVMilkNames, known = new Set(names.map(n => n[0]));
const fresh = JSON.parse(fs.readFileSync(path.join(here, "milkpack.json"), "utf8")).filter(x => x[6] !== "butterchurn-presets" && known.has(x[0])).map(x => x[0]);   // the ones new in 0.2
const picks = fs.existsSync(picksFile) ? JSON.parse(fs.readFileSync(picksFile, "utf8")) : { keep: [], bin: [] };
const save = () => {
    const line = l => "[" + l.map(x => JSON.stringify(x)).join(", ") + "]";
    fs.writeFileSync(picksFile + ".new", `{\n  "keep": ${line(picks.keep)},\n  "bin": ${line(picks.bin)}\n}\n`);
    fs.renameSync(picksFile + ".new", picksFile);
};

const t0 = Date.now(), now = () => Date.now() - t0;
const state = {
    bar: 4, delay: 0, flash: false, fx: { black: false, strobe: false, freeze: false }, grid: { run: true, b0: 0, bpm: 120 },
    heard: { run: false, b0: 0, bpm: 0 }, lead: 110, open: true, padAuto: false, paramAuto: false, quant: 0.5, remote: true, saved: 0,
    screen: 1, webs: [], yt: "", milk: "", trans: 0, look: { a: 22, b: 0, xf: 0, mode: 0, hue: 0, energy: 70, trails: 0, kal: 0, param: 0 },
};
const clients = new Set();
const say = (r, event, data) => r.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
const tell = () => clients.forEach(r => say(r, "state", { ...state, now: now() }));

// the music: a kick on the beat, a clap on 2 and 4, off-beat hats, a bass line and a pad over four bars
const BASS = [55, 55, 65.4, 49], TAU = 2 * Math.PI;
function sample(s) {
    const beat = s * 2, q = (beat % 1) / 2, off = ((beat + 0.5) % 1) / 2, clap = ((beat + 1) % 2) / 2, bar = Math.floor(beat / 4) % 4;
    return 0.55 * Math.exp(-q / 0.09) * Math.sin(TAU * (50 * q + 4 * (1 - Math.exp(-q / 0.02)))) +
        0.18 * Math.sin(TAU * BASS[bar] * s) * (1 - Math.exp(-q / 0.08)) +
        0.05 * (Math.sin(TAU * 4 * BASS[bar] * s) + Math.sin(TAU * 4.76 * BASS[bar] * s) + Math.sin(TAU * 6 * BASS[bar] * s)) +
        (Math.random() * 2 - 1) * (0.03 + 0.14 * Math.exp(-off / 0.03) + 0.22 * Math.exp(-clap / 0.05));
}
let kicks = 0, tick = 0, hits = 0;
setInterval(() => {
    const t = now(), beat = Math.floor(t / 500), l = [];
    const kick = beat !== kicks ? 220 : 0, q = t % 500, off = (t + 250) % 500, clap = (t + 500) % 1000;
    kicks = beat;
    l.push([t, 90 + 140 * Math.exp(-q / 140), 110 + 90 * Math.exp(-clap / 120), 80 + 120 * Math.exp(-off / 70), kicks, kick, 0]);
    clients.forEach(r => say(r, "f", l));
    if (++tick % 2) return;
    const b = Buffer.alloc(1024);
    for (let j = 0; j < 1024; j++) b[j] = Math.max(0, Math.min(255, 128 + 127 * sample(t / 1000 + (j - 1024) / 44100)));
    clients.forEach(r => say(r, "w", { at: t, v: b.toString("base64") }));
}, 20);
setInterval(tell, 2000);

const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>MilkDrop presets</title><style>
  html,body{margin:0;height:100%;background:#000;color:#ddd;font:15px/1.4 system-ui,sans-serif;overflow:hidden}
  body{display:flex;flex-direction:column}
  iframe{flex:1;border:0;width:100%;pointer-events:none}
  #bar{display:flex;gap:8px;align-items:center;padding:10px 14px;background:#16181c;flex-wrap:wrap}
  #txt{flex:1 1 200px;min-width:0} #name{font-weight:600;overflow-wrap:anywhere} #info{color:#99a}
  button,select{font:inherit;color:#eee;background:#2a2e36;border:1px solid #444;border-radius:8px;padding:9px 12px;cursor:pointer} select{max-width:170px}
  button:focus-visible,select:focus-visible{outline:2px solid #8cf}
  #auto.on{background:#2b5a8a} #keep.on{background:#1f6b3a} #bin.on{background:#8a2b2b} kbd{color:#99a;font:12px monospace;margin-left:6px}
</style></head><body>
<iframe src="/tv?hud=0" title="The picture"></iframe>
<div id="bar"><div id="txt"><div id="name"></div><div id="info" role="status"></div></div>
<select id="kind" aria-label="Which presets"><option value="new">New, not checked</option><option value="0">Not checked yet</option><option value="1">Kept</option><option value="-1">Binned</option><option value="all">All</option></select>
<select id="sort" aria-label="Which kind"><option value="-1">All kinds</option>${box.self.TVMilkKinds.map((k, i) => `<option value="${i}">${k} (${names.filter(n => n[2] === i).length})</option>`).join("")}</select>
<select id="trans" aria-label="How they change"><option value="0">Change: any</option><option value="1">Change: dissolve</option>${box.self.TVChanges.map((c, i) => i ? `<option value="${i + 1}">Change: ${c}</option>` : "").join("")}</select>
<button id="auto">Auto<kbd>A</kbd></button>
<button id="back">Back<kbd>&larr;</kbd></button><button id="bin">Bin<kbd>B</kbd></button><button id="keep">Keep<kbd>K</kbd></button><button id="next">Next<kbd>&rarr;</kbd></button></div>
<script src="/static/milknames.js"></script><script>
  var L = self.TVMilkNames.slice().sort(function (a, b) { return a[0] < b[0] ? -1 : 1; }), NEW = ${JSON.stringify(Object.fromEntries(fresh.map(x => [x, 1])))}, P = null, at = 0, seen = [], $ = function (i) { return document.getElementById(i); };
  function send(u, o) { return fetch(u, { method: "POST", headers: { "X-TinyVisuals": "1" }, body: JSON.stringify(o) }).then(function (r) { if (!r.ok) throw 0; }).catch(function () { $("info").textContent = "Not saved: the preview has stopped. Start it again and reload this page."; throw 0; }); }
  function mark(i) { var id = L[i][0]; return P.keep.indexOf(id) >= 0 ? 1 : P.bin.indexOf(id) >= 0 ? -1 : 0; }
  function show(i) { at = i; draw(); send("/set", { milk: L[i][0] }).catch(function () {}); }
  function draw() {
    var m = mark(at), done = P.keep.length + P.bin.length;
    $("name").textContent = L[at][1];
    $("info").textContent = self.TVMilkKinds[L[at][2]] + " \\u00b7 " + (m > 0 ? "Kept \\u00b7 " : m < 0 ? "Binned \\u00b7 " : "") + done + " of " + L.length + " checked: " + P.keep.length + " kept, " + P.bin.length + " binned" + (done >= L.length ? ". All done!" : "");
    $("keep").classList.toggle("on", m > 0); $("bin").classList.toggle("on", m < 0);
  }
  // (L goes by id, which mixes the kinds and the authors, the same way each time)
  function fits(i) {
    var k = $("kind").value, s = +$("sort").value;
    return (k === "all" || (k === "new" ? NEW[L[i][0]] && !mark(i) : mark(i) === +k)) && (s < 0 || L[i][2] === s);
  }
  function next() {
    for (var d = 1; d <= L.length; d++) { var i = (at + d) % L.length; if (i !== at && fits(i)) { seen.push(at); return show(i); } }
    draw();
  }
  function back() { if (seen.length) show(seen.pop()); }
  function put(v) {
    var id = L[at][0], was = mark(at), not = function (x) { return x !== id; }, old = P;
    P = { keep: P.keep.filter(not), bin: P.bin.filter(not) };
    if (v !== was) (v > 0 ? P.keep : P.bin).push(id);
    draw();
    send("/mark", { id: id, mark: v === was ? 0 : v }).then(function () { if (v !== was) next(); }, function () { P = old; });
  }
  $("next").onclick = next; $("back").onclick = back;
  $("keep").onclick = function () { put(1); }; $("bin").onclick = function () { put(-1); };
  $("kind").onchange = $("sort").onchange = function () { this.blur(); next(); };
  $("trans").onchange = function () { this.blur(); send("/set", { trans: +this.value }).then(next, function () {}); };
  var timer = 0;                              // Auto: any of them, another every ten seconds
  function auto() {
    clearInterval(timer);
    timer = timer ? 0 : setInterval(any, 10000);
    $("auto").classList.toggle("on", !!timer);
    if (timer) any();
  }
  function any() {
    var some = L.map(function (x, i) { return i; }).filter(function (i) { return i !== at && fits(i); });
    if (some.length) { seen.push(at); show(some[Math.floor(Math.random() * some.length)]); }
  }
  $("auto").onclick = auto;
  addEventListener("keydown", function (e) {
    if (e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.target.tagName === "SELECT") return;
    var f = { ArrowRight: next, ArrowLeft: back, a: auto, k: function () { put(1); }, b: function () { put(-1); } }[e.key.length === 1 ? e.key.toLowerCase() : e.key];
    if (f) { e.preventDefault(); f(); }
  });
  fetch("/picks").then(function (r) { return r.json(); }).then(function (p) {
    P = p;
    for (var i = 0; i < L.length - 1 && !fits(i); i++);
    show(fits(i) ? i : 0);
  });
</script></body></html>`;

const TYPES = { ".js": "text/javascript", ".html": "text/html; charset=utf-8" };
http.createServer((q, r) => {
    const u = new URL(q.url, "http://x").pathname;
    const out = (code, type, body) => { r.writeHead(code, { "Content-Type": type, "Cache-Control": "no-store" }); r.end(body); };
    if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(q.headers.host || "")) return out(403, "text/plain", "this PC only");
    if (q.method === "POST") {
        let d = "";
        q.on("data", x => { if (d.length < 1e5) d += x; });
        q.on("end", () => {
            if (u === "/api/probe") return out(204, "text/plain", "");
            if (q.headers["x-tinyvisuals"] !== "1") return out(403, "text/plain", "no");
            let o;
            try { o = JSON.parse(d); } catch { return out(400, "text/plain", "not JSON"); }
            if (u === "/touch") { clients.forEach(r => say(r, "t", { x: 500, y: 500, on: false, at: now(), ...o })); return out(204, "text/plain", ""); }
            if (u === "/hit") { clients.forEach(r => say(r, "ev", { id: ++hits, kind: "burst", x: 0.0625, y: 0.125, vel: 100, at: now(), beat: -1, ...o })); return out(204, "text/plain", ""); }
            if (u === "/set") { Object.assign(state, o); tell(); return out(204, "text/plain", ""); }
            if (u === "/mark" && known.has(o.id)) {
                for (const k of ["keep", "bin"]) picks[k] = picks[k].filter(x => x !== o.id);
                if (o.mark) picks[o.mark > 0 ? "keep" : "bin"].push(o.id);
                try { save(); } catch (e) { console.error(e.message); return out(500, "text/plain", "not saved"); }
                return out(204, "text/plain", "");
            }
            out(404, "text/plain", "no");
        });
        return;
    }
    if (u === "/") return out(200, TYPES[".html"], PAGE);
    if (u === "/picks") return out(200, "application/json", JSON.stringify({ keep: picks.keep.filter(x => known.has(x)), bin: picks.bin.filter(x => known.has(x)) }));
    if (u === "/api/clock") return out(200, "application/json", JSON.stringify({ t: now() }));
    if (u === "/api/events") {
        r.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
        say(r, "state", { ...state, now: now() });
        clients.add(r);
        q.on("close", () => clients.delete(r));
        return;
    }
    const f = u === "/tv" ? "index.html" : /^\/static\/milk\/[0-9a-f]{6}\.json$/.test(u) ? "milk/" + path.basename(u) : path.basename(u);
    try { out(200, TYPES[path.extname(f)] || "text/plain", fs.readFileSync(path.join(web, f))); } catch { out(404, "text/plain", "no"); }
}).listen(port, "127.0.0.1", () => console.log(`Sort the MilkDrop presets: http://127.0.0.1:${port}/`));

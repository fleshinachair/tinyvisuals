// Copyright (c) 2026 Mathew Taylor — Licensed under GPL-3.0-only
// Records what TinyVisuals shows, for sharing: the TV picture, and under it the Move's screen, knobs, pads and steps as
// they are played, with the Move's own sound, as an MP4 in Videos/TinyVisuals. On a PC, with the Move on the network:
//   node scripts/record.mjs                 a window with a Record button
//   node scripts/record.mjs 30              30 seconds from now, no window, under 10 MB (Discord's limit)
//   node scripts/record.mjs 30 50           ... under 50 MB; 0: best quality
// MOVE_HOST says which Move (move.local), MOVE_USER who (ableton). Needs Chrome or Edge, and ssh to the Move with a key.
//
// It only reads. The TV page (sidecar/web, fed by the Move's port 8090) is drawn again here. Where the Move has Web Video
// on, MilkDrop shows instead: a page can't record another site's player, and the black looked as if it hung. The Move's
// screen and lights come from Schwung's display server (its setting: Display Mirror), which only the Move itself can
// reach: hence ssh. The sound is Schwung's ring of the full mix, kept on the Move while it plays and
// fetched at the end (record/hear.py). What the page says of itself (/api/probe) stays here, so the service doesn't take
// this PC for the TV.
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";

const host = process.env.MOVE_HOST || "move.local", user = process.env.MOVE_USER || "ableton";
const secs = +(process.argv[2] || 0), mb = process.argv[3] === undefined ? 10 : +process.argv[3];
if (!(secs >= 0 && secs <= 120) || !(mb >= 0)) { console.error("node scripts/record.mjs [seconds, up to 120 [megabytes]]"); process.exit(1); }
const here = path.join(import.meta.dirname, "record"), LATE = 80;
const folder = path.join(process.env.RECORD_DIR || path.join(os.homedir(), "Videos", "TinyVisuals"));
const TYPES = { ".js": "text/javascript", ".html": "text/html; charset=utf-8", ".json": "application/json" };
const freePort = () => new Promise((ok, no) => { const s = net.createServer().once("error", no).listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => ok(p)); }); });
const kids = [];
let ending = false;
function end(code, why) { if (ending) return; ending = true; if (why) console.error(why); kids.forEach(k => { try { k.kill(); } catch {} }); setTimeout(() => process.exit(code), 300); }
process.on("SIGINT", () => end(0)); process.on("SIGTERM", () => end(0));

// the Move's display server, brought here
const tunnel = await freePort();
const ssh = spawn("ssh", ["-o", "BatchMode=yes", "-o", "ExitOnForwardFailure=yes", "-o", "ConnectTimeout=8", "-o", "ServerAliveInterval=5", "-N", "-L", `127.0.0.1:${tunnel}:127.0.0.1:7681`, `${user}@${host}`], { stdio: ["ignore", "ignore", "pipe"] });
let sshSaid = "";
ssh.stderr.on("data", d => { sshSaid = (sshSaid + d).slice(-600); });
ssh.on("error", e => end(1, "can't run ssh: " + e.message));
ssh.on("exit", () => end(1, `lost the Move (${user}@${host}). Is it on? MOVE_HOST=<its address> says where it is.\n${sshSaid.trim()}`));
kids.push(ssh);

// the Move's sound (record/hear.py): its count as it goes, for the page, and the samples when the page wants them
const helper = fs.readFileSync(path.join(here, "hear.py")).toString("base64");
const ear = spawn("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=8", "-o", "ServerAliveInterval=5", `${user}@${host}`, `exec python3 -c "import base64;exec(base64.b64decode('${helper}'))"`], { stdio: ["pipe", "pipe", "pipe"] });
let earSaid = "", got = Buffer.alloc(0), wants = null;
const counters = new Set();
ear.stderr.on("data", d => { earSaid = (earSaid + d).slice(-600); });
ear.stdin.on("error", () => {});
ear.on("exit", () => end(1, `the Move's sound can't be read. Is Schwung's Display Mirror on?\n${earSaid.trim()}`));
kids.push(ear);
ear.stdout.on("data", d => {
    got = got.length ? Buffer.concat([got, d]) : d;
    for (let i; (i = got.indexOf(10)) >= 0;) {
        const [what, a, b] = got.toString("latin1", 0, i).split(" ");
        if (what === "s") {
            const end = i + 1 + b * 4;
            if (got.length < end) return;
            if (wants) { wants.res.write(got.subarray(i + 1, end)); if ((wants.left -= b) <= 0) { wants.res.end(); wants = null; } }
            i = end - 1;
        } else for (const c of counters) c.write(`data: [${a},${b}]\n\n`);
        got = got.subarray(i + 1);
    }
});

// the state as the recording wants it: 80 ms behind (record.js, TIME), with the preset the TV has, and MilkDrop for Web
// Video (tests/ui_test.mjs checks the scenes' numbers)
const WEB = 21, MILK = 22;
function forRecording(event) {
    const m = /^event: state\ndata: (.*)$/s.exec(event);
    if (!m) return event;
    const st = JSON.parse(m[1]);
    st.delay = -LATE;
    if (!st.milk && st.milkNow) st.milk = st.milkNow;
    if (st.look) for (const deck of ["a", "b"]) if (st.look[deck] === WEB) st.look[deck] = MILK;
    st.yt = "";
    return "event: state\ndata: " + JSON.stringify(st);
}
function pass(req, res, to, change) {
    const q = http.request({ host: to.host, port: to.port, path: to.path, method: "GET", headers: { Accept: req.headers.accept || "*/*" } }, r => {
        res.writeHead(r.statusCode, { "Content-Type": r.headers["content-type"] || "application/octet-stream", "Cache-Control": "no-store" });
        if (!change) return void r.pipe(res);
        let text = "";
        r.setEncoding("utf8");
        r.on("data", d => {
            text += d;
            for (let i; (i = text.indexOf("\n\n")) >= 0; text = text.slice(i + 2)) res.write(change(text.slice(0, i)) + "\n\n");
        });
        r.on("end", () => res.end());
    });
    q.setNoDelay(true);
    q.on("error", () => { if (!res.headersSent) res.writeHead(502); res.end(); });
    res.on("close", () => q.destroy());
    q.end();
}
// The TV page itself is this repository's (keep it the version that is on the Move): 2 MB at once chokes a weak Wi-Fi
const web = path.join(here, "../../sidecar/web");
function own(res, name) {
    if (!/^([a-z0-9.]+\.(js|html)|milk\/[0-9a-f]{6}\.json)$/.test(name) || !fs.existsSync(path.join(web, name))) { res.writeHead(404); return res.end(); }
    let b = fs.readFileSync(path.join(web, name));
    // the logo is on a layer of its own, which the recorder can't see: there it only notes when it came, and the recorder
    // draws it (record.js)
    if (name === "logo.js") b += "\nTVLOGO.show = function (beats) { TVLOGO.beats = beats; TVLOGO.came = performance.timeOrigin + performance.now(); };\n" +
        "(function () { var next = self.requestAnimationFrame.bind(self), wait = null; self.requestAnimationFrame = function (f) { return wait ? wait.push(f) : next(f); };\n" +
        "self.TVHOLD = function (on) { var w = wait; wait = on ? w || [] : null; if (!on && w) w.forEach(function (f) { next(f); }); }; })();\n";
    res.writeHead(200, { "Content-Type": TYPES[path.extname(name)], "Cache-Control": "no-store" });
    res.end(b);
}
const read = (req, most) => new Promise((ok, no) => {
    const parts = []; let n = 0;
    req.on("data", d => { n += d.length; if (n > most) { req.destroy(); no(new Error("too big")); } else parts.push(d); });
    req.on("end", () => ok(Buffer.concat(parts))); req.on("error", no);
});
const port = await freePort();
const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, "http://x"), p = u.pathname, tv = path => pass(req, res, { host, port: 8090, path });
    try {
        if (req.headers.host !== "127.0.0.1:" + port) { res.writeHead(403); return res.end(); }
        if (req.method === "POST") {
            if (p === "/api/probe") { await read(req, 1e5); res.writeHead(200, { "Content-Type": "application/json" }); return res.end("{}"); }
            if (req.headers["x-tinyvisuals"] !== "1") { res.writeHead(403); return res.end(); }      // (not another site's page)
            if (p === "/rec/save") {
                const b = await read(req, 2e9), d = new Date(), two = n => String(n).padStart(2, "0");
                fs.mkdirSync(folder, { recursive: true });
                const file = path.join(folder, `TinyVisuals ${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}.${two(d.getMinutes())}.${two(d.getSeconds())}.mp4`);
                fs.writeFileSync(file, b, { flag: "wx" });
                console.log(`saved ${file} (${(b.length / 1e6).toFixed(1)} MB)`);
                res.writeHead(200, { "Content-Type": "application/json" });
                return res.end(JSON.stringify({ path: file }));
            }
            if (p === "/rec/done") {
                const r = JSON.parse(await read(req, 1e5));
                res.writeHead(204); res.end();
                if (secs) { if (r.ok) console.log(`${r.w}x${r.h}, ${r.seconds} s, ${r.frames} pictures, drawn ${r.drawn} wide${r.q ? `, quantizer ${r.q}` : ""}${r.skipped ? `, ${r.skipped} skipped` : ""}, sound's peak ${(r.peak * 100).toFixed(0)}%${r.frames < r.seconds * 25 ? "\nThis PC was busy, so it drew too few pictures a second (30 is all of them): close what you can and record again for a smoother one" : ""}${r.stall > 0.4 ? `\nThe Move's Wi-Fi stalled for ${r.stall.toFixed(1)} s: the picture may lag the sound there. Record again if it shows` : ""}`); end(r.ok ? 0 : 1, r.ok ? "" : r.error); }
                return;
            }
            res.writeHead(404); return res.end();
        }
        if (p === "/") { res.writeHead(200, { "Content-Type": TYPES[".html"], "Cache-Control": "no-store" }); return res.end(fs.readFileSync(path.join(here, "index.html"))); }
        if (p === "/rec/logo.js") { res.writeHead(200, { "Content-Type": TYPES[".js"], "Cache-Control": "no-store" }); return res.end(fs.readFileSync(path.join(web, "logo.js"))); }
        const ours = /^\/rec\/([a-z0-9]+\.js)$/.exec(p);
        if (ours && fs.existsSync(path.join(here, ours[1]))) { res.writeHead(200, { "Content-Type": TYPES[".js"], "Cache-Control": "no-store" }); return res.end(fs.readFileSync(path.join(here, ours[1]))); }
        if (p === "/move/stream") return pass(req, res, { host: "127.0.0.1", port: tunnel, path: "/stream-auto?v=2" });
        if (p === "/move/count") {
            res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" });
            res.on("close", () => counters.delete(res));
            return void counters.add(res);
        }
        if (p === "/move/sound") {                        // ?from=<frame>&n=<frames>: s16 stereo
            const from = +u.searchParams.get("from"), n = +u.searchParams.get("n");
            if (wants || !Number.isInteger(from) || !Number.isInteger(n) || from < 0 || n < 1 || n > 44100 * 130) { res.writeHead(400); return res.end(); }
            res.writeHead(200, { "Content-Type": "application/octet-stream", "Cache-Control": "no-store" });
            wants = { res, left: n };
            return void ear.stdin.write(`${from} ${n}\n`);
        }
        if (p === "/tv") return own(res, "index.html");
        if (p === "/api/events") return pass(req, res, { host, port: 8090, path: p }, forRecording);
        if (p.startsWith("/static/")) return own(res, p.slice(8));
        if (p === "/api/clock") return tv(p);
        res.writeHead(404); res.end();
    } catch (e) { if (!res.headersSent) res.writeHead(500); res.end(); console.error(e.message); }
});
server.listen(port, "127.0.0.1");

const browser = [process.env.CHROME, "C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].find(f => f && fs.existsSync(f));
const url = `http://127.0.0.1:${port}/` + (secs ? `?go=${secs}&mb=${mb}` : "");
if (!browser) end(1, "no Chrome or Edge found: CHROME=<its path> says where it is");
else {
    // a profile of its own: the window keeps drawing when another covers it. Without what a new one fetches for itself,
    // which took the Wi-Fi from the Move
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), "tinyvisuals-rec-"));
    const b = spawn(browser, [...(secs ? ["--headless=new"] : []), "--app=" + url, "--user-data-dir=" + profile, "--window-size=1100,1060", "--no-first-run", "--no-default-browser-check", "--hide-scrollbars",
        "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding", "--disable-features=CalculateNativeWinOcclusion,MediaRouter,OptimizationHints,OptimizationGuideModelDownloading",
        "--disable-background-networking", "--disable-component-update", "--disable-sync"], { stdio: "ignore" });
    b.on("exit", () => { try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 }); } catch {} end(0); });
    kids.push(b);
    console.log(secs ? `recording ${secs} s from ${host}...` : `the recorder's window is open. Close it to finish.`);
    if (secs) setTimeout(() => end(1, "it took too long"), (secs * 4 + 90) * 1000);
}

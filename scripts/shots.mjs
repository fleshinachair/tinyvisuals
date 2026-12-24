// Copyright (c) 2026 Mathew Taylor — Licensed under GPL-3.0-only
// The README's pictures of the Move: src/ui/ui.js runs here (as in tests/ui_test.mjs), its lights and its screen are read
// off in each pad mode, and Chrome draws them on the front panel (record/move.js) with what each control does.
// phone.png is the phone page (sidecar/web/remote.html) with a made-up state.
//   node scripts/shots.mjs      writes docs/img/controls.png, pads-*.png and phone.png. Run it again when they change.
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";

const root = path.join(import.meta.dirname, ".."), read = f => fs.readFileSync(path.join(root, f), "utf8");
// the host's own font (Tamsyn by Scott Fial, free to use): 32-126, a byte a row, the leftmost pixel the high bit
const FONT = Buffer.from("AAAAAAAAAAAgICAgIAAgAFBQUAAAAAAAUFD4UPhQUAAgeKBwKPAgAMjQECBAWJgAYJCgQKiQaABgIEAAAAAAABAgQEBAIBAAQCAQEBAgQAAAUCD4IFAAAAAgIPggIAAAAAAAAGAgQAAAAAD4AAAAAAAAAAAAYGAACBAQIEBAgABwiJioyIhwACBgICAgIHAAcIgIECBA+AD4ECAQCIhwABAwUJD4EBAA+IDwCAiIcAAwQIDwiIhwAPgIECBAQEAAcIiIcIiIcABwiIh4CBBgAABgYABgYAAAAGBgAGAgQAAIECBAIBAIAAAA+AD4AAAAgEAgECBAgABwiAgQIAAgAHCICGioqHAAcIiIiPiIiADwiIjwiIjwAHCIgICAiHAA4JCIiIiQ4AD4gIDwgID4APiAgOCAgIAAcIiAgJiIcACIiIj4iIiIAHAgICAgIHAAOBAQEBCQYACIkKDAoJCIAICAgICAgPgAiNioiIiIiACIiMiomIiIAHCIiIiIiHAA8IiI8ICAgABwiIiIqJBoAPCIiPCgkIgAeICAcAgI8AD4ICAgICAgAIiIiIiIiHAAiIiIiIhQIACIiIioqNiIAIiIUCBQiIgAiIhQICAgIAD4CBAgQID4ADggICAgIDgAgIBAIBAICADgICAgICDgACBQiAAAAAAAAAAAAAAA+ABAIBAAAAAAAAAAcAh4iHgAgICwyIiI8AAAAHCAgIBwAAgIaJiIiHgAAABwiPiAcAAwSEDgQEBAAAAAeIh4CDAAgICwyIiIiAAgAGAgICBwABAAMBAQkGAAQEBIUGBQSABgICAgICBwAAAA0KioiIgAAACwyIiIiAAAAHCIiIhwAAAA8IjwgIAAAABomHgICAAAALDIgICAAAAAcIBwCPAAQEDgQEBIMAAAAIiIiJhoAAAAiIiIUCAAAACIiKioUAAAAIhQIFCIAAAAiIh4CHAAAAD4ECBA+AAQICBAICAQACAgICAgICAAQCAgECAgQAAAAECoEAAAAA==", "base64");

// ---------------------------------------------------------------- the module, driven as on the Move
function device(look) {
    let now = 1_700_000_000_000, first = 0;
    const notes = new Array(128).fill(0), buttons = new Array(128).fill(0), px = new Uint8Array(128 * 64);
    const set = (x, y, c) => { if (x >= 0 && y >= 0 && x < 128 && y < 64) px[y * 128 + x] = c; };
    const glyph = ch => {
        const rows = [...FONT.subarray((ch.charCodeAt(0) - 32) * 8, (ch.charCodeAt(0) - 31) * 8)], all = rows.reduce((a, b) => a | b, 0);
        if (!all) return { rows, from: 0, w: 5 };
        const from = Math.clz32(all) - 24;
        return { rows, from, w: 8 - from - Math.log2(all & -all) };
    };
    const fill = (x, y, w, h, c) => { for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) set(x + i, y + j, c); };
    const ctx = {
        Date: { now: () => now }, setLED: (n, c) => { notes[n] = c; }, announce: () => {}, setButtonLED: (n, c) => { buttons[n] = c; },
        host_module_set_param: (k, v) => { if (k === "ctl" && !first) first = parseInt(v, 10); },
        host_module_get_param: k => k === "meter" ? `200 50 10 3 30 4.000 120.00 40 ${first}` : k === "info" ? `0||http://move.local:8090||200|0|0|0.5||${look}|1` : null,
        host_get_move_info: () => ({ valid: true, tsUpper: 4, playing: 1 }),
        clear_screen: () => px.fill(0), fill_rect: fill, text_width: t => [...t].reduce((n, c) => n + glyph(c).w + 1, 0),
        draw_rect: (x, y, w, h, c) => { fill(x, y, w, 1, c); fill(x, y + h - 1, w, 1, c); fill(x, y, 1, h, c); fill(x + w - 1, y, 1, h, c); },
        print: (x, y, t, c) => { for (const ch of t) { const q = glyph(ch); q.rows.forEach((b, j) => { for (let i = 0; i < q.w; i++) if (b & 128 >> (q.from + i)) set(x + i, y + j, c); }); x += q.w + 1; } },
    };
    ctx.globalThis = ctx;
    vm.createContext(ctx);
    vm.runInContext(read("src/ui/ui.js").replace(/^import[\s\S]*?;\s*$/gm, ""), ctx);
    const run = ms => { for (let t = 0; t < ms; t += 4) { now += 4; ctx.tick(); } }, midi = (...d) => ctx.onMidiMessageInternal(d);
    ctx.init();
    run(1500);
    return { run, midi, right() { midi(0xB0, 63, 127); midi(0xB0, 63, 0); run(600); }, get: k => JSON.parse(vm.runInContext(`JSON.stringify(${k})`, ctx)),
             now: () => ({ notes: [...notes], buttons: [...buttons], screen: Buffer.from(px).toString("base64") }) };
}
// scene A MilkDrop, B Plasma, all A; energy, trails; VJ off or House, playing a few pads; looks 1-3 saved
const look = (show, milk = "") => `22,4,0,0,0,60,30,0,${show},0,1,7${milk}`;
const M = device(look(0)), shots = {};
[8, 17, 26, 27, 20, 13, 14].forEach(i => { M.midi(0x90, 68 + i, 90); M.run(90); M.midi(0x80, 68 + i, 0); M.run(28); });
M.midi(0x90, 68 + 23, 110); M.run(40);
shots.play = M.now();
M.midi(0x80, 68 + 23, 0); M.run(2500);
M.right(); shots.scenes = M.now();
M.midi(0x90, 68 + 4, 90); M.run(600); shots.fade = M.now();
const V = device(look(2));
V.right(); V.right(); V.right(); shots.vj = V.now();
V.right(); shots.effects = V.now();
const B = device(look(0, ",0,0,0" + ",-1".repeat(12) + ",0,3,100,0,0,0,35,100,1"));   // the strobe, unlocked: at 1/8T, white
for (let i = 0; i < 5; i++) B.right();
shots.strobe = B.now();
// a Geometric one on the TV, four of the player's own
const id = n => parseInt(M.get("MILK_NAMES")[n], 16), P = device(look(0, `,0,0,0,${id(300)},${id(300)},${[20, 150, 300, 640].map(id)},-1,-1,-1,-1`));
P.right(); P.right(); shots.milkdrop = P.now();
const names = { kinds: M.get("MILK_KINDS.map(k => k[0])"), scenes: M.get("ORDER.slice(0, BANK).map(n => SCENES[n])"), shows: M.get("SHOWS"), effects: M.get("EFFECTS"), fades: M.get("FADE_PADS"), speeds: M.get("STROBES"), colours: M.get("STROBE_COLOURS"), shapes: M.get("STROBE_SHAPES.concat(STROBE_PATTERNS.slice(1, 3))") };

// ---------------------------------------------------------------- the pictures
const page = `<!doctype html><meta charset="utf-8"><style>body { margin: 0; background: #18181b; overflow: hidden; } canvas, svg { position: absolute; left: 0; top: 0; }
text { font-family: "Segoe UI", system-ui, sans-serif; } .t { font-size: 29px; font-weight: 700; fill: #fff; } .d { font-size: 24px; fill: #c9c9d2; } .p { font-weight: 700; } .n { font-size: 22px; font-weight: 700; fill: #18181b; }
path { fill: none; stroke: #ff5fae; stroke-width: 3; stroke-linejoin: round; } circle { fill: #ff5fae; }</style><canvas id="c"></canvas><svg id="s" xmlns="http://www.w3.org/2000/svg"></svg>
<script type="module">
import { makeMove, FRONT, ROW, COL, STEP } from "/move.js";
const D = ${JSON.stringify({ shots, names })}, what = location.pathname.slice(1), W = 1800, H = +new URLSearchParams(location.search).get("h");
const c = document.getElementById("c"), g = c.getContext("2d"), s = document.getElementById("s");
c.width = W; c.height = H; s.setAttribute("width", W); s.setAttribute("height", H);
const add = (tag, a, text) => { const e = document.createElementNS("http://www.w3.org/2000/svg", tag); for (const k in a) e.setAttribute(k, a[k]); if (text !== undefined) e.textContent = text; s.append(e); return e; };
function move(shot, more) {
    const m = makeMove(), b = new Uint8Array(2232), px = Uint8Array.from(atob(shot.screen), x => x.charCodeAt(0)), bits = new Uint8Array(1024);
    shot.notes.forEach((v, i) => { b[24 + i] = v; }); shot.buttons.forEach((v, i) => { b[280 + i] = v; });
    if (more) more(b);
    px.forEach((v, i) => { if (v) bits[(i >> 10) * 128 + (i & 127)] |= 1 << (i >> 7 & 7); });
    const b64 = a => btoa(String.fromCharCode(...a));
    m.surface({ v: 1, data: b64(b) }); m.screen({ format: "mono", data: b64(bits) });
    return m;
}
// words beside a line that ends in a dot on what they are about
function note(x, y, end, title, lines, d, dot) {
    add("text", { x, y, "text-anchor": end, class: "t" }, title);
    lines.forEach((t, i) => add("text", { x, y: y + 30 * (i + 1), "text-anchor": end, class: "d" }, t));
    if (d) { add("path", { d }); add("circle", { cx: dot[0], cy: dot[1], r: 6 }); }
}
if (what === "controls") {
    const k = 0.78, x0 = 312, y0 = 132, X = u => x0 + (u - FRONT.x) * k, Y = u => y0 + (u - FRONT.y) * k, L = 284, R = 1516;
    g.save(); g.translate(x0 - FRONT.x * k, y0 - FRONT.y * k); move(D.shots.scenes, b => { b[24 + 18] = 0; b[24 + 19] = 15; }).picture(g, k); g.restore();
    ["Scene A", "Scene B", "A / B", "Merge", "Colour", "Energy", "Trails", "Mirror"].forEach((t, i) => {
        const x = X(COL(i));
        add("circle", { cx: x, cy: 30, r: 17 }); add("text", { x, y: 38, "text-anchor": "middle", class: "n" }, i + 1);
        add("text", { x, y: 82, "text-anchor": "middle", class: "p", "font-size": 24, fill: "#fff" }, t);
        add("path", { d: "M" + x + " 94V" + Y(58) }); add("circle", { cx: x, cy: Y(58), r: 5 });
    });
    const left = (u, ux, title, lines) => note(L, Y(u) - 12 * lines.length + 10, "end", title, lines, "M" + (L + 12) + " " + Y(u) + "H" + X(ux), [X(ux), Y(u)]);
    const right = (u, ux, title, lines) => note(R, Y(u) - 12 * lines.length + 10, "start", title, lines, "M" + (R - 12) + " " + Y(u) + "H" + X(ux), [X(ux), Y(u)]);
    left(104, 43, "Screen", ["what the pads do"]);
    left(262, 66, "Jog wheel", ["turn, click: pick", "from a list"]);
    left(423, 52, "Back", ["hold: back to Move"]);
    note(L, Y(534) - 2, "end", "Menu", ["TV, presets, videos,", "phone, options"], "M" + (L + 12) + " " + Y(534) + "H" + X(169) + "V" + Y(454), [X(169), Y(454)]);
    right(98, 1482, "Volume", ["Move's own"]);
    note(R, Y(278) - 2, "start", "Loop", ["stops the VJ, stays", "on this. Shift + Loop:", "the next VJ"], "M" + (R - 12) + " " + Y(278) + "H" + X(1363) + "V" + Y(296), [X(1363), Y(296)]);
    right(520, 1480, "Shift", []);
    right(634, 1482, "Left / Right", ["change what", "the pads do"]);
    note(X(1372), Y(772), "end", "Up / Down", ["next, previous video"], "M" + (X(1372) + 12) + " " + (Y(772) - 9) + "H" + X(1406) + "V" + Y(686), [X(1406), Y(686)]);
    note(X(STEP(3)) + 24, Y(772), "start", "Steps", ["the beat, and where a tap lands"], "M" + (X(STEP(3)) + 12) + " " + (Y(772) - 9) + "H" + X(STEP(3)) + "V" + Y(657), [X(STEP(3)), Y(657)]);
    const mid = X((COL(3) + COL(4)) / 2), my = Y((ROW[1] + ROW[2]) / 2);
    add("rect", { x: mid - 250, y: my - 40, width: 500, height: 80, rx: 14, fill: "#18181b", "fill-opacity": 0.9, stroke: "#ff5fae", "stroke-width": 3 });
    add("text", { x: mid, y: my + 10, "text-anchor": "middle", class: "t" }, "Pads: five layouts, below");
} else {
    const k = 1.25, x0 = 24, y0 = 20, X = u => x0 + (u - COL(0) + 54) * k, Y = u => y0 + (u - ROW[0] + 39) * k, R = 1356;
    g.fillStyle = "#0b0b0d"; g.fillRect(0, 0, W, H);        // (the panel's own)
    g.save(); g.beginPath(); g.rect(0, 0, X(COL(7) + 54) + 12, H); g.clip();
    g.translate(X(0), Y(0)); move(D.shots[what]).picture(g, k); g.restore();
    const img = g.getImageData(0, 0, W, H).data;
    const pad = (row, col, t) => {                       // a pad's name, dark on a light one, as large as fits
        if (!t) return;
        const x = X(COL(col)), y = Y(ROW[row]), i = (Math.round(y - 40) * W + Math.round(x)) * 4, light = img[i] * 0.3 + img[i + 1] * 0.59 + img[i + 2] * 0.11 > 150;
        const words = t.split(" "), lines = t.length > 9 && words.length > 1 ? [words.slice(0, -1).join(" "), words.at(-1)] : [t];
        const es = lines.map((l, n) => add("text", { x, y: y + 9 + (n - (lines.length - 1) / 2) * 28, "text-anchor": "middle", class: "p", "font-size": 25, fill: light ? "#111" : "#fff" }, l));
        for (let z = 25; z > 16 && es.some(e => e.getComputedTextLength() > 120); z--) es.forEach(e => e.setAttribute("font-size", z));
    };
    const at = (a, b, title, lines) => {                  // rows a to b
        const y = (Y(ROW[a]) + Y(ROW[b])) / 2, e = X(COL(7) + 54);
        note(R, y + 10 - 15 * lines.length, "start", title, lines, a === b ? "M" + (R - 14) + " " + y + "H" + (e + 8) :
            "M" + (R - 14) + " " + y + "H" + (e + 22) + "M" + (e + 10) + " " + Y(ROW[a] - 34) + "h12V" + Y(ROW[b] + 34) + "h-12", [R - 14, y]);
    };
    const bottom = () => {
        ["Blackout", "Strobe", "Freeze", "Cut", "Fade", "Mirror", "Merge", "Next VJ"].forEach((t, i) => pad(3, i, t));
        at(3, 3, "Live controls", ["Hold the first three,", "tap the rest, or hold Fade"]);
    };
    if (what === "play") {
        at(0, 3, "The pads are the picture", ["Tap: it reacts on the beat", "Slide: paint on MilkDrop, Ink", "Press harder: more"]);
    }
    if (what === "scenes") {
        D.names.scenes.forEach((t, i) => pad(i >> 3, i & 7, t));
        for (let i = 0; i < 8; i++) pad(2, i, "Look " + (i + 1));
        at(0, 1, "Scenes", ["Starts on the next bar.", "White is on the TV now.", "Shift + Right: 8 more"]);
        at(2, 2, "Your saved looks", ["Shift + pad saves one,", "a tap brings it back"]);
        bottom();
    }
    if (what === "fade") {
        D.names.fades.forEach((l, r) => l.forEach((t, i) => pad(r, i, t)));
        at(0, 0, "Flowing", ["One picture runs into", "the other"]);
        at(1, 1, "Shapes", []);
        at(2, 2, "Hard", []);
        ["Blackout", "Strobe", "Freeze", "Cut", "Fade", "Mirror", "Merge", "Next VJ"].forEach((t, i) => pad(3, i, t));
        at(3, 3, "Hold Fade", ["and tap one above"]);
    }
    if (what === "milkdrop") {
        D.names.kinds.concat("Any kind").forEach((t, i) => pad(i >> 3, i & 7, t));
        pad(1, 6, "Back"); pad(1, 7, "Next");
        for (let i = 0; i < 8; i++) pad(2, i, i < 4 ? "Yours " + (i + 1) : "Empty");
        at(0, 1, "Kinds of preset", ["Tap one, and again for another.", "Back and Next go through", "the ones that played."]);
        at(2, 2, "Your own", ["Tap an empty pad to save", "the one on the TV"]);
        bottom();
    }
    if (what === "vj") {
        [...D.names.shows.slice(1), D.names.shows[0]].forEach((t, i) => pad(0, i, t));
        ["No pads", "A few", "More", "A lot"].forEach((t, i) => pad(1, i, t));
        at(0, 0, "Pick a VJ", ["It runs the whole show"]);
        at(1, 1, "Its own pad playing", ["How much it draws on the", "picture itself"]);
        at(2, 2, "Join in", ["Tap: the TV reacts"]);
        bottom();
    }
    if (what === "effects") {
        for (let r = 0; r < 3; r++) D.names.effects.forEach((t, i) => pad(r, i, t));
        at(0, 0, "Full", ["Hold a pad for its effect"]);
        at(1, 1, "Medium", []);
        at(2, 2, "Light", []);
        bottom();
    }
    if (what === "strobe") {
        D.names.speeds.forEach((t, i) => pad(0, i, i ? t : "Safe"));
        D.names.colours.forEach((t, i) => pad(1, i, t));
        D.names.shapes.forEach((t, i) => pad(2, i, t));
        at(0, 0, "Hold to strobe", ["Slide along for the speed"]);
        at(1, 1, "Colour", ["Hold: strobe only, no visuals"]);
        at(2, 2, "Shape, then pattern", ["The knobs tune the rest"]);
        bottom();
    }
}
document.title = "drawn";
</script>`;

const chrome = [process.env.CHROME, "C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].find(f => f && fs.existsSync(f));
if (!chrome) { console.error("no Chrome or Edge found: CHROME=<its path> says where it is"); process.exit(1); }
// three phones, each at another part of the page, with a finger on the touch pad
const phones = `<!doctype html><meta charset="utf-8"><style>body { margin: 0; background: #0b0b0d; overflow: hidden; font: 700 25px "Segoe UI", system-ui, sans-serif; color: #fff; text-align: center; }
main { display: flex; justify-content: space-between; padding: 16px 20px; } iframe { width: 390px; height: 640px; border: 6px solid #34343c; border-radius: 34px; margin-top: 12px; background: #0b0b10; }</style>
<main><div>Drag the picture around<br><iframe data-at="Touch" src="/r"></iframe></div><div>Mix and hold effects<br><iframe data-at="Hold" src="/r"></iframe></div><div>Play your videos<br><iframe data-at="Web Video" src="/r"></iframe></div></main><img src="/wait" alt="" style="position:absolute;width:0">
<script>setTimeout(() => document.querySelectorAll("iframe").forEach(f => {
    const d = f.contentDocument, w = f.contentWindow, s = [...d.querySelectorAll("section")].find(x => x.querySelector("h2").textContent === f.dataset.at), pad = d.getElementById("pad");
    d.documentElement.style.scrollbarWidth = "none"; d.body.style.paddingBottom = "400px";
    s.style.scrollMarginTop = f.dataset.at === "Hold" ? "-34px" : "14px"; s.scrollIntoView();       // (not scrollTo(): this Chrome mode then draws the button at the bottom without its words)
    if (f.dataset.at === "Touch") { const b = pad.getBoundingClientRect(); pad.dispatchEvent(new w.PointerEvent("pointerdown", { pointerId: 1, clientX: b.left + b.width * 0.68, clientY: b.top + b.height * 0.36, bubbles: true })); }
}), 1800);</script>`;                                  // (the picture is taken once /wait has come, 3 s in)
const example = { open: true, remote: true, bar: 4, quant: 0.5, fx: { black: false, strobe: false, freeze: false, held: [0, 0, 0, 0, 0, 2, 0, 0] }, grid: { run: true, b0: 0, bpm: 124 }, heard: { run: false, b0: 0, bpm: 0 },
    look: { a: 22, b: 23, xf: 25, mode: 2, hue: 40, energy: 70, trails: 35, kal: 3, param: 0, vhits: 1, show: 2 }, saved: 7, screen: 1, trans: 0, follow: 0, noflash: false, milk: "", milkNow: "", milkKeep: [], now: 0,
    webs: [{ id: "vimeo:1084537", title: "Big Buck Bunny" }, { id: "v:eRsGyueVLvQ", title: "Sintel" }, { id: "v:R6MlUcmOul8", title: "Tears of Steel" }], yt: "vimeo:1084537" };
const server = http.createServer((q, r) => {
    const js = q.url === "/move.js", web = /^\/static\/([a-z]+\.js)$/.exec(q.url);
    if (q.method === "POST") { r.writeHead(204); return r.end(); }
    if (q.url.startsWith("/api/events")) { r.writeHead(200, { "Content-Type": "text/event-stream" }); return r.write("event: state\ndata: " + JSON.stringify(example) + "\n\n"); }
    if (q.url === "/wait") return setTimeout(() => { r.writeHead(204); r.end(); }, 3000);
    if (web) { r.writeHead(200, { "Content-Type": "text/javascript" }); return r.end(read("sidecar/web/" + web[1])); }
    if (q.url === "/r") { r.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }); return r.end(read("sidecar/web/remote.html")); }
    if (q.url.startsWith("/phone")) { r.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }); return r.end(phones); }
    r.writeHead(200, { "Content-Type": js ? "text/javascript" : "text/html; charset=utf-8" });
    r.end(js ? read("scripts/record/move.js") : page);
});
await new Promise(ok => server.listen(0, "127.0.0.1", ok));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "tinyvisuals-shots-"));
for (const [what, h] of [["controls", 766], ["play", 502], ["scenes", 502], ["fade", 502], ["milkdrop", 502], ["vj", 502], ["effects", 502], ["strobe", 502], ["phone", 740]]) {
    const file = path.join(root, "docs/img", what === "controls" || what === "phone" ? what + ".png" : `pads-${what}.png`);
    await new Promise(ok => spawn(chrome, ["--headless=new", "--no-first-run", "--disable-background-networking", "--disable-component-update", "--hide-scrollbars", "--force-device-scale-factor=" + (what === "phone" ? 1.4 : 1),
        what === "phone" ? "--timeout=9000" : "--virtual-time-budget=4000", "--user-data-dir=" + profile, `--window-size=${what === "phone" ? 1290 : 1800},${h}`, "--screenshot=" + file, `http://127.0.0.1:${server.address().port}/${what}?h=${h}`], { stdio: "ignore" }).on("exit", ok));
    console.log(`${file} (${Math.round(fs.statSync(file).size / 1024)} KB)`);
}
server.close(); server.closeAllConnections();
fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 });

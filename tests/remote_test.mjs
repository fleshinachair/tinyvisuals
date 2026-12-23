// Copyright (c) 2026 Mathew Taylor — Licensed under GPL-3.0-only
// The phone page (sidecar/web/remote.html + remote.js) outside a browser: a stand-in DOM, fetch and EventSource.
// Checks that every element the script looks for is in the page, that its buttons send the right words (with the
// header the service asks for), that a hold lets go, that the sliders send where they are, and that the Web Video
// list and its add form work. Run by scripts/test.sh.
import fs from "node:fs";
import vm from "node:vm";
import assert from "node:assert/strict";

const html = fs.readFileSync(new URL("../sidecar/web/remote.html", import.meta.url), "utf8");
const js = fs.readFileSync(new URL("../sidecar/web/remote.js", import.meta.url), "utf8");
const fxJs = ["glt.js", "fx.js"].map(f => fs.readFileSync(new URL("../sidecar/web/" + f, import.meta.url), "utf8")).join("\n");
const scenesJs = fs.readFileSync(new URL("../sidecar/web/scenes.js", import.meta.url), "utf8");

// every id the script uses is in the page
const ids = [...js.matchAll(/\$\("([A-Za-z]+)"\)/g)].map(m => m[1]);
for (const id of new Set(ids)) assert.ok(new RegExp(`id="${id}"`).test(html), `remote.html has no #${id}`);
for (const id of ["wurl", "wtitle", "wset", "webs"]) assert.ok(html.includes(`id="${id}"`), id);
assert.ok(!/Loops|lurl/.test(html), "the clips are gone");
assert.ok(html.includes('src="/static/scenes.js"') && html.includes('src="/static/remote.js"'), "the page loads its scripts");

class El {
    constructor(tag) {
        this.tag = tag; this.children = []; this.style = {}; this.value = ""; this.attrs = {}; this.l = {}; this._text = "";
        this.className = ""; this.disabled = false;
        const self = this;
        this.classList = {
            add: c => { if (!self.has(c)) self.className = (self.className + " " + c).trim(); },
            remove: c => { self.className = self.className.split(/\s+/).filter(x => x && x !== c).join(" "); },
            toggle: (c, on) => { if (on === undefined) on = !self.has(c); on ? self.classList.add(c) : self.classList.remove(c); },
            contains: c => self.has(c),
        };
    }
    get textContent() { return this._text; }
    set textContent(v) { this._text = v; this.children = []; }    // as a browser: it replaces what was inside
    has(c) { return this.className.split(/\s+/).includes(c); }
    appendChild(c) { this.children.push(c); return c; }
    removeChild(c) { this.children = this.children.filter(x => x !== c); return c; }
    addEventListener(k, f) { (this.l[k] ||= []).push(f); }
    fire(k, e = {}) { for (const f of this.l[k] || []) f({ preventDefault() {}, pointerId: 1, ...e }); if (this["on" + k]) this["on" + k](e); }
    setAttribute(k, v) { this.attrs[k] = v; }
    getAttribute(k) { return this.attrs[k]; }
    setPointerCapture() {}
    getBoundingClientRect() { return { left: 10, top: 20, width: 400, height: 225 }; }
    get firstChild() { return this.children[0]; }
}
const byId = {};
for (const id of new Set([...html.matchAll(/id="([A-Za-z]+)"/g)].map(m => m[1]))) byId[id] = new El("x");
const fxButtons = ["black", "strobe", "freeze"].map(n => { const b = new El("button"); b.attrs["data-fx"] = n; return b; });

const calls = [], docL = {};
let es = null, now = 1e6;
const timers = [];
const g = {
    document: {
        getElementById: id => byId[id] || (assert.fail("no #" + id)),
        createElement: tag => new El(tag),
        querySelectorAll: sel => (sel === "[data-fx]" ? [...fxButtons, ...byId.effects.children] : []),
        addEventListener(k, f) { (docL[k] ||= []).push(f); }, activeElement: null, hidden: false,
    },
    fetch: (url, o) => { calls.push({ url, method: o.method, headers: o.headers, body: o.body ? JSON.parse(o.body) : null }); return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ ok: true }) }); },
    EventSource: class { constructor(u) { es = this; this.url = u; this.l = {}; } addEventListener(k, f) { this.l[k] = f; } },
    setTimeout: (f, ms) => { const t = { f, at: now + ms }; timers.push(t); return t; },
    clearTimeout: t => { if (t) t.f = () => {}; },
    setInterval: () => 0, clearInterval() {},
    confirm: () => true,
    Date: { now: () => now },
    JSON, Math, String, Number, Array, Promise, Set,
};
g.self = g; g.globalThis = g;
vm.createContext(g);
vm.runInContext(scenesJs, g);
vm.runInContext(fxJs, g);
g.TVMilkKinds = ["Dancer", "Fractal"];
g.TVMilkNames = [["aaaaa1", "One", 0], ["aaaaa2", "Two", 0], ["aaaaa3", "Three", 1], ["aaaaa4", "Four", 1]];
vm.runInContext(js, g);
const tick = ms => { now += ms; for (const t of timers.splice(0)) (t.at <= now ? t.f() : timers.push(t)); };
const settle = () => new Promise(r => setImmediate(r));
const state = (o = {}) => es.l.state({ data: JSON.stringify({ open: true, remote: true, saved: 5, grid: { run: true, bpm: 128 }, fx: {},
    look: { a: 0, b: 1, xf: 0, mode: 2, hue: 30, energy: 60, trails: 20, kal: 1, show: 2, param: 0 }, webs: [], ...o }) });

assert.match(es.url, /light=1/, "the phone asks for the state only");
es.onopen();
state();
const shown = byId.scenes.children, scenes = g.TVScenes.map(s => shown.find(b => b.textContent === s.name)), shows = byId.shows.children;
assert.equal(shown.length, g.TVScenes.length, "a button for every scene");
assert.ok(shown[0].textContent === "MilkDrop '01" && shown[1].textContent === "Glow", "MilkDrop first: " + scenes.map(b => b.textContent));
assert.ok(!scenes.some(b => b.textContent === "Loops"), "Loops is gone");
assert.ok(!scenes.some(b => b.textContent === "Subwoofer"), "Subwoofer is gone");
assert.deepEqual(shows.map(b => b.textContent), ["Off", "Techno", "House", "Rave", "Rock", "Chill"]);
assert.ok(shows[2].has("on") && !shows[1].has("on"), "the show that is on");
assert.ok(scenes[0].has("on"), "the scene on show");
assert.match(byId.status.textContent, /Connected.*128 bpm/);
{   // the preview: while it is on, a scene or a preset goes there, not to the TV
    const said = f => { const n = calls.length; f(); return calls.slice(n).map(c => c.body.cmd); }, pic = byId.cuePic.children;
    assert.ok(byId.cuePlay.disabled && byId.cueOn.textContent === "Preview: off" && !pic.length, "off, and no page made for it");
    assert.deepEqual(said(() => byId.cueOn.onclick()), []);
    assert.ok(byId.cueBox.has("live") && byId.cuePic.children.length === 1 && /^\/\?cue=1&/.test(byId.cuePic.children[0].src), "its own small TV page");
    assert.deepEqual(said(() => { scenes[3].onclick(); shown[0].onclick(); }), ["cue scene 3", "cue kind any"]);
    assert.deepEqual(said(() => scenes[21].onclick()), ["launch 21"], "a web video has no preview");
    state({ cue: { scene: 3, milk: "" } });
    assert.ok(byId.cueName.textContent === "Fractal '94" && !byId.cuePlay.disabled, byId.cueName.textContent);
    assert.equal([...scenes].map((b, i) => b.has("cued") ? i : "").join(""), "3", "and marked among the scenes");
    assert.deepEqual(said(() => byId.cueNext.onclick()), ["cue kind any"]);
    state({ cue: { scene: 22, milk: "aaaaa1" }, milk: "aaaaa4" });
    assert.ok(byId.cueName.textContent === "One" && /^In the preview/.test(byId.milkInfo.textContent), byId.milkInfo.textContent);
    assert.deepEqual(said(() => { byId.milkNext.onclick(); byId.cueNext.onclick(); byId.milkAuto.onclick(); }), ["cue milk aaaaa2", "cue kind next", "cue kind any"], "going through the presets, from the one in it");
    assert.deepEqual(said(() => byId.cuePlay.onclick()), ["auto"]);
    g.document.hidden = true; docL.visibilitychange.forEach(f => f());
    assert.equal(byId.cuePic.children.length, 0, "the phone put away: no page running");
    g.document.hidden = false; docL.visibilitychange.forEach(f => f());
    assert.equal(byId.cuePic.children.length, 1);
    assert.deepEqual(said(() => byId.cueOn.onclick()), ["cue off"], "off: nothing stays lined up");
    assert.ok(!byId.cuePic.children.length && !byId.cueBox.has("live"));
    assert.deepEqual(said(() => scenes[3].onclick()), ["launch 3"], "and the TV gets them again");
    state({ cue: { scene: 5, milk: "" } });
    assert.ok(!byId.cuePlay.disabled && byId.cueName.textContent === "Vector '98", "lined up on the Move: it can be played from here");
    state();
}
assert.match(byId.now.textContent, /Glow \/ Acid/);
assert.equal(byId.merge.value, 2);
assert.ok(byId.looks.children[0].has("on") && !byId.looks.children[1].has("on") && byId.looks.children[2].has("on"), "saved looks (mask 5)");

const last = () => calls.at(-1);
scenes[3].onclick();
assert.deepEqual(last().body, { cmd: "launch 3" });
assert.equal(last().headers["X-TinyVisuals"], "1", "every request says it is ours");
assert.equal(last().url, "/api/remote/cmd");
shows[4].onclick();
assert.deepEqual(last().body, { cmd: "show 4" });
byId.cut.onclick();
assert.deepEqual(last().body, { cmd: "cut" });
byId.fade.onclick();
assert.deepEqual(last().body, { cmd: "auto" });
byId.merge.value = "5"; byId.merge.onchange();
assert.deepEqual(last().body, { cmd: "set mode 5" });
byId.mirror.value = "3"; byId.mirror.onchange();
assert.deepEqual(last().body, { cmd: "set kal 3" });
assert.equal(byId.screen.children.length, 3, "what the TV shows: stats, nothing, debug");
byId.screen.value = "1"; byId.screen.onchange();
assert.deepEqual(last().body, { cmd: "screen 1" }, "nothing on the TV, for a show");
state({ screen: 2 });
assert.equal(byId.screen.value, 2, "it shows what the service says");

// a hold is on while the finger is down, and lets go once
calls.length = 0;
fxButtons[0].fire("pointerdown");
assert.deepEqual(calls.map(c => c.body.cmd), ["fx black 1"]);
fxButtons[0].fire("pointerdown");
assert.equal(calls.length, 1, "a second touch doesn't repeat it");
fxButtons[0].fire("pointerup");
fxButtons[0].fire("lostpointercapture");
assert.deepEqual(calls.map(c => c.body.cmd), ["fx black 1", "fx black 0"], "let go, once");
state({ fx: { strobe: true } });
assert.ok(fxButtons[1].has("held") && !fxButtons[0].has("held"), "a hold the service says is on shows");

// a knob: a swipe up or down is the page scrolling and leaves it alone; sideways turns it, and so does a drag after
// the finger rests on it; it sends where it is, not every step
calls.length = 0;
assert.equal(byId.knobs.children.length, 5, "five knobs");
const hue = byId.knobs.children[1], hueVal = () => hue.children[1].textContent;   // Colour, at 30 (108°)
assert.equal(byId.knobs.children[1].children[2].textContent, "Colour");
assert.equal(hueVal(), "108°");
const at = (x, y) => ({ clientX: x, clientY: y, pointerType: "touch" });
hue.fire("pointerdown", at(100, 100));
hue.fire("pointermove", at(103, 112));
hue.fire("pointermove", at(105, 160));
hue.fire("pointerup", at(105, 160));
tick(1000);
assert.equal(calls.length, 0, "a scroll that starts on a knob doesn't turn it");
assert.equal(hueVal(), "108°");
let stopped = 0;
hue.fire("touchmove", { cancelable: true, preventDefault() { stopped++; } });
assert.equal(stopped, 0, "and the page is let scroll");
hue.fire("pointerdown", at(100, 100));
hue.fire("pointermove", at(115, 102));                        // sideways: it is the knob's now
hue.fire("touchmove", { cancelable: true, preventDefault() { stopped++; } });
assert.equal(stopped, 1, "while turning, the page stays still");
for (const x of [125, 135, 145, 165]) hue.fire("pointermove", at(x, 102));
assert.equal(calls.length, 0, "not at once");
tick(100);
assert.deepEqual(calls.map(c => c.body.cmd), ["set hue 55"], "once, with the last value (50 px right: +25)");
hue.fire("pointermove", at(165, 142));                        // down is less, once it is turning
tick(100);
assert.deepEqual(calls.at(-1).body.cmd, "set hue 35");
hue.fire("pointerup", at(165, 142));
assert.ok(!hue.has("on"));
state({ look: { a: 0, b: 1, xf: 0, mode: 2, hue: 10, energy: 60, trails: 20, kal: 1, show: 2, param: 0 } });
assert.equal(hueVal(), "126°", "just after, the service's old value doesn't snap it back");
tick(1000);
state({ look: { a: 0, b: 1, xf: 0, mode: 2, hue: 10, energy: 60, trails: 20, kal: 1, show: 2, param: 0 } });
assert.equal(hueVal(), "36°", "and after, it follows again");
// rest the finger, then drag up
calls.length = 0;
hue.fire("pointerdown", at(100, 100));
tick(300);
assert.ok(hue.has("on"), "held: it is the knob's");
hue.fire("pointermove", at(100, 60));
tick(100);
assert.deepEqual(calls.map(c => c.body.cmd), ["set hue 30"], "40 px up: +20");
hue.fire("pointercancel", at(101, 60));
tick(1000);

// looks: recall a saved one, not an empty one, and save when asked
calls.length = 0;
byId.looks.children[2].onclick();
byId.looks.children[1].onclick();
assert.deepEqual(calls.map(c => c.body.cmd), ["snap load 2"], "an empty look isn't recalled");
byId.saveMode.onclick();
byId.looks.children[1].onclick();
assert.deepEqual(calls.map(c => c.body.cmd), ["snap load 2", "snap save 1"]);

// the touch pad: where the finger is, 0-1000 across and down; one request at a time, the newest when it's done
calls.length = 0;
const pad = byId.pad, cmds = () => calls.map(c => c.body.cmd);
pad.fire("pointerdown", { clientX: 10 + 100, clientY: 20 + 225 * 0.25 });
assert.deepEqual(cmds(), ["touch 250 250 1"], "the finger down");
assert.equal(byId.spot.style.left, "25%", "the spot is under it");
assert.ok(pad.has("down"));
pad.fire("pointermove", { clientX: 10 + 200, clientY: 20 + 225 * 0.5 });
pad.fire("pointermove", { clientX: 10 + 300, clientY: 20 + 225 * 0.75 });
pad.fire("pointermove", { clientX: 10 + 900, clientY: 20 - 50 });
assert.equal(calls.length, 1, "not while the last one is on its way");
await settle();
tick(40);
assert.deepEqual(cmds(), ["touch 250 250 1", "touch 1000 0 1"], "then the newest only, kept on the pad");
await settle();
tick(40);
pad.fire("pointermove", { clientX: 10 + 200, clientY: 20 + 225 * 0.5, pointerId: 2 });
assert.equal(calls.length, 2, "another finger doesn't move it");
pad.fire("pointerup");
await settle();
tick(40);
assert.deepEqual(cmds().at(-1), "touch 1000 0 0", "let go: it stays where it was, up");
assert.ok(!pad.has("down"));
now += 1000;
pad.fire("pointerdown", { clientX: 10 + 200, clientY: 20 + 100 });
await settle();
tick(40);
pad.fire("pointerup");
await settle();
tick(40);
pad.fire("pointerdown", { clientX: 10 + 200, clientY: 20 + 100 });
await settle();
tick(40);
assert.deepEqual(cmds().at(-1), "touch 500 500 0", "a double tap centres it");
assert.equal(byId.spot.style.top, "50%");
calls.length = 0;
byId.centre.onclick();
assert.deepEqual(cmds(), ["touch 500 500 0"], "and so does Centre");
await settle();
tick(40);

// the connection
es.onerror();
assert.match(byId.status.textContent, /Lost/);
assert.ok(byId.dot.className.includes("bad"));
es.onopen();
state({ open: false });
assert.match(byId.status.textContent, /isn't open/);

// Web Video: a YouTube or Vimeo link becomes the id the service keeps (server.go ytID)
{
    const id = g.TVWebId;
    for (const [u, want] of [
        ["https://vimeo.com/163535912", "vimeo:163535912"],
        ["https://vimeo.com/163535912/0123ABCDEF", "vimeo:163535912/0123abcdef"],
        ["https://player.vimeo.com/video/163535912?h=abcdef12&badge=0", "vimeo:163535912/abcdef12"],
        ["https://vimeo.com/channels/staffpicks/163535912", "vimeo:163535912"],
        ["https://www.youtube.com/playlist?list=PLWCZsXXifZmYDqhIMionUg4MK-oUgShKK", "PLWCZsXXifZmYDqhIMionUg4MK-oUgShKK"],
        ["https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PLad8xkvWV1--dw7nEkQUpEoma9sap9UY9&index=3", "PLad8xkvWV1--dw7nEkQUpEoma9sap9UY9"],
        ["https://youtu.be/dQw4w9WgXcQ?si=abc", "v:dQw4w9WgXcQ"],
        ["https://www.youtube.com/shorts/dQw4w9WgXcQ", "v:dQw4w9WgXcQ"],
        [" https://m.youtube.com/watch?v=dQw4w9WgXcQ ", "v:dQw4w9WgXcQ"],
        ["PLWCZsXXifZmYDqhIMionUg4MK-oUgShKK", "PLWCZsXXifZmYDqhIMionUg4MK-oUgShKK"],
        ["https://example.com/clip.mp4", ""], ["https://www.youtube.com/@someone", ""], ["vimeo.com/about", ""], ["", ""],
    ]) assert.equal(id(u), want, u);
    // the list: the names, the one playing marked; tap one to play it, the one playing to stop it
    const webs = [{ id: "PLWCZsXXifZmYDqhIMionUg4MK-oUgShKK", title: "Setting Sun (free VJ loop)" }, { id: "vimeo:163535912", title: "Night drive" }, { id: "v:dQw4w9WgXcQ", title: "YouTube video" }];
    state({ webs: [] });
    assert.match(byId.webs.children[0].textContent, /No videos yet/);
    state({ webs, yt: "vimeo:163535912" });
    const rows = byId.webs.children;
    assert.equal(rows.length, 3);
    assert.equal(rows[0].children[0].children[0].textContent, "Setting Sun (free VJ loop)");
    assert.match(rows[0].children[0].children[1].textContent, /YouTube playlist · tap to play/);
    assert.match(rows[1].children[0].children[0].textContent, /▶ Night drive/);
    assert.match(rows[1].children[0].children[1].textContent, /Vimeo · playing/);
    calls.length = 0;
    rows[2].children[0].onclick();
    assert.deepEqual(last().body, { cmd: "ytsel 2" });
    rows[1].children[0].onclick();
    assert.deepEqual(last().body, { cmd: "yt -" }, "the one playing: tap to stop");
    const rm = rows[0].children.find(c => c.textContent === "Remove");
    rm.onclick();
    assert.equal(calls.length, 2, "one tap doesn't remove it");
    assert.equal(rm.textContent, "Sure?");
    rm.onclick();
    assert.deepEqual(last().body, { cmd: "ytdel PLWCZsXXifZmYDqhIMionUg4MK-oUgShKK" }, "the second does");

    // add: the link becomes an id; the name is the player's, if they gave one
    byId.wurl.value = "https://vimeo.com/163535912";
    byId.wtitle.value = " Night drive ";
    byId.wset.onclick();
    assert.deepEqual([last().method, last().url, last().body], ["POST", "/api/remote/webs", { id: "vimeo:163535912", title: "Night drive" }]);
    assert.equal(last().headers["X-TinyVisuals"], "1");
    await settle();
    assert.equal(byId.wurl.value, "", "sent: the box empties");
    assert.equal(byId.wtitle.value, "");
    assert.match(byId.wmsg.textContent, /Added/);
    const n = calls.length;
    byId.wurl.value = "https://example.com/page";
    byId.wset.onclick();
    assert.equal(calls.length, n, "a link it can't use isn't sent");
    assert.match(byId.wmsg.textContent, /isn't a YouTube or Vimeo link/);
}

// how scenes change, and the effects, held
{
    assert.equal(byId.trans.children.length, g.TVChanges.length + 1);
    byId.trans.value = "4";
    byId.trans.onchange();
    assert.deepEqual(last().body, { cmd: "trans 4" });
    const e = byId.effects.children;
    assert.deepEqual(e.map(b => b.textContent), [...g.TVEffects]);
    e[3].fire("pointerdown");
    assert.deepEqual(last().body, { cmd: "pfx 3 2" });
    e[3].fire("pointerup");
    assert.deepEqual(last().body, { cmd: "pfx 3 0" });
    byId.strength.value = "3";
    e[0].fire("pointerdown");
    assert.deepEqual(last().body, { cmd: "pfx 0 3" });
    e[0].fire("pointercancel");
    state({ fx: { held: [0, 0, 0, 0, 0, 2, 0, 0] } });
    assert.ok(e[5].has("held") && !e[0].has("held"), "one held on the Move shows here");
}

// no flashing, and following the tracks
{
    state({ noflash: false, follow: 0 });
    assert.equal(byId.noflash.textContent, "No flashing: off");
    byId.noflash.onclick();
    assert.deepEqual(last().body, { cmd: "noflash 1" });
    state({ noflash: true, follow: 2 });
    assert.ok(byId.noflash.has("on") && byId.follow.value === 2);
    byId.follow.value = 1;
    byId.follow.onchange();
    assert.deepEqual(last().body, { cmd: "follow 1" });
}

// the MilkDrop presets: Next and Back go through them, Keep makes one a favourite, Random lets go
{
    assert.ok(html.indexOf("milknames.js") > 0 && html.indexOf("milknames.js") < html.indexOf("remote.js"), "the names load first");
    const sent = () => calls.map(c => c.body.cmd);
    state({ milk: "", milkNow: "", milkKeep: [] });
    assert.ok(byId.milkKeep.disabled && /tap Next/.test(byId.milkName.textContent), "nothing on: nothing to keep");
    calls.length = 0;
    byId.milkNext.onclick();
    state({ milk: "aaaaa1", milkKeep: [] });
    assert.equal(byId.milkName.textContent, "One");
    byId.milkKeep.onclick();
    await settle(); await settle(); await settle();
    assert.deepEqual(sent(), ["milk aaaaa1", "milkmark aaaaa1 1"], "kept, and it stays on");
    assert.ok(byId.milkKeep.has("on") && /^Held · kept · 4 presets, 1 kept/.test(byId.milkInfo.textContent), byId.milkInfo.textContent);
    byId.milkKeep.onclick();
    assert.equal(sent().at(-1), "milkmark aaaaa1 0", "tapped again: not kept");
    assert.ok(!byId.milkKeep.has("on"));
    state({ milk: "aaaaa2", milkKeep: ["aaaaa1", "aaaaa3"] });
    calls.length = 0;
    byId.milkNext.onclick();
    byId.milkNext.onclick();
    byId.milkPrev.onclick();
    assert.deepEqual(sent(), ["milk aaaaa3", "milk aaaaa4", "milk aaaaa3"], "to and fro through them all");
    assert.deepEqual([...byId.milkShow.children].map(o => o.textContent).join(), "All,Kept");
    byId.milkShow.value = "keep";
    byId.milkNext.onclick();
    byId.milkNext.onclick();
    assert.deepEqual(sent().slice(-2), ["milk aaaaa1", "milk aaaaa3"], "or the kept ones, round and round");
    // none picked: the TV says which is on
    state({ milk: "", milkNow: "aaaaa4", milkKeep: [] });
    assert.ok(byId.milkName.textContent === "Four" && /^The VJ picks/.test(byId.milkInfo.textContent) && byId.milkAuto.textContent === "VJ picks", "a show is on");
    state({ milk: "", milkNow: "aaaaa4", milkKeep: [], look: { a: 22, b: 1, xf: 0, mode: 2, hue: 30, energy: 60, trails: 20, kal: 1, show: 0, param: 0 } });
    assert.ok(/^Held/.test(byId.milkInfo.textContent) && byId.milkAuto.textContent === "Random", "by hand it stays");
    assert.ok(!byId.milkBin, "no Bin (the user's wish): a preset is never left out");
    // the list
    byId.milkShow.value = "all";
    byId.milkOpen.onclick();
    assert.equal(byId.milkList.children.length, 4);
    byId.milkList.children[2].onclick();
    assert.equal(sent().at(-1), "milk aaaaa3");
    byId.milkAuto.onclick();
    assert.equal(sent().at(-1), "milk -");
    // of one kind, or with these letters in the name; the list opens as you type
    assert.deepEqual(byId.milkKind.children.map(o => o.textContent), ["All kinds", "Dancer (2)", "Fractal (2)"]);
    byId.milkKind.value = "1"; byId.milkKind.onchange();
    assert.equal(byId.milkList.children.length, 2, "only its kind");
    state({ milk: "aaaaa4", milkKeep: [] });
    byId.milkNext.onclick();
    assert.equal(sent().at(-1), "milk aaaaa3", "Next stays in it");
    byId.milkKind.value = "-1"; byId.milkKind.onchange();
    byId.milkOpen.onclick();
    assert.equal(byId.milkList.style.display, "none");
    byId.milkFind.value = " T"; byId.milkFind.oninput();
    tick(260);
    assert.ok(byId.milkList.style.display === "block" && byId.milkList.children.length === 2, "Two and Three");
    byId.milkFind.value = "zz"; byId.milkFind.oninput();
    tick(260);
    assert.equal(byId.milkList.children[0].textContent, "None.");
    byId.milkFind.value = ""; byId.milkFind.oninput();
    // what plays when none is picked
    assert.deepEqual(byId.milkFrom.children.map(o => o.value), ["all", "keep", "dancer", "fractal"]);
    byId.milkFrom.value = "fractal"; byId.milkFrom.onchange();
    await settle(); await settle();
    assert.equal(sent().at(-1), "milkfrom fractal");
    state({ milkFrom: "keep" });
    assert.equal(byId.milkFrom.value, "keep");
}

// Schwung Manager's Remote UI (src/ui/web_ui.html): the service's pages, on this Move
{
    const page = fs.readFileSync(new URL("../src/ui/web_ui.html", import.meta.url), "utf8");
    const script = page.match(/<script>([\s\S]*?)<\/script>/)[1];
    const els = {};
    for (const id of [...page.matchAll(/id="([A-Za-z]+)"/g)].map(m => m[1])) {
        const e = new El("x");
        e.removeAttribute = k => { delete e.attrs[k]; e.src = undefined; };
        Object.defineProperty(e, "src", { get() { return e.attrs.src; }, set(v) { if (v === undefined) delete e.attrs.src; else e.attrs.src = v; }, configurable: true });
        els[id] = e;
    }
    for (const id of ["tv", "remote", "showTv", "wrap", "addr"]) assert.ok(els[id], "web_ui.html has #" + id);
    els.showTv.checked = true;
    const store = {};
    const w = { location: { hostname: "192.168.1.169" }, document: { getElementById: id => els[id] },
                localStorage: { getItem: k => store[k] ?? null, setItem: (k, v) => { store[k] = v; } } };
    vm.createContext(w);
    vm.runInContext(script, w);
    assert.equal(els.remote.src, "http://192.168.1.169:8090/r", "the controls: the phone page");
    assert.equal(els.addr.textContent, "http://192.168.1.169:8090/r");
    assert.equal(els.tv.src, "http://192.168.1.169:8090/", "and the picture");
    els.showTv.checked = false;
    els.showTv.onchange();
    assert.ok(els.tv.hidden && !els.tv.src, "the picture off: it stops drawing");
    assert.equal(store["tinyvisuals.tv"], "0", "and that is remembered");
    assert.ok(/src="\/static\//.test(page) === false, "it loads nothing from Schwung it doesn't need");
}

console.log("remote: ok");

/* Copyright (c) 2026 Mathew Taylor — Licensed under GPL-3.0-only */
/*
 * TinyVisuals on the Move (an overtake module): the first spike. The DSP (tinyvisuals.so) listens to the
 * whole mix and passes levels, kicks and Move's beat to the service (sidecar/), which serves the TV page.
 * This file owns the hardware and only talks to the DSP (host_module_get_param / _set_param).
 *
 *   Pads ............. four modes, Left and Right switch (the toast says which):
 *                      Play: a burst on the TV where the pad is, as big as it was hit, on the next beat (or 8th,
 *                        or 16th: jog click). The pad lights at once; the step it will land on blinks.
 *                      Scene: top row and the left of the next one launch scenes (on the next bar); then holds
 *                        (blackout, strobe, freeze), cut, fade, mirror, merge and the show; the bottom row recalls
 *                        a saved look, Shift + pad saves one.
 *                      Virtual VJ: the top row picks its style (Techno, House, Rave, Rock, Chill, Off), the next row how
 *                        much pad playing it does itself; the third row is hits, the bottom the holds and cuts.
 *                      Effects: a column each (EFFECTS), on while held, stronger the higher the pad; the bottom row
 *                        as in the last two.
 *   Knobs ............ a VJ's video mixer: 1 scene A, 2 scene B, 3 the A/B crossfade (Shift + turn: a fade to
 *                      the other side, a bar long, from the next bar line), 4 how A and B merge, 5 colour,
 *                      6 energy, 7 trails, 8 mirror. Touch one to see it.
                      Shift + 6: the scene's own knob (the fractal's depth, the fire's height...); 0 leaves it to the scene.
 *   Steps ............ the bar as it plays (16ths); the beats dim, the playhead white.
 *   Jog turn ......... lead: how long ahead a hit is put (it has to reach the TV in time)
 *   Shift + jog ...... delay: the TV's own lag, which the page draws ahead of
 *   Jog click ........ quantise: 1/8, 1/4, 1/16
 *   Loop ............. the flash test: the TV flashes white on each beat (set the delay until it's on the click)
 *   Shift + Loop ..... the Virtual VJ (a show): off, Techno, House, Rave, Rock, Chill. It takes over the mixer, changing
 *                      the look on bar lines to the tempo; turn a knob and it leaves that one to you for 30 seconds.
 *                      Only this and the Virtual VJ pads switch it on (not the pad mode itself).
 *   Menu ............. the TV screen: turn to pick, click to cast or stop; Menu again: the Web Video list (the
 *                      YouTube and Vimeo links saved on the phone page): turn to pick, click to play (it brings the
 *                      Web Video scene in, if it isn't on); Menu again: a QR code of the phone page, to open it
 *                      on a phone (turn or click: the picture's instead). Only here: never on the TV, which
 *                      anyone in the room can see. Menu again: the options (turn to
 *                      pick, click to change): no flashing, following Move's tracks, how scenes change. Menu again to come back
 *   Down / Up ........ the next / previous saved video (it brings the Web Video scene in, if it isn't on)
 *   Shift + Menu ..... what the TV shows over the picture: the stats, nothing (for a show), or debug numbers
 *   Back ............. the host's: TinyVisuals carries on behind Move (suspend_keeps_js). Shift + Back: exit.
 *
 * TIME. The host ticks an overtake module up to 500 times a second (shadow_ui.c), and once parked about 60.
 * So everything here is timed with Date.now(), never by counting ticks. A parameter read is a round trip to
 * the shim (a few ms), so the meter is read 20 times a second and the info twice.
 *
 * CONTROLS. Overtake set_param is fire-and-forget through one shared slot, so a write can be lost when another
 * follows quickly. Each command gets an id; every write carries all those not yet acknowledged
 * ("id:cmd;id:cmd"); the DSP's "meter" says the highest id it has taken, and the service drops ids done already.
 */
import { setButtonLED, setLED } from '/data/UserData/schwung/shared/input_filter.mjs';

const W = 128, H = 64;
/* MIDI: numbers, not the constants module, so a host that renamed one can't stop us loading */
const JOG = 14, JOG_CLICK = 3, SHIFT = 49, MENU = 50, LOOP = 58, LEFT = 62, RIGHT = 63, UP = 55, DOWN = 54, PAD0 = 68, STEP0 = 16;
/* colours (the pad palette): bright hue n, dark 63 + 2n, very dark 64 + 2n */
const WHITE = 120, DARK_GREY = 119, CYAN = 15, BLACK = 0;
const HUES = [1, 3, 7, 11, 14, 16, 19, 23];          /* a column's colour, left to right (the page's hue sweeps too) */
const dark = h => 63 + 2 * h, veryDark = h => 64 + 2 * h;
/* pads that do alike are alike in colour (hits keep their column's, as the TV's bursts do): scenes blue, saved looks
 * green, the holds red, cut and fade orange, mirror and merge purple, the Virtual VJ pink */
const FAMILY = { scene: HUES[5], look: HUES[3], hold: HUES[0], cut: HUES[1], shape: HUES[6], vj: HUES[7] };
const LED_GAP = 16, LED_BUDGET = 12;                 /* ms between LED sends, changes per send */
const QUANTS = [{ q: 0.5, name: "1/8", cmd: "8" }, { q: 1, name: "1/4", cmd: "4" }, { q: 0.25, name: "1/16", cmd: "16" }];
const CAST = { off: 0, finding: 1, list: 2, starting: 3, on: 4, failed: 5 };
/* the scenes, in sidecar/web/scenes.js's order (tests/ui_test.mjs checks they match) */
const SCENES = ["Glow", "Acid '89", "Amiga '92", "Fractal '94", "Plasma '95", "Vector '98", "Tunnel '01", "Laser '24", "Fire '93", "Flame '04", "Life '70",
                "Mesh Grid", "Dot Grid", "Topological", "Polar Curves", "Monjori", "Light Fall", "Tornado Vortex", "Unravel", "Fractals", "Nostalgia", "Web Video",
                "MilkDrop '01", "Ink"];
const SHORT = ["Glow", "Acid89", "Amiga92", "Fract94", "Plasma95", "Vector98", "Tunnel01", "Laser24", "Fire93", "Flame04", "Life70",
               "MeshGrid", "DotGrid", "Topo", "Polar", "Monjori", "Lights", "Tornado", "Unravel", "Fractals", "Nostalg", "WebVideo", "Milk01", "Ink"];
const MERGES = ["Fade", "Add", "Screen", "Multiply", "Difference", "Lighten", "Wipe", "Split"];
const MIRRORS = ["Off", "2 way", "4 way", "6 way", "8 way", "2 way splice", "4 way splice", "6 way splice", "8 way splice"];   /* splice: every other segment shows the other deck */
/* the shows, in sidecar/show.go's order after Off (tests/ui_test.mjs checks they match) */
const PAD_MODES = ["Play", "Scenes", "Virtual VJ", "Effects"];
/* the effects and the ways scenes change, in sidecar/web/fx.js's order (tests/ui_test.mjs checks they match) */
const EFFECTS = ["Echo", "Zoom", "Pixels", "Split", "Slices", "Tunnel", "Stutter", "Colours"];
const CHANGES = ["auto", "Merge", "Zoom", "Melt", "Blinds", "Circle", "Push", "Glitch", "Pixels", "Ink", "Tiles"];   /* auto: to suit the music */
const SHOWS = ["Off", "Techno", "House", "Rave", "Rock", "Chill"];
/* the 8 knobs; a list moves one item every `ticks` encoder steps, a pct 0..100 a step a tick (2 when fast) */
const KNOBS = [
    { key: "a", label: "Scene A", list: SCENES, ticks: 3 },
    { key: "b", label: "Scene B", list: SCENES, ticks: 3 },
    { key: "xf", label: "A / B", fmt: v => v <= 0 ? "all A" : v >= 100 ? "all B" : (100 - v) + "% A  " + v + "% B" },
    { key: "mode", label: "Merge", list: MERGES, ticks: 3 },
    { key: "hue", label: "Colour", fmt: v => v ? "turned " + Math.round(v * 3.6) + " deg" : "the scene's own" },
    { key: "energy", label: "Energy" },
    { key: "trails", label: "Trails" },
    { key: "kal", label: "Mirror", list: MIRRORS, ticks: 3 },
    { key: "param", label: "Scene knob", fmt: v => v ? v + "%" : "the scene's own" }      /* Shift + knob 6 */
];
const KNOB0 = 71, TOUCH0 = 0;

let shift = false, showTV = false, tvCur = 0, showWeb = false, webCur = 0, dirty = true;
let showOpt = false, optCur = 0;                      /* the options screen */
let noflash = 0, follow = 0, trans = 0;               /* the service's (server.go NoFlash, Follow, Trans), in the look field */
const FOLLOWS = ["off", "colours", "song key"];
let tracksSent = "", lastTracks = 0;
let showQR = 0;                                      /* the QR screen: 0 not, 1 the phone page's, 2 the picture's */
const WEB_SCENE = SCENES.indexOf("Web Video");
let lastDraw = 0, lastMeter = 0, lastInfo = 0, lastMove = 0, lastMoveRead = 0, lastLed = 0, lastWrite = 0;
let meter = { lv: [0, 0, 0], kicks: -1, onset: 0, beat: -1, bpm: 0, us: 0, ack: 0, at: 0, ok: false };
let kickAt = -1e9;
let info = { cast: 0, castText: "", url: "", probe: "", lead: 200, delay: 0, flash: false, quant: 0.5, tvs: [], remote: true, screen: 0, webs: [], webSel: -1, qr: "" };
const SCREENS = ["TV info: stats", "TV info: off", "TV info: debug"];   /* dsp.go "screen" */
let tsUpper = 4, playing = false, movePlaying = -1;
let toast = "", toastUntil = 0, castHold = 0;
let look = { a: 0, b: 1, xf: 0, mode: 0, hue: 0, energy: 60, trails: 30, kal: 0, show: 0, param: 0, vhits: 0, saved: 0 }, lookHold = 0;
let lastPhase = 0;
let legendUntil = 0;                                 /* the pad legend is on the screen until then */
let notice = null;                                   /* or, in its place, this: [title, 4 lines] */
let padMode = 0;
let bank = 0;                                        /* Scenes mode: which 16 scenes the top two rows hold (Shift + Left/Right) */
const MILK = SCENES.indexOf("MilkDrop '01");         /* on the first scene pad, Glow in its place: the main one */
const sceneAt = n => n === 0 ? MILK : n === MILK ? 0 : n;
const BANK = 16;                                     /* 0 Play, 1 Scenes, 2 Virtual VJ, 3 Effects */
let overlay = -1, overlayUntil = 0, autoAt = 0;
const touched = new Set(), tickAcc = new Array(8).fill(0);

/* ------------------------------------------------------------------ controls to the DSP */
const cmds = [];                       /* {id, text}, oldest first, not yet acknowledged */
let nextId = 1, firstId = 1, fresh = false;

function newSession() {
    /* not from 1: a ui.js loaded again over a DSP that kept running must not look like ids it has seen */
    firstId = nextId = (Math.floor(Date.now() / 1000) % 500000) * 1000 + 1;
    cmds.length = 0;
}

/* key: a later command with the same key replaces one not yet acknowledged (a knob sends where it is now) */
function send(text, key) {
    if (key) for (let i = cmds.length - 1; i >= 0; i--) if (cmds[i].key === key) cmds.splice(i, 1);
    cmds.push({ id: nextId++, text, key });
    fresh = true;
}

/* one write a tick at most: now if there is something new, again every 120 ms while not acknowledged */
function flushControls(now) {
    if (!cmds.length || (!fresh && now - lastWrite < 120)) return;
    let line = "";
    for (let i = cmds.length - 1; i >= 0; i--) {     /* the newest that fit: LK_TEXT is 256 */
        const c = cmds[i].id + ":" + cmds[i].text;
        if (line.length + c.length + 1 > 240) { cmds.splice(0, i + 1); break; }
        line = line ? c + ";" + line : c;
    }
    host_module_set_param("ctl", line);
    lastWrite = now;
    fresh = false;
}

function acknowledged(ack) {
    if (ack < firstId) return;                       /* an older ui.js's, or none yet */
    while (cmds.length && cmds[0].id <= ack) cmds.shift();
}

function getp(k) {
    const v = host_module_get_param(k);
    return v === null || v === undefined ? null : String(v);
}

/* ------------------------------------------------------------------ what the DSP and the service say */
function pollMeter(now) {
    const s = getp("meter");
    if (!s) { meter.ok = false; return; }
    const f = s.trim().split(/\s+/).map(Number);
    if (f.length < 8) return;
    if (meter.kicks >= 0 && f[3] > meter.kicks) kickAt = now;
    meter = { lv: [f[0] / 255, f[1] / 255, f[2] / 255], kicks: f[3], onset: f[4] / 255, beat: f[5], bpm: f[6],
              us: f[7], ack: f.length > 8 ? f[8] : 0, at: now, ok: true };
    if (f.length > 8) acknowledged(f[8]);
    dirty = true;
}

function plain(t) { return String(t || "").replace(/[^\x20-\x7e]/g, "?"); }

/* cast state|cast text|page address|probe|lead ms|delay ms|flash|quant|TV;TV;...|a,b,xf,mode,hue,energy,trails,kal,show,param,vhits,saved|phone page on
 * |screen|web video playing (-1 none)|QR code asked for (n:hex)|web video;web video;... (server.go infoBody) */
function pollInfo(now) {
    if (now < castHold) return;                      /* just asked: the old answer may still be there */
    const s = getp("info");
    if (s === null || s === "") return;
    const f = s.split("|");
    if (f.length < 9) return;
    const next = { cast: +f[0] || 0, castText: plain(f[1]), url: plain(f[2]), probe: plain(f[3]), lead: +f[4] || 0,
                   delay: +f[5] || 0, flash: f[6] === "1", quant: +f[7] || 0.5,
                   tvs: f[8] ? f[8].split(";").map(plain) : [], remote: f.length > 10 ? f[10] === "1" : true,
                   screen: f.length > 11 ? +f[11] || 0 : 0,
                   webSel: f.length > 12 && f[12] !== "" && Number.isFinite(+f[12]) ? +f[12] : -1,
                   qr: f.length > 13 ? f[13] : "",
                   webs: f.length > 14 && f[14] ? f[14].split(";").map(plain) : [] };
    if (JSON.stringify(next) !== JSON.stringify(info)) dirty = true;
    if (next.cast === CAST.list && info.cast !== CAST.list) tvCur = 0;
    info = next;
    if (f.length > 9 && now >= lookHold) {             /* the look the service keeps (and restored at start) */
        const v = f[9].split(",").map(Number);
        if (v.length >= 8 && v.every(n => Number.isFinite(n))) {
            const l = { a: v[0], b: v[1], xf: v[2], mode: v[3], hue: v[4], energy: v[5], trails: v[6], kal: v[7], show: v[8] || 0, param: v[9] || 0, vhits: v.length > 10 ? v[10] : 0, saved: v[11] || 0 };
            if (JSON.stringify(l) !== JSON.stringify(look)) { look = l; dirty = true; }
            noflash = v[12] ? 1 : 0;
            follow = v[13] || 0;
            trans = v[14] || 0;
        }
    }
}

/* the transport and the pad mode, for the service: a show plays the pads only while ours are in Virtual VJ mode */
function moveCmd(mode = padMode) { return "move " + tsUpper + " " + (movePlaying > 0 ? 1 : 0) + " " + (mode === 2 ? 1 : 0); }

/* Move's own set: the time signature, and whether it plays (it steers the page even while we are parked) */
function pollMove(now) {
    if (typeof host_get_move_info !== "function" || now - lastMoveRead < 100) return;
    lastMoveRead = now;
    let m = null;
    try { m = host_get_move_info(); } catch (e) { return; }
    if (!m || !m.valid) return;
    pollTracks(m, now);
    const ts = m.tsUpper > 0 && m.tsUpper <= 16 ? m.tsUpper : 4, pl = m.playing ? 1 : 0;
    if (ts !== tsUpper || pl !== movePlaying || now - lastMove > 5000) {
        tsUpper = ts;
        movePlaying = pl;
        playing = !!pl;
        lastMove = now;
        send(moveCmd());
        dirty = true;
    }
}

/* Move's tracks, for the picture to follow (sidecar/tracks.go): how loud each is set (0 muted, or another soloed;
 * 100 at 0 dB; -24 dB is 25), its colour, the one selected, and the key. Sent when they change, and now and then. */
function pollTracks(m, now) {
    if (!Array.isArray(m.tracks) || m.tracks.length < 4) return;
    const four = m.tracks.slice(0, 4), solo = four.some(t => +t.soloed === 1);
    const int = (v, lo, hi) => Number.isFinite(+v) && +v >= lo && +v <= hi ? Math.round(+v) : -1;
    const line = "tracks " + four.map(t => {
        const db = Number.isFinite(+t.volumeDb) && +t.volumeDb > -1000 ? +t.volumeDb : 0;
        const lv = +t.muted === 1 || (solo && +t.soloed !== 1) || db <= -69 ? 0 : Math.min(100, Math.round(100 * Math.pow(10, db / 40)));
        return lv + " " + int(t.colorId, 0, 255);
    }).join(" ") + " " + int(m.selectedTrack, 0, 3) + " " + int(m.rootNote, 0, 11);
    if (line === tracksSent && now - lastTracks < 10000) return;
    tracksSent = line;
    lastTracks = now;
    send(line, "tracks");
}

/* the beat now, from the last meter read and the tempo; -1 stopped */
function beatNow(now) {
    if (!meter.ok || meter.beat < 0 || meter.bpm <= 0) return -1;
    return meter.beat + (now - meter.at) * meter.bpm / 60000;
}

/* ------------------------------------------------------------------ pads and steps */
const padWant = new Array(32).fill(BLACK), padSent = new Array(32).fill(-1);
const stepWant = new Array(16).fill(BLACK), stepSent = new Array(16).fill(-1);
const padHeld = new Array(32).fill(0);              /* until when a pad shows white (ms) */
let targets = [];                                    /* beats hits were put on, still to come */
let padScan = 0, healAt = 0;

function quant() {
    for (const q of QUANTS) if (q.q === info.quant) return q;
    return QUANTS[0];
}

const padFx = new Array(32).fill(null);              /* the hold a pad started (black, strobe, freeze), to end it on release */
const FX_PADS = ["black", "strobe", "freeze"];       /* the bottom row (Scenes and Virtual VJ), columns 0-2 */

/* the bottom row of Scenes and Virtual VJ is the same: blackout, strobe, freeze (held), cut, fade, mirror, merge, next show */
function perfRole(col) {
    if (col < 3) return { kind: "fx", n: col };
    return { kind: ["cut", "fade", "mirror", "merge", "nextshow"][col - 3] };
}

/* what a pad is, in the mode we're in: { kind, n } (kind: hit, scene, fx, cut, fade, mirror, merge, nextshow, show, look, vhits) */
function padRole(i) {
    const col = i & 7, row = i >> 3;
    if (padMode === 1) {
        if (row >= 2) {
            const n = bank * BANK + (row === 3 ? 0 : 8) + col;
            return n < SCENES.length ? { kind: "scene", n: sceneAt(n) } : null;
        }
        if (row === 1) return { kind: "look", n: col };
        return perfRole(col);
    }
    if (padMode === 2) {
        if (row === 3) return col < SHOWS.length - 1 ? { kind: "show", n: col + 1 } : col === SHOWS.length - 1 ? { kind: "show", n: 0 } : null;
        if (row === 2) return col < 4 ? { kind: "vhits", n: col } : null;
        if (row === 0) return perfRole(col);
    }
    if (padMode === 3) return row ? { kind: "pfx", n: col, v: row } : perfRole(col);
    return { kind: "hit" };
}

/* what each row does, top to bottom, shown when the mode changes */
const LEGEND = [
    ["All 32 pads: hits", "land on the beat", "", ""],
    null,                                            /* Scenes: legendLines(), as it depends on the page of scenes */
    ["Top: VJ style, " + SHOWS.length + ": off", "2nd: VJ plays pads", "3rd: pads are hits", "Bottom: FX, cut, fade"],
    ["Hold: 8 effects", "Higher: stronger", "", "Bottom: FX, cut, fade"],
];

function padPress(i, vel, now) {
    const col = i & 7, row = i >> 3;                 /* pad 68 is bottom left; rows of 8 going up */
    const role = padRole(i);
    if (!role) return;                               /* a pad that does nothing in this mode */
    padHeld[i] = Infinity;                           /* white while held */
    padWant[i] = WHITE;
    setLED(PAD0 + i, WHITE, true);                   /* now, not at the next LED send: this is the feedback */
    padSent[i] = WHITE;
    switch (role.kind) {
        case "hit": {
            send("burst " + col + " " + row + " " + vel);
            const b = beatNow(now), q = quant().q;
            if (b >= 0) {                            /* the step it will land on (the service decides; this guesses) */
                const t = Math.ceil((b + info.lead * meter.bpm / 60000) / q - 1e-9) * q;
                if (targets.indexOf(t) < 0) targets.push(t);
            }
            break;
        }
        case "scene":
            send("launch " + role.n);
            showToast(role.n === MILK && (look.xf >= 50 ? look.b : look.a) === MILK ? "Next preset" : "Next bar: " + (SHORT[role.n] || "?"), now);
            break;
        case "fx":
            if (role.n === 1 && noflash) { showToast("No flashing is on", now); break; }
            padFx[i] = FX_PADS[role.n];
            send("fx " + padFx[i] + " 1");               /* no key: a quick tap's on and off both go, in order */
            showToast(["Blackout (hold)", "Strobe (hold)", "Freeze (hold)"][role.n], now, 700);
            break;
        case "pfx":
            padFx[i] = role;
            send("pfx " + role.n + " " + role.v);
            showToast(EFFECTS[role.n] + ["", " light", "", " full"][role.v], now, 700);
            break;
        case "cut": send("cut"); showToast("Cut", now); break;
        case "fade": send("auto"); showToast("Fade on the next bar", now); break;
        case "mirror": setLook("kal", (look.kal + 1) % MIRRORS.length, now); showToast("Mirror: " + MIRRORS[look.kal], now); break;
        case "merge": setLook("mode", (look.mode + 1) % MERGES.length, now); showToast("Merge: " + MERGES[look.mode], now); break;
        case "nextshow":                             /* the next show, while one is on: a stray tap can't start one */
            if (look.show) setShow((look.show + 1) % SHOWS.length, now);
            else showToast("VJ: Shift+Loop", now);
            break;
        case "show": setShow(role.n, now); break;
        case "vhits":
            look.vhits = role.n;
            lookHold = now + 1500;
            send("vhits " + role.n, "vhits");
            showToast(["Show plays no pads", "Show plays a few pads", "Show plays pads", "Show plays a lot"][role.n], now);
            break;
        case "look":
            if (shift) { send("snap save " + role.n); look.saved |= 1 << role.n; showToast("Look " + (role.n + 1) + " saved", now); }
            else if (look.saved >> role.n & 1) { send("snap load " + role.n); showToast("Look " + (role.n + 1), now); }
            else showToast("Look " + (role.n + 1) + " empty", now);
            break;
    }
}

function padRelease(i, now) {
    if (padHeld[i] === Infinity) padHeld[i] = now + 120;
    const f = padFx[i];
    padFx[i] = null;
    if (!f) return;
    if (typeof f === "string") { send("fx " + f + " 0"); return; }
    const other = padFx.find(o => o && o.n === f.n && o.v);     /* another pad of the column still held: that one's strength */
    send("pfx " + f.n + " " + (other ? other.v : 0));
}

function setLook(key, v, now) {
    look[key] = v;
    lookHold = now + 1500;
    send("set " + key + " " + v, "set " + key);
}

function setShow(n, now, quiet) {
    look.show = n;
    lookHold = now + 1500;                           /* the service's echo of the old show must not undo it */
    send("show " + n, "show");
    if (quiet) return;
    if (!n) { notice = null; showToast("Virtual VJ: off", now); return; }
    /* it takes over: say so, and how to take it back */
    notice = ["Virtual VJ: " + SHOWS[n], "It runs the mixer", "on the bar lines.", "Turn a knob to take", "it back for 30 s."];
    legendUntil = now + 3500;
    toast = "";
    dirty = true;
}

function setPadMode(m, now) {
    send(moveCmd(m));                                /* first: what the mode itself sends below stays the last */
    for (let i = 0; i < 32; i++) if (padFx[i]) padRelease(i, now);     /* nothing stays held across a mode */
    padMode = m;
    /* the view doesn't switch a show on: Shift + Loop does, or a show pad on its top row */
    notice = null;
    showToast(m === 2 ? (look.show ? "Virtual VJ: " + SHOWS[look.show] : "VJ off: Shift+Loop") : "Pads: " + PAD_MODES[m], now, 900);
    legendUntil = now + 3500;
    for (let i = 0; i < 32; i++) padHeld[i] = 0;
    dirty = true;
}

function padColour(i, now, kick) {
    const col = i & 7, row = i >> 3, role = padRole(i), h = HUES[col];
    if (padHeld[i] > now) return WHITE;
    if (!role) return BLACK;
    switch (role.kind) {
        case "hit": return row === 0 && kick ? h : row === 0 ? dark(h) : veryDark(h);
        case "scene": {
            const c = FAMILY.scene, on = look.xf >= 50 ? look.b : look.a, other = look.xf >= 50 ? look.a : look.b;
            return role.n === on ? WHITE : role.n === other ? c : dark(c);   /* showing white, the other deck bright */
        }
        case "fx": return dark(FAMILY.hold);
        case "pfx": return role.v === 3 ? h : role.v === 2 ? dark(h) : veryDark(h);
        case "cut": case "fade": return dark(FAMILY.cut);
        case "mirror": case "merge": return dark(FAMILY.shape);
        case "nextshow": return look.show ? dark(FAMILY.vj) : veryDark(FAMILY.vj);
        case "show": return role.n === look.show ? (role.n ? FAMILY.vj : WHITE) : role.n ? dark(FAMILY.vj) : DARK_GREY;
        case "vhits": return role.n <= look.vhits ? FAMILY.vj : veryDark(FAMILY.vj);
        case "look": return look.saved >> role.n & 1 ? FAMILY.look : veryDark(FAMILY.look);
    }
    return BLACK;
}

function wantLeds(now) {
    const kick = now - kickAt < 90;
    for (let i = 0; i < 32; i++) padWant[i] = padColour(i, now, kick);
    const b = beatNow(now), steps = Math.min(16, tsUpper * 4);
    targets = targets.filter(t => b >= 0 && t > b - 0.05);
    const blink = Math.floor(now / 70) & 1;
    for (let s = 0; s < 16; s++) {
        let c = BLACK;
        if (s < steps) {
            if (s % 4 === 0) c = DARK_GREY;
            if (b >= 0 && Math.floor(b * 4) % steps === s) c = WHITE;
            for (const t of targets) if (Math.floor(t * 4 + 1e-6) % steps === s) c = blink ? CYAN : BLACK;
        }
        stepWant[s] = c;
    }
}

/* at most LED_BUDGET changes a send, and one LED re-sent now and then, which heals anything the host or a
 * lost packet changed (TinyKaraoke's) */
function sendLeds(now) {
    let budget = LED_BUDGET;
    for (let k = 0; k < 16 && budget > 0; k++) {     /* the steps first: the playhead is the clock */
        if (stepWant[k] !== stepSent[k]) { setLED(STEP0 + k, stepWant[k], true); stepSent[k] = stepWant[k]; budget--; }
    }
    for (let k = 0; k < 32 && budget > 0; k++) {
        const j = (padScan + k) & 31;
        if (padWant[j] !== padSent[j]) { setLED(PAD0 + j, padWant[j], true); padSent[j] = padWant[j]; budget--; }
    }
    padScan = (padScan + 5) & 31;
    if (budget > 0 && now >= healAt) {
        healAt = now + 64;
        const j = Math.floor(now / 64) % 48;
        if (j < 32) { setLED(PAD0 + j, padWant[j], true); padSent[j] = padWant[j]; }
        else { setLED(STEP0 + j - 32, stepWant[j - 32], true); stepSent[j - 32] = stepWant[j - 32]; }
    }
    setButtonLED(LOOP, info.flash ? WHITE : DARK_GREY);
    setButtonLED(UP, info.webs.length ? DARK_GREY : BLACK);
    setButtonLED(DOWN, info.webs.length ? WHITE : BLACK);
    setButtonLED(LEFT, padMode > 0 ? WHITE : DARK_GREY);
    setButtonLED(RIGHT, padMode < PAD_MODES.length - 1 ? WHITE : DARK_GREY);
}

/* ------------------------------------------------------------------ the TV screen */
function castDo(what, state, now) {
    host_module_set_param("cast", what);
    info.cast = state;
    if (state === CAST.starting) info.castText = info.tvs[tvCur] || "";
    castHold = now + 400;
    dirty = true;
}

function tvClick(now) {
    if (info.cast === CAST.starting || info.cast === CAST.on) castDo("stop", CAST.off, now);
    else if (info.cast === CAST.list && tvCur < info.tvs.length) castDo("start:" + tvCur, CAST.starting, now);
    else if (info.cast !== CAST.finding) castDo("find", CAST.finding, now);
}

/* the Web Video list: a video plays (and the scene comes in on the next bar, if it isn't on a deck); "Off" stops it */
function webClick(now) {
    if (!info.webs.length) return;
    castHold = now + 300;
    if (webCur >= info.webs.length) {
        send("ytsel -1");
        info.webSel = -1;
        showToast("Web Video off", now);
    } else {
        send("ytsel " + webCur);
        info.webSel = webCur;
        if (look.a !== WEB_SCENE && look.b !== WEB_SCENE) send("launch " + WEB_SCENE);
        showToast(clip(info.webs[webCur], W - 16), now);
    }
    dirty = true;
}

function showToast(t, now, ms = 1200) { toast = t; toastUntil = now + ms; dirty = true; }

/* ------------------------------------------------------------------ the knobs */
function knobValue(k) {
    const v = look[k.key];
    if (k.list) return k.list[Math.max(0, Math.min(k.list.length - 1, v))];
    return k.fmt ? k.fmt(v) : v + "%";
}

function turnKnob(i, d, now) {
    if (i === 5 && shift) i = 8;                        /* Shift + energy: the scene's own knob */
    const k = KNOBS[i];
    lookHold = now + 1500;                              /* the service's echo of an older value must not undo it */
    showOverlay(i, now);
    if (i === 2 && shift) {                             /* Shift + the T-bar: a fade on the next bar */
        if (now - autoAt > 400) {
            autoAt = now;
            send("auto");
            look.xf = look.xf >= 50 ? 0 : 100;
            showToast("Fade on the next bar", now);
        }
        return;
    }
    let v = look[k.key];
    if (k.list) {
        tickAcc[i] += d;
        const steps = Math.trunc(tickAcc[i] / k.ticks);
        if (!steps) return;
        tickAcc[i] -= steps * k.ticks;
        v = Math.max(0, Math.min(k.list.length - 1, v + steps));
    } else v = Math.max(0, Math.min(100, v + (Math.abs(d) > 1 ? d * 2 : d)));
    if (v === look[k.key]) return;
    look[k.key] = v;
    send("set " + k.key + " " + v, "set " + k.key);
}

/* the QR screen: the service puts the code in the info while asked (it isn't saved, and a new session forgets it) */
function setQR(q) {
    showQR = q;
    send("qr " + q, "qr");
    info.qr = "";                                    /* the old code isn't this one */
    dirty = true;
}

/* the options: a click changes the one picked */
function optClick(now) {
    lookHold = now + 1500;
    if (optCur === 0) { noflash = noflash ? 0 : 1; send("noflash " + noflash, "noflash"); }
    else if (optCur === 1) { follow = (follow + 1) % FOLLOWS.length; send("follow " + follow, "follow"); }
    else { trans = (trans + 1) % CHANGES.length; send("trans " + trans, "trans"); }
    dirty = true;
}

function showOverlay(i, now) { overlay = i; overlayUntil = now + 1000; dirty = true; }

/* ------------------------------------------------------------------ the hardware */
globalThis.onMidiMessageInternal = function (data) {
    const now = Date.now(), status = data[0] & 0xF0, d1 = data[1], d2 = data[2];
    if (status === 0xB0) {
        if (d1 === SHIFT) { shift = d2 > 63; return; }
        if (d1 >= KNOB0 && d1 < KNOB0 + 8) { turnKnob(d1 - KNOB0, d2 < 64 ? d2 : d2 - 128, now); return; }
        if (d1 === JOG) {
            const d = d2 < 64 ? d2 : d2 - 128;
            if (showOpt) {
                optCur = Math.max(0, Math.min(2, optCur + Math.sign(d)));
                dirty = true;
            } else if (showQR) {
                if (d) setQR(showQR === 1 ? 2 : 1);
            } else if (showWeb) {
                const n = info.webs.length + (info.webs.length ? 1 : 0);   /* the videos, and "Off" */
                webCur = Math.max(0, Math.min(n - 1, webCur + Math.sign(d)));
                dirty = true;
            } else if (showTV) {
                const n = info.tvs.length + 1;               /* the TVs, and "Look again" */
                tvCur = Math.max(0, Math.min(n - 1, tvCur + Math.sign(d)));
                dirty = true;
            } else if (shift) {
                send("delay " + 10 * d);
                info.delay = Math.max(0, Math.min(1000, info.delay + 10 * d));
                castHold = now + 300;
                showToast("TV delay " + info.delay + " ms", now);
            } else {
                send("lead " + 10 * d);
                info.lead = Math.max(0, Math.min(1000, info.lead + 10 * d));
                castHold = now + 300;
                showToast("Lead " + info.lead + " ms", now);
            }
            return;
        }
        if (d2 < 64) return;                                 /* buttons: on press */
        if (d1 === JOG_CLICK) {
            if (showWeb) { webClick(now); return; }
            if (showOpt && !shift) { optClick(now); return; }
            if (showTV) { tvClick(now); return; }
            if (showQR && !shift) { setQR(showQR === 1 ? 2 : 1); return; }
            if (shift) {                                     /* Shift + click: the phone page, on or off */
                info.remote = !info.remote;
                send("remote " + (info.remote ? 1 : 0));
                castHold = now + 300;
                showToast(info.remote ? "Phone page: on" : "Phone page: off", now);
                return;
            }
            const i = QUANTS.indexOf(quant()), q = QUANTS[(i + 1) % QUANTS.length];
            send("quant " + q.cmd);
            info.quant = q.q;
            castHold = now + 300;
            showToast("Hits on " + q.name + " notes", now);
        } else if (d1 === MENU && shift) {                  /* Shift + Menu: what the TV shows over the picture */
            info.screen = (info.screen + 1) % SCREENS.length;
            send("screen " + info.screen);
            castHold = now + 300;
            showToast(SCREENS[info.screen], now);
        } else if (d1 === MENU) {                           /* Menu: the TVs, the Web Video list, the QR code, the options, back */
            if (showTV) { showTV = false; showWeb = true; webCur = Math.max(0, info.webSel); }
            else if (showWeb) { showWeb = false; setQR(1); }
            else if (showQR) { setQR(0); showOpt = true; optCur = 0; }
            else if (showOpt) showOpt = false;
            else {
                showTV = true;
                if (info.cast === CAST.off) castDo("find", CAST.finding, now);
            }
            dirty = true;
        } else if ((d1 === LEFT || d1 === RIGHT) && shift && padMode === 1) {   /* Scenes: Shift + arrows, the next 16 scenes */
            const banks = Math.ceil(SCENES.length / BANK);
            bank = (bank + (d1 === RIGHT ? 1 : banks - 1)) % banks;
            for (let i = 0; i < 32; i++) padHeld[i] = 0;
            showToast("Scenes " + bankRange(), now, 900);
            legendUntil = now + 2500;
            dirty = true;
        } else if (d1 === LEFT || d1 === RIGHT) {              /* the pad mode: Play, Scenes, Virtual VJ */
            setPadMode((padMode + (d1 === RIGHT ? 1 : PAD_MODES.length - 1)) % PAD_MODES.length, now);
        } else if (d1 === UP || d1 === DOWN) {               /* Down / Up: the next / previous saved video */
            const n = info.webs.length;
            if (!n) showToast("No videos yet", now);
            else {
                const at = info.webSel < 0 ? (d1 === DOWN ? -1 : 0) : info.webSel;
                webCur = (at + (d1 === DOWN ? 1 : n - 1)) % n;
                webClick(now);                           /* (it brings the Web Video scene in, if it isn't on) */
            }
        } else if (d1 === LOOP && shift) {                   /* Shift + Loop: the next show */
            setShow((look.show + 1) % SHOWS.length, now);
        } else if (d1 === LOOP) {
            send("flash");
            info.flash = !info.flash;
            castHold = now + 300;
            showToast(info.flash ? "Flash test: on" : "Flash test: off", now);
        }
        return;
    }
    if ((status === 0x90 || status === 0x80) && d1 >= TOUCH0 && d1 < TOUCH0 + 8) {
        const i = d1 - TOUCH0;
        if (status === 0x90 && d2 > 63) { touched.add(i); showOverlay(i, now); }
        else { touched.delete(i); overlayUntil = now + 800; }
        return;
    }
    if (d1 >= PAD0 && d1 < PAD0 + 32) {
        if (status === 0x90 && d2 > 0) padPress(d1 - PAD0, d2, now);
        else if (status === 0x80 || status === 0x90) padRelease(d1 - PAD0, now);
    }
};

globalThis.onMidiMessageExternal = function () {};

/* ------------------------------------------------------------------ the screen */
function clip(text, w) {
    if (text_width(text) <= w) return text;
    while (text.length > 1 && text_width(text + "..") > w) text = text.slice(0, -1);
    return text + "..";
}

function castLine() {
    switch (info.cast) {
        case CAST.on: return "TV: " + (info.castText || "on");
        case CAST.starting: return "TV: starting...";
        case CAST.finding: return "TV: looking...";
        case CAST.failed: return "TV: " + (info.castText || "failed");
        default: return "TV: off (Menu)";
    }
}

function drawMain(now) {
    if (info.flash) {                                        /* the flash test is on: say so loudly */
        fill_rect(0, 0, 63, 9, 1);
        print(1, 0, "FLASH TEST", 0);
    }
    const b = beatNow(now);                                  /* the bar (from Move's transport start) and the tempo */
    const t = !meter.ok ? "no DSP" : b < 0 ? "stop" : "B" + (Math.floor(b / Math.max(1, tsUpper)) + 1) + " " + meter.bpm.toFixed(0) + "bpm";
    if (!info.flash) print(0, 0, clip(look.show ? "VJ: " + (SHOWS[look.show] || "?") : "TinyVisuals", W - text_width(t) - 4), 1);
    print(W - text_width(t), 0, t, 1);
    fill_rect(0, 9, W, 1, 1);

    for (let i = 0; i < 3; i++) {                            /* bass, middle, top */
        draw_rect(0, 12 + 5 * i, 82, 4, 1);
        fill_rect(1, 13 + 5 * i, Math.round(80 * meter.lv[i]), 2, 1);
    }
    if (now - kickAt < 110) fill_rect(86, 12, 9, 14, 1); else draw_rect(86, 12, 9, 14, 1);
    const n = Math.max(1, Math.min(8, tsUpper)), bw = Math.floor(30 / n);
    for (let i = 0; i < n; i++) {
        const x = 98 + i * bw, on = b >= 0 && Math.floor(b) % tsUpper === i;
        if (on) fill_rect(x, 12, bw - 1, 14, 1); else draw_rect(x, 12, bw - 1, 14, 1);
    }

    print(0, 29, clip(lookLine(), W), 1);
    print(0, 38, clip(castLine(), W), 1);
    const us = meter.us + "us";
    print(0, 47, clip(info.probe ? info.probe : "no page yet", W - text_width(us) - 4), 1);
    print(W - text_width(us), 47, us, 1);
    const host = info.url ? info.url.replace(/^https?:\/\//, "") : "";
    print(0, 56, clip(host ? (info.remote && addrPhase(now) ? host + "/r" : host) : "no Wi-Fi?", W), 1);   /* /r is the phone page */
}

/* every 3 s the address line shows the TV page's address, then the phone page's */
function addrPhase(now) { return Math.floor(now / 3000) & 1; }

function lookLine() {
    const A = SHORT[look.a] || "?", B = SHORT[look.b] || "?";
    if (look.xf <= 0) return "A: " + SCENES[look.a];
    if (look.xf >= 100) return "B: " + SCENES[look.b];
    return A + "+" + B + " " + look.xf + "%";
}

function drawOverlay() {
    const k = KNOBS[overlay];
    fill_rect(4, 13, W - 8, 46, 0);
    draw_rect(4, 13, W - 8, 46, 1);
    print(10, 17, (overlay + 1) + " " + k.label, 1);
    print(10, 31, clip(knobValue(k), W - 20), 1);
    const frac = k.list ? look[k.key] / (k.list.length - 1) : look[k.key] / 100;
    draw_rect(10, 45, W - 20, 7, 1);
    fill_rect(11, 46, Math.round((W - 22) * Math.max(0, Math.min(1, frac))), 5, 1);
}

function drawTV() {
    print(0, 0, "Visuals on a TV", 1);
    fill_rect(0, 9, W, 1, 1);
    if (info.cast === CAST.finding) print(0, 14, "Looking for TVs...", 1);
    else if (info.cast === CAST.list) {
        const list = info.tvs.concat("Look again"), top = Math.max(0, Math.min(tvCur - 1, list.length - 4));
        list.slice(top, top + 4).forEach((t, i) => {
            const on = top + i === tvCur;
            if (on) fill_rect(0, 12 + 10 * i, W, 10, 1);
            print(2, 13 + 10 * i, clip(t, W - 4), on ? 0 : 1);
        });
        if (!info.tvs.length) print(0, 26, "None. Same Wi-Fi?", 1);
    } else if (info.cast === CAST.starting || info.cast === CAST.on) {
        print(0, 14, info.cast === CAST.starting ? "Starting on" : "Now on", 1);
        print(0, 24, clip(info.castText || "the TV", W), 1);
        print(0, 40, info.cast === CAST.starting ? "Click: cancel" : "Click: stop", 1);
    } else {
        print(0, 14, clip(info.cast === CAST.failed ? info.castText || "That didn't work" : "Not casting", W), 1);
        print(0, 40, "Click: look for TVs", 1);
    }
    print(0, 56, "Menu: videos", 1);
}

function drawWeb() {
    print(0, 0, "Web Video", 1);
    fill_rect(0, 9, W, 1, 1);
    if (!info.webs.length) {
        print(0, 14, "No videos yet.", 1);
        print(0, 26, "Add YouTube or Vimeo", 1);
        print(0, 36, "links on the phone:", 1);
        const host = info.url ? info.url.replace(/^https?:\/\//, "") + "/r" : "";
        print(0, 46, clip(host, W), 1);
    } else {
        const list = info.webs.concat("Off"), top = Math.max(0, Math.min(webCur - 1, list.length - 4));
        list.slice(top, top + 4).forEach((t, i) => {
            const n = top + i, on = n === webCur;
            if (on) fill_rect(0, 12 + 10 * i, W, 10, 1);
            print(2, 13 + 10 * i, clip((n === info.webSel ? "> " : "") + t, W - 4), on ? 0 : 1);
        });
    }
    print(0, 56, "Menu: QR code", 1);
}

/* "n:hex": n modules a side, row by row, 4 a hex digit (server.go qrField, qr.go qrHex) */
let qrMemo = { s: null, rows: null };
function qrRows(s) {
    if (s === qrMemo.s) return qrMemo.rows;
    let rows = null;
    const m = /^(\d+):([0-9a-f]+)$/.exec(s || "");
    if (m) {
        const n = +m[1], h = m[2];
        if (n >= 21 && n <= 41 && h.length * 4 >= n * n) {
            rows = [];
            for (let y = 0; y < n; y++) {
                const r = [];
                for (let x = 0; x < n; x++) {
                    const i = y * n + x;
                    r.push((parseInt(h[i >> 2], 16) >> (3 - (i & 3))) & 1);
                }
                rows.push(r);
            }
        }
    }
    qrMemo = { s, rows };
    return rows;
}

/* the code lit on the left (a lit square, its dark modules cleared: dark on light, as phones read best),
 * with a quiet zone of up to 4 modules; what it is on the right */
function drawQR() {
    const phone = showQR === 1, rows = qrRows(info.qr), x0 = 66;
    print(x0, 0, phone ? "Phone page" : "TV picture", 1);
    if (rows) {
        const n = rows.length, sc = Math.max(1, Math.floor(H / (n + 2)));
        const q = Math.min(4, Math.floor((Math.floor(H / sc) - n) / 2)), size = (n + 2 * q) * sc, oy = (H - size) >> 1;
        fill_rect(0, oy, size, size, 1);
        for (let y = 0; y < n; y++) {
            for (let x = 0; x < n;) {
                if (!rows[y][x]) { x++; continue; }
                let e = x;
                while (e < n && rows[y][e]) e++;
                fill_rect((q + x) * sc, oy + (q + y) * sc, (e - x) * sc, sc, 0);
                x = e;
            }
        }
        print(x0, 14, "Scan with", 1);
        print(x0, 24, "a phone", 1);
    } else if (phone && !info.remote) {
        print(0, 16, "It's off.", 1);
        print(0, 28, "Shift+click: on", 1);
    } else print(0, 22, info.url ? "..." : "no Wi-Fi?", 1);
    print(x0, 44, phone ? "Jog: TV" : "Jog: phone", 1);
    print(x0, 55, "Menu: more", 1);
}

function drawOptions() {
    print(0, 0, "Options", 1);
    fill_rect(0, 9, W, 1, 1);
    ["No flashing: " + (noflash ? "ON" : "off"), "Tracks: " + FOLLOWS[follow], "Change: " + CHANGES[trans]].forEach((t, i) => {
        if (i === optCur) fill_rect(0, 11 + 11 * i, W, 11, 1);
        print(2, 13 + 11 * i, t, i === optCur ? 0 : 1);
    });
    print(0, 46, "Click: change", 1);
    print(0, 56, "Menu: back", 1);
}

function drawToast() {
    const w = Math.min(W - 8, text_width(toast) + 8);
    fill_rect((W - w) >> 1, 22, w, 16, 0);
    draw_rect((W - w) >> 1, 22, w, 16, 1);
    print((W - text_width(toast)) >> 1, 26, toast, 1);
}

function bankRange() { return (bank * BANK + 1) + "-" + Math.min(SCENES.length, (bank + 1) * BANK); }
function legendLines() {
    if (padMode !== 1) return LEGEND[padMode];
    return ["Top 2: scenes " + bankRange(), "Shift+arrows: more", "3rd: looks Shift=save", "Bottom: FX, cut, fade"];
}
function drawLegend() {
    const n = notice;
    print(0, 0, n ? n[0] : "Pads: " + PAD_MODES[padMode], 1);
    fill_rect(0, 9, W, 1, 1);
    (n ? n.slice(1) : legendLines()).forEach((t, i) => print(0, 14 + 11 * i, t, 1));
}

function draw(now) {
    clear_screen();
    if (showOpt) drawOptions(); else if (showQR) drawQR(); else if (showWeb) drawWeb(); else if (showTV) drawTV(); else if (now < legendUntil) drawLegend(); else drawMain(now);
    if (overlay >= 0) drawOverlay();
    if (toast) drawToast();
}

/* ------------------------------------------------------------------ lifecycle */
globalThis.init = function () {
    newSession();
    tracksSent = "";
    padSent.fill(-1);
    stepSent.fill(-1);
    lastMove = 0;
    movePlaying = -1;
    dirty = true;
};

/* the host cleared the LEDs while we were parked */
globalThis.onResume = function () {
    padSent.fill(-1);
    stepSent.fill(-1);
    shift = false;
    touched.clear();
    overlay = -1;
    dirty = true;
};

globalThis.tick = function () {
    const now = Date.now();
    flushControls(now);
    if (now - lastInfo >= 500) { lastInfo = now; pollInfo(now); }
    pollMove(now);
    if (globalThis.overtakeParked) return;                 /* behind Move: no screen, no LEDs, no meter */
    if (now - lastMeter >= 50) { lastMeter = now; pollMeter(now); }
    if (now - lastLed >= LED_GAP) { lastLed = now; wantLeds(now); sendLeds(now); }
    if (toast && now > toastUntil) { toast = ""; dirty = true; }
    if (legendUntil && now > legendUntil) { legendUntil = 0; notice = null; dirty = true; }
    if (info.remote && addrPhase(now) !== lastPhase) { lastPhase = addrPhase(now); dirty = true; }
    if (overlay >= 0 && touched.size === 0 && now > overlayUntil) { overlay = -1; dirty = true; }
    if (dirty && now - lastDraw >= 33) { lastDraw = now; draw(now); dirty = false; }
};

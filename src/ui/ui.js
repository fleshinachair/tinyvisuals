/* Copyright (c) 2026 Mathew Taylor — Licensed under GPL-3.0-only */
/*
 * TinyVisuals on the Move (an overtake module): the first spike. The DSP (tinyvisuals.so) listens to the
 * whole mix and passes levels, kicks and Move's beat to the service (sidecar/), which serves the TV page.
 * This file owns the hardware and only talks to the DSP (host_module_get_param / _set_param).
 *
 *   Pads ............. four modes, Left and Right switch (the toast says which):
 *                      Play: a burst on the TV where the pad is, as big as it was hit, on the next beat (or 8th,
 *                        or 16th: jog click). The pad lights at once, and fades when let go, so a finger
 *                        drawn over the pads leaves a trail; the step it will land on blinks.
 *                      Scene: top row and the left of the next one launch scenes (on the next bar); then holds
 *                        (blackout, strobe, freeze), cut, fade, mirror, merge and the show; the bottom row recalls
 *                        a saved look, Shift + pad saves one.
 *                      Virtual VJ: the top row picks its style (Techno, House, Rave, Rock, Chill, Off), the next row how
 *                        much pad playing it does itself (in Play too: its strokes light our pads); the third row is hits, the bottom the holds and cuts.
 *                      Effects: a column each (EFFECTS), on while held, stronger the higher the pad; the bottom row
 *                        as in the last two.
 *   Knobs ............ a VJ's video mixer: 1 scene A, 2 scene B, 3 the A/B crossfade (Shift + turn: a fade to
 *                      the other side, a bar long, from the next bar line), 4 how A and B merge, 5 colour,
 *                      6 energy, 7 trails, 8 mirror. Touch one to see it.
 *                      Shift + 6: the scene's own knob (the fractal's depth, the fire's height...); 0 leaves it to the
 *                      scene. While MilkDrop shows: the list of its presets, by name. Turning only scrolls the
 *                      list here; the jog click plays the one picked on the TV. Left alone, it closes.
 *   Steps ............ the bar as it plays (16ths); the beats dim, the playhead white.
 *   Jog turn ......... lead: how long ahead a hit is put (it has to reach the TV in time)
 *   Shift + jog ...... delay: the TV's own lag, which the page draws ahead of
 *   Jog click ........ quantise: 1/8, 1/4, 1/16
 *   Loop ............. the flash test: the TV flashes white on each beat (set the delay until it's on the click)
 *   Shift + Loop ..... the Virtual VJ (a show): off, Techno, House, Rave, Rock, Chill. It takes over the mixer, changing
 *                      the look on bar lines to the tempo; turn a knob and it leaves that one to you for 30 seconds.
 *                      Only this and the Virtual VJ pads switch it on (not the pad mode itself).
 *   Menu ............. the TV screen: turn to pick, click to cast or stop; Menu again: the MilkDrop presets (as
 *                      above, whatever the TV shows: it comes in on the next bar); Menu again: the Web Video list (the
 *                      YouTube and Vimeo links saved on the phone page): turn to pick, click to play (it brings the
 *                      Web Video scene in, if it isn't on); Menu again: a QR code of the phone page, to open it
 *                      on a phone (turn or click: the picture's instead). Only here: never on the TV, which
 *                      anyone in the room can see. Menu again: the options (turn to
 *                      pick, click to change): no flashing, following Move's tracks, how scenes change. Menu again to come back
 *   Down / Up ........ the next / previous saved video (it brings the Web Video scene in, if it isn't on)
 *   Shift + Menu ..... what the TV shows over the picture: the stats, nothing (for a show), or debug numbers
 *   Back ............. closes a list or a screen, or what the pads do (it shows when the mode changes). A tap never leaves TinyVisuals: hold it for BACK_HOLD and let go, and
 *                      Move comes back with TinyVisuals carrying on behind it (module.json suspend_self_managed;
 *                      host_suspend_overtake()). Shift + Back is the host's: exit.
 *
 * TIME. The host ticks an overtake module up to 500 times a second (shadow_ui.c), and once parked about 60.
 * So everything here is timed with Date.now(), never by counting ticks. A parameter read is a round trip to
 * the shim (a few ms), so the meter is read 20 times a second and the info twice.
 *
 * SCREEN READER. speak() says what the screen shows, and what changes on it, through Schwung's screen reader (off
 * unless the player switched it on). It waits until the text has been still for SAY_AFTER, so a knob being turned
 * is said once, where it stops. Never the phone page's address: the Move says it out loud, to the whole room.
 *
 * CONTROLS. Overtake set_param is fire-and-forget through one shared slot, so a write can be lost when another
 * follows quickly. Each command gets an id; every write carries all those not yet acknowledged
 * ("id:cmd;id:cmd"); the DSP's "meter" says the highest id it has taken, and the service drops ids done already.
 */
import { setButtonLED, setLED } from '/data/UserData/schwung/shared/input_filter.mjs';
import { announce } from '/data/UserData/schwung/shared/screen_reader.mjs';

const W = 128, H = 64;
/* MIDI: numbers, not the constants module, so a host that renamed one can't stop us loading */
const JOG = 14, JOG_CLICK = 3, SHIFT = 49, MENU = 50, LOOP = 58, LEFT = 62, RIGHT = 63, UP = 55, DOWN = 54, BACK = 51, PAD0 = 68, STEP0 = 16;
/* colours (the pad palette): bright hue n, dark 63 + 2n, very dark 64 + 2n */
const WHITE = 120, DARK_GREY = 119, CYAN = 15, BLACK = 0;
const HUES = [1, 3, 7, 11, 14, 16, 19, 23];          /* a column's colour, left to right (the page's hue sweeps too) */
const dark = h => 63 + 2 * h, veryDark = h => 64 + 2 * h;
/* pads that do alike are alike in colour: hits all one light colour (white while pressed; in Play dark until then), scenes blue, saved looks
 * green, the holds red, cut and fade orange, mirror and merge purple, the Virtual VJ pink */
const FAMILY = { hit: CYAN, scene: HUES[5], look: HUES[3], hold: HUES[0], cut: HUES[1], shape: HUES[6], vj: HUES[7] };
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
let showMilk = 0, milkCur = 0, milkAt = 0;           /* the MilkDrop list: 0 not, 1 from Menu, 2 from Shift + knob 6; the row; when it last moved */
let milkHeld = -1, milkNow = -1;                     /* the preset the player picked, and the one on the TV: the ids as numbers, -1 none */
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
let legend = false;                                  /* what the pads do is on the screen: from a change of mode, until Back or another control */
let notice = null, noticeUntil = 0;                  /* or, in its place until then, this: [title, 4 lines] */
let padMode = 0;
let bank = 0;                                        /* Scenes mode: which 16 scenes the top two rows hold (Shift + Left/Right) */
const MILK = SCENES.indexOf("MilkDrop '01");         /* on the first scene pad, Glow in its place: the main one */
/* the order the pads and the scene knobs have them in: MilkDrop first, Web Video last (so it isn't brought in by accident) */
const ORDER = SCENES.map((s, n) => n === 0 ? MILK : n === MILK ? 0 : n).filter(n => n !== WEB_SCENE).concat(WEB_SCENE);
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
 * |screen|web video playing (-1 none)|QR code asked for (n:hex)|web video;web video;...|the show's pads (server.go infoBody) */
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
    if (f.length > 15) showPads(f[15], now);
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
            milkHeld = v.length > 15 ? v[15] : -1;
            milkNow = v.length > 16 ? v[16] : -1;
        }
    }
}

/* what the Virtual VJ plays on the pads in the coming bar, for ours to light as if a finger went over them: "plan
 * number,Move's beat it starts on (-1 stopped),ms until then,ms a bar,{when, in 64ths of the bar}{pad}.." (hex, two
 * digits each; sidecar/strokes.go playPlan). A plan from before we came isn't played. */
function showPads(s, now) {
    const f = s.split(","), n = +f[0], barMs = +f[3];
    if (!s || !Number.isFinite(n) || n === autoSeen) { if (autoSeen === null) autoSeen = 0; return; }
    const first = autoSeen === null, b = beatNow(now), beat = +f[1];
    autoSeen = n;
    if (first || !(barMs > 0) || !f[4]) return;
    /* by Move's beat, or as long from now as it was when it was sent (up to half a second ago) */
    const t0 = beat >= 0 && b >= 0 && meter.bpm > 0 ? now + (beat - b) * 60000 / meter.bpm : now + (+f[2] || 0) - 250;
    if (t0 - now > 8000 || t0 - now < -barMs) return;
    for (let i = 0; i + 4 <= f[4].length; i += 4)
        autoPads.push({ at: t0 + parseInt(f[4].slice(i, i + 2), 16) / 64 * barMs, i: parseInt(f[4].slice(i + 2, i + 4), 16) & 31 });
    if (autoPads.length > 200) autoPads = autoPads.slice(-200);
}

/* the transport and the pad mode, for the service: a show plays the pads only while ours are in Play or Virtual VJ mode */
function moveCmd(mode = padMode) { return "move " + tsUpper + " " + (movePlaying > 0 ? 1 : 0) + " " + (mode === 2 || mode === 0 ? 1 : 0); }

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

const padUp = new Array(32).fill(-1e9);              /* when a hit pad was let go: it fades from white, so a finger drawn over the pads leaves a trail */
const TRAIL = [[150, WHITE], [450, 122], [1000, 46]];  /* until (ms), the colour: white, off-white, pale cyan, then the pads' own */
const TRAIL_END = 1400;                              /* in Play the pads are off at rest: a dim cyan last, until this */
let autoSeen = null, autoPads = [];                  /* the show's own playing: its last plan's number, and the pads to light, { at, i } */
const padDown = new Array(32).fill(null);            /* a hit pad held: { v, at } the pressure last sent, and when */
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
            return n < SCENES.length ? { kind: "scene", n: ORDER[n] } : null;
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
    ["Tap a pad: TV reacts", "on the beat", "Hold/slide: paint in", "Ink and MilkDrop"],
    null,                                            /* Scenes: legendLines(), as it depends on the page of scenes */
    ["Top: VJ style, " + SHOWS.length + ": off", "2nd: VJ plays pads", "3rd: tap, TV reacts", "Bottom: FX, cut, fade"],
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
            send("burst " + col + " " + row + " " + vel + " 1");     /* 1: and held, until "pad <i> 0" */
            padDown[i] = { v: vel, at: now };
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
            if (toast !== "Next preset") say("Next bar: " + SCENES[role.n], now);      /* the whole name */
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
    if (padDown[i]) { padDown[i] = null; padUp[i] = now; send("pad " + i + " 0"); }
    const f = padFx[i];
    padFx[i] = null;
    if (!f) return;
    if (typeof f === "string") { send("fx " + f + " 0"); return; }
    const other = padFx.find(o => o && o.n === f.n && o.v);     /* another pad of the column still held: that one's strength */
    send("pfx " + f.n + " " + (other ? other.v : 0));
}

/* how hard a held pad is pressed (Ink pours more): now and then, when it has changed enough */
function padPressure(i, v, now) {
    const d = padDown[i];
    if (!d || v < 1 || Math.abs(v - d.v) < 12 || now - d.at < 60) return;
    d.v = v;
    d.at = now;
    send("pad " + i + " " + v, "pad " + i);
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
    noticeUntil = now + 3500;
    say(notice[0] + ". " + notice.slice(1).join(" "), now);
    toast = "";
    dirty = true;
}

function setPadMode(m, now) {
    send(moveCmd(m));                                /* first: what the mode itself sends below stays the last */
    for (let i = 0; i < 32; i++) if (padFx[i] || padDown[i]) padRelease(i, now);     /* nothing stays held across a mode */
    padUp.fill(-1e9);
    padMode = m;
    /* the view doesn't switch a show on: Shift + Loop does, or a show pad on its top row */
    notice = null;
    toast = "";
    closeScreens();                                  /* (a list left open would hide it) */
    legend = true;
    for (let i = 0; i < 32; i++) padHeld[i] = 0;
    dirty = true;
}

function padColour(i, now) {
    const role = padRole(i), h = HUES[i & 7];
    if (padHeld[i] > now) return WHITE;
    if (!role) return BLACK;
    switch (role.kind) {
        case "hit": {
            const t = TRAIL.find(x => now - padUp[i] < x[0]);
            if (t) return t[1];
            if (padMode) return FAMILY.hit;          /* Virtual VJ: lit, to tell the row from the empty pads */
            return now - padUp[i] < TRAIL_END ? dark(FAMILY.hit) : BLACK;
        }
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
    if (autoPads.length) autoPads = autoPads.filter(p => {
        if (p.at > now) return true;
        if (now - p.at < 300) padUp[padMode === 2 ? 8 + (p.i & 7) : p.i] = p.at;   /* lit, and its trail; Virtual VJ has one row of hits: along it */
        return false;
    });
    for (let i = 0; i < 32; i++) padWant[i] = padColour(i, now);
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

/* The MilkDrop list: row 0 is any of them (with no show on, another one, which stays; with one, its own choice), then the presets. Turning moves only the Move's own list (the room sees
 * nothing of it); the click plays the one picked. */
const milkRowOf = id => id < 0 ? 0 : MILK_NAMES.findIndex(m => parseInt(m, 16) === id) + 1;
const milkOnTV = () => (look.xf >= 50 ? look.b : look.a) === MILK;
function openMilk(how, now) {
    showMilk = how;
    milkCur = milkRowOf(milkHeld >= 0 ? milkHeld : milkNow);    /* from the one that shows */
    milkAt = now;
    tickAcc[5] = 0;
    overlay = -1;
    dirty = true;
}
function turnMilk(d, now) {
    milkCur = Math.max(0, Math.min(MILK_NAMES.length, milkCur + d));
    milkAt = now;
    dirty = true;
}
function milkClick(now) {
    const id = milkCur ? MILK_NAMES[milkCur - 1].slice(0, 6) : "-";
    send("milk " + id, "milk");
    milkHeld = milkCur ? parseInt(id, 16) : -1;
    lookHold = now + 1500;
    showToast(!milkCur && look.show ? "The VJ picks" : milkOnTV() ? "On the TV" : "On the next bar", now);
    if (showMilk === 2) showMilk = 0;
}

/* Back: a tap closes what is open, a long press (let go of) goes back to Move, so a slip can't end the show */
const BACK_HOLD = 700;                               /* ms */
const LET_GO = "Let go: Move";
let backAt = 0;                                      /* when Back went down, 0: it isn't */
function closeScreens() {                            /* the lists, the QR code and the options; says whether one was open */
    if (!(showMilk || showTV || showWeb || showQR || showOpt)) return false;
    if (showQR) setQR(0);
    showMilk = 0; showTV = showWeb = showOpt = false;
    return dirty = true;
}
function backDown(now) {
    backAt = now;
    if (closeScreens()) return;
    if (legend) { legend = false; dirty = true; }
    else showToast("Hold: back to Move", now, BACK_HOLD + 500);
}
function backUp(now) {
    const held = backAt && now - backAt >= BACK_HOLD;
    backAt = 0;
    if (toast === LET_GO) { toast = ""; dirty = true; }
    if (held && typeof host_suspend_overtake === "function") host_suspend_overtake();
}

function showToast(t, now, ms = 1200) { toast = t; toastUntil = now + ms; dirty = true; say(t, now); }

/* ------------------------------------------------------------------ the knobs */
function knobValue(k) {
    const v = look[k.key];
    if (k.list) return k.list[Math.max(0, Math.min(k.list.length - 1, v))];
    return k.fmt ? k.fmt(v) : v + "%";
}

function turnKnob(i, d, now) {
    if (i === 5 && (showMilk === 2 || (shift && (showMilk || milkOnTV())))) {   /* Shift + knob 6 on MilkDrop: its list */
        if (!showMilk) openMilk(2, now);
        tickAcc[5] += Math.abs(d) > 2 ? 3 * d : d;      /* (spun: it runs) */
        const steps = Math.trunc(tickAcc[5] / 2);
        tickAcc[5] -= steps * 2;
        turnMilk(steps, now);
        return;
    }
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
        if (k.list === SCENES) v = ORDER[Math.max(0, Math.min(ORDER.length - 1, ORDER.indexOf(v) + steps))];
        else v = Math.max(0, Math.min(k.list.length - 1, v + steps));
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
            legend = false;
            if (showMilk) turnMilk(d, now);
            else if (showOpt) {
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
        if (d1 === BACK) { if (d2 > 63) backDown(now); else backUp(now); return; }
        if (d2 < 64) return;                                 /* buttons: on press */
        if (d1 !== LEFT && d1 !== RIGHT) legend = false;
        if (d1 === JOG_CLICK) {
            if (showMilk) { milkClick(now); return; }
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
        } else if (d1 === MENU) {                           /* Menu: the TVs, the MilkDrop presets, the Web Video list, the QR code, the options, back */
            if (showMilk === 2) showMilk = 0;
            else if (showTV) { showTV = false; openMilk(1, now); }
            else if (showMilk) { showMilk = 0; showWeb = true; webCur = Math.max(0, info.webSel); }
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
            toast = "";
            legend = true;                               /* (it says which) */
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
        if (status === 0x90 && d2 > 63) {
            touched.add(i);
            if (i === 5 && !showMilk && shift && milkOnTV()) openMilk(2, now);
            if (i !== 5 || !showMilk) showOverlay(i, now);
        }
        else { touched.delete(i); overlayUntil = now + 800; }
        return;
    }
    if (d1 >= PAD0 && d1 < PAD0 + 32) {
        if (status === 0x90 && d2 > 0) padPress(d1 - PAD0, d2, now);
        else if (status === 0x80 || status === 0x90) padRelease(d1 - PAD0, now);
        else if (status === 0xA0) padPressure(d1 - PAD0, d2, now);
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
    const frac = k.list ? (k.list === SCENES ? ORDER.indexOf(look[k.key]) : look[k.key]) / (k.list.length - 1) : look[k.key] / 100;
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
    print(0, 56, "Menu: MilkDrop", 1);
}

/* the presets: long names, so the one picked runs along */
function drawMilk(now) {
    const n = MILK_NAMES.length, count = milkCur ? milkCur + "/" + n : n + "", top = Math.max(0, Math.min(milkCur - 1, n - 3));
    const held = milkRowOf(milkHeld >= 0 ? milkHeld : milkNow);     /* what is on */
    print(0, 0, "MilkDrop", 1);
    print(W - text_width(count), 0, count, 1);
    fill_rect(0, 9, W, 1, 1);
    for (let i = top; i < top + 4 && i <= n; i++) {
        const on = i === milkCur, y = 12 + 10 * (i - top);
        let t = (i === held ? "> " : "") + (i ? MILK_NAMES[i - 1].slice(7) : (look.show ? "The VJ picks" : "Random"));
        if (on) {
            let over = 0;                            /* the letters that don't fit */
            while (over < t.length && text_width(t.slice(over)) > W - 4) over++;
            if (over) t = t.slice(Math.max(0, Math.min(over, Math.floor((now - milkAt) / 180) % (over + 12) - 5)));
            while (t.length > 1 && text_width(t) > W - 4) t = t.slice(0, -1);
            fill_rect(0, y, W, 10, 1);
        }
        print(2, y + 1, on ? t : clip(t, W - 4), on ? 0 : 1);
    }
    print(0, 56, "Click: play on TV", 1);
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
    print(0, 0, n ? n[0] : padMode === 2 ? (look.show ? "Virtual VJ: " + SHOWS[look.show] : "VJ off: Shift+Loop") : "Pads: " + PAD_MODES[padMode], 1);
    fill_rect(0, 9, W, 1, 1);
    (n ? n.slice(1) : legendLines()).forEach((t, i) => print(0, 12 + 10 * i, t, 1));
    if (!n) print(0, 56, "Back: main screen", 1);
}

function draw(now) {
    clear_screen();
    if (showMilk) drawMilk(now); else if (showOpt) drawOptions(); else if (showQR) drawQR(); else if (showWeb) drawWeb(); else if (showTV) drawTV(); else if (notice || legend) drawLegend(); else drawMain(now);
    if (overlay >= 0) drawOverlay();
    if (toast) drawToast();
}

/* ------------------------------------------------------------------ the screen reader */
const SAY_AFTER = 200;                               /* ms the text must have been still */
let sayText = "", sayAt = 0, lastSay = 0;            /* what is waiting to be said, since when */
let saidKind = "", saidItem = "", saidKnob = "";     /* what was on the screen when it last looked */

function say(t, now) { sayText = t; sayAt = now; }

/* what the pads do, in words (the screen's legend is cut to fit) */
function padsAloud() {
    const bottom = " Bottom row: blackout, strobe, freeze, cut, fade, mirror, merge, next show.";
    return ["Tap a pad and the TV reacts on the beat. Hold or slide to paint, in Ink and MilkDrop.",
            "Top two rows: scenes " + bankRange().replace("-", " to ") + ". Shift and Left or Right: more scenes. Third row: saved looks. Shift and a pad saves one." + bottom,
            "Top row: " + SHOWS.slice(1).join(", ") + ", off. Second row: how much it plays the pads, from none to a lot. Third row: tap, and the TV reacts." + bottom,
            "Hold a pad, higher is stronger. Columns: " + EFFECTS.join(", ") + "." + bottom][padMode];
}

/* the screen that shows: [which, its title, the line picked on it] */
function screenAloud() {
    if (showMilk) return ["milk", "MilkDrop presets", milkCur ? MILK_NAMES[milkCur - 1].slice(7) : look.show ? "The VJ picks" : "Random"];
    if (showOpt) return ["opt", "Options", ["No flashing: " + (noflash ? "on" : "off"), "Follow the tracks: " + FOLLOWS[follow], "How scenes change: " + CHANGES[trans]][optCur]];
    if (showQR) return ["qr" + showQR, "QR code of the " + (showQR === 1 ? "phone page" : "TV picture"), showQR === 1 && !info.remote ? "The phone page is off. Shift and click: on" : ""];
    if (showWeb) return ["web", "Web Video", !info.webs.length ? "No videos yet. Add links on the phone page" :
                         webCur >= info.webs.length ? "Off" : info.webs[webCur] + (webCur === info.webSel ? ", playing" : "")];
    if (showTV) {
        const tv = info.castText || "the TV";
        return ["tv", "Visuals on a TV", info.cast === CAST.finding ? "Looking for TVs" :
                info.cast === CAST.list ? (info.tvs.length ? "" : "No TVs found. ") + (info.tvs[tvCur] || "Look again") :
                info.cast === CAST.starting ? "Starting on " + tv + ". Click: cancel" :
                info.cast === CAST.on ? "Now on " + tv + ". Click: stop" :
                (info.cast === CAST.failed ? info.castText || "That didn't work" : "Not casting") + ". Click: look for TVs"];
    }
    if (legend) return ["pads" + padMode + "/" + bank, PAD_MODES[padMode], padsAloud()];
    return ["main", "TinyVisuals, main screen", info.cast === CAST.off ? "TV: off. Menu: pick one" : castLine()];
}

function speak(now) {
    const [kind, title, item] = screenAloud();
    if (kind !== saidKind || item !== saidItem) {
        /* back on the main screen because of a button that said something itself: that is enough */
        if (kind === saidKind) say(item, now);
        else if (kind !== "main" || !sayText) say(title + (item ? ". " + item : ""), now);
        saidKind = kind;
        saidItem = item;
    }
    const k = overlay >= 0 ? KNOBS[overlay].label + ": " + knobValue(KNOBS[overlay]) : "";
    if (k !== saidKnob) { saidKnob = k; if (k) say(k, now); }
    if (sayText && now - sayAt >= SAY_AFTER) { announce(sayText); sayText = ""; }
}

/* ------------------------------------------------------------------ lifecycle */
globalThis.init = function () {
    newSession();
    tracksSent = "";
    padSent.fill(-1);
    stepSent.fill(-1);
    lastMove = 0;
    movePlaying = -1;
    saidKind = saidKnob = sayText = "";
    dirty = true;
};

/* the host cleared the LEDs while we were parked */
globalThis.onResume = function () {
    padSent.fill(-1);
    stepSent.fill(-1);
    shift = false;
    backAt = 0;
    touched.clear();
    overlay = -1;
    saidKind = saidKnob = sayText = "";              /* say where we are */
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
    if (showMilk === 2 && now - milkAt > 8000 && !touched.has(5)) { showMilk = 0; dirty = true; }
    if (showMilk && now - lastDraw >= 180) dirty = true;    /* (the name running along) */
    if (backAt && now - backAt >= BACK_HOLD && toast !== LET_GO) showToast(LET_GO, now, 60000);
    if (toast && now > toastUntil) { toast = ""; dirty = true; }
    if (notice && now > noticeUntil) { notice = null; dirty = true; }
    if (info.remote && addrPhase(now) !== lastPhase) { lastPhase = addrPhase(now); dirty = true; }
    if (overlay >= 0 && touched.size === 0 && now > overlayUntil) { overlay = -1; dirty = true; }
    if (now - lastSay >= 40) { lastSay = now; speak(now); }
    if (dirty && now - lastDraw >= 33) { lastDraw = now; draw(now); dirty = false; }
};

/* ------------------------------------------------------------------ the MilkDrop presets, "id name" in the page's
 * order (sidecar/web/milknames.js). Written by scripts/milk.mjs. */
const MILK_NAMES = [
    "17ba07 11",
    "dd3387 adam eatit fx 2 martin - disco mix, lodus, geiss, ludicrous spee",
    "745e6b Adam Eatit Mashup FX 2 martin - disco mix + Lodus + Geiss + Ludi",
    "0f62b4 Adam Eatit Mashup FX 2 martin - disco mix + Lodus + Geiss + Ludi",
    "200633 AdamFx 2 Aderrasi - Airhandler (Last Breath - Calm)Ilusional Dis",
    "4f1938 AdamFx 2 Geiss -Somewhat Distort Me 3_1",
    "086bce AdamFX Mashup 2 Martin - reflections on black tile + Raron N Fle",
    "5ea6d7 Aderrasi + Geiss - Airhandler (Kali Mix) - Canvas Mix",
    "3289d2 Aderrasi + Geiss - Airhandler (Kali Mix) - Painterly Tendrils Co",
    "1b5b75 Aderrasi + Geiss - Airhandler (Square Mix)",
    "b3d6c2 Aderrasi - Agitator",
    "d6ead5 Aderrasi - Airhandler (Last Breath - Calm)",
    "c71bc2 Aderrasi - Contortion (Escher?s Tunnel Mix)",
    "978cf0 Aderrasi - Curse of the Mirror Emu",
    "9c59fb Aderrasi - Halls Of Centrifuge",
    "cddf71 Aderrasi - Mother Of Pearl + mash0000",
    "71abac Aderrasi - Potion of Spirits",
    "02d83f Aderrasi - Songflower (Moss Posy)",
    "25ec2f Aderrasi - Storm of the Eye (Thunder) + mash0000",
    "071f07 Aderrasi - Veil of Steel (Steel Storm) + mash0000",
    "a0d1c8 Aderrasi - Wanderer in Curved Space + mash0000",
    "31c829 baked - mushroom rainbows[acid Storm]",
    "c84ab1 baked - River of Illusion Dillusion [Bubble]",
    "b0917e beta106at shape + mash0000",
    "ba0bed beta106i - Brilliance (Space-Time Breaking) + mash0000",
    "abc3d3 beta106i - Inhuman Emotion (Regret) + mash0000",
    "ae2c23 beta106i - Potion of Ink",
    "1bb14c cope + flexi - mother-of-whirl [no fnords were hurt]",
    "8c7ec7 cope + geiss + stahlregen - cartune (bending gelatine mix)",
    "cd1445 cope + martin - mother-of-pearl",
    "8aae07 cope - digital sea",
    "f2e7e4 cope - strange attractor [flexis let it grow mix] (Jelly 5.56 [v",
    "d6b20d Cope - The Neverending Explosion of Red Liquid Fire",
    "d57e48 cope, martin + flexi - the slickery of alternative varnish",
    "50c922 Eo.S. + Phat - cubetrace - v2",
    "8e0dec Eo.S. + Phat - Emergent factors",
    "4dc9bf Eo.S. + Phat cubetrace (cybercity madness remix) + mash0000",
    "157992 Eo.S. + Zylot - skylight (Stained Glass Majesty mix)",
    "959f03 Eo.S. - multisphere 01 B_Phat_Ra_mix",
    "b84a47 fed - slowfast 1.1",
    "673027 fiShbRaiN + Flexi - witchcraft 2.0",
    "3a8aa5 fiShbRaiN + flexi - witchcraft 2.0 + mash0000",
    "34e069 fiShbRaiN + geiss - witchcraft (Grow Mix 3)",
    "a5e455 fiShbRaiN - a quiet death",
    "5827e8 fiShbRaiN - breakfast cruiser",
    "f6addc fiShbRaiN - the adventures of prismo jenkins",
    "55ff98 fiShbRaiN - toffee cream and icing sugar",
    "1286b2 flexi + amandio c - organic",
    "580cf2 flexi + amandio c - organic [random mashup]",
    "710a8d flexi + amandio c - organic12-3d-2.milk",
    "00501f Flexi + amandio c - piercing 05 - Kopie (2) - Kopie",
    "19cb3c flexi + bdrv - acid etching (jelly v5.5)",
    "9b80f9 flexi + fishbrain - warpcraft [random mashup]",
    "4ce7fa flexi + fishbrain - witchcraft [complex terraforming - fiddling",
    "4c76c8 flexi + fishbrain - witchcraft [complex terraforming]",
    "c0a95d Flexi + Geiss + Demon Lord - unholy tokamak clot-plot",
    "e1719a flexi + geiss - pogo cubes vs. tokamak vs. game of life [stahls",
    "9729a6 flexi + geiss - pogo-cubes on tokamak matter (bccn Jelly V4)",
    "94cbfc Flexi + Geiss - pogo-cubes on tokamak matter (Jelly 5.55)",
    "135482 flexi + geiss - pogo-cubes on tokamak matter [mind over matter r",
    "8cc7e9 Flexi + Geiss - Tokamak mindblob 2.0",
    "6e0e87 Flexi + Martin - cascading decay swing",
    "02f366 Flexi + Martin - dive",
    "35d3d3 Flexi + Martin - tunnel of supraschismatika",
    "46da06 flexi + nitorami - beat explorer (cn bc jelly 4)",
    "2117c9 Flexi + Rovastar - Fractopia [lovecraft]",
    "1e15ef Flexi + stahlregen - jelly showoff parade",
    "405c6f flexi + stahlregen - jelly strike",
    "50829c flexi - alien canvas [learning]",
    "c98207 Flexi - area 51",
    "13b532 Flexi - blame hexcollie twice",
    "25f358 flexi - borderline imagery",
    "9bba5b flexi - bouncing balls [illumination mix]",
    "1ed49f flexi - color strike",
    "7de4f3 Flexi - dimensions, projection and abstraction",
    "45965e flexi - hyperspaceflight (bn cn Jelly 4)",
    "b58db7 Flexi - infused with the spiral",
    "f6c085 flexi - infused with the spiral (jelly 4.x cn)",
    "f40127 flexi - inter state",
    "7435cc flexi - jelly fish mandala",
    "0fbbb4 flexi - meta4free",
    "fb36cc flexi - Mindblob",
    "4a62cf Flexi - mindblob 2.0",
    "781d31 Flexi - mindblob mix",
    "cc228a flexi - patternton, district of media, capitol of the united abs",
    "37a3a4 Flexi - piercing",
    "6fe7ce Flexi - predator-prey-spirals",
    "822c74 Flexi - predator-prey-spirals [stahlregens gelatine finish]",
    "501ccc Flexi - psychenapping",
    "3a3c30 Flexi - reality tunnel",
    "af2e96 Flexi - smashing fractals 2.0",
    "f295e1 Flexi - smashing fractals [acid etching mix]",
    "e5bc6b flexi - swing out on the spiral",
    "663b39 Flexi - the distant point between derivative",
    "0594d0 Flexi - truly soft piece of software - this is generic texturing",
    "2a95e1 flexi - what is the matrix",
    "f26e78 Flexi - wild at range",
    "4fcca2 Flexi, fishbrain + Martin - witchery",
    "f4b4c9 flexi, geiss and rovastar - chaos layered sinewsed tokamak 2",
    "e3d080 Flexi, martin + geiss - dedicated to the sherwin maxawow",
    "a18d4e Flexi, martin + geiss - painterly rogue wave strike",
    "f2c223 Flexi, martin + geiss - painterly rogue wave strike (color embos",
    "40e9b7 Flexi, Martin, Phat, Zylot + Eo.S - one way trip trap proof of c",
    "349fa2 Flexi, Rovastar + Geiss - Fractopia vs bas relief",
    "55ae2c flexi, stahlregen, geiss + tobias wolfboi - space gelatine burst",
    "f26e4b Geiss + Rovastar - Notions Of Tonality 2",
    "d61cb3 Geiss - 3 layers (Tunnel Mix)",
    "7df461 Geiss - Artifact 01",
    "62f076 Geiss - Artifact 03",
    "498ca4 Geiss - Brain Zoom 3 (Color Emboss Mix)",
    "0ff43b Geiss - Cauldron - painterly (saturation remix)",
    "af421a Geiss - Cauldron - painterly 2 (saturation remix)",
    "a2d467 Geiss - Eggs",
    "a27f14 Geiss - El Cubismo",
    "0ea3ab Geiss - Explosion Mod 2b",
    "ee7800 Geiss - Feedback 2",
    "d47cd1 Geiss - Hurricane",
    "116812 Geiss - Myriad Mosaics",
    "b48dc5 Geiss - Planet 1",
    "602960 Geiss - Reaction Diffusion (Relief Mix)",
    "edc70a Geiss - Reaction Diffusion 2",
    "43c707 Geiss - Reaction Diffusion 3",
    "01d7d6 Geiss - Reaction Diffusion 3 (Lichen Mix)",
    "0ddd2d Geiss - Skin Dots 9",
    "2284d1 Geiss - Skin Dots Multi-layer 3",
    "ddc2c9 Geiss - Thumb Drum",
    "830b88 Geiss - Tokamak Plus 2",
    "376c11 Geiss - Two-Pointed Pulsagon + mash0000",
    "360989 Geiss - untitled",
    "80012f Geiss, Flexi + Stahlregen - Thumbdrum Tokamak [crossfiring after",
    "cc563c geiss_experimental__wavefronts",
    "d1662e Goody - Ego Decontructor",
    "8e0e39 Hexcollie - Nautalisk + mash0000",
    "cbba49 Idiot - Marphets Surreal Dream (Hypnotic Spiral Mix)",
    "9fed73 Ishan - Anuera",
    "25b1c1 Krash & Rovastar - A Million Miles from Earth (Ripple Mix)",
    "fe7e84 Krash + Illusion + Geiss - Spiral Movement (Reaction Diffusion m",
    "c3f49c Krash + Illusion - Spiral Movement",
    "fc9d65 Krash - War Machine (Shifting Complexity Mix)",
    "a5e710 LuxXx - f*** Your Code ii",
    "68fbe3 LuxXx - GrindFace 225 mg dose",
    "68fbdf LuxXx - iWhat Happened Right After I Ate That Toxic Waste beta i",
    "f1237f LuxXx - Subtle HipHopFlake",
    "dfd49f martin + stahlregen - martin in da mash 12a",
    "c3412c martin + stahlregen - martin in da mash 14",
    "7e4463 martin - another kind of groove",
    "1f24a8 martin - attack of the beast",
    "a1ecd7 martin - basal ganglion",
    "035fc2 martin - bombyx mori",
    "6be16a martin - bombyx mori [flexi?s logarithmic edit]",
    "7294a5 martin - bring up the big guns",
    "4bb268 martin - castle in the air",
    "60d831 Martin - charisma",
    "b06477 Martin - cool morning",
    "5c03c9 martin - cope - laser dome",
    "63f451 martin - dark galaxy",
    "0d2a2a Martin - Diabolo",
    "d82c94 Martin - disco mix 6",
    "ff56ca martin - fruit machine",
    "76201c martin - gate to moria",
    "214a63 martin - ghost city",
    "cee831 martin - ice flames",
    "e959a6 martin - infinity (2010 update)",
    "8f69eb Martin - liquid arrows",
    "110116 martin - mandelbox explorer - high speed demo version",
    "1a6ce4 martin - mucus cervix",
    "c1e160 martin - satellite view",
    "7f7ba1 martin - skywards",
    "362de6 martin - soma in pink",
    "f6c482 martin - sparky caleidoscope",
    "dd17f9 martin - stormy sea (2010 update)",
    "fb7095 martin - sunset over the river",
    "936a31 martin - violet flash",
    "2c7151 martin [shadow harlequins shape code] - fata morgana",
    "d487a2 martin, fishbrain + flexi - mandelbox explorer v1 Eo.S. optimize",
    "31243f martin, flexi, fishbrain + sto - enterstate [random mashup]",
    "10b951 Mig_014_version2",
    "985100 Mig_049",
    "3624c8 Mig_079",
    "47f9e7 Mig_Oscilloscope008",
    "02fa5f ORB - Blue Emotion",
    "9d58d5 ORB - Magma Pool",
    "e22b8b ORB - Pastel Primer",
    "3ca4af ORB - Planetary Alignment Acid Burn",
    "214743 ORB - Sandblade",
    "f65718 ORB - Solar Radiation",
    "4a6530 ORB - Waaa",
    "d2344d phat + Eo.S. - Bass_responce_Red_Movements_Disorienting nebula3",
    "c599e9 Phat + Zylot + Eo.S. - work with lines",
    "da509e Phat+fiShbRaiN+Eo.S_Mandala_Chasers_remix",
    "ed9488 Phat_Zylot_Eo.S. square_faces_v2_alt_colours",
    "3d121b PieturP - triptrap_(getting_concrete_visions_through_a_diafragma",
    "89119f PieturP - triptrap_(ultimate-trip-mix)",
    "2d5421 raron - a grayish blob + mash0000",
    "4621bf rce-ordinary + flexi - far away distance (custom beat detection",
    "2f4419 Redi Jedi - i dont think those were portabello mushrooms",
    "65debf Rocke - Answer.42 (New Mix 1) + mash0000",
    "e7cdd8 Rovastar & Idiot24-7 - Balk Acid",
    "3313d1 Rovastar + Flexi - Hurricane Nightmare (Moebius Mix)",
    "bd5727 Rovastar + Geiss - Hurricane Nightmare",
    "75b0d2 Rovastar + Geiss - Hurricane Nightmare (Gold Chrome Mix)",
    "6499c4 Rovastar + Geiss - Hurricane Nightmare (Posterize Mix)",
    "cbcac6 Rovastar + Geiss - Hurricane Nightmare (Relief Mix)",
    "d5dc53 Rovastar + Geiss - Snapshot Of Space (LSB mix)",
    "08c900 Rovastar + Telek - Altars of Madness (Rolling Oceans Mix)",
    "3252a3 Rovastar - A Million Miles From Earth (Wormhole Mix)",
    "c03032 Rovastar - Oozing Resistance",
    "b4303f Rovastar - Torrid Tales",
    "9736e6 Rovastar - Trippy Sperm (Jelly)",
    "fb3923 Royal - Mashup (307)",
    "f12ac4 Royal - Mashup (337)",
    "f9716b Royal - Mashup (431)",
    "edf483 Royal - Mashup (441)",
    "5d597f shifter - escape the worm - Eo.S. + Phat - Before_It_Eats_Your_B",
    "2423f9 shifter - feathers (angel wings)_phat_remix relief 2",
    "e1fe0e shifter - fractal grinder",
    "425b53 Stahlregen & Boz + Eo.S + Geiss + Phat + Rovastar + Zylot - Mach",
    "08d8fc Stahlregen & flexi + Geiss + Rovastar + Shifter - Fractal Feedba",
    "f5fcb2 Stahlregen + martin + others - Psychedelic Metal Flower",
    "b00fda Stahlregen - Dots (Pixels - Blocky) (Jelly V2)",
    "5742fb stahlregen - old school, baby (spiral ornament)",
    "233bf2 Studio Music and Unchained - Rapid Alteration",
    "87d62f suksma - heretical crosscut playpen",
    "90fce4 suksma - nip tuck",
    "4c6656 suksma - vector exp 1 - couldn?t not",
    "0f3434 TEcHNO & SandStorm - Psychodelic Highway",
    "f687bc Telek - City Helix Lattice",
    "14fec9 Telek - Sine Wave",
    "af5385 TonyMilkdrop - Leonardo Da Vinci's Balloon [Flexi - merry-go-rou",
    "944a13 Unchained & Rovastar - Wormhole Pillars (Hall of Shadows mix)",
    "f36a48 Unchained - Fuzzy Sciences",
    "2453db Unchained - Making a Science of It 4",
    "41a362 Unchained - Making a Science of It 7",
    "7f0833 Unchained - Rewop",
    "7e62ad Unchained - Unified Drag 2",
    "72de7a Vovan + Geiss - Bass With Flover (Feedback Mix) 2",
    "499fe0 yin - 190 - Temporal fluctuations",
    "03553c Zylot - In death there is life (Geiss Layered Mix) (Jelly)",
    "c371a1 Zylot - True Visionary (Final Mix)"
];

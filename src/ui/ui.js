/* Copyright (c) 2026 Mathew Taylor — Licensed under GPL-3.0-only */
/*
 * TinyVisuals on the Move (an overtake module): the first spike. The DSP (tinyvisuals.so) listens to the
 * whole mix and passes levels, kicks and Move's beat to the service (sidecar/), which serves the TV page.
 * This file owns the hardware and only talks to the DSP (host_module_get_param / _set_param).
 *
 *   Pads ............. five modes, and a sixth once the fast strobe is on; Left and Right switch (the screen says which):
 *                      Play: a burst on the TV where the pad is, as big as it was hit, on the next beat (or 8th,
 *                        or 16th: jog click). The pad lights at once, and fades when let go, so a finger
 *                        drawn over the pads leaves a trail; the step it will land on blinks.
 *                      Scene: top row and the left of the next one launch scenes (on the next bar); then holds
 *                        (blackout, strobe, freeze), cut, fade, mirror, merge and the show; the bottom row recalls
 *                        a saved look, Shift + pad saves one.
 *                      MilkDrop: the first ten pads are a kind of preset each, and each tap another of it; then another
 *                        of any kind, and at that row's end back and next through those that played; the third row
 *                        is the player's own (an empty pad saves the one on the TV, Shift + pad saves over one). The
 *                        screen shows the list, at the preset on the TV: the jog turns it, its click plays one.
 *                      Shift + a scene or a kind of preset lines it up instead: only the phone page's preview shows it
 *                        (sidecar/cue.go), and Fade or Cut, lit up meanwhile, puts it on the TV. Shift + Cut drops it.
 *                      Virtual VJ: the top row picks its style (Techno, House, Rave, Rock, Chill, Off), the next row how
 *                        much pad playing it does itself (in Play too: its strokes light our pads); the third row is hits, the bottom the holds and cuts.
 *                      Effects: a column each (EFFECTS), on while held, stronger the higher the pad; the bottom row
 *                        as in the others.
 *                      Strobe (only once it is unlocked, in the options): the top row strobes while held, a speed each
 *                        (safe, 1/4 to 1/32 notes, so many Hz); then its colours: held, the strobe alone in it, no visuals; then what flashes and in what pattern.
 *                        The knobs are the strobe's there (SB_KNOBS; with Shift, the mixer's), and the jog its speed.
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
 *   Loop ............. on any screen: stops the Virtual VJ, and what is on the TV stays; again, and it is back on
 *   Shift + Loop ..... the Virtual VJ (a show): off, Techno, House, Rave, Rock, Chill. It takes over the mixer, changing
 *                      the look on bar lines to the tempo; turn a knob and it leaves that one to you for 30 seconds.
 *                      Only this and the Virtual VJ pads switch it on (not the pad mode itself).
 *   Menu ............. the TV screen: turn to pick, click to cast or stop; Menu again: the MilkDrop presets (as
 *                      above, whatever the TV shows: it comes in on the next bar); Menu again: the Web Video list (the
 *                      YouTube and Vimeo links saved on the phone page): turn to pick, click to play (it brings the
 *                      Web Video scene in, if it isn't on); Menu again: a QR code of the phone page, to open it
 *                      on a phone (turn or click: the picture's instead). Only here: never on the TV, which
 *                      anyone in the room can see. Menu again: the options (turn to
 *                      pick, click to change): no flashing, the strobe (safe; fast after a yes to a warning),
 *                      following Move's tracks, how scenes change, the flash test (the TV flashes white on each beat:
 *                      Shift + jog there sets the delay until it's on the click). Menu again to come back
 *   Strobe pad held .. knob 6: its brightness; jog: its speed, once it is unlocked (in any mode)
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
 * green, blackout dark, the strobe white, freeze red, cut and fade orange, mirror and merge purple, the Virtual VJ pink */
const FAMILY = { hit: CYAN, scene: HUES[5], look: HUES[3], hold: HUES[0], cut: HUES[1], shape: HUES[6], vj: HUES[7] };
/* the buttons' own lights are white only, and take how bright (0-127), not a colour: in use (so it can be found in the dark), on, low */
const B_USE = 64, B_ON = 124, B_LOW = 16, LIGHT_GREY = 118;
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
const PAD_MODES = ["Play", "Scenes", "Virtual VJ", "Effects", "MilkDrop", "Strobe"];
const MODE_ORDER = [0, 1, 4, 2, 3, 5], STROBE_MODE = 5;                /* as Left and Right go through them */
/* the effects and the ways scenes change, in sidecar/web/fx.js's order (tests/ui_test.mjs checks they match) */
const EFFECTS = ["Echo", "Zoom", "Pixels", "Split", "Slices", "Tunnel", "Stutter", "Colours"];
const CHANGES = ["auto", "Merge", "Zoom", "Melt", "Blinds", "Circle", "Push", "Glitch", "Pixels", "Ink", "Tiles",
    "Warp", "Smear", "Burn", "Plasma", "Drop", "Ripple", "Blobs", "Morph", "Hexagons", "Lava", "Marble", "Kaleido", "Waves", "Cymatics", "Honeycomb",
    "Mosaic", "Pinwheel", "Dots", "Spiral", "Swirl", "Tunnel", "Twist", "Cube", "Ball", "Loops", "Doors", "Rings", "Slit", "Rip", "Saw", "Wind", "Shards",
    "Equaliser", "TV off", "Black hole", "Squeeze", "Star", "Stripes", "Checkers", "Moire", "Speed"];   /* auto: to suit the music; from Warp on: glt.js */
/* the ones on the top three rows while the Fade pad is held, top row first: flowing, shapes, hard */
const FADE_PADS = [["Warp", "Smear", "Plasma", "Drop", "Ripple", "Morph", "Lava", "Kaleido"], ["Burn", "Hexagons", "Swirl", "Spiral", "Cube", "Ball", "Doors", "Tunnel"],
    ["Glitch", "Rip", "Shards", "Wind", "Slit", "TV off", "Black hole", "Squeeze"]];
const FLASHY = ["Glitch", "Rip"];                    /* of those, the ones the page draws as Ink with no flashing on */
/* the shows, in sidecar/show.go's order after Off (tests/ui_test.mjs checks they match) */
const SHOWS = ["Off", "Techno", "House", "Rave", "Rock", "Chill"];
const SHOW_TAGS = ["", "VJT", "VJH", "VJR", "VJK", "VJC"];   /* on the small tag, a letter each (Rock's its last: R is Rave) */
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
/* The held strobe (sidecar/strobe.go). Locked: white, on the beat, never over 3 a second. Unlocked, by a yes to a warning: how fast, in notes (up
 * to a club strobe's 25 a second: viz.js STROBE_FAST, the flashes a beat) or in Hz, whatever the beat is; its colours; what flashes; the pattern */
const STROBES = ["safe", "1/4", "1/8", "1/8T", "1/16", "1/16T", "1/32", "Hz"], STROBE_BEAT = [0, 1, 2, 3, 4, 6, 8], STROBE_TOP = 25, HZ = 7;
const STROBE_COLOURS = ["White", "Red", "Amber", "Green", "Blue", "Pink", "Black", "Rainbow"];
const STROBE_SHAPES = ["Whole", "Sides", "Squares", "Negative", "B&W", "Stop motion"], STROBE_PATTERNS = ["Steady", "Bursts", "Build", "Random"];
let sb = { rate: 0, hz: 100, colour: 0, shape: 0, pattern: 0, length: 35, level: 100, fast: 0 };      /* the service's; hz in tenths */
/* the knobs in the Strobe mode; what they turn is in sb, not in look */
const SB_KNOBS = [
    { key: "rate", label: "Speed", list: STROBES, ticks: 3 },
    { key: "hz", label: "Hz", lo: 10, hi: 250, fmt: v => (v / 10).toFixed(1) + " a second" },
    { key: "colour", label: "Colour", list: STROBE_COLOURS, ticks: 3 },
    { key: "shape", label: "Shape", list: STROBE_SHAPES, ticks: 4 },
    { key: "pattern", label: "Pattern", list: STROBE_PATTERNS, ticks: 4 },
    { key: "level", label: "Brightness", lo: 10, hi: 100 },
    { key: "length", label: "Flash length", lo: 5, hi: 70 }
];
const SB0 = 10;                                      /* overlay: from here on, one of these */
const knobAt = n => n >= SB0 ? SB_KNOBS[n - SB0] : KNOBS[n];
const KNOB0 = 71, TOUCH0 = 0;

let shift = false, showTV = false, tvCur = 0, showWeb = false, webCur = 0, dirty = true;
let showOpt = false, optCur = 0, optTurn = false;     /* the options screen; optTurn: the jog turns the value picked (it has many) */
const OPTIONS = 6;                                   /* no flashing, the strobe, the tracks, how scenes change, what it listens to, the flash test (drawOptions) */
let vjLast = 0;                                      /* the show that ran last (server.go vjLast): Loop brings it back */
let heardBpm = 0;                                    /* the tempo the service hears in the music while Move is stopped (server.go heardBPM); 0 none */
let showStrobe = false, askStrobe = false;           /* the Strobe pads' screen; and the one that asks before the fast one */
let noflash = 0, follow = 0, trans = 0;               /* the service's (server.go NoFlash, Follow, Trans), in the look field */
let listen = 0;                                      /* 1: it moves to what comes into the line input, not to the Move's mix (server.go Listen) */
const FOLLOWS = ["off", "colours", "song key"];
let showMilk = 0, milkCur = 0, milkAt = 0;           /* the MilkDrop list: 0 not, 1 from Menu, 2 from Shift + knob 6, 3 the MilkDrop pads'; the row; when it last moved */
let milkTurned = -1e9, milkSeen = 0;                 /* when the player last turned it, and the row of the preset on the TV: the pads' list goes along with that */
const milkPads = new Array(8).fill(-1);              /* the player's own presets on the third row, ids as numbers, -1 none */
let milkHeld = -1, milkNow = -1;                     /* the preset the player picked, and the one on the TV: the ids as numbers, -1 none */
let cueScene = -1, cueMilk = -1;                     /* what is lined up for Fade or Cut (the service's cue.go): the scene, and the preset's id, -1 none */
let tracksSent = "", lastTracks = 0;
let showQR = 0;                                      /* the QR screen: 0 not, 1 the phone page's, 2 the picture's */
const WEB_SCENE = SCENES.indexOf("Web Video");
let lastDraw = 0, lastMeter = 0, lastInfo = 0, lastMove = 0, lastMoveRead = 0, lastLed = 0, lastWrite = 0;
let meter = { lv: [0, 0, 0], kicks: -1, onset: 0, beat: -1, bpm: 0, us: 0, ack: 0, at: 0, ok: false };
let kickAt = -1e9;
const LEDS = 20, PEAK_MS = 700;                      /* the meters on the main screen: blocks each, and how long a peak stays before it falls */
const peaks = [0, 0, 0], peakAt = [0, 0, 0];
let info = { cast: 0, castText: "", url: "", probe: "", lead: 200, delay: 0, flash: false, quant: 0.5, tvs: [], remote: true, screen: 0, webs: [], webSel: -1, qr: "" };
const SCREENS = ["TV info: stats", "TV info: off", "TV info: debug"];   /* dsp.go "screen" */
let tsUpper = 4, playing = false, movePlaying = -1;
let toast = "", toastUntil = 0, castHold = 0;
let look = { a: 0, b: 1, xf: 0, mode: 0, hue: 0, energy: 60, trails: 30, kal: 0, show: 0, param: 0, vhits: 0, saved: 0 }, lookHold = 0;
let lastPhase = 0;
let legend = false;                                  /* what the pads do is on the screen: from a change of mode, until Back or another control */
const FADE_MENU = 250, FADE_TAP = 500;               /* ms the Fade pad is down before the changes show; let go within the second, it is a tap */
let fadeHeld = null, fadeMenu = false;               /* the Fade pad held: { i, at, used: one was picked }; the changes are on the pads and the screen */
let notice = null, noticeUntil = 0;                  /* or, in its place until then, this: [title, 4 lines] */
let padMode = 0;                                     /* 0 Play, 1 Scenes, 2 Virtual VJ, 3 Effects, 4 MilkDrop, 5 Strobe (PAD_MODES) */
let bank = 0;                                        /* Scenes mode: which 16 scenes the top two rows hold (Shift + Left/Right) */
const MILK = SCENES.indexOf("MilkDrop '01");         /* on the first scene pad, Glow in its place: the main one */
/* the order the pads and the scene knobs have them in: MilkDrop first, Web Video last (so it isn't brought in by accident) */
const ORDER = SCENES.map((s, n) => n === 0 ? MILK : n === MILK ? 0 : n).filter(n => n !== WEB_SCENE).concat(WEB_SCENE);
const BANK = 16;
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
    const gone = Math.min(200, now - meter.at);
    for (let i = 0; i < 3; i++) {
        const l = f[i] / 255;
        if (l >= peaks[i]) { peaks[i] = l; peakAt[i] = now; } else if (now - peakAt[i] > PEAK_MS) peaks[i] = Math.max(l, peaks[i] - gone / 1200);
    }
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
    const fx = f.length > 9 ? +f[9].split(",")[27] || 0 : 0;
    if (fx !== fxOn) { fxOn = fx; dirty = true; }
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
            if (v.length > 35) {
                const n = { rate: v[28] in STROBES ? v[28] : 0, hz: v[29], colour: v[30] & 7, shape: Math.min(STROBE_SHAPES.length - 1, v[31]), pattern: v[32] & 3, length: v[33], level: v[34], fast: v[35] ? 1 : 0 };
                if (JSON.stringify(n) !== JSON.stringify(sb)) { sb = n; dirty = true; }
            }
            if (v.length > 36) vjLast = v[36] in SHOWS ? v[36] : 0;
            heardBpm = v.length > 37 && v[37] > 0 ? v[37] : 0;
            const li = v.length > 38 && v[38] === 1 ? 1 : 0;
            if (li !== listen) {                       /* (kept from last time, or the phone's) */
                listen = li;
                if (li) startListening(now);
                dirty = true;
            }
            for (let i = 0; i < 8; i++) milkPads[i] = v.length > 17 + i ? v[17 + i] : -1;
            const c = v.length > 26 ? [v[25], v[26]] : [-1, -1];
            if (c[0] !== cueScene || c[1] !== cueMilk) {
                [cueScene, cueMilk] = c;
                if (cueScene >= 0 && now - cueAsked < 3000) showToast(clip("Next: " + cueName(), W - 12), now, 2500);   /* (ours, not the phone's) */
                dirty = true;
            }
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
let fxOn = 0, fxAt = -1e9;                           /* the holds the service has on, a bit each in that order (the phone page has them too); when a pad here last changed one */
/* is hold n on: what the pads say for a moment after one of them changed, then what the service says */
function fxHeld(n, now) { return now - fxAt < 1200 ? padFx.includes(FX_PADS[n]) && !(n === 1 && noflash) : !!(fxOn >> n & 1); }

/* the bottom row of all but Play is the same: blackout, strobe, freeze (held), cut, fade, mirror, merge, next show */
function perfRole(col) {
    if (col < 3) return { kind: "fx", n: col };
    return { kind: ["cut", "fade", "mirror", "merge", "nextshow"][col - 3] };
}

/* what a pad is, in the mode we're in: { kind, n } (kind: hit, scene, fx, cut, fade, mirror, merge, nextshow, show, look, vhits,
 * milkkind, milkgo, milkpad, strobe, sbset, or change, while the Fade pad is held) */
function padRole(i, fading = !!fadeHeld) {
    const col = i & 7, row = i >> 3;
    if (fading && row) return { kind: "change", n: CHANGES.indexOf(FADE_PADS[3 - row][col]) };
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
    if (padMode === 4) {
        const n = (3 - row) * 8 + col;
        if (row === 1) return { kind: "milkpad", n: col };
        if (row === 0) return perfRole(col);
        if (n < MILK_KINDS.length) return { kind: "milkkind", n };
        return n === MILK_KINDS.length ? { kind: "milkgo", n: "any" } : col === 6 ? { kind: "milkgo", n: "back" } : col === 7 ? { kind: "milkgo", n: "next" } : null;
    }
    if (padMode === STROBE_MODE) {
        if (row === 3) return { kind: "strobe", n: col };
        if (row === 2) return { kind: "sbset", key: "colour", n: col };
        if (row === 1) return col < STROBE_SHAPES.length ? { kind: "sbset", key: "shape", n: col } : { kind: "sbset", key: "pattern", n: col - STROBE_SHAPES.length + 1 };   /* (no pad for steady: a lit one again; nor for random: knob 5) */
        return perfRole(col);
    }
    return { kind: "hit" };
}

/* what each row does, top to bottom, shown when the mode changes */
const LEGEND = [
    ["Tap a pad: TV reacts", "on the beat", "Hold/slide: paint in", "Ink and MilkDrop"],
    null,                                            /* Scenes: legendLines(), as it depends on the page of scenes */
    ["Top: VJ style, " + SHOWS.length + ": off", "2nd: VJ plays pads", "3rd: tap, TV reacts", "Bottom: FX, cut, fade"],
    ["Hold: 8 effects", "Higher: stronger", "", "Bottom: FX, cut, fade"],
    ["First 10: a kind each", " tap again: another", "Then any, back, next", "3rd: yours, tap saves"],
    ["Top: hold to strobe", "2nd: hold, no visuals", "3rd: shape, pattern", "Knobs: fine tuning"],
];

/* what is lined up, by name */
let cueAsked = -1e9;                                 /* when a pad last asked for one */
function cueName() { return cueMilk >= 0 && milkRowOf(cueMilk) ? MILK_NAMES[milkRowOf(cueMilk) - 1].slice(7) : SCENES[cueScene] || ""; }
function cueUp(what, now) {
    send("cue " + what);
    cueAsked = now;
    lookHold = 0;
    lastInfo = now - 350;                            /* (its answer, and the name, in 150 ms) */
}

function padPress(i, vel, now) {
    const col = i & 7, row = i >> 3;                 /* pad 68 is bottom left; rows of 8 going up */
    const role = padRole(i);
    if (askStrobe) { askStrobe = false; dirty = true; }      /* another pad: no */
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
            if (shift) {
                if (role.n === WEB_SCENE) showToast("No preview: video", now);
                else cueUp(role.n === MILK ? "kind any" : "scene " + role.n, now);
                break;
            }
            send("launch " + role.n);
            showToast(role.n === MILK && (look.xf >= 50 ? look.b : look.a) === MILK ? "Next preset" : "Next bar: " + (SHORT[role.n] || "?"), now);
            if (toast !== "Next preset") say("Next bar: " + SCENES[role.n], now);      /* the whole name */
            break;
        case "fx":
            if (role.n === 1 && noflash) { showToast("No flashing is on", now); break; }
            padFx[i] = FX_PADS[role.n];
            fxAt = now;
            send("fx " + padFx[i] + (role.n === 1 && strobeAlone() ? " 2" : " 1"));      /* no key: a quick tap's on and off both go, in order */
            showToast(["Blackout (hold)", strobeText(), "Freeze (hold)"][role.n], now, 700);
            break;
        case "strobe":                               /* the speed, and on while held */
            openStrobe();
            setStrobe("rate", role.n, now);
            padFx[i] = FX_PADS[1];
            fxAt = now;
            send("fx strobe " + (strobeAlone() ? 2 : 1));
            say(strobeText(), now);
            break;
        case "sbset": {
            const k = SB_KNOBS.find(x => x.key === role.key), n = role.key === "pattern" && sb.pattern === role.n ? 0 : role.n;
            openStrobe();
            setStrobe(role.key, n, now);
            if (role.key === "colour" && (!strobeHeld() || strobeAlone())) {     /* a colour, held: the strobe alone, no visuals (while it strobes already: its colour) */
                padFx[i] = FX_PADS[1];
                fxAt = now;
                send("fx strobe 2");
            }
            say(k.label + ": " + inWords(k.list[n]), now);
            break;
        }
        case "pfx":
            padFx[i] = role;
            send("pfx " + role.n + " " + role.v);
            showToast(EFFECTS[role.n] + ["", " light", "", " full"][role.v], now, 700);
            break;
        case "milkkind": case "milkgo":
            if (shift && role.n !== "back") { cueUp("kind " + (role.kind === "milkgo" ? role.n : MILK_KINDS[role.n][0].toLowerCase()), now); break; }
            milkGo(role.kind === "milkgo" ? role.n : MILK_KINDS[role.n][0].toLowerCase(), now);
            say(role.kind === "milkgo" ? { any: "Any kind", back: "Back", next: "Next" }[role.n] : MILK_KINDS[role.n][0], now);
            break;
        case "milkpad": {
            const id = milkOnTV() ? milkOn() : milkHeld, save = shift || milkPads[role.n] < 0;
            if (save && id < 0) { showToast("No preset on the TV", now); break; }
            lookHold = now + 1000;
            if (save) {
                milkPads[role.n] = id;
                send("milkpad save " + role.n);
                showToast("Saved on this pad", now);
            } else {
                milkHeld = milkPads[role.n];
                send("milkpad play " + role.n);
                if (!milkOnTV()) showToast("On the next bar", now);
                milkFollow(now);
            }
            break;
        }
        case "cut":
            if (shift && cueScene >= 0) { send("cue off"); cueScene = cueMilk = -1; lookHold = now + 1000; showToast("Nothing lined up", now); break; }
            send("cut");
            cueAsked = -1e9;
            showToast("Cut", now);
            break;
        case "fade": fadeHeld = { i, at: now, used: false }; break;     /* a tap or a hold: padRelease() knows */
        case "change": {
            const name = CHANGES[role.n], half = look.xf > 0 && look.xf < 100, web = look.a === WEB_SCENE || look.b === WEB_SCENE;
            fadeHeld.used = true;
            send("auto " + role.n);
            /* (part way through the T-bar, or with a video, only the merge can go on) */
            showToast(half || web ? "Plain fade: next bar" : noflash && FLASHY.includes(name) ? "No flashing: Ink" : name + ": next bar", now);
            break;
        }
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
    if (fadeHeld && fadeHeld.i === i) {
        const f = fadeHeld;
        fadeHeld = null;
        if (!f.used && now - f.at < FADE_TAP) {
            send("auto");
            if (cueScene >= 0) showToast("On the next bar", now);
            else { showToast("Fade (hold: choose)", now); say("Fade on the next bar. Hold to choose how.", now); }
        }
    }
    if (padDown[i]) { padDown[i] = null; padUp[i] = now; send("pad " + i + " 0"); }
    const f = padFx[i], alone = strobeAlone();
    padFx[i] = null;
    if (!f) return;
    if (typeof f === "string") {
        const o = padFx.indexOf(f), r = o < 0 ? null : padRole(o);
        fxAt = now;
        if (r && r.kind === "strobe") setStrobe("rate", r.n, now);      /* another of its pads is still held (a finger rolled over the speeds): on, at that one's speed */
        if (r && r.kind === "sbset") setStrobe("colour", r.n, now);          /* (or over the colours) */
        if (o >= 0 && alone && !strobeAlone()) send("fx strobe 1");            /* the visuals back, the strobe still on */
        if (o < 0) send("fx " + f + " 0");
        return;
    }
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
    if (!n && look.show) vjLast = look.show;
    look.show = n;
    lookHold = now + 1500;                           /* the service's echo of the old show must not undo it */
    send("show " + n, "show");
    if (quiet) return;
    if (!n) { notice = null; showToast("VJ off: this stays", now, 2000); return; }
    if (askStrobe || showMilk || showOpt || showQR || showWeb || showTV) { showToast("VJ on: " + SHOWS[n], now); return; }      /* (a list stays open) */
    /* it takes over: say so, and how to take it back */
    notice = ["VJ: " + SHOWS[n], "It runs the mixer", "Turn a knob to take", "it back for 30 s.", "Loop: stay on this"];
    noticeUntil = now + 3500;
    say(notice[0] + ". " + notice.slice(1).join(" "), now);
    toast = "";
    dirty = true;
}

/* Loop, on any screen: the VJ off, and the picture stays (the service drops the fade it had coming); then back on */
function vjKey(now) {
    if (info.flash) flashTest(now);
    else if (look.show || vjLast) setShow(look.show ? 0 : vjLast, now);
    else showToast("VJ: Shift+Loop", now);
}
function flashTest(now) {
    send("flash");
    info.flash = !info.flash;
    castHold = now + 300;
    showToast(info.flash ? "Flash test: on" : "Flash test: off", now);
}

function setPadMode(m, now) {
    send(moveCmd(m));                                /* first: what the mode itself sends below stays the last */
    for (let i = 0; i < 32; i++) if (padFx[i] || padDown[i]) padRelease(i, now);     /* nothing stays held across a mode */
    padUp.fill(-1e9);
    fadeHeld = null;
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
    const role = padRole(i, fadeMenu), h = HUES[i & 7];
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
        case "fx": return role.n === 0 ? BLACK : role.n === 2 ? dark(FAMILY.hold) : noflash ? DARK_GREY : WHITE;     /* each as what it does: blackout is dark, the strobe white */
        case "pfx": return role.v === 3 ? h : role.v === 2 ? dark(h) : veryDark(h);
        case "milkkind": return milkOnTV() && milkKind(milkRowOf(milkOn())) === role.n ? WHITE : dark(HUES[(i & 7) + (i >> 3 === 2 ? 4 : 0) & 7]);
        case "milkgo": return role.n === "any" ? LIGHT_GREY : FAMILY.scene;
        case "milkpad": return milkPads[role.n] < 0 ? veryDark(FAMILY.look) : milkOnTV() && milkPads[role.n] === milkOn() ? WHITE : FAMILY.look;
        case "cut": case "fade": return cueScene >= 0 ? FAMILY.cut : dark(FAMILY.cut);      /* bright: something is lined up */
        case "change": return FAMILY.cut;
        case "mirror": case "merge": return dark(FAMILY.shape);
        case "nextshow": return look.show ? dark(FAMILY.vj) : veryDark(FAMILY.vj);
        case "show": return role.n === look.show ? (role.n ? FAMILY.vj : WHITE) : role.n ? dark(FAMILY.vj) : DARK_GREY;
        case "vhits": return role.n <= look.vhits ? FAMILY.vj : veryDark(FAMILY.vj);
        case "look": return look.saved >> role.n & 1 ? FAMILY.look : veryDark(FAMILY.look);
        case "strobe": return role.n === sb.rate ? WHITE : LIGHT_GREY;
        case "sbset": {
            const on = sb[role.key] === role.n;
            if (role.key !== "colour") { const c = role.key === "shape" ? FAMILY.shape : FAMILY.scene; return on ? c : dark(c); }
            return sbColour(role.n, on, now);
        }
    }
    return BLACK;
}

/* a strobe's colour as a pad or a knob shows it: bright when it is the one picked; black is a dark pad, grey when picked; the last goes through them */
function sbColour(n, on, now) {
    if (n === 0) return on ? WHITE : DARK_GREY;
    if (n === 6) return on ? LIGHT_GREY : BLACK;
    const c = [0, HUES[0], HUES[1], HUES[3], HUES[5], HUES[7]][n < 6 ? n : 1 + Math.floor(now / 600) % 5];
    return on ? c : dark(c);
}

/* The buttons that do something glow, and the knobs are the colour of the pads they go with (A or B bright: the one on the TV).
 * With Shift held, what it changes lights up and the rest goes low. */
const BUTTONS = [SHIFT, MENU, BACK, LOOP, UP, DOWN, LEFT, RIGHT, 0, 1, 2, 3, 4, 5, 6, 7].map((b, i) => i < 8 ? b : KNOB0 + b);
const btnWant = new Array(16).fill(0), btnSent = new Array(16).fill(-1);
function wantButtons(now) {
    const vids = info.webs.length > 0, list = showTV || showMilk || showWeb || showQR || showOpt;
    const w = shift ? [B_ON, B_ON, B_ON, B_ON, vids ? B_LOW : 0, vids ? B_LOW : 0, padMode === 1 ? B_ON : B_LOW, padMode === 1 ? B_ON : B_LOW] :
        [B_USE, list ? B_ON : B_USE, backAt ? B_ON : B_USE, info.flash || look.show ? B_ON : B_USE, vids ? B_USE : 0, vids ? B_USE : 0, B_USE, B_USE];
    const c = FAMILY, b = look.xf >= 50;
    const k = padMode === STROBE_MODE ? [LIGHT_GREY, LIGHT_GREY, sbColour(sb.colour, true, now), c.shape, c.scene, LIGHT_GREY, LIGHT_GREY, BLACK] : [b ? dark(c.scene) : c.scene, b ? c.scene : dark(c.scene), c.cut, c.shape, LIGHT_GREY, LIGHT_GREY, LIGHT_GREY, c.shape];
    for (let i = 0; i < 8; i++) {
        btnWant[i] = w[i];
        btnWant[8 + i] = touched.has(i) && (padMode !== STROBE_MODE || i < 7) || i === 5 && strobeHeld() ? WHITE : shift ? (i === 2 || i === 5 ? WHITE : DARK_GREY) : k[i];   /* Shift: a fade, the presets */
    }
}

function wantLeds(now) {
    wantButtons(now);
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
    for (let k = 0; k < 16 && budget > 0; k++) {
        if (btnWant[k] !== btnSent[k]) { setButtonLED(BUTTONS[k], btnWant[k], true); btnSent[k] = btnWant[k]; budget--; }
    }
    for (let k = 0; k < 32 && budget > 0; k++) {
        const j = (padScan + k) & 31;
        if (padWant[j] !== padSent[j]) { setLED(PAD0 + j, padWant[j], true); padSent[j] = padWant[j]; budget--; }
    }
    padScan = (padScan + 5) & 31;
    if (budget > 0 && now >= healAt) {
        healAt = now + 64;
        const j = Math.floor(now / 64) % 64;
        if (j < 32) { setLED(PAD0 + j, padWant[j], true); padSent[j] = padWant[j]; }
        else if (j < 48) { setLED(STEP0 + j - 32, stepWant[j - 32], true); stepSent[j - 32] = stepWant[j - 32]; }
        else { setButtonLED(BUTTONS[j - 48], btnWant[j - 48], true); btnSent[j - 48] = btnWant[j - 48]; }
    }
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
let milkRows = null;                                 /* a preset's id as a number: its row */
function milkRowOf(id) {
    if (!milkRows) milkRows = new Map(MILK_NAMES.map((m, i) => [parseInt(m, 16), i + 1]));
    return milkRows.get(id) || 0;
}
const milkOn = () => milkHeld >= 0 ? milkHeld : milkNow;    /* the one on the TV, or on its way there */
const milkOnTV = () => (look.xf >= 50 ? look.b : look.a) === MILK;
function openMilk(how, now) {
    showMilk = how;
    milkCur = milkSeen = milkRowOf(milkOn());        /* from the one that shows */
    milkAt = now;
    tickAcc[5] = 0;
    overlay = -1;
    dirty = true;
}
/* the MilkDrop pads: the service picks (sidecar/milk.go goMilk), and the list, open from here on, goes to it */
function milkGo(what, now) {
    send("milkgo " + what);
    if (!milkOnTV()) showToast("On the next bar", now);
    lookHold = 0;
    lastInfo = now - 350;                            /* (its answer is there in 150 ms) */
    milkFollow(now);
}
function milkFollow(now) {
    legend = false;
    milkTurned = -1e9;
    if (showMilk) showMilk = 3; else { closeScreens(); openMilk(3, now); }
}
/* the pads' list goes along with the TV, unless the player has just turned it */
function milkAlong(now) {
    const row = milkRowOf(milkOn());
    if (row === milkSeen || now - milkTurned < 5000) return;
    milkCur = milkSeen = row;
    milkAt = now;
    dirty = true;
}
const milkKind = row => MILK_KINDS.filter(k => k[1] < row).length - 1;      /* a row's kind (Fractal, ...); -1: the first row */
const milkEnd = k => k + 1 < MILK_KINDS.length ? MILK_KINDS[k + 1][1] : MILK_NAMES.length;
function turnMilk(d, now, kinds) {                   /* kinds: with Shift, to the start of the next kind or back to this one's */
    if (kinds) {
        const k = milkKind(milkCur);
        if (d > 0) { if (k + 1 < MILK_KINDS.length) milkCur = MILK_KINDS[k + 1][1] + 1; }
        else if (d < 0 && k >= 0) milkCur = milkCur > MILK_KINDS[k][1] + 1 ? MILK_KINDS[k][1] + 1 : k ? MILK_KINDS[k - 1][1] + 1 : 0;
    } else milkCur = Math.max(0, Math.min(MILK_NAMES.length, milkCur + d));
    milkAt = milkTurned = now;
    dirty = true;
}
function milkClick(now) {
    const id = milkCur ? MILK_NAMES[milkCur - 1].slice(0, 6) : "-";
    send("milk " + id, "milk");
    milkHeld = milkCur ? parseInt(id, 16) : -1;
    if (milkCur) milkSeen = milkCur;
    milkTurned = -1e9;
    lookHold = now + 1500;
    showToast(!milkCur && look.show ? "The VJ picks" : milkOnTV() ? "On the TV" : "On the next bar", now);
    if (showMilk === 2) showMilk = 0;
}

/* Back: a tap closes what is open, a long press (let go of) goes back to Move, so a slip can't end the show */
const BACK_HOLD = 700;                               /* ms */
const LET_GO = "Let go: Move";
let backAt = 0;                                      /* when Back went down, 0: it isn't */
function closeScreens() {                            /* the lists, the QR code and the options; says whether one was open */
    if (!(showMilk || showTV || showWeb || showQR || showOpt || showStrobe || askStrobe)) return false;
    if (showQR) setQR(0);
    showMilk = 0; showTV = showWeb = showOpt = showStrobe = askStrobe = false;
    return dirty = true;
}
function backDown(now) {
    backAt = now;
    if (askStrobe) { askStrobe = false; dirty = true; return; }  /* no */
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
    const v = (SB_KNOBS.includes(k) ? sb : look)[k.key];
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
    if (padMode === STROBE_MODE && !shift) { turnStrobeKnob(i, d, now); return; }
    if (i === 5 && strobeHeld()) { turnStrobeKnob(5, d, now); return; }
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

/* The strobe: the Strobe pads and their knobs, and in any mode the jog and knob 6 while the Strobe pad is held. It is
 * locked (safe, nothing to set but how bright) until the player asks for the fast one in the options and says yes to a warning (askStrobe). */
function openStrobe() {                              /* its screen, once something on it was touched */
    legend = false;
    if (showStrobe && !showMilk && !showTV && !showWeb && !showQR && !showOpt) return;
    closeScreens();
    showStrobe = dirty = true;
}
function strobeBpm() { return meter.beat >= 0 ? meter.bpm : heardBpm; }        /* Move's tempo, or stopped, the one heard in the music (0: none) */
function strobePlays() {                             /* the speed the TV plays: too fast for the tempo, the next one down */
    let i = sb.rate;
    if (i !== HZ) while (i > 1 && STROBE_BEAT[i] * strobeBpm() / 60 > STROBE_TOP) i--;
    return i;
}
function strobeRate() {                              /* the flashes a second: 0, not known (safe, or no tempo) */
    return sb.rate === HZ ? sb.hz / 10 : sb.rate ? STROBE_BEAT[strobePlays()] * strobeBpm() / 60 : 0;
}
/* While it strobes, the Move's screen says so in flashes, as fast as the TV's and on the same beats: the timing is viz.js
 * strobeOn()'s, but half on, half off, so a fast one still shows here (this screen draws about 50 times a second). With
 * Move stopped the speed is the same, but not the moment. n: the flash it is at; at: when that began; r: how many a beat (by Hz: a second); ph: how many since the press */
const flash = { n: 0, at: -1e9, r: 0, ph: 0, b0: 0, t0: 0, t: 0, lit: false, due: false };
function strobeLit(now) {
    const f = flash;
    if (!fxHeld(1, now)) { f.r = 0; return false; }
    const bpm = strobeBpm() || 120, press = !f.r, hz = sb.rate === HZ;
    if (press) { f.t0 = f.t = now; f.ph = 0; }
    const run = beatNow(now), b = run >= 0 ? run : (now - f.t0) * bpm / 60000;
    if (press) f.b0 = Math.floor(b);
    const beats = Math.abs(Math.floor(b) - f.b0), pattern = sb.fast ? sb.pattern : 0;
    let r = hz ? sb.hz / 10 : STROBE_BEAT[strobePlays()] || (bpm <= 90 ? 2 : bpm <= 180 ? 1 : 0.5);      /* (safe: viz.js flashRate()) */
    if (pattern === 2) r /= Math.pow(2, Math.max(0, Math.floor(Math.log2(r / (hz ? 1.5 : 1)) + 1e-6) - Math.floor(beats / 2)));       /* the build doubles every two beats */
    f.ph += (now - f.t) * r / 1000;
    f.t = now;
    const x = hz ? f.ph : b * r, every = hz ? 1000 / r : 60000 / (bpm * r), n = Math.floor(x);
    if (r !== f.r || n < f.n - 1) { f.r = r; f.n = (x - n) * every < 110 ? n - 1 : n; }      /* pressed, another speed, or Move started again: from here */
    if (n > f.n && now - f.at >= (sb.fast ? 0.6 * every : 330)) {
        f.n = n;
        const c = Math.sin(n * 12.9898) * 43758.5453;                /* (random: the page's own chance()) */
        if (pattern === 1 ? !(beats & 1) : pattern !== 3 || c - Math.floor(c) < 0.55) f.at = now;
    }
    return now - f.at < Math.min(110, every / 2);
}
function strobeText() {
    const n = strobeRate(), dim = sb.level < 100 ? " " + sb.level + "%" : "";
    if (!sb.rate) return dim ? "Strobe" + dim : "Strobe (hold)";
    return "Strobe " + (sb.rate === HZ ? n.toFixed(1) : STROBES[strobePlays()] + (n ? " " + Math.round(n) : "")) + (n ? "/s" : "") + dim;
}
function strobeHeld() { return padFx.includes("strobe"); }
function strobeAlone() { return padFx.some((f, i) => { const r = f === "strobe" && padRole(i); return r && r.kind === "sbset"; }); }     /* by a colour pad: no visuals */
function setStrobe(key, n, now) {
    sb[key] = n;
    lookHold = now + 1500;
    send("strobe " + key + " " + n, "strobe " + key);
    dirty = true;
}
function sayYes(now) {                               /* unlocked: at 8th triplets, and its pads are there (the service does the same) */
    askStrobe = false;
    sb.rate = 3;
    setStrobe("fast", 1, now);
    showToast("Left/Right: Strobe", now, 2500);
}
function lockStrobe() { sb.fast = sb.rate = 0; }     /* (the service too) */
/* its pads go with it, wherever it was locked from; the options stay open */
function leaveStrobe(now) {
    const opt = showOpt;
    setPadMode(0, now);
    showOpt = opt;
}
/* the jog: through the speeds, or in half Hz */
function turnStrobe(d, now) {
    if (sb.rate === HZ) turnStrobeKnob(1, 5 * Math.sign(d), now, true);
    else if (!sb.fast) showToast("Fast: Menu, options", now, 2000);
    else {
        setStrobe("rate", Math.max(1, Math.min(HZ - 1, sb.rate + Math.sign(d))), now);
        if (!showStrobe) showToast(strobeText(), now);
    }
}
function turnStrobeKnob(i, d, now, jog) {
    const k = SB_KNOBS[i];
    if (!k) return;
    if (padMode === STROBE_MODE) { openStrobe(); if (!jog) showOverlay(SB0 + i, now); }
    let v = sb[k.key];
    if (k.list) {
        tickAcc[i] += d;
        const steps = Math.trunc(tickAcc[i] / k.ticks);
        if (!steps) return;
        tickAcc[i] -= steps * k.ticks;
        v = Math.max(0, Math.min(k.list.length - 1, v + steps));
    } else {
        v = Math.max(k.lo, Math.min(k.hi, v + (Math.abs(d) > 1 && !jog ? (k.key === "hz" ? 5 : 2) * d : d)));
        if (k.key === "hz" && sb.rate !== HZ) setStrobe("rate", HZ, now);     /* (it is what plays, then) */
    }
    if (v !== sb[k.key]) setStrobe(k.key, v, now);
    if (padMode !== STROBE_MODE) showToast(strobeText(), now);
}

/* the options: a click changes the one picked */
function optClick(now) {
    lookHold = now + 1500;
    if (optCur === 0) {
        noflash = noflash ? 0 : 1;
        if (noflash) lockStrobe();
        send("noflash " + noflash, "noflash");
    } else if (optCur === 1) {
        if (noflash) showToast("No flashing is on", now);
        else if (sb.fast) { lockStrobe(); send("strobe fast 0", "strobe fast"); }
        else askStrobe = true;
    } else if (optCur === 2) { follow = (follow + 1) % FOLLOWS.length; send("follow " + follow, "follow"); }
    else if (optCur === 3) optTurn = !optTurn;
    else if (optCur === 4) {
        listen = listen ? 0 : 1;
        send("listen " + listen, "listen");
        if (listen) startListening(now); else showToast(listenText(), now, 2500);
    } else flashTest(now);
    dirty = true;
}

/* The line input, or the Move's microphone: that is what comes in with nothing plugged in there. */
function inputName() { return typeof host_line_in_connected === "function" && !host_line_in_connected() ? "mic" : "line in"; }
function listenText() { return !listen ? "Hearing: the Move" : inputName() === "mic" ? "No cable: the mic" : "Hearing: line in"; }
/* Schwung's own setting "Move Resample: Schwung Mix" puts the mix where the input would be (plugin.c jack) */
function mixOverInput() {
    if (typeof shadow_get_param !== "function") return false;
    try { return +shadow_get_param(0, "master_fx:resample_bridge") > 0; } catch (e) { return false; }
}
/* the line input, picked here or on the phone, or kept from last time: say so, or why it can't be, and go back to the mix */
function startListening(now) {
    if (!mixOverInput()) { showToast(listenText(), now, 2500); return; }
    listen = 0;
    lookHold = now + 1500;
    send("listen 0", "listen");
    closeScreens();
    legend = false;
    notice = ["Can't hear line in", "In Schwung's own", "settings, set Move", "Resample to Native", "and try again."];
    noticeUntil = now + 8000;
    dirty = true;
    say(notice[0] + ". " + notice.slice(1).join(" "), now);
}

function showOverlay(i, now) { overlay = i; overlayUntil = now + 1000; dirty = true; }

/* ------------------------------------------------------------------ the hardware */
globalThis.onMidiMessageInternal = function (data) {
    const now = Date.now(), status = data[0] & 0xF0, d1 = data[1], d2 = data[2];
    if (status === 0xB0) {
        if (d1 === SHIFT) { shift = d2 > 63; if (showMilk) dirty = true; return; }
        if (d1 >= KNOB0 && d1 < KNOB0 + 8) { turnKnob(d1 - KNOB0, d2 < 64 ? d2 : d2 - 128, now); return; }
        if (d1 === JOG) {
            const d = d2 < 64 ? d2 : d2 - 128;
            if (askStrobe) { askStrobe = false; dirty = true; return; }         /* turned away: no */
            const list = showMilk || showTV || showWeb || showQR || showOpt;
            if (strobeHeld() && !showOpt || padMode === STROBE_MODE && !shift && !list) { if (padMode === STROBE_MODE) openStrobe(); if (d) turnStrobe(d, now); return; }
            legend = false;
            if (padMode === 4 && !showMilk && !showTV && !showWeb && !showQR && !showOpt) openMilk(3, now);
            if (showMilk) turnMilk(d, now, shift);
            else if (showOpt && !(shift && info.flash)) {        /* (Shift + jog sets the TV's delay by the flash test) */
                if (optTurn) {
                    trans = ((trans + d) % CHANGES.length + CHANGES.length) % CHANGES.length;
                    lookHold = now + 1500;
                    send("trans " + trans, "trans");
                } else optCur = Math.max(0, Math.min(OPTIONS - 1, optCur + Math.sign(d)));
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
            if (askStrobe) { sayYes(now); return; }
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
            askStrobe = showStrobe = false;
            if (showMilk === 2) showMilk = 0;
            else if (showMilk === 3) { showMilk = 0; showTV = true; if (info.cast === CAST.off) castDo("find", CAST.finding, now); }
            else if (showTV) { showTV = false; openMilk(1, now); }
            else if (showMilk) { showMilk = 0; showWeb = true; webCur = Math.max(0, info.webSel); }
            else if (showWeb) { showWeb = false; setQR(1); }
            else if (showQR) { setQR(0); showOpt = true; optCur = 0; optTurn = false; }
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
        } else if (d1 === LEFT || d1 === RIGHT) {              /* the pad mode */
            const l = MODE_ORDER.filter(m => m !== STROBE_MODE || sb.fast), n = l.length;
            setPadMode(l[(l.indexOf(padMode) + (d1 === RIGHT ? 1 : n - 1)) % n], now);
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
        } else if (d1 === LOOP) vjKey(now);
        return;
    }
    if ((status === 0x90 || status === 0x80) && d1 >= TOUCH0 && d1 < TOUCH0 + 8) {
        const i = d1 - TOUCH0;
        if (status === 0x90 && d2 > 63) {
            touched.add(i);
            if (i === 5 && !showMilk && shift && milkOnTV()) openMilk(2, now);
            if (padMode === STROBE_MODE && !shift && showMilk !== 2) { if (i < 7) { openStrobe(); showOverlay(SB0 + i, now); } }
            else if (i !== 5 || !showMilk && !strobeHeld()) showOverlay(i, now);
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
        default: return info.probe ? "TV: in a browser" : "TV: off (Menu)";
    }
}

/* the Virtual VJ is on: a small lit tag, at the top right of every screen (on the main one before the show's name, on
 * the QR code's beside the code): which one, and in three bars how much it is set to play the pads itself, the same on
 * every screen (dots: not that much) */
const VJ_W = 31;
function vjTag(x, y) {
    fill_rect(x, y, VJ_W, 9, 1);
    print(x + 2, y + 1, SHOW_TAGS[look.show] || "VJ", 0);
    for (let i = 0; i < 3; i++) {
        const h = i < look.vhits ? 3 + 2 * i : 1;
        fill_rect(x + VJ_W - 9 + 3 * i, y + 8 - h, 2, h, 0);
    }
}

/* a row of small lamps, as on an old tape deck: lit, a box with its name dark in it; off, only the name */
function lamps(y, list) {
    let x = 0;
    for (const [t, on] of list) {
        const w = text_width(t) + 3;
        if (on) fill_rect(x, y, w, 9, 1);
        print(x + 2, y + 1, t, on ? 0 : 1);
        x += w + 2;
    }
}

function drawMain(now) {
    if (info.flash) {                                        /* the flash test is on: say so loudly */
        fill_rect(0, 0, 63, 9, 1);
        print(1, 0, "FLASH TEST", 0);
    }
    const b = beatNow(now);                                  /* the bar (from Move's transport start) and the tempo */
    const t = !meter.ok ? "no DSP" : b < 0 ? "stop" : "B" + (Math.floor(b / Math.max(1, tsUpper)) + 1) + " " + meter.bpm.toFixed(0) + (look.show ? "" : "bpm");   /* (no room for it beside the tag and the name) */
    if (!info.flash) {
        const x = look.show ? VJ_W + 3 : 0;
        if (x) vjTag(0, 0);
        const ear = listen && (!look.show || addrPhase(now)) ? (inputName() === "mic" ? "Mic" : "Line in") : "";   /* not the Move's mix: said here, in turn with the show's name */
        print(x, 0, clip(ear || (look.show ? SHOWS[look.show] || "?" : "TinyVisuals"), W - x - text_width(t) - 4), 1);
    }
    print(W - text_width(t), 0, t, 1);
    fill_rect(0, 9, W, 1, 1);

    for (let i = 0; i < 3; i++) {                            /* bass, middle, top: LEDs, the highest of late still lit */
        const y = 12 + 5 * i, lit = Math.round(LEDS * meter.lv[i]), peak = Math.round(LEDS * peaks[i]) - 1;
        for (let k = 0; k < LEDS; k++)
            if (k < lit || k === peak) fill_rect(4 * k, y, 3, 4, 1); else fill_rect(4 * k + 1, y + 2, 1, 1, 1);
    }
    if (now - kickAt < 110) fill_rect(86, 12, 9, 14, 1); else draw_rect(86, 12, 9, 14, 1);
    const n = Math.max(1, Math.min(8, tsUpper)), bw = Math.floor(30 / n);
    for (let i = 0; i < n; i++) {
        const x = 98 + i * bw, on = b >= 0 && Math.floor(b) % tsUpper === i;
        if (on) fill_rect(x, 12, bw - 1, 14, 1); else draw_rect(x, 12, bw - 1, 14, 1);
    }

    print(0, 28, clip(lookLine(), W), 1);
    if (cueScene >= 0) print(0, 37, clip("Next: " + cueName(), W), 1);
    else if (info.screen === 2) {                            /* the debug numbers: the page's and the DSP's */
        const us = meter.us + "us";
        print(0, 37, clip(info.probe ? info.probe : "no page yet", W - text_width(us) - 4), 1);
        print(W - text_width(us), 37, us, 1);
    } else print(0, 37, clip(castLine(), W), 1);
    /* TV: a picture is showing (blinking: on its way, or lost; out in a blackout); something is lined up; the mirror; the holds */
    const coming = info.cast === CAST.on || info.cast === CAST.starting || info.cast === CAST.finding;
    lamps(46, [["TV", info.probe ? !fxHeld(0, now) : coming && blinkOn(now)], ["NEXT", cueScene >= 0], ["MIR", look.kal > 0],
               ["FRZ", fxHeld(2, now)], ["STRB", flash.lit]]);
    const host = info.url ? info.url.replace(/^https?:\/\//, "") : "";
    print(0, 56, clip(host ? (info.remote && addrPhase(now) ? host + "/r" : host) : "no Wi-Fi?", W), 1);   /* /r is the phone page */
}

function blinkOn(now) { return Math.floor(now / 400) & 1; }

/* every 3 s the address line shows the TV page's address, then the phone page's */
function addrPhase(now) { return Math.floor(now / 3000) & 1; }

function lookLine() {
    const A = SHORT[look.a] || "?", B = SHORT[look.b] || "?";
    if (look.xf <= 0) return "A: " + SCENES[look.a];
    if (look.xf >= 100) return "B: " + SCENES[look.b];
    return A + "+" + B + " " + look.xf + "%";
}

function drawOverlay() {
    const k = knobAt(overlay), v = overlay >= SB0 ? sb[k.key] : look[k.key], lo = k.lo || 0, hi = k.hi || 100;
    fill_rect(4, 13, W - 8, 46, 0);
    draw_rect(4, 13, W - 8, 46, 1);
    print(10, 17, (overlay % SB0 + 1) + " " + k.label, 1);
    print(10, 31, clip(knobValue(k), W - 20), 1);
    const frac = k.list ? (k.list === SCENES ? ORDER.indexOf(v) : v) / (k.list.length - 1) : (v - lo) / (hi - lo);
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
    const n = MILK_NAMES.length, k = milkKind(milkCur), from = k < 0 ? 0 : MILK_KINDS[k][1];
    const count = k < 0 ? n + "" : milkCur - from + "/" + (milkEnd(k) - from), top = Math.max(0, Math.min(milkCur - 1, n - 3));
    const held = milkRowOf(milkOn());                /* what is on */
    print(0, 0, k < 0 ? "MilkDrop" : MILK_KINDS[k][0], 1);
    print(W - text_width(count) - (look.show ? VJ_W + 3 : 0), 0, count, 1);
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
    print(0, 56, shift ? "Turn: the next kind" : "Click: play on TV", 1);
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

const STROBE_ASK = ["Up to 25 flashes a", "second, the VJ's too.", "Can cause seizures:", "ask all in the room."];
function drawAsk() {
    print(0, 0, "Fast strobe?", 1);
    fill_rect(0, 9, W, 1, 1);
    STROBE_ASK.forEach((t, i) => print(0, 12 + 10 * i, t, 1));
    print(0, 56, "Click: yes  Back: no", 1);
}
/* the Strobe pads' screen: how it is set, and a second of it as it will flash: how often, how long, how bright */
function drawStrobe(now) {
    const n = strobeRate(), r = n ? (sb.rate === HZ ? n.toFixed(1) : n.toFixed(0)) + "/s" : "";
    print(0, 0, "Strobe", 1);
    fill_rect(0, 9, W, 1, 1);
    print(0, 12, sb.rate === HZ ? "By Hz" : sb.rate ? STROBES[strobePlays()] + " notes" : "Safe: 3/s at most", 1);
    print(W - text_width(r), 12, r, 1);
    print(0, 22, STROBE_COLOURS[sb.colour] + (strobeAlone() && sb.colour !== 6 ? " only, no visuals" : ", " + STROBE_SHAPES[sb.shape].toLowerCase()), 1);
    print(0, 32, STROBE_PATTERNS[sb.pattern], 1);
    const p = sb.level + "%";
    print(W - text_width(p), 32, p, 1);
    const f = n || (sb.rate ? STROBE_BEAT[sb.rate] * 2 : 2), h = Math.max(2, Math.round(sb.level / 10)), w = Math.max(1, Math.round(W / f * sb.length / 100));
    for (let i = 0; i < f; i++) {
        const on = sb.pattern === 1 ? i < f / 2 : sb.pattern === 3 ? (i * 7 + 3) % 5 < 3 : true;
        const x = Math.round(W * (sb.pattern === 2 ? Math.sqrt(i / f) : i / f));      /* (a build: closer and closer) */
        if (on) fill_rect(x, 53 - h, sb.pattern === 2 ? Math.max(1, Math.min(w, Math.round(W * (Math.sqrt((i + 1) / f)) - x) - 1)) : w, h, 1);
    }
    if (fxHeld(1, now)) {                                    /* it strobes: a bar right across, as the TV flashes */
        if (flash.lit) fill_rect(0, 55, W, 9, 1);
        print((W - text_width("STROBE")) >> 1, 56, "STROBE", flash.lit ? 0 : 1);
        return;
    }
    lamps(55, [["STRB", false]]);
    const t = "Hold: rows 1, 2";
    print(W - text_width(t), 56, t, 1);
}
function drawOptions() {
    print(0, 0, "Options " + (optCur + 1) + "/" + OPTIONS, 1);
    fill_rect(0, 9, W, 1, 1);
    const turn = (i, t) => optTurn && optCur === i ? "< " + t + " >" : t;
    const top = Math.max(0, optCur - 4);                     /* five rows fit */
    ["No flashing: " + (noflash ? "ON" : "off"), "Strobe: " + (sb.fast ? "FAST" : "safe"), "Tracks: " + FOLLOWS[follow], "Change: " + turn(3, CHANGES[trans]), "Hear: " + (!listen ? "the Move" : inputName() === "mic" ? "mic (no cable)" : "line in"),
     "Flash test: " + (info.flash ? "ON" : "off")].slice(top, top + 5).forEach((t, k) => {
        const i = top + k;
        if (i === optCur) fill_rect(0, 10 + 9 * k, W, 9, 1);
        print(2, 11 + 9 * k, t, i === optCur ? 0 : 1);
    });
    print(0, 56, optTurn ? "Turn, click: done" : info.flash && optCur === 5 ? "Shift+jog: TV delay" : "Click: change", 1);
}

function drawToast() {
    const w = Math.min(W - 8, text_width(toast) + 8), lit = strobeToast() && flash.lit;
    fill_rect((W - w) >> 1, 22, w, 16, lit ? 1 : 0);
    draw_rect((W - w) >> 1, 22, w, 16, 1);
    print((W - text_width(toast)) >> 1, 26, toast, lit ? 0 : 1);
}
/* the Strobe pad's own message: it flashes with the strobe, and stays while the pad is held */
function strobeToast() { return toast.startsWith("Strobe") && strobeHeld() && fxHeld(1, flash.t); }

function bankRange() { return (bank * BANK + 1) + "-" + Math.min(SCENES.length, (bank + 1) * BANK); }
function legendLines() {
    if (padMode !== 1) return LEGEND[padMode];
    return ["Top 2: scenes " + bankRange(), "Shift+arrows: more", "3rd: looks Shift=save", "Bottom: FX, cut, fade"];
}
const FADE_LEGEND = ["Tap a pad to fade", "Top: flowing", "2nd: shapes", "3rd: hard"];
function drawLegend() {
    if (fadeMenu) {
        print(0, 0, "Fade with...", 1);
        fill_rect(0, 9, W, 1, 1);
        FADE_LEGEND.forEach((t, i) => print(0, 12 + 10 * i, t, 1));
        return;
    }
    const n = notice;
    print(0, 0, n ? n[0] : padMode === 2 ? (look.show ? "VJ: " + SHOWS[look.show] : "VJ off: Shift+Loop") : "Pads: " + PAD_MODES[padMode], 1);
    fill_rect(0, 9, W, 1, 1);
    (n ? n.slice(1) : legendLines()).forEach((t, i) => print(0, 12 + 10 * i, t, 1));
    if (!n) print(0, 56, "Back: main screen", 1);
}

function draw(now) {
    clear_screen();
    const main = !askStrobe && !showStrobe && !fadeMenu && !showMilk && !showOpt && !showQR && !showWeb && !showTV && !notice && !legend;
    if (main) drawMain(now); else if (askStrobe) drawAsk(); else if (fadeMenu) drawLegend(); else if (showMilk) drawMilk(now); else if (showOpt) drawOptions(); else if (showQR) drawQR(); else if (showWeb) drawWeb(); else if (showTV) drawTV(); else if (showStrobe && !notice) drawStrobe(now); else drawLegend();
    if (look.show && !main) vjTag(W - VJ_W, showQR && !askStrobe && !fadeMenu && !showMilk && !showOpt ? 33 : 0);
    if (overlay >= 0) drawOverlay();
    if (toast) drawToast();
}

/* ------------------------------------------------------------------ the screen reader */
const SAY_AFTER = 200;                               /* ms the text must have been still */
let sayText = "", sayAt = 0, lastSay = 0;            /* what is waiting to be said, since when */
let saidKind = "", saidItem = "", saidKnob = "";     /* what was on the screen when it last looked */

function say(t, now) { sayText = t; sayAt = now; }
function inWords(t) { return t.replace("B&W", "Black and white"); }

/* what the pads do, in words (the screen's legend is cut to fit) */
function padsAloud() {
    const bottom = " Bottom row: blackout, strobe, freeze, cut, fade, mirror, merge, next show.";
    return ["Tap a pad and the TV reacts on the beat. Hold or slide to paint, in Ink and MilkDrop.",
            "Top two rows: scenes " + bankRange().replace("-", " to ") + ". Shift and Left or Right: more scenes. Shift and a scene: a preview on the phone, then Fade or Cut. Third row: saved looks. Shift and a pad saves one." + bottom,
            "Top row: " + SHOWS.slice(1).join(", ") + ", off. Second row: how much it plays the pads, from none to a lot. Third row: tap, and the TV reacts." + bottom,
            "Hold a pad, higher is stronger. Columns: " + EFFECTS.join(", ") + "." + bottom,
            "Top row, then the second: " + MILK_KINDS.map(k => k[0]).join(", ") + ". Tap one for another preset of that kind. Then any kind. At the end of the second row: back and next. " +
            "Third row: your own. An empty pad saves the one on the TV, Shift and a pad saves over one. Turn the jog for the list." + bottom,
            "Top row: hold to strobe, at a speed each: safe, quarters, eighths, eighth triplets, sixteenths, sixteenth triplets, thirty-seconds, and by Hertz. Second row: hold for the strobe alone, no visuals, in a colour: " + STROBE_COLOURS.join(", ") +
            ". Third row: " + inWords(STROBE_SHAPES.concat(STROBE_PATTERNS.slice(1, 3)).join(", ")) + ". Knobs: " + SB_KNOBS.map(k => k.label).join(", ") + "." + bottom][padMode];
}

/* the screen that shows: [which, its title, the line picked on it] */
function screenAloud() {
    if (askStrobe) return ["ask", "Fast strobe?", STROBE_ASK.join(" ") + " Click: yes. Back: no"];
    if (fadeMenu) return ["fade", "Fade with", "Top row: " + FADE_PADS[0].join(", ") + ". Second row: " + FADE_PADS[1].join(", ") + ". Third row: " + FADE_PADS[2].join(", ")];
    if (showMilk) return ["milk", "MilkDrop presets", milkCur ? (milkCur - 1 === MILK_KINDS[milkKind(milkCur)][1] ? MILK_KINDS[milkKind(milkCur)][0] + ". " : "") + MILK_NAMES[milkCur - 1].slice(7) : look.show ? "The VJ picks" : "Random"];
    if (showOpt) return ["opt", "Options", ["No flashing: " + (noflash ? "on" : "off"), "Strobe: " + (sb.fast ? "fast" : "safe, 3 flashes a second at most"), "Follow the tracks: " + FOLLOWS[follow], "How scenes change: " + CHANGES[trans], "What it hears: " + (!listen ? "the Move" : inputName() === "mic" ? "the microphone, nothing is plugged into line in" : "line in"), "Flash test: " + (info.flash ? "on" : "off")][optCur]];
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
    if (showStrobe) return ["strobe", "Strobe", ""];         /* (the pads and knobs say what they changed) */
    if (legend) return ["pads" + padMode + "/" + bank, PAD_MODES[padMode], padsAloud()];
    return ["main", "TinyVisuals, main screen", info.cast === CAST.off ? "TV: off. Menu: pick one" : castLine()];
}

function speak(now) {
    const [kind, title, item] = screenAloud();
    if (kind !== saidKind || item !== saidItem) {
        /* back on the main screen because of a button that said something itself (or on the strobe's, of a pad): that is enough */
        if (kind === saidKind) say(item, now);
        else if (kind !== "main" && kind !== "strobe" || !sayText) say(title + (item ? ". " + item : ""), now);
        saidKind = kind;
        saidItem = item;
    }
    const k = overlay >= 0 ? knobAt(overlay).label + ": " + inWords(knobValue(knobAt(overlay))) : "";
    if (k !== saidKnob) { saidKnob = k; if (k) say(k, now); }
    if (sayText && now - sayAt >= SAY_AFTER) { announce(sayText); sayText = ""; }
}

/* ------------------------------------------------------------------ lifecycle */
globalThis.init = function () {
    newSession();
    tracksSent = "";
    padSent.fill(-1);
    stepSent.fill(-1);
    btnSent.fill(-1);
    lastMove = 0;
    movePlaying = -1;
    saidKind = saidKnob = sayText = "";
    dirty = true;
};

/* the host cleared the LEDs while we were parked */
globalThis.onResume = function () {
    padSent.fill(-1);
    stepSent.fill(-1);
    btnSent.fill(-1);
    shift = false;
    backAt = 0;
    fadeHeld = null;                                 /* (let go while we were away) */
    fadeMenu = false;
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
    if (padMode === STROBE_MODE && !sb.fast) leaveStrobe(now);
    if ((!!fadeHeld && now - fadeHeld.at >= FADE_MENU) !== fadeMenu) { fadeMenu = !fadeMenu; dirty = true; }
    if (now - lastLed >= LED_GAP) { lastLed = now; wantLeds(now); sendLeds(now); }
    if (showMilk === 2 && now - milkAt > 8000 && !touched.has(5)) { showMilk = 0; dirty = true; }
    if (showMilk === 3) milkAlong(now);
    if (showMilk && now - lastDraw >= 180) dirty = true;    /* (the name running along) */
    if (backAt && now - backAt >= BACK_HOLD && toast !== LET_GO) showToast(LET_GO, now, 60000);
    const lit = strobeLit(now), flip = lit !== flash.lit;
    flash.lit = lit;
    if (flip) flash.due = true;
    if (toast && strobeToast()) toastUntil = Math.max(toastUntil, now + 100);
    if (toast && now > toastUntil) { toast = ""; dirty = true; }
    if (notice && now > noticeUntil) { notice = null; dirty = true; }
    if (info.remote && addrPhase(now) !== lastPhase) { lastPhase = addrPhase(now); dirty = true; }
    if (overlay >= 0 && touched.size === 0 && now > overlayUntil) { overlay = -1; dirty = true; }
    if (now - lastSay >= 40) { lastSay = now; speak(now); }
    if (dirty && now - lastDraw >= 33 || flash.due) { lastDraw = now; draw(now); dirty = flash.due = false; }      /* (a flash's start and end at once) */
};

/* ------------------------------------------------------------------ the MilkDrop presets, "id name" in the page's
 * order (sidecar/web/milknames.js). Written by scripts/milk.mjs. */
const MILK_KINDS = [["Dancer",0], ["Drawing",74], ["Fractal",107], ["Geometric",277], ["Hypnotic",376], ["Particles",405], ["Reaction",434], ["Sparkle",634], ["Supernova",682], ["Waveform",723]];
const MILK_NAMES = [
    "dd3387 adam eatit fx 2 martin - disco mix, lodus, geiss",
    "beab0a AdamFX 2 Geiss - Mash-Up Sphere Xibit Graffiti W",
    "41c562 AdamFX 2 Geiss - Mash-Up Sphere Xibit Graffiti W",
    "e67e71 Beat it Adam FX 2 suksma + Future light show - F",
    "36f197 carved in skin nz",
    "2066ee carved in skin nz+",
    "da5020 drugsincombat - liquidfire Ii",
    "32ee68 EoS + Phat - vacuum deity watching you",
    "17890a EoS + Phat - zen prophetmind",
    "0b2fb5 EoS - angleform 3",
    "f82cd8 EoS - angleform 4mirror",
    "7ccd37 EoS - ascopic e",
    "af1330 EoS - dark side of the moon (plus a few more hit",
    "9d54ad EoS - glowsticks 01",
    "83b670 EoS - more waveforms 7 phat edit",
    "365537 EoS - subtraction fade",
    "b6ef93 EoS+Phat - spectrum bubble new colors WF2 in wat",
    "ccce2a EVET - Tempest-death bunny thing",
    "fd1698 fiShbRaiN - psychotic meltdown",
    "55ff98 fiShbRaiN - toffee cream and icing sugar",
    "e1719a flexi + geiss - pogo cubes vs. tokamak vs. game",
    "6fc4cc flexi + suksma + goody + fed + other artists - b",
    "9bba5b flexi - bouncing balls [illumination mix]",
    "7de4f3 Flexi - dimensions, projection and abstraction",
    "f40127 flexi - inter state",
    "37a3a4 Flexi - piercing",
    "e5c646 Hexcollie, Flexi n adamfx - Plasmid exchange mas",
    "029d6a LuxXx - active dark matter magma surface i",
    "a3b410 LuxXx - blurrpy rainbow matrix",
    "56d861 LuxXx - Daily Data Commute to Vinyl Tribute i",
    "68fbdf LuxXx - iWhat Happened Right After I Ate That To",
    "c58516 LuxXx - My Soul i (heavens)",
    "c360c7 LuxXx - My Soul i (layers)",
    "dbdf04 LuxXx - Spiral Rainbow Sludge (tom's squidge mix",
    "f1237f LuxXx - Subtle HipHopFlake",
    "b60892 LuxXx - yourself",
    "7e4463 martin - another kind of groove",
    "035fc2 martin - bombyx mori",
    "6be16a martin - bombyx mori [flexi?s logarithmic edit]",
    "0d2a2a Martin - Diabolo",
    "7ead0f martin - neon space ps2 (ati fix)",
    "10b951 Mig 014 version2",
    "990fb1 Milk Artist At our Best - FED - SlowFast Ft Adam",
    "e22b8b ORB - Pastel Primer",
    "f65718 ORB - Solar Radiation",
    "7bd2fe Phat and EoS shapes are cool demon",
    "46cc4c phat IndoleCarbonRingsV5 EoS remix",
    "9a84d1 Roosta - Diaspora - shf esr the beauty of ugline",
    "bd0800 Rovastar - Dark Ritual (Star Of Destiny Denied M",
    "99b66c Rovastar - Parallel Universe",
    "e7d5f5 Royal - Mashup (153)",
    "f12ac4 Royal - Mashup (337)",
    "2423f9 shifter - feathers (angel wings) phat remix reli",
    "13d531 shifter - rececho",
    "378303 shifter - urchin",
    "fb4c83 shifter - urchin kali b",
    "55acd5 shifter - urchin mod 1",
    "8f1e9c shifter - urchin mod deli + nz+",
    "fd1d1b Stahlregen & fiShbRaiN + Geiss + Optics - Alien",
    "80eb82 Stahlregen & Geiss + Flexi + Fishbrain - Kinda C",
    "c933ee Stahlregen + Amandio C - Rototranslate differenc",
    "61bc53 Stahlregen + Amandio C - Rototranslate differenc",
    "439e25 Starz in MilkHDFX - Stahlregen & Aderrasi + EoS",
    "a1736f suksma - biotoxins on strings - walk away",
    "c0c83b suksma - ctp log smell",
    "a6a139 suksma - dog vs hog vs chicken - cold prison flo",
    "d8333c suksma - dog vs hog vs chicken - naughty little",
    "539a00 suksma - flaring squamoid mode placement nz",
    "b685aa suksma - glam orbital nag",
    "9a4a1d suksma - phaemctner",
    "af5385 TonyMilkdrop - Leonardo Da Vinci's Balloon [Flex",
    "7822c5 Waltra - Horizon",
    "a0b3da Waltra - Priority Lane",
    "79f88b Waltra - Sudden",
    "b38f96 BEST OF ADAMFX 2 Flexi + Geiss - Bipolar vs reac",
    "76a131 fed - glowing 5 - fingers rmx nz+ false bacon lo",
    "673027 fiShbRaiN + Flexi - witchcraft 2.0",
    "3a8aa5 fiShbRaiN + flexi - witchcraft 2.0 + mash0000",
    "976806 fishbrain + Geiss + Stahlregen + Orb - Witchcraf",
    "2cef88 fiShbRaiN + geiss - witchcraft (Grow Mix 2)",
    "34e069 fiShbRaiN + geiss - witchcraft (Grow Mix 3)",
    "3488ac fiShbRaiN + geiss - witchcraft (Grow Mix 3c - fi",
    "4bffb6 Fishbrain-witchcraft [organic aftermath 1]",
    "fb4d0c flexi + fishbrain + geiss + unchained + others -",
    "fc9d65 Krash - War Machine (Shifting Complexity Mix)",
    "1f24a8 martin - attack of the beast",
    "b06477 Martin - cool morning",
    "dd17f9 martin - stormy sea (2010 update)",
    "fb7095 martin - sunset over the river",
    "2c7151 martin [shadow harlequins shape code] - fata mor",
    "58bc90 Serge + Jc - Neon Star Formation007",
    "0972e1 shifter & fiShbRaiN - witchcraft (i'm melting)",
    "dbebea shifter - mosaic mitosis - j4 i only love flexi",
    "1123de Stahlregen & fiSHbRaiN + flexi + Geiss + shifter",
    "9246f5 suksma - directing the population off the cliff",
    "f45d91 suksma - economic value dictation vs personal va",
    "3df216 suksma - no grip chute reinvents terror",
    "000ec6 suksma - selfish philanthrow",
    "f1c2c4 The NG + martin + Flexi - witchcraft (When Lines",
    "e33014 Tripgnosis - Astral Calculations",
    "1d0845 Tripgnosis - Astral Calculations 2",
    "86779f Tripgnosis - Astral Flames 2",
    "080ee3 Tripgnosis - Astralacid",
    "1e8b39 Tripgnosis - Astralmetric",
    "7f0833 Unchained - Rewop",
    "e7fefc Waltra - Monodream",
    "ec04fd Zylot and FishBrain - I am the witch",
    "ae48aa Adam Eatit Mashup FX 2 martin - disco mix + Lodu",
    "978cf0 Aderrasi - Curse of the Mirror Emu",
    "c273b3 amandio c - future engines",
    "6ffb09 amandio c - Sierpinsky's triangle",
    "d10312 amandio c - small life (goes disco)",
    "2ded81 An AdamFX n Martin Infusion 2 flexi - Why The Sk",
    "f6b2c6 Bdrv Aderrasi - Inhuman Emotion bw5",
    "7b7d54 beta106i - Airhandler (Last Breath - Clam Handle",
    "7d6667 beta106i - Brilliance (Mind Consuming Substance)",
    "5956d6 beta106i - Eruption (Organic Lattice)",
    "c63c0f beta106i - Grief Adjustment (Chi) --- Isosceles",
    "ae2c23 beta106i - Potion of Ink",
    "f10772 beta106i - Zap (Jelly Mix)",
    "975301 BrainStain-projection room + mash0000",
    "787aa2 By Adam FX 2 shifter + geiss - neon pulse (glow",
    "022da0 channelling the power of souls into a new god",
    "0c2597 Chemlock - Lily Hallucinogen (Geiss - Feedback)",
    "a344eb cope - mandelbrot (32 iterations) - mrt mangler",
    "8f4185 Cope - Passage",
    "441265 cope - soar (v2-0) - who-r mrt",
    "8e0dec Eo.S. + Phat - Emergent factors",
    "157992 Eo.S. + Zylot - skylight (Stained Glass Majesty",
    "140e3b EoS - Apocalypse F",
    "7b9dba EoS - ddg phat mix",
    "8435c0 EoS - fractal 1",
    "6d27ab EoS - god 1",
    "5cef40 EoS - god 1b",
    "11d63b EoS - Phat - randombox - mantra 5 response lullq",
    "268f16 EoS - sectors 3",
    "87e519 EoS - skylight a00 [bass response]",
    "88ea2d EoS - skylight a3 [trip colors flux2] phat Multi",
    "918ac2 EoS - skylight a3 [trip colors flux2] phat remix",
    "1d182d EoS phat - skylight a4 [budding flower cosmic2]",
    "e39fa9 EoS phat - skylight a4 [budding flower cosmic3]",
    "c8e277 EoS+Phat - I v2 Shape v3",
    "44fc0a EoS+Phat - spectrum bubble new colors warp",
    "22929d EoS+Phat Cool Bug arm textured",
    "d476d8 EoS+Phat last of it's kind Just for when compute",
    "cf8a28 Esotic vs Rozzor - Pixie Party Light (No Wave In",
    "4c0567 EVET - Approaching Singularity",
    "34c8a6 EVET - Hexcollie - Prismashells",
    "824d71 EVET - Jack the Clipper",
    "6b917c EVET- Alpha Disco",
    "b70a08 EvilJim - #17 Travelling backwards in a Tunnel o",
    "f486bc fed + Flexi - psy attack",
    "01783a fenching",
    "0ad2b4 fiShbRaiN - crystal glasses",
    "507ed6 fiShbRaiN - gandalf does it best (pipeweed remix",
    "fd2f33 Flexi + amandio c - piercing 02 nz",
    "4ce7fa flexi + fishbrain - witchcraft [complex terrafor",
    "4c76c8 flexi + fishbrain - witchcraft [complex terrafor",
    "c0a95d Flexi + Geiss + Demon Lord - unholy tokamak clot",
    "909341 flexi + geiss - bipolar vs reaction diffusion [m",
    "240d4f flexi - a julia fractal for hexcollie embossed (",
    "f0e75a Flexi - a stream of consciousness [ad absurdum]",
    "cd5ca2 flexi - against all odds",
    "c98207 Flexi - area 51",
    "6fe7ce Flexi - predator-prey-spirals",
    "822c74 Flexi - predator-prey-spirals [stahlregens gelat",
    "501ccc Flexi - psychenapping",
    "af2e96 Flexi - smashing fractals 2.0",
    "f295e1 Flexi - smashing fractals [acid etching mix]",
    "8acac8 Flexi, suksma + Martin - pick up the binder (whe",
    "1dfd8e FX New Trendz - Anandamide - Hd In Milk City Ft",
    "338243 Geiss - Swirlie 5",
    "0d76e1 Hakan + Flexi - Dark Tiles (shadow influence + i",
    "072992 Halfbreak - Entertaining Eminence",
    "0c4bee Halfbreak - Negative Rainbow",
    "43d73e Hexcollie - Amorphous Magic carpet",
    "bee69e Hexcollie - Beautiful",
    "0e5ae1 Hexcollie - Curly Que",
    "2673fb hexcollie - Dizzy Spell4 Hypnotwrilic",
    "a4ed9c Hexcollie - The Journey of a Mosquito (personal",
    "175724 Hexcollie, Krash, Inventive software n Pithlit -",
    "cbba49 Idiot - Marphets Surreal Dream (Hypnotic Spiral",
    "15e3c1 Jc - Triptic",
    "6588c6 LuX - Heavy Acid Trip (mezmerize)",
    "f802d6 LuX - Heavy Acid Trip 2",
    "b6a559 LuX - Sick II",
    "360407 LuX - Spiral of Light (Minimal Mix)",
    "9f9751 LuxXx - Biohazardous WasteWheel I",
    "117a34 LuxXx - centeroftheuniverse (n30n)",
    "dab931 LuxXx - Circling the Drain 1a",
    "f36547 LuxXx - FlameFace I (subtle) ps4",
    "68fbe3 LuxXx - GrindFace 225 mg dose",
    "bb5dd8 LuxXx - Heavy Vortex Tech i",
    "1f4135 LuxXx - Hollowed Out Godwheel I",
    "483192 LuxXx - Ne0n BrainFade I",
    "c3412c martin + stahlregen - martin in da mash 14",
    "4bb268 martin - castle in the air",
    "d82c94 Martin - disco mix 6",
    "82bc83 martin - infinity",
    "e959a6 martin - infinity (2010 update)",
    "110116 martin - mandelbox explorer - high speed demo ve",
    "985100 Mig 049",
    "8269fe Milkdrop Mashup Masters ADAMFX 2 raron + flexi +",
    "984951 MilkTop HDFX Presets Ft Aderrasi,AdamFX,RovaStar",
    "6f6b68 MilkTop HDFX Presets Ft Aderrasi,AdamFX,RovaStar",
    "99ee50 NeW Adam Master Mashup FX 2 Geiss - Reaction Dif",
    "73cbd6 NiGHtHawK - Eye of Gawd Phat Stationary Edit",
    "b69f9e Ondras - Matrix Blockout (Total Lolipop Remixx)",
    "113f6c Ondras - Matrix Blockout (Total Lolipop Remixx)",
    "66738c ORB - Black hole sun moon",
    "02fa5f ORB - Blue Emotion",
    "f0bfb8 orb - inferno - burnt to a crisp - schnaeilz roa",
    "224a3e ORB - Mental jellyfish",
    "4a3f92 ORB - Planetary Alignment Acid Burn, Tony Thaila",
    "8f4fe5 ORB - Toy snakes hectic",
    "b5f295 ORB - Toy snakes sleepy",
    "d5d63d ORB - Toy Snakes Starry Night",
    "ff0ae7 ORB - Windmill",
    "e56bed Phat Aderrasi - Chromatic Abyss (the other side)",
    "483199 phat RippleNebula update",
    "0c043e PieturP - caleidos sick",
    "4b5e65 PieturP - caleidos sick2",
    "d92940 PieturP - HSL-here-we-go-circles",
    "89119f PieturP - triptrap (ultimate-trip-mix)",
    "dd9d52 Pithlit - Whirlpool",
    "2d5421 raron - a grayish blob + mash0000",
    "2c8ce2 rce-ordinary - melt spinner",
    "ac3b84 Reenen & Telek - Slow Shift Matrix (bb4-5 (Dynam",
    "ea9581 Rovastar & Zylot - IMOC Invasion",
    "3313d1 Rovastar + Flexi - Hurricane Nightmare (Moebius",
    "49a000 Rovastar + Loadus + Geiss - FractalDrop (Spinnin",
    "fd83b4 Rovastar + Loadus + Geiss - Tone-mapped FractalD",
    "c5ec53 Rovastar - Fractopia (Galaxy Swirl Mix) (Jelly)",
    "b4303f Rovastar - Torrid Tales",
    "fb3923 Royal - Mashup (307)",
    "7b3dc7 Rozzor & Esotic - Pixie Party Light (Party Down",
    "364290 Shifter & EoS+Phat - Fractical dancer (shattered",
    "473d4f Shifter & EoS+Phat - Fractical dancer [liquid si",
    "e1fe0e shifter - fractal grinder",
    "122a46 shifter - timepeice",
    "2cb6c8 Shifter-yak(yetanotherkaleidoscope)01",
    "c8ee89 Shifter-yak(yetanotherkaleidoscope)02",
    "f57b26 Stahlregen & Aderrasi + Flexi + Rovastar - Fract",
    "425b53 Stahlregen & Boz + Eo.S + Geiss + Phat + Rovasta",
    "e6e326 Stahlregen & Boz + EoS + Geiss + Phat + Rovastar",
    "3be935 Stahlregen & EoS + bdrv + flexi + Geiss + vovan",
    "e872fc Stahlregen & EoS + flexi + Geiss + vovan - Moder",
    "4b5840 Stahlregen & Geiss + Pithlit + PieturP - Dark Ri",
    "a5261c Stahlregen + Flexi + Geiss - Spiral Beats (Fract",
    "18c5aa Stahlregen + martin - Spiral Beats (Quantum Diam",
    "f9d866 Stahlregen + martin - Spiral Beats (Spiral City)",
    "cb75bb Stahlregen - Bass Pulsing (Geometry Mix)",
    "c18b4b Stahlregen - Crossroads (V2)",
    "5742fb stahlregen - old school, baby (spiral ornament)",
    "9b5d5b Stahlregen - Paint (Proof of Concept 2 - Spiral)",
    "4039bd Stahlregen - Spiral",
    "6fd252 Stahlregen - Spiral (Hey! Thats not a spiral!)",
    "c5ac06 Stahlregen - Spiral (Oh god my eyes, it burns! -",
    "1d46cf Stahlregen - Spiral Beats (Bigger) 2",
    "7f9553 Stahlregen - Spiral Beats (Flower - Hued)",
    "724e9c stahlregen - splash! (Crystallization)",
    "f5c50f suksma - ellis island duplexion",
    "cd9d40 suksma - family ties (cut knots)",
    "b73789 suksma - Fvese - MV Fun 3 - completely juiced by",
    "7c76da suksma - Fvese - MV Fun 3 - completely juiced by",
    "90fce4 suksma - nip tuck",
    "efe05b suksma - wombat marburg host beverage",
    "07bc11 TonyMilkdrop + MonGatac - Vertigo --- Isosceles",
    "909452 TonyMilkdrop + MonGatac - Vertigo --- Isosceles",
    "248173 TonyMilkdrop - Angels Of Glory [Flexi - future f",
    "73ac59 TonyMilkdrop - Rhythm Of My Life [Flexi - techst",
    "f36a48 Unchained - Fuzzy Sciences",
    "7ed457 various - whirygig40",
    "72de7a Vovan + Geiss - Bass With Flover (Feedback Mix)",
    "c07218 yin - 350 - Chromatron",
    "1d7a69 yin - 354 - Chromatron (oldschool remix)",
    "c6f13a Zylot - Hollow Shell",
    "c71bc2 Aderrasi - Contortion (Escher?s Tunnel Mix)",
    "9c59fb Aderrasi - Halls Of Centrifuge",
    "02d83f Aderrasi - Songflower (Moss Posy)",
    "8990fb amandio c - fume (NV)",
    "685a7e Amandio C - Goldline (fireworks)",
    "aecb53 amandio c - living boxes 3",
    "8b0ffe Amandio C - Paperflame",
    "243951 amandio c - secret garden 6",
    "253760 amandio c - secret garden 7",
    "d1eb12 Bdrv EoS - blueberry jam",
    "867a5c beta106i - Quantum Variants (Mystery)",
    "879508 Cope-WIP - Strange Attractor 2 hack spoz",
    "50c922 Eo.S. + Phat - cubetrace - v2",
    "4dc9bf Eo.S. + Phat cubetrace (cybercity madness remix)",
    "959f03 Eo.S. - multisphere 01 B Phat Ra mix",
    "296bac EoS + Phat - cubetrace - v2 Reenen edit",
    "f46efa EoS - 7th galaxy c ethereum",
    "e947c0 EoS - angels of decay 02 + Phat - soulmate",
    "01d067 EoS - cubetrace demon B",
    "ad3625 EoS - cubetrace demon Phat edit 2",
    "ae2745 EoS - multisphere 01 B Phat Ra mix nexus intelli",
    "952baf EoS - Phats Zoom Mix",
    "ba39d9 EoS - pointfield 06 changing arcform",
    "bf816d EoS - sarc e",
    "90269a EoS - sarc h",
    "626f1d EoS - sarc phat remix v4",
    "a6492e EoS - weird trails",
    "f9a06f EoS and Zylot - multisphere (A World Dreaming)",
    "87153f EoS planetfunk-07 - tracers B",
    "827fbf fiShbRaiN - evolution (3d) phat edit v2",
    "da4903 fishbrain and flexi - box of tricks 19 [bipolar",
    "9b80f9 flexi + fishbrain - warpcraft [random mashup]",
    "13b532 Flexi - blame hexcollie twice",
    "f26e4b Geiss + Rovastar - Notions Of Tonality 2",
    "a27f14 Geiss - El Cubismo",
    "116812 Geiss - Myriad Mosaics",
    "62a894 Geiss and Rovastar - Many More Colours",
    "d1662e Goody - Ego Decontructor",
    "226354 gwadeloag - phusillyty nz+ laundromathemartyrx q",
    "282c69 hexcollie - Falconers eye",
    "85c56c Hexcollie - Spinal tap",
    "a912cf Hexcollie, Aderassi, Telek, vovon n 3dRaGoNs - F",
    "9fed73 Ishan - Anuera",
    "6a7111 Jc - Broken Crown",
    "25b1c1 Krash & Rovastar - A Million Miles from Earth (R",
    "dfd49f martin + stahlregen - martin in da mash 12a",
    "a1ecd7 martin - basal ganglion",
    "5c03c9 martin - cope - laser dome",
    "ff56ca martin - fruit machine",
    "76201c martin - gate to moria",
    "214a63 martin - ghost city",
    "7f7ba1 martin - skywards",
    "dc3c6e martin - tiling the tube",
    "7a819b Martin - underwater cathedral(1)",
    "936a31 martin - violet flash",
    "998cbd Mig 022 version2",
    "805fa4 Mind of Zigrot",
    "a56b96 ORB - Eat me",
    "3ca4af ORB - Planetary Alignment Acid Burn",
    "98fdda ORB - Typhoon",
    "882158 ORB - World at war2",
    "f5210a out of the paradigm",
    "997104 Phat + EoS - blah Smooth Colors Shadow Dancer",
    "266a98 phat + EoS - single cel angel (Jelly V3)",
    "c599e9 Phat + Zylot + Eo.S. - work with lines",
    "da509e Phat+fiShbRaiN+Eo.S Mandala Chasers remix",
    "aa98c4 Pinbi7&stuttler-trackdown",
    "faab0a rarian rakista - Cheap Angels",
    "4e0978 rarian rakista - Cheap Angels 23",
    "3252a3 Rovastar - A Million Miles From Earth (Wormhole",
    "9d5c8f Rovastar - De-Orbit (Internal Mix) (Jelly V3)",
    "5d597f shifter - escape the worm - Eo.S. + Phat - Befor",
    "1d77e6 shifter - tumbling cubes (ripples) Phat parallel",
    "96308b stahlregen - hypnotron v 0-5 x Solar Flare",
    "117a55 stahlregen - splash! (spiral)",
    "d820cb Stahlregen - Squared^2 (Rainbow colored spiral S",
    "17fd1d Stahlregen - Squared^2 (Rainbow colored spiral)",
    "e66012 suksma - darker nets of validation - log smell",
    "e18c4e suksma - diploautomatic autoimmunity vs passivem",
    "79441a suksma - diploautomatic autoimmunity vs passivem",
    "cd73cc suksma - erowids' bearcub traipse",
    "2aa60c suksma - exploit, with me, the fishies - payst",
    "b96aca suksma - exploit, with me, the fishies - terribl",
    "df9f03 suksma - god might as well2",
    "a03f73 suksma - god might as well2 - could",
    "87d62f suksma - heretical crosscut playpen",
    "0f3434 TEcHNO & SandStorm - Psychodelic Highway",
    "e910a6 The NG + amandio c - The Eight of the Gardens (T",
    "931fc4 TonyMilkdrop + BankNASA - Lost In Echo",
    "ffcad6 Tripgnosis - Depth --- Isosceles edit",
    "944a13 Unchained & Rovastar - Wormhole Pillars (Hall of",
    "41a362 Unchained - Making a Science of It 7",
    "b36e7b Waltra - Neon Lines",
    "148d78 yin - 365 - Organic circuits (functioning)",
    "42edc6 zip lock badge",
    "899612 Zylot - new work",
    "71c3e8 Zylot - Spiral (Hypnotic) Phat Fourish Spiral Mi",
    "c371a1 Zylot - True Visionary (Final Mix)",
    "afd257 Zylot and idiot - Force Feild Generator v2-0",
    "086bce AdamFX Mashup 2 Martin - reflections on black ti",
    "b3d6c2 Aderrasi - Agitator",
    "25ec2f Aderrasi - Storm of the Eye (Thunder) + mash0000",
    "31c829 baked - mushroom rainbows[acid Storm]",
    "c84ab1 baked - River of Illusion Dillusion [Bubble]",
    "352eb2 channelizing emotions you're not able to show yo",
    "4f950d Flexi + Rovastar - Fractopia [blame hexcollie]",
    "646c16 Flexi - alien complex 02",
    "1a7ea5 flexi - grind my glitch up [079]",
    "e5bc6b flexi - swing out on the spiral",
    "d47cd1 Geiss - Hurricane",
    "77407e goody + flexi - emotive dissonance - integral an",
    "d4ee5a i made hexcollies day! [enhanced 1]",
    "df2620 martin + flexi - carpet weaver bipolar 01",
    "d90ac2 martin + flexi - carpet weaver bipolar 02",
    "cd19f0 martin - ghost city [bipolar alien composite]",
    "656453 Milk King to the ExtreemFX flexi - divine strugg",
    "09db3e Milk King to the ExtreemFX flexi - divine strugg",
    "4621bf rce-ordinary + flexi - far away distance (custom",
    "581f74 Reenen & Telek - Slow Shift Matrix (bb4-5 (Dynam",
    "bd5727 Rovastar + Geiss - Hurricane Nightmare",
    "75b0d2 Rovastar + Geiss - Hurricane Nightmare (Gold Chr",
    "6499c4 Rovastar + Geiss - Hurricane Nightmare (Posteriz",
    "cbcac6 Rovastar + Geiss - Hurricane Nightmare (Relief M",
    "5d3ef3 TonyMilkdrop - Nuclear [Flexi - help out + multi",
    "512efa TonyMilkdrop - Rhythm Of My Life [Flexi - multiv",
    "698e11 TonyMilkdrop - Tricolors [Flexi - gettogether +",
    "2453db Unchained - Making a Science of It 4",
    "7e62ad Unchained - Unified Drag 2",
    "2262cf 3dRaGoNs & Rovastar - StarGate rEmIx (Jelly)",
    "249c20 bdrv + al EoS - more waveforms 5 mx",
    "fa3e17 bdrv + al EoS - more waveforms 5 mx - ver-ing ch",
    "ebc202 EoS - more waveforms 5",
    "fff62b EoS - particle storm",
    "5d3aa0 EoS - pointfield 09 the gases beyond 85b 3d v2",
    "5f9998 EVET + fiShbRaiN + Geiss - gandalf does it best-",
    "1f3815 EVET + fiShbRaiN + Geiss - gandalf does it best-",
    "c7b96a fiShbRaiN - gandalf does it best (pipeweed remix",
    "00501f Flexi + amandio c - piercing 05 - Kopie (2) - Ko",
    "25f358 flexi - borderline imagery",
    "640d2a Flexi - space voyage [organic aftermath 2]",
    "7df461 Geiss - Artifact 01",
    "62f076 Geiss - Artifact 03",
    "935a89 Geiss - Artifact 6",
    "2122d4 Geiss - Artifact 6 --- Isosceles edit",
    "ee7800 Geiss - Feedback 2",
    "55256e Happening",
    "cee831 martin - ice flames",
    "1a6ce4 martin - mucus cervix",
    "362de6 martin - soma in pink",
    "a88455 ORB - Fire and Acid",
    "d4d257 shifter - comets",
    "03544d shifter - plasmic",
    "52ed73 shifter - rapid birth",
    "233bf2 Studio Music and Unchained - Rapid Alteration",
    "f474c2 suksma - cad bury chalk let egz + demonlord - i",
    "950758 Waltra - Hot Breeze",
    "818ede Zylot - Funnels (Jelly)",
    "34f533 A Ultimate AdamFX 2 Martin - disco mix 6 (UFO RM",
    "4f1938 AdamFx 2 Geiss -Somewhat Distort Me 3 1",
    "ab8c3e AdamFx 2 Geiss, Zylot and Flexi - Reaction Diffu",
    "af403e AdamFx 2 Geiss, Zylot and Flexi - Reaction Diffu",
    "e69f34 AdamFX Enterz Tha Mash With Martin + stahlregen",
    "5ea6d7 Aderrasi + Geiss - Airhandler (Kali Mix) - Canva",
    "92a29b Aderrasi - Airhandler (Last Breath - Angel Evolu",
    "a00b36 Aderrasi - Airhandler (Principle of Sharing)",
    "1b3af0 Aderrasi - Graft (First Rate Heart)",
    "2d97aa Aderrasi - Horvath's Holistic Abyss",
    "cddf71 Aderrasi - Mother Of Pearl + mash0000",
    "71abac Aderrasi - Potion of Spirits",
    "071f07 Aderrasi - Veil of Steel (Steel Storm) + mash000",
    "0698eb bdrv + al Rovastar - Explosive Minds Bug Mix wai",
    "b21f20 bdrv + al Telek - Target Practice mx - planck-to",
    "ac7c31 bdrv - comet5fhk pasta2g framespace invader",
    "c9805c bdrv - monster wave",
    "ee505b Benjam and Zylot - Tie-Dye Supernova (Sunspots M",
    "86b6ca BEST OF ADAMFX 2 Flexi + Geiss - Bipolar vs reac",
    "b0917e beta106at shape + mash0000",
    "f0cc2e beta106i - Airhandler (Last Breath - Justice)",
    "516432 beta106i - Airhandler (Principle of Airworks)",
    "ba0bed beta106i - Brilliance (Space-Time Breaking) + ma",
    "6ff31b beta106i - Potion of Life",
    "b50554 beta106i - Potion of Resurrection",
    "c5b4a2 blood red raw holy",
    "d52885 blood red raw holy - cousmologic stint",
    "23c098 CantStop ADAMFX 2 Flexi + Geiss + Fishbrain + Sw",
    "89f66b Chemlock - Acid Flamewave of Spooky Doom (Zylot",
    "6b8e62 Chemlock - Metal Mud",
    "1bb14c cope + flexi - mother-of-whirl [no fnords were h",
    "d153f8 cope + flexi - mother-of-whirl [walking on new g",
    "8c7ec7 cope + geiss + stahlregen - cartune (bending gel",
    "cd1445 cope + martin - mother-of-pearl",
    "8aae07 cope - digital sea",
    "42d864 cope - strange attractor [flexis let it grow mix",
    "f2e7e4 cope - strange attractor [flexis let it grow mix",
    "d2b225 cope - the drain to heaven - suksma's hm - crowi",
    "d6b20d Cope - The Neverending Explosion of Red Liquid F",
    "d57e48 cope, martin + flexi - the slickery of alternati",
    "ea8797 EoS - ether posession phat edit v3",
    "255462 EoS Phat technicolor E breather B - couldn't not",
    "3b1a8d EVET + martin - Hypnotic Regression 1",
    "62c170 fanciful bratwurst engine",
    "f6990f fed - glowing",
    "15db2d fed - strippy",
    "1286b2 flexi + amandio c - organic",
    "580cf2 flexi + amandio c - organic [random mashup]",
    "710a8d flexi + amandio c - organic12-3d-2",
    "19cb3c flexi + bdrv - acid etching (jelly v5.5)",
    "35785a flexi + geiss - bipolar vs reaction diffusion [a",
    "62d56b Flexi + Geiss - milky cascade [silver distortion",
    "9729a6 flexi + geiss - pogo-cubes on tokamak matter (bc",
    "94cbfc Flexi + Geiss - pogo-cubes on tokamak matter (Je",
    "135482 flexi + geiss - pogo-cubes on tokamak matter [mi",
    "0bdeca Flexi + geiss - the deep diver's cognitive disso",
    "784ca8 Flexi + geiss - the deep diver's manifesto [cavi",
    "8cc7e9 Flexi + Geiss - Tokamak mindblob 2.0",
    "6e0e87 Flexi + Martin - cascading decay swing",
    "02f366 Flexi + Martin - dive",
    "35d3d3 Flexi + Martin - tunnel of supraschismatika",
    "46da06 flexi + nitorami - beat explorer (cn bc jelly 4)",
    "e72393 Flexi + orb + geiss - the computer is your frien",
    "2117c9 Flexi + Rovastar - Fractopia [lovecraft]",
    "1e15ef Flexi + stahlregen - jelly showoff parade",
    "405c6f flexi + stahlregen - jelly strike",
    "3ba32e Flexi - a stream of consciousness [ad absurdum]",
    "50829c flexi - alien canvas [learning]",
    "1ed49f flexi - color strike",
    "fd9356 Flexi - crush ice 52",
    "298ce2 flexi - gone wrong [visitation 38]",
    "d6a002 flexi - gone wrong [visitation 39]",
    "117c49 Flexi - hue burst",
    "45965e flexi - hyperspaceflight (bn cn Jelly 4)",
    "b58db7 Flexi - infused with the spiral",
    "f6c085 flexi - infused with the spiral (jelly 4.x cn)",
    "7435cc flexi - jelly fish mandala",
    "0fbbb4 flexi - meta4free",
    "fb36cc flexi - Mindblob",
    "4a62cf Flexi - mindblob 2.0",
    "cc228a flexi - patternton, district of media, capitol o",
    "1d589b Flexi - splatter effects 02 getting into it",
    "66f388 Flexi - splatter effects 04 weaving error factor",
    "ba2dc6 Flexi - splatter effects 11 halucination #1",
    "663b39 Flexi - the distant point between derivative",
    "0594d0 Flexi - truly soft piece of software - this is g",
    "e7a039 flexi - undercurrents 2 (bccn Jelly V4)",
    "2a95e1 flexi - what is the matrix",
    "4fcca2 Flexi, fishbrain + Martin - witchery",
    "f4b4c9 flexi, geiss and rovastar - chaos layered sinews",
    "e3d080 Flexi, martin + geiss - dedicated to the sherwin",
    "a18d4e Flexi, martin + geiss - painterly rogue wave str",
    "349fa2 Flexi, Rovastar + Geiss - Fractopia vs bas relie",
    "fa6d40 Geiss - Artifact Plasma",
    "4187e9 Geiss - Artifact Plasma 2",
    "602960 Geiss - Reaction Diffusion (Relief Mix)",
    "e99820 Geiss - Reaction Diffusion - Simple Squamous Mix",
    "edc70a Geiss - Reaction Diffusion 2",
    "43c707 Geiss - Reaction Diffusion 3",
    "01d7d6 Geiss - Reaction Diffusion 3 (Lichen Mix)",
    "9ca988 Geiss - Skin Dots 10c",
    "0ddd2d Geiss - Skin Dots 9",
    "2284d1 Geiss - Skin Dots Multi-layer 3",
    "ddc2c9 Geiss - Thumb Drum",
    "376c11 Geiss - Two-Pointed Pulsagon + mash0000",
    "360989 Geiss - untitled",
    "eefe2c geiss experimental Spiral Artifact (Filament Mix",
    "cc563c geiss experimental wavefronts",
    "80012f Geiss, Flexi + Stahlregen - Thumbdrum Tokamak [c",
    "4b6a90 greazed up humility",
    "574de3 greazed up humility - pyonee",
    "b61281 greazed up humility - pyonee nz+",
    "f8a00f Halfbreak - Last in Nebula",
    "e23342 hexcollie - Alex2",
    "8e0e39 Hexcollie - Nautalisk + mash0000",
    "74c8db Hexcollie, Bdrv, Geiss, Flexi n Aderrasi - Slime",
    "2d109e Hexcollie, Flexi, Rova n Phat - New Species",
    "688492 Hexcollie, Suksma n Flexi - Squidypus",
    "955c03 hmm, so a 4d vortex would manifest in 3d how",
    "d405f3 Idiot24-7-gohtsthirdeye",
    "bdaf71 Krash and Fvese - Molten Indecision (Fvese Remix",
    "fb8e72 LuxXx - Boiling Rainbow Soup I",
    "190a56 LuxXx - Freak i",
    "cb93ca LuxXx - Geiss - Game of Life 4",
    "4f8703 LuxXx - GrindPuff",
    "d1c000 LuxXx - Growing Alien Organs i",
    "7f6763 LuxXx - Hurty Soul I",
    "e06678 LuxXx - Makes Me Cry II (Lifeforms in the Clouds",
    "5f10ec LuxXx - MoltenWheel i --- Isosceles edit4",
    "8f69eb Martin - liquid arrows",
    "69cca9 martin - silversmith",
    "d487a2 martin, fishbrain + flexi - mandelbox explorer v",
    "9cc4bc Mashup ADAMFX 2 Flexi + Geiss - Bipolar vs react",
    "f44107 New Creation Sensation - AdamFx,Flexi,Amandio c",
    "c9ece4 ORB - Acid Lamp (Jelly) --- Isosceles edit",
    "a7594d ORB - Acid Sunrise",
    "f723f9 ORB - Argon",
    "380ae6 ORB - Dark Omen",
    "32659f ORB - Flexi - Jelly leak",
    "117942 ORB - Stahl - Tentacle Eyeball - horror glamour",
    "e7abcd Phat Rovastar EoS square faces v2",
    "ed9488 Phat Zylot Eo.S. square faces v2 alt colours",
    "e671d9 Phat Zylot EoS spiral faces v2 aa bb a",
    "8179ad Phat Zylot EoS square faces v2",
    "29e601 Phat Zylot EoS Trippy rotation",
    "24045a placebo heal drift backfire",
    "51b640 Rarian Rakista - Supernova in Blue",
    "250db0 rce-ordinary - want (envy mix)",
    "632875 rce-ordinary - want (fears mix)",
    "fbef66 rce-ordinary - want (nevermore mix)",
    "ca9ad0 Redi Jedi - bob told me that the universe is all",
    "65debf Rocke - Answer.42 (New Mix 1) + mash0000",
    "f1549e Rovastar - Harlequin's Fractal Encounter - more",
    "8aa97a Rovastar - Harlequin's Liquid Dragon",
    "c03032 Rovastar - Oozing Resistance",
    "f9716b Royal - Mashup (431)",
    "edf483 Royal - Mashup (441)",
    "b98de5 shifter + flexi - american oblivion pie",
    "45c203 shifter + flexi - american pie 3 nz wear like ch",
    "e7b5e4 shifter + flexi - american pie 3 nz wear like ch",
    "52bf63 shifter + Flexi - liquid circuitry from the obli",
    "9805c7 shifter - crosshatch neopsy",
    "3d35a9 shifter - curlique",
    "f18b50 shifter - kinderkind neon",
    "13cbcb shifter - spincycle (soft candy)",
    "023c83 shifter - whiteopal glimmer - flx insane psychlo",
    "4e58a4 shifter - whiteopal glimmer - flx insane psychlo",
    "6e8bf4 Shiroijin - Unicorn Hell, Warp 7 Mr Crusher!!!",
    "744516 shut down all survival paradigms",
    "87e4c0 spreadation",
    "f692db Stahlregen & flexi + Geiss + shifter - Swirlz",
    "266242 Stahlregen & Geiss + EoS + Martin + Rovastar - H",
    "6aab50 Stahlregen & geiss + rovastar + flexi - Altar to",
    "914b83 Stahlregen & Geiss + Rovastar - Fields of Flower",
    "f5fcb2 Stahlregen + martin + others - Psychedelic Metal",
    "ad168c Stahlregen + martin + others - Psychedelic Metal",
    "d81d30 Stahlregen - despotic solid curtain of molten su",
    "c5bcb4 suksma - amazing mundanities quintillionth you",
    "711c60 suksma - bdrv + al Aderrasi - Brilliance (Mind T",
    "f15f1d suksma - daryl feels my hellish lonliness",
    "114a94 suksma - dmt is the middle income man's this ---",
    "3e4882 suksma - earth-tone basilisk belly - nectar loun",
    "ae094f suksma - eternally occulted --- Isosceles edit",
    "b7a8e7 suksma - flexi - fractrip (bccn Jelly V4) - sky",
    "3ef12f suksma - gaeomaentaec - sandalwood grips nz+",
    "2b18e9 suksma - indecizhun infolding - 1-ret",
    "872ab5 suksma - now say you're sorry the man can't work",
    "515c3a suksma - Phat TanSpiral + random shaders",
    "0ebd15 suksma - plotting random kinetic incomes --- Iso",
    "909e49 suksma - put items adjacent to relatives",
    "4c6656 suksma - vector exp 1 - couldn?t not",
    "6f0749 The NG + Flexi + BDRV - Ultramix, Aderrasi + Fle",
    "f75b06 the ultimate preset",
    "8302e4 the ultimate preset - there are no abrupt transi",
    "a7d784 TonyMilkdrop - Haunted [MashUp]",
    "6e9261 TonyMilkdrop - Magellan's Nebula [Flexi - blue w",
    "32120d TonyMilkdrop - Magellan's Nebula [Flexi - fancy]",
    "43e6d9 Waltra - The Mask",
    "431203 xmuzack + martin + Mig + EoS - look inside the s",
    "03553c Zylot - In death there is life (Geiss Layered Mi",
    "17ba07 11",
    "b55eb2 A Tribute to Martin - bombyx mori - Ft Flexi - A",
    "745e6b Adam Eatit Mashup FX 2 martin - disco mix + Lodu",
    "0f62b4 Adam Eatit Mashup FX 2 martin - disco mix + Lodu",
    "26bc0d cleave and cleave to thine w maid in spain",
    "f44f49 drugsincombat - reactive molecule v-05a",
    "104c8b drugsincombat - reactive molecule v-05c",
    "fbd1a0 EoS - sectorLoc B phat ugly remix 01 EoS7p nz+ c",
    "b86f38 EVET + martin - Psi- Ganzswirl",
    "a5e455 fiShbRaiN - a quiet death",
    "40e9b7 Flexi, Martin, Phat, Zylot + Eo.S - one way trip",
    "e8543d goadzoan nz+",
    "2e3709 hexcollie + tian + geiss + orb + phat + mstress",
    "eb8cba hexcollie, ti@n, suksma, zylot n orb - blarffff",
    "f94efe hexcollie, ti@n, suksma, zylot, orb, martin n fl",
    "3b69fd LuxXx - Add-em Crossfire",
    "230326 LuxXx - Be Afraid ii",
    "d39f47 LuxXx - Play v2",
    "cc20ee LuxXx - Play v3 (the war within all of us)",
    "dbb527 LuxXx - WIP --- Isosceles edit",
    "2bd2b3 martin + stahlregen - martin in da mash 20c",
    "60d831 Martin - charisma",
    "63f451 martin - dark galaxy",
    "791b20 martin - diamond cutter",
    "c1e160 martin - satellite view",
    "3cddcb ougiel - floutest biohazmat",
    "d2344d phat + Eo.S. - Bass responce Red Movements Disor",
    "cd5ccb phat + EoS - Bass responce Red Movements Disorie",
    "f1e12f phat + EoS - Bass responce Red Movements Disorie",
    "3d121b PieturP - triptrap (getting concrete visions thr",
    "36f04b scared to eat",
    "393f4a Serge + 158 002",
    "08d8fc Stahlregen & flexi + Geiss + Rovastar + Shifter",
    "b00fda Stahlregen - Dots (Pixels - Blocky) (Jelly V2)",
    "af9eba suksma - 3125 bad attempts - couldn't not",
    "80afa8 suksma - broadcloak nz+",
    "eda6b3 suksma - chernobyl pie for dessert - blobulloyda",
    "d28021 suksma - chernobyl pie for dessert - preaching t",
    "cb2786 suksma - dotes hostile undertake - more raisins",
    "49a529 suksma - dotes hostile undertake - more raisins",
    "9205d5 suksma - fear and loathing in provo orem",
    "746d0a suksma - from the evil that brought you existenc",
    "8ae1e1 suksma - geiss + dotes orb",
    "9071d5 suksma - m-martin w-geiss wp-m c-m - sepmemberme",
    "d04516 suksma - martin - neon space ps3 - dotes2 - flx",
    "959df1 Waltra - Glowing Twist",
    "eb07b8 Waltra - Square Party",
    "45c180 Waltra - Sudden 2",
    "200633 AdamFx 2 Aderrasi - Airhandler (Last Breath - Ca",
    "d6ead5 Aderrasi - Airhandler (Last Breath - Calm)",
    "fc8403 Awakening",
    "e50432 BlastOffTek + Flexi + Geiss +fiShbRain - Dying [",
    "c46d0c bmelgren - Getter Sun tweek 2",
    "78fe1c bmelgren - Getter Sun tweek 3",
    "00ca02 Bmelgren - Penultimate Neural Slipstream 2",
    "0c9be2 Bmelgren - Penultimate Neural Slipstream 2 + mas",
    "c887c9 EoS - starburst 01",
    "4e78af EVET - Hologram Liquorice",
    "c6a353 EvilJim - #26 I see Light!",
    "aad6a0 fiShbRaiN - betelguese (hyperdrive remix)",
    "e4788b fiShbRaiN - betelguese3",
    "5827e8 fiShbRaiN - breakfast cruiser",
    "f6addc fiShbRaiN - the adventures of prismo jenkins",
    "7a2a87 Flexi - hallucination #1",
    "af7986 Flexi - hallucination #1 (Jelly)",
    "f2c223 Flexi, martin + geiss - painterly rogue wave str",
    "e52c4e Future Ligh Show AdamFX 2 martin - Flexi + Lodus",
    "d61cb3 Geiss - 3 layers (Tunnel Mix)",
    "498ca4 Geiss - Brain Zoom 3 (Color Emboss Mix)",
    "3f7e45 Geiss - Flower Blossom",
    "c6d5db Krash - Snowflake Halo",
    "7294a5 martin - bring up the big guns",
    "f6c482 martin - sparky caleidoscope",
    "9d58d5 ORB - Magma Pool",
    "4a6530 ORB - Waaa",
    "a6fe67 PieturP - HSL-tunnelvisions",
    "2f4419 Redi Jedi - i dont think those were portabello m",
    "e7cdd8 Rovastar & Idiot24-7 - Balk Acid",
    "b6eede Rovastar & Unchained - Further Tastes Of Ambrosi",
    "e781fb Stahlregen & flexi + Geiss + Goody + Rovastar +",
    "173938 stahlregen - splash! mexupa",
    "cea910 Stahlregen - Windmill (basic)",
    "5a817b suksma - Dark One - Clouds - das yi hyper phosph",
    "2ef483 suksma - Dark One - Clouds - dikso dump-ling",
    "43b16c suksma - Dark One - Clouds - simple embellishmen",
    "a9401a Waltra - Heaven",
    "5e432a Zylot - Rush",
    "ac2770 Zylot - Sound Blossom",
    "b24d72 Zylot and Geiss - Enlightenment",
    "6c2d1b A Ultimate AdamFX 2 Martin - disco mix 6 (UFO RM",
    "3289d2 Aderrasi + Geiss - Airhandler (Kali Mix) - Paint",
    "1b5b75 Aderrasi + Geiss - Airhandler (Square Mix)",
    "877910 Aderrasi - Chromatic Abyss (The Other Side)",
    "a0d1c8 Aderrasi - Wanderer in Curved Space + mash0000",
    "15ee2b bdrv + al - dude's starpulse vector - chemosynth",
    "abc3d3 beta106i - Inhuman Emotion (Regret) + mash0000",
    "4f7bdc beta106i - Old Myths and Fairytales",
    "481f28 blastofftek - Aether generator",
    "a1cfe1 Bmelgren & Rovastar - Schisathing Coalescence 2",
    "02a31d Bmelgren - Shimmer N Shine",
    "01507b Bmelgren - Tonic",
    "6765cd Bmelgren&krash-rainbo(unknowablemix1)",
    "1b2714 Bmelgren&Rovastar-Jester'sAwakening(R",
    "84c845 Bmelgren-morpherous3",
    "c5bc8a Brownian Bass",
    "16916a Cope - The Sunspot",
    "7fbff4 drugsincombat (phosphene series) (2)",
    "ca0ed0 drugsincombat - keepthesignal (cranked)",
    "e5bafe EVET - Unchained",
    "be7eca Fed + Geiss - Cauldron painterly 5 - over dots -",
    "99d71f fed - slowfast 1-1 (geiss composite remix)",
    "b84a47 fed - slowfast 1.1",
    "edec3f fed's BLUR 2-0 -pret",
    "734e89 Fireball",
    "01e228 fiShbRaiN - wave rider [organic aftermath]",
    "95be60 fiShbRaiN - white scream firefly",
    "318193 Flexi - explosion",
    "9e196e Flexi - explosion (Jelly)",
    "3f4783 flexi - hyperspaceflight",
    "781d31 Flexi - mindblob mix",
    "3a3c30 Flexi - reality tunnel",
    "f26e78 Flexi - wild at range",
    "390310 flexi, stahlregen, geiss + tobias wolfboi - spac",
    "55ae2c flexi, stahlregen, geiss + tobias wolfboi - spac",
    "a427e0 Forum collaboration thread - second try #4 [Good",
    "095a58 Fvese - Meeting 2 - becoming 1000 chickens",
    "53dd0e Fvese-mvfun1",
    "29464c Geiss - 3 layers (Minefield Mix)",
    "a0aa34 Geiss - 3D - Cosmic Dust",
    "d9173f Geiss - 3D - Shockwaves",
    "285dfc Geiss - Bipolar 3",
    "e3fb2e Geiss - Calligraphy (Jelly)",
    "0ff43b Geiss - Cauldron - painterly (saturation remix)",
    "af421a Geiss - Cauldron - painterly 2 (saturation remix",
    "5021f9 Geiss - Cauldron - painterly 3 (saturation remix",
    "ab70b4 Geiss - Cauldron - Tendrils (saturation remix)",
    "81c314 Geiss - Cepia Dither",
    "9265b4 Geiss - Cosmic Dust 1",
    "febf32 Geiss - Cosmic Dust 2 - Game of Life mix rnz",
    "6d43c0 Geiss - Cosmic Dust 2 - Tiny Reaction Diffusion",
    "9b8b4a Geiss - Cosmic Dust 2 - Tiny Reaction Diffusion",
    "f506b8 Geiss - Cosmic Dust 2 - Trails 7 (Jelly)",
    "60774a Geiss - Cycloid 1 - painterly vortex",
    "d23411 Geiss - Dancing Spirits",
    "f942cf Geiss - Dancing Spirits (Jelly)",
    "0f7f6b Geiss - Drift (1-02 Version)",
    "35f878 Geiss - Dynamic Swirls 2 - max invert (Jelly V3)",
    "a2d467 Geiss - Eggs",
    "0ea3ab Geiss - Explosion Mod 2b",
    "885bd2 Geiss - Galaxy 1",
    "4b009c Geiss - Hurricane (1-02 Version)",
    "8058f7 Geiss - Liquid Beats (janky ripple warp 2)",
    "a7246b Geiss - Liquid Beats (janky ripple warp reflecto",
    "a9b255 Geiss - Liquid Beats (Jelly V3)",
    "b163e3 Geiss - Many Colors 2",
    "02be17 Geiss - Monotone Ripples",
    "9fab0b Geiss - Mosaic Octopus",
    "d6bae0 Geiss - Planar Travel (Jelly)",
    "b48dc5 Geiss - Planet 1",
    "297f6b Geiss - Skin Dots 3",
    "dc85e5 Geiss - Skin Dots 6",
    "ae5809 Geiss - Surface (1-02 Version)",
    "580570 Geiss - Three And A Half Kinds Of Amphetamines",
    "830b88 Geiss - Tokamak Plus 2",
    "ae88a1 Geiss - Tokamak Plus Painterly",
    "b876a6 Geiss - Vapor Echo",
    "cf9d40 Gentlekid - Cosmic Dust 2 - Digital Data loss",
    "dfc693 goody + shadowharlequin - red + blue - chase - m",
    "165eb6 Goody - Lightning - Vegas Dreamer remix (PS2-0)",
    "dc6d0b Goody - Lightning - Vegas Dreamer remix (PS2-0)",
    "03250c Goody - Vertigo - revisited",
    "a83f5d Goody's Fatal Color Attraction PS2-0",
    "4ed19d Goody's Fatal Color Attraction PS2-0 - var",
    "808539 Goody's Molten Wavepool",
    "41826a goody(2), stahlregen (2) - second collaboration",
    "9a838d goody, stahlregen - second collaboration (ps2-0)",
    "d57efa Halfbreak - Alternative - dissolution series",
    "69b2d5 heavenly eye",
    "a593e0 King in MDrop HdFX Ft Artist Geiss - Liquid Beat",
    "fe7e84 Krash + Illusion + Geiss - Spiral Movement (Reac",
    "c3f49c Krash + Illusion - Spiral Movement",
    "f7712b LuxXx - Broken Beat Machina i",
    "a5e710 LuxXx - f*** Your Code ii",
    "7bd419 LuxXx - nuclear reactor ii",
    "8026d7 LuxXx - ShakeGen I",
    "31243f martin, flexi, fishbrain + sto - enterstate [ran",
    "d68cdb mega swirl",
    "9b4d34 MegalomaGreg - Ambitions [Flexi's mix 21 strange",
    "dd11a7 memosa does not hide behind lies",
    "63d993 Microcosm",
    "3624c8 Mig 079",
    "ca4460 Mig 304 - geiss remix 3b",
    "47f9e7 Mig Oscilloscope008",
    "69b321 Neon n HdFX Ft Artist Geiss - AdamFX - Martin n",
    "5c4977 ORB - Acid Cycle",
    "ceb250 orb - acid cycle [flexi shader mix] (Jelly 5-55)",
    "214743 ORB - Sandblade",
    "17b392 Phat shifter - Angel2",
    "bd691c Phat shifter - Angel4",
    "04dd5d Phat shifter - Angel4 (Jelly 5-55)",
    "f58dff Pithlit - Colourfall (Jelly) --- Isosceles Edit",
    "3540ad Pithlit - Distorted",
    "5f9ab0 raron - simple frequency spectrum 3",
    "21ab29 raron - simple frequency spectrum 3 (Jelly V3)",
    "92c345 rce-ordinary - thrill",
    "85b553 Redi Jedi - And mom told me not to look into the",
    "9d7361 Rism - Circle",
    "8f122b RLP + Geiss - Bass Zoom Redux (3 Layers Minefiel",
    "3d03cb Rovastar & Malte - Circle Of Deeper Meaning",
    "d5dc53 Rovastar + Geiss - Snapshot Of Space (LSB mix)",
    "10ef56 Rovastar + Stahlregen - Touchdown on Jelly Plane",
    "08c900 Rovastar + Telek - Altars of Madness (Rolling Oc",
    "718b59 Rovastar - Explosive Minds + mash0000",
    "832737 Rovastar - Hell Flow Of The Damned (Jelly V3)",
    "b16b8e Rovastar - Touchdown on Mars (Detailed Pictures",
    "d559a6 Rovastar - Touchdown on Mars (FU reflecto)",
    "9736e6 Rovastar - Trippy Sperm (Jelly)",
    "606f1b Rovastar - Virtual Horizons (Jelly V3)",
    "42e1b0 Serge + martin - crystal palace tunnel001",
    "4f108f ShadowHarlequin - mashup - Satin Sunburst (Neon",
    "d37f3b shifter - mosaique simple - foobar2000 - payst",
    "3cc047 shifter - spasmic comet neon",
    "b2e2ee smothered in your love (eternal tail) nz",
    "b7d9ad Stahlregen & Aderrasi + EoS + fiShBRaiN + Geiss",
    "7485e3 Stahlregen & Bmelgren + Geiss + Rovastar + Shift",
    "c5217c Stahlregen & Che + Geiss + Illusion + Unchained",
    "ae0feb Stahlregen & EoS + Geiss + Rovastar + Illusion +",
    "96b63b Stahlregen & Geiss + Idiot24-7 + Illusion + Zylo",
    "e459b1 Stahlregen & Geiss + ORB - Etheral Waves (MashUp",
    "a22b88 stahlregen + flexi + goody + martin + others - f",
    "4269fa Stahlregen + Geiss + Unchained - Jelly Flower Ku",
    "2683ff Stahlregen - Bass Pulsing x Solar Flare (PS2)",
    "04eb9c Stahlregen - Bass Static (tweak)",
    "256267 Stahlregen - Do the Wave (V2 minimal - W)",
    "6681e3 stahlregen - dots (psychedelic flower v2 - gamma",
    "0516a7 stahlregen - dots (psychedelic flower)",
    "da0b63 Stahlregen - Eckshack's Eyeball (popped eyeball",
    "d2344b stahlregen - hypnotron v 0-5",
    "afd7b3 suksma - accredited omniversidioty",
    "254c77 suksma - Aderrasi - The Waving Shaker - unbeliev",
    "a58deb suksma - Aderrasi - The Waving Shaker - unbeliev",
    "57a33f suksma - daryl feels my hellish lonliness - plac",
    "7f10f2 suksma - false senselessness of secrutiny",
    "eadea0 suksma - n19 3 layer overlap opt 3 flx nz+ loqo",
    "f687bc Telek - City Helix Lattice",
    "14fec9 Telek - Sine Wave",
    "decc75 totally dead",
    "5d227a Tripgnosis - Cauldron",
    "58e0a4 Tripgnosis - Cauldron cpe ap4+",
    "a5f81c Tripgnosis - Ring of Embers 2",
    "38711e Waltra - Cosmos Absolute Core",
    "19f60c yin - 140 - Ohm to the stars",
    "499fe0 yin - 190 - Temporal fluctuations",
    "a16647 Zylot - Crossing Over (Geiss Tweak)"
];

// Copyright (c) 2026 Mathew Taylor — Licensed under GPL-3.0-only
// src/ui/ui.js outside the device: the host functions stubbed, the imports taken out, a clock of our own,
// and the UI driven with real Move MIDI messages. Run by scripts/test.sh.
import fs from "node:fs";
import vm from "node:vm";
import assert from "node:assert/strict";

const src = fs.readFileSync(new URL("../src/ui/ui.js", import.meta.url), "utf8")
    .replace(/^import[\s\S]*?;\s*$/gm, "");

let now = 1_700_000_000_000;
const sets = [], leds = {}, buttons = {}, said = [];
let screen = [], rects = [], prints = [];
let meterReading = "200 50 10 3 30 4.000 120.00 40 0";
let infoReading = "0||http://192.168.1.2:8090|GL2 30fps 4ms t0 rtt5|200|0|0|0.5|";
let moveInfo = { valid: true, tsUpper: 4, playing: 1 };
const fontW = 6, fontH = 8;                      // the host's default font
const ctx = {
    Date: { now: () => now },
    setLED: (n, c) => { leds[n] = c; },
    setButtonLED: (n, c) => { buttons[n] = c; },
    announce: t => { assert.ok(t && typeof t === "string"); said.push(t); },
    host_module_set_param: (k, v) => sets.push([k, String(v)]),
    host_module_get_param: k => k === "meter" ? meterReading : k === "info" ? infoReading : null,
    host_get_move_info: () => moveInfo,
    clear_screen: () => { screen = []; rects = []; prints = []; },
    print: (x, y, t) => {
        assert.equal(typeof t, "string");
        assert.ok(x >= 0 && y >= 0 && x + t.length * fontW <= 128 && y + fontH <= 64, `"${t}" at ${x},${y} runs off the screen`);
        screen.push(t);
        prints.push([x, y, t.length * fontW, t]);
    },
    fill_rect: (x, y, w, h, c) => rects.push([x, y, w, h, c]) && assert.ok(w >= 0 && h >= 0 && x >= 0 && y >= 0 && x + w <= 128 && y + h <= 64, `fill_rect ${x},${y},${w},${h}`),
    draw_rect: (x, y, w, h) => assert.ok(x >= 0 && y >= 0 && x + w <= 128 && y + h <= 64, `draw_rect ${x},${y},${w},${h}`),
    text_width: t => t.length * fontW,
};
ctx.globalThis = ctx;
vm.createContext(ctx);
vm.runInContext(src, ctx);

const midi = (...d) => ctx.onMidiMessageInternal(d);
const cc = (n, v) => midi(0xB0, n, v);
const press = n => { cc(n, 127); cc(n, 0); };
function run(ms, step = 2) { for (let t = 0; t < ms; t += step) { now += step; ctx.tick(); } }
const ctl = () => sets.filter(s => s[0] === "ctl").map(s => s[1]);
const casts = () => sets.filter(s => s[0] === "cast").map(s => s[1]);
const shows = t => screen.some(l => l.includes(t));
const clear = () => { sets.length = 0; };
// the small "VJT" on a screen (which show, and three bars: how much it plays the pads): lit, once, with nothing else
// written over it; false with no show, else its letters and how many bars are up
const tag = () => {
    const at = prints.filter(p => /^VJ[THRKC]$/.test(p[3]));
    if (!at.length) return false;
    const [x, y] = [at[0][0] - 2, at[0][1] - 1];
    assert.ok(at.length === 1 && rects.some(r => r[0] === x && r[1] === y && r[2] === 31 && r[3] === 9 && r[4] === 1), "lit, and once: " + prints.join(" / "));
    for (const p of prints) assert.ok(p === at[0] || p[0] + p[2] <= x || p[0] >= x + 31 || p[1] + 8 <= y || p[1] >= y + 9, `"${p[3]}" is under the VJ tag`);
    const bars = rects.filter(r => r[4] === 0 && r[2] === 2 && r[0] > x + 20 && r[0] + 2 < x + 31 && r[1] > y && r[1] + r[3] === y + 8);
    assert.equal(bars.length, 3, "three bars, inside it");
    return at[0][3] + bars.filter(r => r[3] > 1).length;
};
// the lamps on the main screen: the names of the lit ones, each dark in a box of its own
const LAMPS = ["TV", "NEXT", "MIR", "FRZ", "STRB"];
const lit = () => LAMPS.filter(t => {
    const at = prints.filter(p => p[3] === t);
    assert.equal(at.length, 1, t + " is on the screen, once: " + screen.join(" / "));
    return rects.some(r => r[0] === at[0][0] - 2 && r[1] === at[0][1] - 1 && r[2] === at[0][2] + 3 && r[3] === 9 && r[4] === 1);
}).join(" ");

ctx.init();
run(200);
assert.ok(shows("TinyVisuals") && shows("120bpm"), "the main screen: " + screen.join(" / "));
assert.ok(screen.includes("B2 120bpm"), "the bar (beat 4 of 4/4: the 2nd) and the tempo: " + screen.join(" / "));
assert.ok(shows("A: Glow") && shows("TV: in a browser") && !shows("GL2") && shows("192.168.1.2:8090"), screen.join(" / "));
assert.equal(lit(), "TV", "a page says it shows the picture");
assert.ok(ctl().some(l => /^\d+:move 4 1 1$/.test(l)), "Move's time signature and transport go to the service");
const first = +ctl()[0].split(":")[0];
meterReading = `200 50 10 3 30 4.000 120.00 40 ${first}`;          // acknowledged
run(100);
clear();
run(300);
assert.equal(ctl().length, 0, "nothing is sent again once acknowledged");

// a pad: the burst goes at once, the pad lights at once, the step it lands on blinks
meterReading = `200 50 10 3 30 4.000 120.00 40 ${first}`;
run(60);                                                            // a fresh meter: beat 4 now
midi(0x90, 99, 100);                                                // top right
assert.equal(leds[99], 120, "the pad is white at once");
run(2);
let lines = ctl();
assert.equal(lines.length, 1);
assert.match(lines[0], /^\d+:burst 7 3 100 1$/);
const burstId = +lines[0].split(":")[0];
assert.equal(burstId, first + 1);
// lead 200 ms at 120 bpm is 0.4 beats: from 4.0 the next 8th is 4.5, the 16th step 18 % 16 = 2
let seen = new Set();
for (let i = 0; i < 12; i++) { run(16); seen.add(leds[18]); }
assert.ok(seen.has(15) && seen.has(0), "the target step blinks: " + [...seen]);
assert.equal(leds[16], 120, "the playhead is on the bar's first step");

// not acknowledged: sent again, with what came since
clear();
run(130);
assert.ok(ctl().length >= 1 && ctl()[0].includes(burstId + ":burst 7 3 100"), "sent again: " + ctl());
midi(0x80, 99, 0);
midi(0x90, 68, 50);                                                 // bottom left
clear();
run(2);
assert.ok(ctl()[0].includes(burstId + ":burst 7 3 100 1;") && ctl()[0].includes(":pad 31 0;") && ctl()[0].endsWith(":burst 0 0 50 1"), "both, and the first let go: " + ctl());
meterReading = `200 50 10 3 30 4.000 120.00 40 ${burstId + 2}`;
run(100);
clear();
run(300);
assert.equal(ctl().length, 0, "all acknowledged");
// held: how hard it is pressed, when that has changed enough, and not for a pad that is up
midi(0xA0, 68, 55); midi(0xA0, 70, 90);
run(10);
assert.equal(ctl().length, 0, "hardly changed, or not held: " + ctl());
midi(0xA0, 68, 110);
run(10);
assert.match(ctl()[0] || "", /^\d+:pad 0 110$/);
midi(0x90, 68, 0);

const lastId = () => ctl()[0].split(";").at(-1).split(":")[0];
// many unacknowledged: the newest that fit, under LK_TEXT
for (let i = 0; i < 30; i++) { midi(0x90, 70 + (i % 20), 127); midi(0x90, 70 + (i % 20), 0); }
clear();
run(2);
assert.ok(ctl()[0].length <= 240 && ctl()[0].endsWith(":burst 3 1 127 1;" + lastId() + ":pad 11 0"), "cut to the newest: " + ctl()[0]);
meterReading = `200 50 10 3 30 4.000 120.00 40 ${first + 1000}`;
run(100);

// jog: lead; Shift + jog: the TV's delay; click: quantise; the last of the options: the flash test, and Shift + jog there too
clear();
cc(14, 1);
cc(49, 127); cc(14, 127); cc(49, 0);
press(3);
vm.runInContext("showOpt = true", ctx);                          // (Menu's fifth screen)
for (let i = 0; i < 6; i++) cc(14, 1);
press(3);
run(2);
const cmds = ctl().join(";");
assert.ok(cmds.includes(":lead 10") && cmds.includes(":delay -10") && cmds.includes(":quant 4") && cmds.includes(":flash"), cmds);
run(40);
assert.ok(shows("Flash test: on") && shows("Shift+jog: TV delay"), screen.join(" / "));
clear();
cc(49, 127); cc(14, 1); cc(49, 0);
run(2);
assert.ok(ctl().join(";").endsWith(":delay 10"), "the delay, by the flash: " + ctl().join(";"));
run(40);
press(50);
run(40);
assert.ok(shows("FLASH TEST"), screen.join(" / "));
press(58);
run(40);
assert.ok(shows("Flash test: off") && !ctl().join(";").includes(":show"), "Loop ends it, and the VJ is left alone: " + screen.join(" / "));

// Menu: the TV screen, looking for TVs; pick the second, cast; click again stops
clear();
press(50);
run(40);
assert.deepEqual(casts(), ["find"]);
assert.ok(shows("Looking for TVs"), screen.join(" / "));
infoReading = "2|2 found|http://192.168.1.2:8090||210|0|1|1|Living Room;Kitchen TV";
run(1000);
assert.ok(shows("Living Room") && shows("Kitchen TV") && shows("Look again"), screen.join(" / "));
cc(14, 1);
press(3);
assert.deepEqual(casts(), ["find", "start:1"]);
run(40);
assert.ok(shows("Starting on") && shows("Kitchen TV"), screen.join(" / "));
infoReading = "4|Kitchen TV|http://192.168.1.2:8090||210|0|1|1|Living Room;Kitchen TV";
run(1000);
assert.ok(shows("Now on") && shows("Click: stop"), screen.join(" / "));
press(3);
assert.deepEqual(casts(), ["find", "start:1", "stop"]);
press(50);
run(1000);
assert.ok(shows("MilkDrop") && shows("Random") && shows("Click: play on TV"), "Menu again: the MilkDrop presets: " + screen.join(" / "));
press(50);
run(1000);
assert.ok(shows("Web Video") && shows("No videos yet") && shows("192.168.1.2:8090/r"), "Menu again: the Web Video list, empty: " + screen.join(" / "));
press(50);
run(1000);
assert.ok(shows("Phone page") && shows("..."), "Menu again: the phone page's QR code (none yet): " + screen.join(" / "));
press(50);
run(1000);
assert.ok(shows("Options") && shows("No flashing: off"), "Menu again: the options: " + screen.join(" / "));
press(50);
run(1000);
assert.ok(shows("TV: on") || shows("TV: Kitchen TV") || shows("TV: off"), screen.join(" / "));

// a long TV name and the largest settings still fit the screen (print checks the edges)
infoReading = "4|A very long name for a television set indeed|http://192.168.100.200:8090|GL2 30fps 12ms t2 rtt150|1000|1000|1|0.25|";
meterReading = `255 255 255 99 255 1234.567 199.99 12345 ${first + 1000}`;
run(1000);

// the knobs: the Move's scene names are the page's, in its order
const pageScenes = [...fs.readFileSync(new URL("../sidecar/web/scenes.js", import.meta.url), "utf8")
    .matchAll(/S\.push\(\{ name: "([^"]+)", short: "([^"]+)"/g)];
assert.deepEqual([...vm.runInContext("SCENES", ctx)], pageScenes.map(m => m[1]), "scene names");
assert.deepEqual([...vm.runInContext("SHORT", ctx)], pageScenes.map(m => m[2]), "short names");
const swap = /const WEB = (\d+), MILK = (\d+);/.exec(fs.readFileSync(new URL("../scripts/record.mjs", import.meta.url), "utf8"));
assert.deepEqual([pageScenes[swap[1]][1], pageScenes[swap[2]][1]], ["Web Video", "MilkDrop '01"], "the recorder's stand-in for Web Video");
meterReading = `200 50 10 3 30 4.000 120.00 40 ${first + 1000}`;
infoReading = "0||http://192.168.1.2:8090||200|0|0|0.5||0,1,0,0,0,60,30,0";
run(1000);
clear();
midi(0x90, 0, 127);                                                 // touch knob 1
run(40);
assert.ok(shows("1 Scene A") && shows("Glow"), screen.join(" / "));
cc(71, 1); cc(71, 1); cc(71, 1);                                    // three steps: one scene on
run(40);
assert.ok(shows("Ink"), "the pads' order: Ink comes after Glow: " + screen.join(" / "));
assert.ok(ctl().some(l => l.endsWith(":set a 23")), ctl());
for (let i = 0; i < 9; i++) cc(71, 1);
run(40);
assert.ok(shows("Web Video"), "the last, so it isn't brought in by accident: " + screen.join(" / "));
for (let i = 0; i < 99; i++) cc(71, 127);
run(40);
assert.ok(shows("MilkDrop '01"), "and MilkDrop the first: " + screen.join(" / "));
for (let i = 0; i < 3; i++) cc(71, 1);
run(40);
assert.ok(shows("Acid '89") && ctl().at(-1).endsWith(":set a 1"), screen.join(" / "));
assert.deepEqual([...vm.runInContext("ORDER", ctx)].sort((a, b) => a - b), pageScenes.map((m, i) => i), "each scene once");
midi(0x80, 0, 0);
clear();
for (let i = 0; i < 20; i++) { cc(73, 1); run(2); }                  // the T-bar, turned fast, nothing acknowledged
const lastLine = ctl().at(-1);
assert.ok(lastLine.endsWith(":set xf 20") && (lastLine.match(/set xf/g) || []).length === 1, "only where it is now: " + lastLine);
run(40);
assert.ok(shows("80% A  20% B") && shows("Acid89+Acid89 20%"), screen.join(" / "));
clear();
cc(49, 127); cc(73, 1); cc(73, 1); cc(49, 0);                       // Shift + the T-bar: one auto fade
run(2);
assert.equal((ctl().at(-1).match(/:auto/g) || []).length, 1, ctl().at(-1));
cc(78, 1); cc(78, 1); cc(78, 1);                                    // mirror: 2 way
cc(74, 1); cc(74, 1); cc(74, 1);                                    // merge: add
run(2);
assert.ok(ctl().at(-1).includes(":set kal 1") && ctl().at(-1).includes(":set mode 1"), ctl().at(-1));
meterReading = `200 50 10 3 30 4.000 120.00 40 ${first + 5000}`;
run(1600);
// the service's look wins once we've stopped turning (restored at start, or set from elsewhere)
infoReading = "0||http://192.168.1.2:8090||200|0|0|0.5||3,5,100,2,10,80,0,4";
run(1000);
assert.ok(shows("B: Vector '98"), screen.join(" / "));

// the shows: Shift + Loop steps through them (and round to off), plain Loop stops the one that runs and brings it back; the Move's
// names are the service's, in its order
const showNames = [...fs.readFileSync(new URL("../sidecar/show.go", import.meta.url), "utf8").matchAll(/\{name: "([^"]+)", scenes:/g)].map(m => m[1]);
assert.deepEqual([...vm.runInContext("SHOWS", ctx)], ["Off", ...showNames], "show names");
// the phone page (web/remote.js) names them the same way
{
    const remote = fs.readFileSync(new URL("../sidecar/web/remote.js", import.meta.url), "utf8");
    const list = name => JSON.parse(remote.match(new RegExp("var " + name + " = (\\[[^\\]]*\\])"))[1]);
    assert.deepEqual(list("SHOWS"), ["Off", ...showNames], "the phone page's show names");
    assert.deepEqual(list("MERGES"), [...vm.runInContext("MERGES", ctx)], "the phone page's merge names");
    assert.deepEqual(list("MIRRORS"), [...vm.runInContext("MIRRORS", ctx)], "the phone page's mirror names");
    for (const n of ["STROBE_COLOURS", "STROBE_SHAPES", "STROBE_PATTERNS"]) assert.deepEqual(list(n), [...vm.runInContext(n, ctx)], "the phone page's " + n);
    const tv = fs.readFileSync(new URL("../sidecar/web/viz.js", import.meta.url), "utf8");
    const tvList = name => JSON.parse(tv.match(new RegExp("var " + name + " = (\\[[^\\]]*\\])"))[1]);
    assert.deepEqual(tvList("SHOW_NAMES"), ["Off", ...showNames], "the TV page's show names");
    assert.deepEqual(tvList("MERGE_NAMES"), [...vm.runInContext("MERGES", ctx)], "the TV page's merge names");
}
meterReading = `200 50 10 3 30 4.000 120.00 40 ${first + 9000}`;
infoReading = "0||http://192.168.1.2:8090||200|0|0|0.5||0,1,0,0,0,60,30,0,0";
run(1700);
clear();
cc(49, 127); press(58); cc(49, 0);
run(60);
assert.ok(ctl().at(-1).endsWith(":show 1") && !ctl().at(-1).includes(":flash"), "shift + loop: " + ctl().at(-1));
assert.ok(shows("VJ: Techno") && shows("It runs the mixer") && shows("Turn a knob to take"), "it says it takes over, and how to take it back: " + screen.join(" / "));
infoReading = "0||http://192.168.1.2:8090||200|0|0|0.5||0,1,0,0,0,60,30,0,1";   // the service has it on
run(3600);
assert.ok(tag() && screen.includes("Techno") && !shows("TinyVisuals") && !shows("It runs the mixer"), "the header says which show: " + screen.join(" / "));
infoReading = "0||http://192.168.1.2:8090||200|0|0|0.5||0,1,0,0,0,60,30,0,2";   // the service says it's on House now
run(1700);
assert.ok(tag() && screen.includes("House"), screen.join(" / "));
for (let i = 0; i < 5; i++) { cc(49, 127); press(58); cc(49, 0); run(40); }       // House -> Rave -> Rock -> Chill -> off -> Techno
assert.ok(ctl().at(-1).endsWith(":show 1"), "round again: " + ctl().at(-1));
meterReading = `200 50 10 3 30 4.000 120.00 40 ${first + 90000}`;                  // all of that acknowledged
run(100);
clear();
assert.equal(buttons[58], 124, "Loop is lit: a VJ to stop");
for (const [open, what] of [[() => {}, "the main screen"], [() => press(50), "a list"], [() => { press(51); press(63); }, "another pad mode, its legend"]]) {
    open();
    run(60);
    clear();
    press(58);
    run(60);
    assert.ok(ctl().at(-1).endsWith(":show 0") && shows("VJ off: this stays") && buttons[58] === 64, `Loop on ${what}: ` + ctl().at(-1) + " / " + screen.join(" / "));
    meterReading = `200 50 10 3 30 4.000 120.00 40 ${first + 91000}`;
    run(100);
    clear();
    press(58);
    run(60);
    assert.ok(ctl().at(-1).endsWith(":show 1") && (what === "a list" ? shows("VJ on: Techno") : shows("VJ: Techno") && shows("Loop: stay on this")), "and back on: " + ctl().at(-1) + " / " + screen.join(" / "));
    run(100);
}
press(62);
// one the phone page stopped comes back too; with none to bring back it says how to start one
const stopped = n => { infoReading = "0||http://192.168.1.2:8090||200|0|0|0.5||0,1,0,0,0,60,30,0,0,0,0,0,0,0,0" + ",-1".repeat(12) + ",0,0,100,0,0,0,35,100,0," + n; run(4000); clear(); press(58); run(60); };
stopped(3);
assert.ok(ctl().at(-1).endsWith(":show 3"), ctl().at(-1));
stopped(0);
assert.ok(!ctl().length && shows("VJ: Shift+Loop"), "none ran: " + ctl() + screen.join(" / "));
infoReading = "0||http://192.168.1.2:8090||200|0|0|0.5||0,1,0,0,0,60,30,0,0";
run(2000);

// the Virtual VJ on: every screen says so, and none does when it is off
{
    vm.runInContext("sb.fast = 1", ctx);                         // (with the Strobe pads there too)
    const was = infoReading, code = "25:" + "a5".repeat(79), at = (show, qr) => `0||http://192.168.1.2:8090||200|0|0|0.5||0,1,0,0,0,60,30,0,${show},0,2|1|0|0|${qr}|One;Two`;
    for (const show of [false, 1, 4, 5]) {
        const seen = [], look1 = what => { run(60); assert.equal(tag(), show && ["", "VJT", "VJH", "VJR", "VJK", "VJC"][show] + 2, `${what}, the VJ ${show ? "on" : "off"}: ` + screen.join(" / ")); seen.push(screen[0] + screen[1]); };
        infoReading = at(+show, "");
        run(3600);
        look1("the main screen");
        for (const s of ["the TVs", "MilkDrop", "the videos"]) { press(50); look1(s); }
        press(50); look1("the QR code, not there yet");
        infoReading = at(+show, code); run(700); look1("the QR code");
        press(50); look1("the options");
        vm.runInContext("askStrobe = true; dirty = true", ctx); look1("the warning"); cc(51, 127); cc(51, 0); run(60);
        press(50); look1("the main screen again");
        for (let i = 0; i < 6; i++) {
            press(63); look1("the pads' legend " + i);
            if (i !== 4) continue;                           // the Strobe pads: their screen
            midi(0x90, 68 + 8, 90); midi(0x80, 68 + 8, 0); look1("the strobe's screen");
        }
        press(63);
        midi(0x90, 68 + 4, 90); run(600); look1("the fades"); midi(0x80, 68 + 4, 0);
        press(62); press(51); run(60);
        assert.ok(new Set(seen).size >= 13, "all different: " + seen);
    }
    vm.runInContext("sb.fast = 0", ctx);
    infoReading = was;
    run(3600);
    clear();
}

// the main screen's lamps and LED meters
{
    const was = infoReading, wasM = meterReading, main = o => { const v = { cast: 0, probe: "", kal: 0, cue: "-1,-1", fx: 0, noflash: 0, screen: 1, ...o };
        infoReading = `${v.cast}|Kitchen TV|http://192.168.1.2:8090|${v.probe}|200|0|0|0.5||0,1,0,0,0,60,30,${v.kal},0,0,0,0,${v.noflash},0,0,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,${v.cue},${v.fx}|1|${v.screen}|-1||`; run(1400); };
    const ON = vm.runInContext("CAST.on", ctx), START = vm.runInContext("CAST.starting", ctx), P = "GL2 60fps 5ms t5 rtt15";
    const blinks = () => { const seen = new Set(); for (let i = 0; i < 12; i++) { run(100); seen.add(lit()); } return [...seen].sort().join(","); };
    run(3600);
    main({});
    assert.equal(blinks(), "", "nothing on");
    assert.ok(shows("TV: off (Menu)"), screen.join(" / "));
    main({ cast: START });
    assert.equal(blinks(), ",TV", "the TV starting: it blinks");
    main({ cast: ON });
    assert.equal(blinks(), ",TV", "on, but no picture yet: it blinks");
    main({ cast: ON, probe: P });
    assert.equal(blinks(), "TV", "a picture: lit");
    assert.ok(shows("TV: Kitchen TV") && !shows("GL2"), screen.join(" / "));
    main({ cast: ON, probe: P, kal: 3, cue: "5,-1" });
    assert.equal(blinks(), "TV NEXT MIR", "one lined up, and the mirror");
    assert.ok(shows("Next: "), "with its name");
    main({ cast: ON, probe: P, fx: 6 });
    meterReading = wasM.replace(" 4.000 ", " -1.000 ");        // (the meter here stands still, so no beats; stopped, it goes by itself)
    assert.equal(blinks(), "TV FRZ,TV FRZ STRB", "held on the phone page: the strobe's flashes with it");
    meterReading = wasM;
    main({ cast: ON, probe: P, fx: 1 });
    assert.equal(blinks(), "", "a blackout: no picture");
    main({ cast: ON, probe: P, screen: 2 });
    assert.ok(shows("GL2 60fps") && shows("40us"), "the debug numbers when they are asked for: " + screen.join(" / "));
    // a pad's own hold: at once, and gone at once; the strobe not with no flashing on
    main({ cast: ON, probe: P });
    press(63); run(100); cc(51, 127); cc(51, 0); run(60);
    midi(0x90, 68 + 2, 90); run(60);
    assert.equal(lit(), "TV FRZ", "the Freeze pad");
    midi(0x80, 68 + 2, 0); run(60);
    assert.equal(lit(), "TV", "let go");
    midi(0x90, 68 + 1, 90); run(60);
    assert.equal(lit(), "TV STRB", "the Strobe pad");
    midi(0x80, 68 + 1, 0); run(60);
    main({ cast: ON, probe: P, noflash: 1 });
    midi(0x90, 68 + 1, 90); run(60);
    assert.equal(lit(), "TV", "no flashing: not lit");
    midi(0x80, 68 + 1, 0); run(60);
    press(62); run(60); cc(51, 127); cc(51, 0); run(60);
    // the meters: a block per 1/20, and the peak stays lit a while, then falls
    const row = i => rects.filter(r => r[2] === 3 && r[3] === 4 && r[1] === 12 + 5 * i).map(r => r[0] / 4), ack = meterReading.split(" ").at(-1);
    const level = (a, b, c) => { meterReading = `${a} ${b} ${c} 3 30 4.000 120.00 40 ${ack}`; run(60); };
    level(255, 128, 0); level(255, 128, 0); run(3000);
    assert.deepEqual([row(0).length, row(1).length, row(2).length], [20, 10, 0], "blocks lit");
    level(51, 51, 255); level(51, 51, 0);
    assert.deepEqual([row(0), row(1), row(2)], [[0, 1, 2, 3, 19], [0, 1, 2, 3, 9], [19]], "the peaks stay");
    run(400);
    assert.equal(row(0).at(-1), 19, "for a while");
    run(900);
    assert.ok(row(0).at(-1) < 19 && row(0).at(-1) > 4, "then fall: " + row(0));
    run(2500);
    assert.deepEqual([row(0), row(2)], [[0, 1, 2, 3], []], "down to the level");
    infoReading = was;
    meterReading = wasM;
    run(3600);
    clear();
}

// the Virtual VJ's own playing: the pads it plays light up on the Move, on their beats, with the finger's trail
{
    const was = infoReading, plan = s => { infoReading = "0||http://192.168.1.2:8090||200|0|0|0.5||22,1,0,0,0,60,30,0,1,0,3,0|1|0|-1|||" + s; };
    const lit = () => [...Array(32).keys()].filter(i => leds[68 + i]);
    plan("7,-1,0,2000,0005");
    run(1500);
    assert.deepEqual(lit(), [], "a plan from before we came isn't played");
    const m = meterReading;
    meterReading = m.replace("4.000", "-1.000");                     // Move stopped: by the time it said
    run(600);
    plan("8,-1,2000,2000,00000801100c");
    const seen = [];
    for (let i = 0; i < 300; i++) { run(16); for (const p of lit()) if (seen.at(-1) !== p && !seen.includes(p)) seen.push(p); }
    assert.deepEqual(seen, [0, 1, 12], "each in its turn: " + seen);
    assert.deepEqual(lit(), [], "and gone");
    meterReading = m;
    infoReading = was;
    run(3000);
}

// the pad modes: Left and Right switch (Play, Scenes, Virtual VJ); each has its own pads and colours
const HUES = [1, 3, 7, 11, 14, 16, 19, 23], dark = h => 63 + 2 * h, veryDark = h => 64 + 2 * h;
const F_SCENE = HUES[5], F_LOOK = HUES[3], F_HOLD = HUES[0], F_CUT = HUES[1], F_SHAPE = HUES[6], F_VJ = HUES[7];   // ui.js FAMILY
const act = fn => { meterReading = `200 50 10 3 30 4.000 120.00 40 ${first + 90000}`; run(100); clear(); fn(); run(40); return ctl().at(-1) || ""; };
const pad = (row, col) => 68 + row * 8 + col;
// the MilkDrop presets, by name: Shift + knob 6 while it shows (else that is the scene's knob), or the Menu's list. Only
// the click changes the TV
{
    const names = vm.runInContext("MILK_NAMES", ctx), page = { self: {} };
    vm.runInNewContext(fs.readFileSync(new URL("../sidecar/web/milknames.js", import.meta.url), "utf8"), page);
    assert.deepEqual([...names].map(n => n.slice(0, 6)), [...page.self.TVMilkNames].map(m => m[0]), "the page's presets, in its order (scripts/milk.mjs writes both)");
    // the kinds: each with its start in the list, as the phone page has them; the top line says which, and how far on
    const kinds = [...vm.runInContext("MILK_KINDS", ctx)].map(k => [...k]), all = [...page.self.TVMilkNames];
    assert.deepEqual(kinds, [...page.self.TVMilkKinds].map((k, i) => [k, all.findIndex(m => m[2] === i)]), "the kinds");
    assert.ok(all.every((m, i) => !i || m[2] >= all[i - 1][2]), "the list goes by kind");
    const kindAt = n => kinds.findLastIndex(k => k[1] <= n), end = k => k + 1 < kinds.length ? kinds[k + 1][1] : names.length, on = n => shows(kinds[kindAt(n)][0]) && shows(`${n - kinds[kindAt(n)][1] + 1}/${end(kindAt(n)) - kinds[kindAt(n)][1]}`);
    const was = infoReading, id = n => names[n].slice(0, 6), num = n => parseInt(id(n), 16), milkOn = (held, now) => `0||http://192.168.1.2:8090||200|0|0|0.5||22,1,0,0,0,60,30,0,0,0,0,0,0,0,0,${held},${now}|1|0|-1||`;
    assert.match(act(() => { cc(49, 127); cc(76, 1); cc(49, 0); }), /:set param 1$/, "another scene: its own knob");
    run(2000);
    infoReading = milkOn(-1, num(100));
    run(3000);
    clear();
    cc(49, 127); midi(0x90, 5, 127); cc(49, 0);
    run(100);
    assert.ok(on(100) && shows(names[100].slice(7, 20)), "it opens on the one showing: " + screen.join(" / "));
    for (let i = 0; i < 4; i++) cc(76, 1);
    run(700);
    assert.ok(on(102) && !ctl().length, "two on, Shift let go; nothing sent: " + screen.join(" / ") + ctl());
    midi(0x80, 5, 0);
    cc(14, 127);
    run(9000);
    assert.ok(!shows("Click: play") && !ctl().some(l => /milk/.test(l)), "left alone, it closes and nothing changes: " + ctl());
    cc(49, 127); cc(76, 127); cc(49, 0);
    cc(76, 127);
    assert.ok(act(() => press(3)).endsWith(":milk " + id(99)), "the click plays it");
    run(2000);
    assert.ok(!shows("Click: play") && vm.runInContext("look.param", ctx) === 0, "and the list is done: " + screen.join(" / "));
    // the longest name runs along inside the screen (print checks the edges)
    const long = names.reduce((b, n, i) => n.length > names[b].length ? i : b, 0);
    infoReading = milkOn(num(long), num(long));
    run(2000);
    press(50); press(50);
    const seen = new Set();
    for (let i = 0; i < 80; i++) { run(100); seen.add(screen.find(l => l.startsWith("> ")) || screen[3]); }
    assert.ok(seen.size > 10, "the name runs along: " + seen.size);
    infoReading = "0||http://192.168.1.2:8090||200|0|0|0.5||0,1,0,0,0,60,30,0,0,0,0,0,0,0,0,-1,-1|1|0|-1||";
    run(3000);
    assert.ok(act(() => { for (let i = 0; i < names.length + 9; i++) cc(14, 127); press(3); }).endsWith(":milk -"), "the first row: any");
    cc(14, 3);
    assert.ok(act(() => press(3)).endsWith(":milk " + id(2)), "from the Menu with another scene on");
    run(100);
    assert.ok(shows("On the next bar") && on(2), "and the list stays: " + screen.join(" / "));
    // with Shift a turn goes a kind on, or back to the start of this one, then of the one before
    cc(49, 127);
    run(100);
    assert.ok(shows("Turn: the next kind"), "said while Shift is held: " + screen.join(" / "));
    cc(14, 1); run(100);
    assert.ok(on(kinds[1][1]), "the next kind: " + screen.join(" / "));
    cc(14, 1); run(100);
    assert.ok(on(kinds[2][1]), "and the next");
    cc(49, 0); cc(14, 2); cc(49, 127); cc(14, 127); run(100);
    assert.ok(on(kinds[2][1]), "back to its start");
    cc(14, 127); run(100);
    assert.ok(on(kinds[1][1]), "then the one before");
    for (let i = 0; i < 4; i++) cc(14, 127);
    run(100);
    assert.ok(shows("MilkDrop") && shows(names.length + ""), "up to the first row, which has them all: " + screen.join(" / "));
    for (let i = 0; i < 30; i++) cc(14, 1);
    cc(49, 0);
    run(100);
    assert.ok(on(kinds.at(-1)[1]), "the last kind");
    for (let i = 0; i < names.length; i++) cc(14, 1);
    run(1500);
    assert.ok(on(names.length - 1), "to the end: " + screen.join(" / "));
    press(50); press(50); press(50); press(50);
    infoReading = was;
    run(3000);
}

infoReading = "0||http://192.168.1.2:8090||200|0|0|0.5||0,1,0,0,0,60,30,0,0,0,2,5|1";   // scenes 0 and 1 on the decks; looks 1 and 3 saved
run(1700);
// the phone page: Shift + jog click turns it off and on; the screen's last line shows its address too
infoReading = "0||http://192.168.1.2:8090||200|0|0|0.5||0,1,0,0,0,60,30,0,0,0,0,0|1";
run(1700);
{
    const seen = new Set();
    for (let k = 0; k < 8; k++) { run(1000); seen.add(screen.find(l => l.includes("192.168.1.2")) || "?"); }
    assert.ok(seen.has("192.168.1.2:8090") && seen.has("192.168.1.2:8090/r"), "the address line shows both: " + [...seen]);
}
assert.match(act(() => { cc(49, 127); press(3); cc(49, 0); }), /:remote 0$/, "Shift + click turns the phone page off");
assert.ok(shows("Phone page: off"), screen.join(" / "));
infoReading = "0||http://192.168.1.2:8090||200|0|0|0.5||0,1,0,0,0,60,30,0,0,0,0,0|0";   // the service says so
run(1700);
assert.ok(!screen.some(l => l.includes("/r")), "and its address goes: " + screen.join(" / "));
assert.match(act(() => { cc(49, 127); press(3); cc(49, 0); }), /:remote 1$/, "and on again");
assert.ok(!ctl().some(l => l.includes(":quant")), "(not the quantise click)");
// Shift + Menu: what the TV shows over the picture (stats, nothing, debug); the service's word is kept
infoReading = "0||http://192.168.1.2:8090||200|0|0|0.5||0,1,0,0,0,60,30,0,0,0,0,0|1|0";
run(1700);
assert.match(act(() => { cc(49, 127); press(50); cc(49, 0); }), /:screen 1$/, "Shift + Menu: nothing on the TV");
assert.ok(shows("TV info: off"), screen.join(" / "));
assert.ok(!shows("Menu: back"), "(not the TV screen)");
infoReading = "0||http://192.168.1.2:8090||200|0|0|0.5||0,1,0,0,0,60,30,0,0,0,0,0|1|2";   // the phone page chose debug
run(1700);
assert.match(act(() => { cc(49, 127); press(50); cc(49, 0); }), /:screen 0$/, "on from debug: back to the stats");
assert.ok(shows("TV info: stats"), screen.join(" / "));

// Menu, Menu, Menu: the Web Video list (the service's); turn to pick, click plays it (and brings the scene in); "Off" stops it
infoReading = "0||http://192.168.1.2:8090||200|0|0|0.5||0,1,0,0,0,60,30,0,0,0,0,0|1|0|1||Setting Sun (free VJ;Night drive";
run(1700);
act(() => { press(50); press(50); press(50); });
run(100);
assert.ok(shows("Web Video") && shows("> Night drive") && shows("Setting Sun (free VJ") && shows("Off"), "the list, the one playing marked: " + screen.join(" / "));
{
    const pick = act(() => { cc(14, 127); press(3); });
    assert.ok(pick.includes(":ytsel 0") && pick.includes(":launch 21"), "click: it plays, and the scene comes in: " + pick);
    assert.ok(shows("Setting Sun"), "and says which: " + screen.join(" / "));
    const off = act(() => { cc(14, 1); cc(14, 1); cc(14, 1); press(3); });
    assert.ok(off.includes(":ytsel -1") && !off.includes(":ytsel 2"), "the last is Off: " + off);
    // Menu again: the QR code of the phone page, asked of the service; turn: the picture's; Menu: back
    assert.match(act(() => press(50)), /:qr 1$/, "Menu: the QR screen asks for the phone page's code");
    run(100);
    assert.ok(shows("Phone page") && shows("...") && !shows("Night drive"), "waiting for it: " + screen.join(" / "));
    const was = infoReading;
    infoReading = was.replace("|1||Setting", "|1|25:" + "a".repeat(157) + "|Setting");
    run(1700);
    assert.ok(shows("Scan with"), screen.join(" / "));
    const lit = rects.filter(r => r[4] === 1), dark = rects.filter(r => r[4] === 0);
    assert.deepEqual(lit[0], [0, 1, 62, 62, 1], "a lit square, 2 px modules, 3 modules quiet: " + JSON.stringify(lit[0]));
    assert.equal(dark.length, 313, "every dark module cleared (1010...: every other one)");
    assert.ok(dark.every(r => r[2] === 2 && r[3] === 2 && r[0] >= 6 && r[0] + 2 <= 56), "inside the quiet zone");
    assert.match(act(() => cc(14, 1)), /:qr 2$/, "turn: the picture's");
    infoReading = was;
    run(40);                                                         // (it draws every 33 ms)
    assert.ok(shows("TV picture") && !shows("Scan with"), "the old code isn't shown for the other: " + screen.join(" / "));
    run(1700);
    assert.match(act(() => press(50)), /:qr 0$/, "Menu: on, and the service told");
    run(100);
    // the options: no flashing, and following the tracks
    assert.ok(shows("Options") && shows("No flashing: off") && shows("Tracks: off"), screen.join(" / "));
    assert.match(act(() => press(3)), /:noflash 1$/);
    assert.ok(shows("No flashing: ON"), screen.join(" / "));
    // no fast strobe with no flashing on; then only after the warning, and a yes to it
    assert.ok(!/strobe/.test(act(() => { cc(14, 1); press(3); })) && shows("No flashing is on") && shows("Strobe: safe"), screen.join(" / "));
    act(() => { cc(14, 127); press(3); cc(14, 1); });
    assert.equal(act(() => press(3)), "", "a click only asks");
    assert.ok(shows("Fast strobe?") && shows("seizures") && shows("Click: yes  Back: no"), screen.join(" / "));
    for (const no of [() => { cc(51, 127); cc(51, 0); }, () => cc(14, 1)]) {
        assert.equal(act(no), "", "no: nothing sent");
        assert.ok(shows("Options") && shows("Strobe: safe"), "and back to the options: " + screen.join(" / "));
        act(() => press(3));
    }
    assert.match(act(() => press(3)), /:strobe fast 1$/, "yes");
    assert.ok(shows("Strobe: FAST") && shows("Left/Right: Strobe") && vm.runInContext("sb.rate", ctx) === 3, screen.join(" / "));
    assert.match(act(() => press(3)), /:strobe fast 0$/, "safe again, at once");
    assert.ok(shows("Strobe: safe") && vm.runInContext("sb.rate", ctx) === 0, screen.join(" / "));
    assert.equal(act(() => press(3)), "", "on: it asks again");
    assert.ok(shows("Fast strobe?"), screen.join(" / "));
    act(() => { cc(51, 127); cc(51, 0); });
    assert.match(act(() => { cc(14, 127); press(3); cc(14, 1); }), /:noflash 1$/);
    assert.match(act(() => { cc(14, 1); press(3); }), /:follow 1$/);
    assert.ok(shows("Tracks: colours"), screen.join(" / "));
    infoReading = was.replace("0,0,0,0,0,0|1|0", "0,0,0,0,0,0,0,2|1|0");
    run(3000);
    assert.ok(shows("No flashing: off") && shows("Tracks: song key"), "the phone page's word: " + screen.join(" / "));
    act(() => press(3));
    assert.ok(shows("Tracks: off"), "and round: " + screen.join(" / "));
    infoReading = was.replace("0,0,0,0,0,0|1|0", "0,0,0,0,0,0,0,0,10|1|0");
    run(3000);
    assert.ok(shows("Change: Tiles"), screen.join(" / "));
    assert.ok(!/trans/.test(act(() => { cc(14, 1); press(3); })) && shows("< Tiles >") && shows("Turn, click: done"), "a click, then the jog turns it: " + screen.join(" / "));
    assert.match(act(() => cc(14, 1)), /:trans 11$/);
    assert.ok(shows("< Warp >"), screen.join(" / "));
    const many = vm.runInContext("CHANGES.length", ctx);
    assert.ok(shows("Options 4/6") && shows("Hear: the Move") && !shows("Flash test"), "five rows at a time: " + screen.join(" / "));
    assert.match(act(() => { for (let i = 11; i < many; i++) cc(14, 1); }), /:trans 0$/, "round to auto");
    assert.match(act(() => cc(14, 127)), new RegExp(":trans " + (many - 1) + "$"), "and back");
    assert.match(act(() => cc(14, 2)), /:trans 1$/);
    act(() => press(3));
    assert.ok(shows("Change: Merge") && !shows("<"), screen.join(" / "));
    act(() => cc(14, 127));
    assert.ok(vm.runInContext("optCur === 2 && trans === 1", ctx), "done: the jog picks the row again");
    act(() => cc(14, 1));
    {
        const box = { self: {}, document: {}, Math };
        for (const f of ["glt.js", "fx.js"]) vm.runInNewContext(fs.readFileSync(new URL("../sidecar/web/" + f, import.meta.url), "utf8"), box);
        assert.deepEqual([...vm.runInContext("CHANGES", ctx)].slice(1), [...box.self.TVChanges], "the changes' names");
        const on = [...vm.runInContext("FADE_PADS.flat()", ctx)], flashy = [...vm.runInContext("FLASHY", ctx)];
        assert.ok(on.length === 24 && new Set(on).size === 24 && on.every(x => box.self.TVChanges.includes(x)), "24 of them on the pads, by name");
        assert.deepEqual(on.filter(x => box.self.TVChangeCalm(box.self.TVChanges.indexOf(x)) !== box.self.TVChanges.indexOf(x)), flashy, "and which of them give way to Ink");
        assert.deepEqual([...vm.runInContext("EFFECTS", ctx)], [...box.self.TVEffects], "the effects' names");
    }
    infoReading = was;
    run(3000);
    act(() => press(50));
    run(100);
    // Move's tracks, when they change: mute, solo, fader, colour, the one selected, the key
    const keep = moveInfo, trk = o => ({ name: "", colorId: 14, type: 1, muted: 0, soloed: 0, selected: 0, volumeDb: 0, ...o });
    const set = (tracks, o = {}) => {
        act(() => 0);                                                    // what came before is acknowledged; nothing after it is
        meterReading = "200 50 10 3 30 4.000 120.00 40 0";
        clear();
        moveInfo = { ...keep, valid: 1, tsUpper: 4, rootNote: 9, selectedTrack: 1, tracks, ...o };
        run(150);
        return (ctl().at(-1) || "").replace(/;\d+:move[^;]*$/, "");     // (Move's transport is told every 5 s, too)
    };
    assert.match(set([trk(), trk({ colorId: 3 }), trk({ muted: 1 }), trk({ volumeDb: -24, colorId: -1 })]), /:tracks 100 14 100 3 0 14 25 -1 1 9$/);
    assert.doesNotMatch(set([trk(), trk({ colorId: 3 }), trk({ muted: 1 }), trk({ volumeDb: -24, colorId: -1 })]), /tracks/, "only when they change");
    assert.match(set([trk(), trk(), trk({ soloed: 1 }), trk({ volumeDb: -70 })], { rootNote: -1, selectedTrack: -1 }), /:tracks 0 14 0 14 100 14 0 14 -1 -1$/, "a solo silences the rest");
    assert.match(set([trk({ volumeDb: -1000, muted: 255, soloed: 255 }), trk(), trk(), trk({ volumeDb: 6 })]), /:tracks 100 14 100 14 100 14 100 14 1 9$/, "not known: as if it plays");
    moveInfo = keep;
    run(200);
    assert.ok(!shows("Night drive") && !shows("TV picture"), "Menu: back: " + screen.join(" / "));
    // Down / Up: the next / previous video, from the one playing (1, Night drive), round the list
    const next = act(() => press(54));
    assert.ok(next.includes(":ytsel 0"), "Down: the next (round to the first): " + next);
    assert.ok(shows("Setting Sun"), screen.join(" / "));
    const prev = act(() => press(55));
    assert.ok(prev.includes(":ytsel 1"), "Up: the one before: " + prev);
}
infoReading = "0||http://192.168.1.2:8090||200|0|0|0.5||0,1,0,0,0,60,30,0,0,0,2,5|1";
run(1700);

assert.equal(act(() => midi(0x90, pad(3, 7), 100)).match(/burst 7 3 100/) !== null, true, "play mode: a hit");
assert.equal(leds[pad(3, 7)], 120, "white while it is held");
midi(0x80, pad(3, 7), 0);
run(1500);
assert.ok([...Array(32).keys()].every(i => !leds[68 + i]), "all 32 off while nobody plays");
// a finger drawn over the pads: each fades after it is left, the last one still white
{
    const trail = [];
    for (let c = 0; c < 4; c++) { midi(0x90, pad(1, c), 90); if (c) midi(0x80, pad(1, c - 1), 0); run(200); trail.push(leds[pad(1, 0)]); }
    assert.deepEqual([...trail, leds[pad(1, 1)], leds[pad(1, 3)]], [120, 122, 122, 46, 122, 120], "the trail: " + trail);
    midi(0x80, pad(1, 3), 0);
    run(1050);
    assert.equal(leds[pad(1, 3)], dark(15), "a dim last step");
    run(500);
    assert.ok([0, 1, 2, 3].every(c => leds[pad(1, c)] === 0), "and gone");
}
midi(0x90, pad(2, 2), 100);
assert.match(act(() => press(63)), /:pad 18 0(;|$)/, "a mode change lets go of a held pad");
midi(0x80, pad(2, 2), 0);
act(() => {});                                                              // Right: Scenes
assert.ok(shows("Pads: Scenes"), screen.join(" / "));
run(200);
assert.equal(leds[pad(3, 0)], dark(F_SCENE), "the first pad is MilkDrop, not on show; Glow, which is, has its place on the second page");
assert.equal(leds[pad(3, 1)], F_SCENE, "the one on the other deck is blue, bright");
assert.equal(leds[pad(3, 2)], dark(F_SCENE), "the rest are blue, dim: all scenes are one colour");
assert.equal(leds[pad(2, 2)], dark(F_SCENE), "scenes 9 to 11 are the next row");
assert.equal(leds[pad(2, 3)], dark(F_SCENE), "Mesh Grid is the 12th");
assert.equal(leds[pad(2, 7)], dark(F_SCENE), "the second row holds scenes 9 to 16");
assert.equal(leds[pad(1, 0)], F_LOOK, "a saved look is green, bright");
assert.deepEqual([0, 1, 2].map(c => leds[pad(0, c)]), [0, 120, dark(F_HOLD)], "blackout is dark, the strobe white, freeze red");
assert.equal(leds[pad(0, 3)], dark(F_CUT), "cut and fade orange");
assert.equal(leds[pad(0, 4)], dark(F_CUT));
assert.equal(leds[pad(0, 5)], dark(F_SHAPE), "mirror and merge purple");
assert.equal(leds[pad(0, 6)], dark(F_SHAPE));
assert.equal(leds[pad(1, 1)], veryDark(F_LOOK), "an empty one is dim");
assert.equal(leds[pad(1, 2)], F_LOOK);
assert.match(act(() => { midi(0x90, pad(3, 5), 100); midi(0x80, pad(3, 5), 0); }), /:launch 5$/, "a scene pad launches the scene");
assert.ok(shows("Next bar: Vector98"), screen.join(" / "));
assert.match(act(() => { midi(0x90, pad(2, 2), 100); midi(0x80, pad(2, 2), 0); }), /:launch 10$/, "the second row: scene 11 is Life");
assert.match(act(() => { midi(0x90, pad(2, 3), 100); midi(0x80, pad(2, 3), 0); }), /:launch 11$/, "the second row: scene 12 is Mesh Grid");
assert.match(act(() => { midi(0x90, pad(2, 7), 100); midi(0x80, pad(2, 7), 0); }), /:launch 15$/, "scene 16 is the last on the first page");
// Shift + Right: the next 16 scenes on the top two rows
act(() => { cc(49, 127); press(63); cc(49, 0); });
assert.ok(shows("Top 2: scenes 17-24"), "the page of scenes: " + screen.join(" / "));
run(200);
assert.equal(leds[pad(3, 5)], 120, "Glow, the scene on show, is white, on the second page");
assert.equal(leds[pad(3, 6)], dark(F_SCENE), "Ink");
assert.equal(leds[pad(3, 7)], dark(F_SCENE), "Web Video, the last");
assert.equal(leds[pad(2, 0)], 0, "and the pads past the last scene are off");
assert.match(act(() => { midi(0x90, pad(3, 7), 100); midi(0x80, pad(3, 7), 0); }), /:launch 21$/, "Web Video");
assert.match(act(() => { midi(0x90, pad(3, 5), 100); midi(0x80, pad(3, 5), 0); }), /:launch 0$/, "Glow");
assert.equal(leds[pad(2, 0)], 0);
assert.match(act(() => { midi(0x90, pad(3, 0), 100); midi(0x80, pad(3, 0), 0); }), /:launch 16$/, "the first pad of the second page is scene 17");
assert.doesNotMatch(act(() => { midi(0x90, pad(2, 2), 100); midi(0x80, pad(2, 2), 0); }), /launch/, "a pad with nothing on it does nothing");
assert.match(act(() => { midi(0x90, pad(1, 2), 90); midi(0x80, pad(1, 2), 0); }), /:snap load 2$/, "the looks don't move with the page");
act(() => { cc(49, 127); press(62); cc(49, 0); });                  // Shift + Left: back
assert.ok(shows("Top 2: scenes 1-16"), screen.join(" / "));
assert.match(act(() => { midi(0x90, pad(3, 0), 100); midi(0x80, pad(3, 0), 0); }), /:launch 22$/, "the first of all is MilkDrop");
assert.ok(shows("Next bar: Milk01"), screen.join(" / "));
{
    const was = infoReading;
    infoReading = was.replace("||0,1,0", "||22,1,0");
    run(1700);
    assert.equal(leds[pad(3, 0)], 120, "it is on show");
    assert.match(act(() => { midi(0x90, pad(3, 0), 100); midi(0x80, pad(3, 0), 0); }), /:launch 22$/);
    assert.ok(shows("Next preset"), "its pad again: another preset: " + screen.join(" / "));
    infoReading = was;
    run(1700);
}
assert.match(act(() => midi(0x90, pad(0, 0), 90)), /:fx black 1$/, "hold: blackout");
assert.equal(leds[pad(0, 0)], 120, "white while it is held");
assert.ok(shows("Blackout (hold)"), "it says what it is: " + screen.join(" / "));
assert.match(act(() => midi(0x80, pad(0, 0), 0)), /:fx black 0$/, "and off when you let go");
assert.match(act(() => { midi(0x90, pad(0, 1), 90); midi(0x80, pad(0, 1), 0); }), /:fx strobe 0$/);
{   // the strobe pad held: the jog is its speed (once opted in to, never down to safe), knob 6 its brightness
    const on = () => midi(0x90, pad(0, 1), 90), off = () => midi(0x80, pad(0, 1), 0);
    act(on);
    assert.ok(shows("Strobe (hold)"), screen.join(" / "));
    assert.equal(act(() => cc(14, 1)), "", "safe: the jog does nothing, not even the lead");
    assert.ok(shows("Fast: Menu, options"), screen.join(" / "));
    assert.match(act(() => { midi(0x90, 5, 127); cc(76, 127); midi(0x80, 5, 0); }), /:strobe level 99$/, "dimmer");
    assert.ok(shows("Strobe 99%") && !shows("Energy"), screen.join(" / "));
    act(off);
    vm.runInContext("sb.fast = 1; sb.rate = 4; sb.level = 60; lookHold = Date.now() + 1500", ctx);
    act(on);
    const bpm = vm.runInContext("meter.bpm", ctx), rate = n => Math.round(n * bpm / 60);
    assert.ok(shows(`Strobe 1/16 ${rate(4)}/s 60%`), "its speed: " + screen.join(" / "));
    assert.match(act(() => { cc(14, 1); cc(14, 1); }), /:strobe rate 6$/);
    assert.ok(shows(`Strobe 1/32 ${rate(8)}/s`), screen.join(" / "));
    vm.runInContext("meter.bpm = 200", ctx);
    assert.equal(vm.runInContext("strobeText()", ctx), "Strobe 1/16T 20/s 60%", "what the TV does when the tempo is too fast for it");
    assert.match(act(() => { for (let i = 0; i < 9; i++) cc(14, 127); }), /:strobe rate 1$/, "not down to safe");
    act(off);
    assert.match(act(() => cc(14, 1)), /:lead 10$/, "let go: the jog is the lead again");
    act(() => cc(14, 127));
    vm.runInContext("sb.fast = sb.rate = 0; sb.level = 100", ctx);
}
assert.match(act(() => { midi(0x90, pad(0, 2), 90); midi(0x80, pad(0, 2), 0); }), /:fx freeze 0$/);
assert.match(act(() => { midi(0x90, pad(0, 3), 90); midi(0x80, pad(0, 3), 0); }), /:cut$/, "cut");
assert.match(act(() => { midi(0x90, pad(0, 4), 90); midi(0x80, pad(0, 4), 0); }), /:auto$/, "fade");
assert.ok(shows("Fade (hold: choose)"), screen.join(" / "));
{   // the Fade pad held: the changes on the three rows above; the one tapped is how it fades, on the next bar
    const n = name => vm.runInContext("CHANGES", ctx).indexOf(name), change = (r, c) => act(() => { midi(0x90, pad(r, c), 90); midi(0x80, pad(r, c), 0); });
    assert.equal(act(() => midi(0x90, pad(0, 4), 90)), "", "nothing yet: a tap or a hold?");
    assert.equal(leds[pad(3, 1)], F_SCENE, "nor do the pads change for a tap");
    run(300);
    assert.ok(shows("Fade with...") && shows("Top: flowing") && !shows("Pads: Scenes"), "the screen says what the rows are: " + screen.join(" / "));
    assert.deepEqual([pad(3, 0), pad(2, 7), pad(1, 0), pad(0, 3), pad(0, 4)].map(p => leds[p]), [F_CUT, F_CUT, F_CUT, dark(F_CUT), 120], "three orange rows, the bottom one as it was");
    assert.match(change(2, 4), new RegExp(":auto " + n("Cube") + "$"), "the second row down, the fifth");
    assert.ok(shows("Cube: next bar"), screen.join(" / "));
    assert.match(change(3, 7), new RegExp(":auto " + n("Kaleido") + "$"), "another, with it still held");
    vm.runInContext("noflash = 1; lookHold = Date.now() + 1000", ctx);   // (or the next poll of the service takes it off again)
    change(1, 0);
    assert.ok(shows("No flashing: Ink"), "it says what will be drawn: " + screen.join(" / "));
    vm.runInContext("noflash = 0; look.xf = 40; lookHold = 1e15", ctx);
    change(1, 2);
    assert.ok(shows("Plain fade: next bar"), "part way only the merge can go on: " + screen.join(" / "));
    vm.runInContext("look.xf = 0; lookHold = 0", ctx);
    assert.equal(act(() => midi(0x80, pad(0, 4), 0)), "", "let go: no fade of its own");
    run(1300);
    assert.ok(!shows("Fade with...") && leds[pad(3, 1)] === F_SCENE, "and the scenes are back");
    act(() => midi(0x90, pad(0, 4), 90));
    assert.match(change(3, 0), new RegExp(":auto " + n("Warp") + "$"), "both at once, before the menu shows");
    assert.equal(act(() => midi(0x80, pad(0, 4), 0)), "");
    act(() => midi(0x90, pad(0, 4), 90));
    run(900);
    assert.equal(act(() => midi(0x80, pad(0, 4), 0)), "", "held, looked at and let go: nothing");
    act(() => midi(0x90, pad(0, 4), 90));
    ctx.onResume();
    run(300);
    assert.ok(!shows("Fade with...") && leds[pad(3, 1)] === F_SCENE, "let go while we were behind Move");
    midi(0x80, pad(0, 4), 0);
    run(1300);
}
assert.match(act(() => { midi(0x90, pad(0, 5), 90); midi(0x80, pad(0, 5), 0); }), /:set kal 1$/, "mirror, next");
assert.match(act(() => { midi(0x90, pad(0, 6), 90); midi(0x80, pad(0, 6), 0); }), /:set mode 1$/, "merge, next");
assert.doesNotMatch(act(() => { midi(0x90, pad(0, 7), 90); midi(0x80, pad(0, 7), 0); }), /:show/, "the next show pad doesn't start one");
assert.ok(shows("VJ: Shift+Loop"), screen.join(" / "));
assert.match(act(() => { midi(0x90, pad(1, 2), 90); midi(0x80, pad(1, 2), 0); }), /:snap load 2$/, "a saved look is recalled");
assert.doesNotMatch(act(() => { midi(0x90, pad(1, 1), 90); midi(0x80, pad(1, 1), 0); }), /snap/, "an empty one isn't");
assert.ok(shows("Look 2 empty"), screen.join(" / "));
assert.match(act(() => { cc(49, 127); midi(0x90, pad(1, 4), 90); midi(0x80, pad(1, 4), 0); cc(49, 0); }), /:snap save 4$/, "Shift + pad saves");
run(400);
assert.equal(leds[pad(1, 4)], F_LOOK, "and lights it");
// a hold doesn't stay on across a mode: Left while holding blackout lets it go
act(() => midi(0x90, pad(0, 0), 90));
assert.match(act(() => press(62)), /:fx black 0$/, "the hold ends with the mode");
midi(0x80, pad(0, 0), 0);
assert.ok(shows("Pads: Play"), screen.join(" / "));
// Left from Play wraps round to Strobe, once it is unlocked: a speed each on the top row, on while held; its colours; its shapes and patterns; the knobs its own
run(1700);
{
    const was = infoReading, sbNow = () => JSON.parse(vm.runInContext("JSON.stringify(sb)", ctx)), hold = (r, c) => midi(0x90, pad(r, c), 90), up = (r, c) => midi(0x80, pad(r, c), 0);
    const tap = (r, c) => act(() => { hold(r, c); up(r, c); });
    const bpm = vm.runInContext("meter.bpm", ctx);
    // unlocked in the options
    act(() => { for (let i = 0; i < 5; i++) press(50); cc(14, 1); press(3); });
    assert.ok(shows("Fast strobe?") && !sbNow().fast, screen.join(" / "));
    assert.match(act(() => press(3)), /:strobe fast 1$/);
    act(() => press(50));
    act(() => press(62));
    assert.ok(shows("Pads: Strobe") && shows("Top: hold to strobe") && shows("Knobs: fine tuning"), "the legend: " + screen.join(" / "));
    run(200);
    assert.deepEqual([[3, 0], [3, 3], [3, 6], [3, 7], [2, 0], [2, 1], [2, 6], [1, 0], [1, 5], [1, 6], [1, 7]].map(x => leds[pad(...x)]),
        [118, 120, 118, 118, 120, dark(HUES[0]), 0, F_SHAPE, dark(F_SHAPE), dark(F_SCENE), dark(F_SCENE)], "8th triplets, white and whole are picked, no pattern");
    assert.match(act(() => hold(3, 0)), /:strobe rate 0;\d+:fx strobe 1$/);
    assert.ok(shows("Strobe") && shows("Safe: 3/s at most") && shows("White, whole") && shows("Steady") && shows("STROBE") && !shows("Hold: rows"), "its screen: " + screen.join(" / "));
    assert.ok(rects.some(r => r[4] === 1 && r[0] === 0 && r[1] === 55 && r[3] === 9), "STRB lit");
    assert.match(act(() => up(3, 0)), /:fx strobe 0$/);
    assert.match(tap(3, 7), /:strobe rate 7;\d+:fx strobe 1;\d+:fx strobe 0$/, "Hz");
    assert.ok(shows("By Hz") && shows("10.0/s"), screen.join(" / "));
    assert.match(act(() => { midi(0x90, 1, 127); cc(72, 127); cc(72, 127); }), /:strobe hz 98$/, "a tenth a click");
    assert.ok(shows("2 Hz") && shows("9.8 a second"), "the knob: " + screen.join(" / "));
    midi(0x80, 1, 0);
    assert.match(tap(3, 4), /:strobe rate 4;/);
    assert.ok(shows("1/16 notes") && shows(Math.round(4 * bpm / 60) + "/s"), screen.join(" / "));
    // rolling a finger from one speed to the next: on all the while
    run(2100);
    assert.match(act(() => hold(3, 4)), /:strobe rate 4;\d+:fx strobe 1$/);
    assert.match(act(() => hold(3, 6)), /:strobe rate 6;\d+:fx strobe 1$/);
    assert.match(act(() => up(3, 6)), /:strobe rate 4$/, "back to the one still held, not off");
    assert.ok(vm.runInContext("fxHeld(1, Date.now())", ctx));
    assert.match(act(() => cc(14, 1)), /:strobe rate 5$/, "the jog, while it strobes");
    assert.match(act(() => up(3, 4)), /:fx strobe 0$/);
    assert.match(act(() => cc(14, 127)), /:strobe rate 4$/, "and with nothing held, here");
    // a colour held: the strobe alone, no visuals; over to another colour, and a speed meanwhile; then the visuals back with the speed still held
    run(2100);
    assert.match(act(() => hold(2, 1)), /:strobe colour 1;\d+:fx strobe 2$/);
    assert.ok(shows("Red only, no visuals") && rects.some(r => r[4] === 1 && r[0] === 0 && r[1] === 55 && r[3] === 9), "its screen, STRB lit: " + screen.join(" / "));
    assert.match(act(() => hold(2, 4)), /:strobe colour 4;\d+:fx strobe 2$/);
    assert.match(act(() => up(2, 4)), /:strobe colour 1$/, "back to the one still held, with no gap");
    assert.match(act(() => hold(3, 3)), /:strobe rate 3;\d+:fx strobe 2$/, "still alone");
    assert.match(act(() => up(2, 1)), /:strobe rate 3;\d+:fx strobe 1$/, "the visuals back");
    assert.ok(shows("Red, whole"), screen.join(" / "));
    assert.match(act(() => { hold(2, 2); up(2, 2); }), /:strobe colour 2$/, "while it strobes, a colour is only its colour");
    assert.match(act(() => up(3, 3)), /:fx strobe 0$/);
    assert.match(tap(3, 4), /:strobe rate 4;/);
    // the rest of it
    assert.match(tap(2, 7), /:strobe colour 7;\d+:fx strobe 2;\d+:fx strobe 0$/, "a flick");
    assert.match(tap(1, 2), /:strobe shape 2$/);
    assert.match(tap(1, 5), /:strobe shape 5$/);
    assert.ok(shows("Rainbow, stop motion"), screen.join(" / "));
    assert.match(tap(1, 2), /:strobe shape 2$/);
    assert.match(tap(1, 7), /:strobe pattern 2$/);
    assert.match(tap(1, 7), /:strobe pattern 0$/, "the lit one again: steady");
    assert.match(tap(1, 6), /:strobe pattern 1$/);
    assert.ok(shows("Rainbow, squares") && shows("Bursts"), screen.join(" / "));
    run(200);
    const seen = new Set();
    for (let i = 0; i < 30; i++) { run(100); seen.add(leds[pad(2, 7)]); }
    assert.equal(seen.size, 5, "the last one goes through the colours: " + [...seen]);
    assert.ok(leds[pad(1, 2)] === F_SHAPE && leds[pad(1, 0)] === dark(F_SHAPE) && leds[pad(3, 4)] === 120 && leds[pad(3, 5)] === 118 && leds[pad(2, 0)] === 119);
    assert.deepEqual([1, 3, 4, 7].map(n => buttons[71 + n]), [118, F_SHAPE, F_SCENE, 0], "the knobs have their pads' colours; the last does nothing");
    for (const [n, what, want] of [[0, "1 Speed", /rate 5$/], [2, "3 Colour", /colour 6$/], [3, "4 Shape", /shape 3$/], [4, "5 Pattern", /pattern 2$/], [5, "6 Brightness", /level 99$/], [6, "7 Flash length", /length 34$/]]) {
        const down = n === 2 || n > 4, l = act(() => { midi(0x90, n, 127); for (let i = 0; i < (n < 5 ? 4 : 1); i++) cc(71 + n, down ? 127 : 1); });
        assert.match(l, want, what);
        assert.ok(shows(what), screen.join(" / "));
        midi(0x80, n, 0); run(900);
    }
    assert.equal(act(() => { midi(0x90, 7, 127); cc(78, 1); midi(0x80, 7, 0); }), "", "knob 8: nothing");
    assert.match(act(() => { cc(72, 5); cc(72, 5); }), /:strobe hz 148$/, "Hz, faster when it is spun; and it is what plays");
    assert.equal(sbNow().rate, 7);
    assert.match(act(() => { for (let i = 0; i < 20; i++) cc(72, 5); }), /:strobe hz 250$/, "to 25");
    assert.match(act(() => cc(14, 127)), /:strobe hz 245$/, "the jog, half a one");
    assert.match(act(() => { cc(49, 127); cc(77, 1); cc(49, 0); }), /:set trails 31$/, "Shift: the mixer's knobs");
    // the service's word, once ours has settled; and Menu, Back
    infoReading = "0||http://192.168.1.2:8090||200|0|0|0.5||0,1,0,0,0,60,30,0,0,0,0,0,0,0,0,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,0,2,30,3,1,0,35,50,1|1|0|-1||";
    run(3000);
    assert.ok(shows("1/8 notes") && shows("Green, sides") && shows("50%"), "as the phone page set it: " + screen.join(" / "));
    act(() => press(50));
    assert.ok(!shows("Hold: rows 1, 2") && vm.runInContext("showTV", ctx));
    act(() => { cc(51, 127); cc(51, 0); });
    act(() => tap(1, 0));
    act(() => { cc(51, 127); cc(51, 0); });
    assert.ok(shows("TinyVisuals"), "Back: the main screen: " + screen.join(" / "));
    // held as the mode changes: off
    act(() => hold(3, 0));
    assert.match(act(() => press(62)), /:fx strobe 0$/, "the hold ends with the mode");
    up(3, 0);
    act(() => press(63));
    assert.ok(shows("Pads: Strobe"), screen.join(" / "));
    // locked on the phone page: its pads are gone at once, and what they held
    infoReading = infoReading.replace("50,1|", "50,0|");
    run(3000);
    act(() => {});
    assert.ok(shows("Pads: Play") && vm.runInContext("padMode", ctx) === 0, "back to Play: " + screen.join(" / "));
    // locked in the options: the same, and the options stay
    vm.runInContext("sb.fast = 1; lookHold = Date.now() + 9000", ctx);
    act(() => press(62));
    assert.match(act(() => { hold(3, 2); for (let i = 0; i < 5; i++) press(50); cc(14, 1); press(3); run(20); }), /:strobe fast 0;.*:fx strobe 0$/, "what was held ends too");
    assert.ok(shows("Options") && shows("Strobe: safe") && vm.runInContext("padMode", ctx) === 0, screen.join(" / "));
    up(3, 2);
    act(() => press(50));
    infoReading = was;
    vm.runInContext("sb = { rate: 0, hz: 100, colour: 0, shape: 0, pattern: 0, length: 35, level: 100, fast: 0 }", ctx);
    run(9000);
    act(() => press(62));
}
// then Effects: a column each, stronger the higher the pad, on while held
run(200);
assert.ok(shows("Hold: 8 effects") && shows("Higher: stronger"), "the legend: " + screen.join(" / "));
run(200);
assert.ok(leds[pad(3, 1)] === HUES[1] && leds[pad(2, 1)] === dark(HUES[1]) && leds[pad(1, 1)] === veryDark(HUES[1]), "brighter where it is stronger");
assert.match(act(() => midi(0x90, pad(1, 2), 90)), /:pfx 2 1$/, "Pixels, light");
assert.ok(shows("Pixels light"), screen.join(" / "));
assert.match(act(() => midi(0x90, pad(3, 2), 90)), /:pfx 2 3$/, "and full over it");
assert.match(act(() => midi(0x80, pad(3, 2), 0)), /:pfx 2 1$/, "let go: the one still held");
assert.match(act(() => midi(0x80, pad(1, 2), 0)), /:pfx 2 0$/, "and off");
assert.match(act(() => { midi(0x90, pad(0, 2), 90); midi(0x80, pad(0, 2), 0); }), /:fx freeze 0$/, "the bottom row as ever");
act(() => midi(0x90, pad(2, 7), 90));
// then Virtual VJ, which doesn't start a show by itself (the service says none is on, now)
{ const l = act(() => press(62)); assert.match(l, /:pfx 7 0$/, "a held effect ends with the mode: " + l); assert.doesNotMatch(l, /:show/); }
midi(0x80, pad(2, 7), 0);
assert.doesNotMatch(ctl().at(-1) || "", /:show/, "Virtual VJ doesn't switch a show on");
assert.ok(shows("Top: VJ style, 6: off") && shows("Bottom: FX, cut, fade"), "the legend: " + screen.join(" / "));
run(8000);
assert.ok(shows("Top: VJ style") && shows("Back: main screen"), "and it stays: " + screen.join(" / "));
press(51); run(50);
assert.ok(shows("120bpm") && !shows("Top: VJ style"), "Back: the main screen: " + screen.join(" / "));
assert.ok(ctl().some(l => /:move \d+ [01] 1(;|$)/.test(l)), "the service is told the show may play the pads (Virtual VJ mode): " + ctl());
infoReading = "0||http://192.168.1.2:8090||200|0|0|0.5||0,1,0,0,0,60,30,0,1,0,2,5";
run(1700);
run(200);
assert.equal(leds[pad(3, 0)], F_VJ, "the show that's on is pink, bright");
assert.equal(leds[pad(3, 1)], dark(F_VJ));
assert.equal(leds[pad(3, 4)], dark(F_VJ), "Chill");
assert.equal(leds[pad(3, 5)], 119, "off is grey");
assert.equal(leds[pad(2, 2)], F_VJ, "the pad playing so far (2 of 3)");
assert.equal(leds[pad(2, 3)], veryDark(F_VJ));
assert.match(act(() => { midi(0x90, pad(3, 2), 90); midi(0x80, pad(3, 2), 0); }), /:show 3$/, "pick Rave");
assert.match(act(() => { midi(0x90, pad(2, 3), 90); midi(0x80, pad(2, 3), 0); }), /:vhits 3$/, "a lot of pad playing");
{   // the show's strokes run along this mode's one row of hits, whichever rows they go over
    const at = vm.runInContext("Date.now()", ctx), was = vm.runInContext("padUp.slice()", ctx);
    vm.runInContext(`autoPads.push({ at: ${at + 50}, i: 26 }, { at: ${at + 90}, i: 3 })`, ctx);
    run(300);
    const moved = [...vm.runInContext("padUp", ctx)].map((v, i) => v !== was[i] ? i : -1).filter(i => i >= 0);
    assert.deepEqual(moved, [10, 11], "along the third row: " + moved);
}
assert.match(act(() => { midi(0x90, pad(3, 4), 90); midi(0x80, pad(3, 4), 0); }), /:show 5$/, "pick Chill");
assert.match(act(() => { midi(0x90, pad(3, 5), 90); midi(0x80, pad(3, 5), 0); }), /:show 0$/, "show off");
assert.match(act(() => { midi(0x90, pad(1, 3), 90); midi(0x80, pad(1, 3), 0); }), /burst 3 1 90 1;\d+:pad 11 0$/, "the third row is still hits");
assert.match(act(() => midi(0x90, pad(0, 0), 90)), /:fx black 1$/, "the bottom row is the effects here too");
assert.match(act(() => midi(0x80, pad(0, 0), 0)), /:fx black 0$/);
assert.match(act(() => { midi(0x90, pad(0, 3), 90); midi(0x80, pad(0, 3), 0); }), /:cut$/);
assert.doesNotMatch(act(() => { midi(0x90, pad(0, 7), 90); midi(0x80, pad(0, 7), 0); }), /:show/, "next show: not from off");
assert.match(act(() => { midi(0x90, pad(3, 1), 90); midi(0x80, pad(3, 1), 0); }), /:show 2$/, "pick House");
assert.match(act(() => { midi(0x90, pad(0, 7), 90); midi(0x80, pad(0, 7), 0); }), /:show 3$/, "next show, while one is on");
assert.match(act(() => press(62)), /:show 0$|$/);
act(() => press(62));                                              // MilkDrop, Scenes, Play
act(() => press(62));
assert.ok(ctl().some(l => /:move \d+ [01] 1(;|$)/.test(l)), "and in Play: " + ctl());
run(100);
assert.ok(shows("Pads: Play"), screen.join(" / "));
{   // the MilkDrop pads: a kind each, back and next, the player's own; the list on the screen goes along with the TV
    const was = infoReading, kinds = [...vm.runInContext("MILK_KINDS", ctx)], names = [...vm.runInContext("MILK_NAMES", ctx)], blue = 16;
    const id = row => parseInt(names[row], 16), on = (held, now, pads = [], a = 22) => {
        infoReading = `0||http://192.168.1.2:8090||200|0|0|0.5||${a},1,0,0,0,60,30,0,0,0,0,0,0,0,0,${held},${now},${Array.from({ length: 8 }, (_, i) => pads[i] ?? -1)}|1|0|-1||`;
        run(2100);
    };
    const tap = (r, c, shift) => act(() => { if (shift) cc(49, 127); midi(0x90, pad(r, c), 90); run(40); midi(0x80, pad(r, c), 0); if (shift) cc(49, 0); });
    const inList = row => vm.runInContext("showMilk && milkCur", ctx) === row + 1 && shows("Click: play on TV");     // (its name runs along)
    act(() => { press(63); press(63); });
    assert.ok(shows("Pads: MilkDrop") && shows("First 10: a kind each"), screen.join(" / "));
    on(-1, id(3));
    run(400);
    assert.deepEqual([[3, 0], [3, 1], [2, 1], [2, 2], [2, 3], [2, 6], [2, 7], [1, 0], [0, 0]].map(x => leds[pad(...x)]),
        [120, dark(3), dark(vm.runInContext("HUES[5]", ctx)), 118, 0, blue, blue, vm.runInContext("veryDark(FAMILY.look)", ctx), 0], "the kind on the TV is white");
    assert.match(tap(3, 2), /:milkgo fractal$/, "the third kind");
    on(id(kinds[2][1] + 5), id(3));
    assert.ok(inList(kinds[2][1] + 5) && shows("Fractal") && leds[pad(3, 2)] === 120 && leds[pad(3, 0)] === dark(1), "the list is at the one it got: " + screen.join(" / "));
    assert.match(tap(2, 1), /:milkgo waveform$/, "the tenth kind, on the second row");
    assert.match(tap(2, 2), /:milkgo any$/);
    assert.match(tap(2, 6), /:milkgo back$/);
    assert.match(tap(2, 7), /:milkgo next$/);
    assert.equal(tap(2, 4), "", "nothing there");
    // the jog: the list, with no Shift; it stays where it was turned to for a while, then goes along again
    press(51); run(60);
    assert.ok(shows("TinyVisuals"), "Back closes the list");
    assert.equal(act(() => cc(14, 1)), "", "the jog isn't the lead here");
    assert.ok(inList(kinds[2][1] + 6), screen.join(" / "));
    on(id(9), id(9));
    assert.ok(inList(kinds[2][1] + 6), "turned: it stays");
    run(4000);
    assert.ok(inList(9), "and later goes along with the TV");
    cc(14, 1); cc(14, 1);
    assert.match(act(() => press(3)), new RegExp(":milk " + names[11].slice(0, 6) + "$"), "a click plays the one picked");
    on(id(11), id(11));
    assert.ok(inList(11), "and the list stays open");
    // the third row
    assert.match(tap(1, 2), /:milkpad save 2$/, "an empty pad saves the one on the TV");
    assert.ok(shows("Saved on this pad") && leds[pad(1, 2)] === 120, screen.join(" / "));
    on(id(11), id(11), [-1, -1, id(11), id(40)]);
    assert.deepEqual([2, 3, 4].map(c => leds[pad(1, c)]), [120, F_LOOK, vm.runInContext("veryDark(FAMILY.look)", ctx)], "the one on is white");
    assert.match(tap(1, 3), /:milkpad play 3$/);
    assert.ok(inList(40), "the list goes to it: " + screen.join(" / "));
    assert.match(tap(1, 3, true), /:milkpad save 3$/, "Shift: saved over");
    on(-1, -1, [], 0);
    assert.equal(tap(1, 5), "", "nothing on the TV to save");
    assert.ok(shows("No preset on the TV"), screen.join(" / "));
    assert.match(tap(3, 0), /:milkgo dancer$/);
    assert.ok(shows("On the next bar"), "another scene is on: MilkDrop comes in");
    assert.match(tap(0, 3), /:cut$/, "the bottom row is as in the others");
    // Shift: lined up for the phone's preview, and Fade or Cut plays it
    const cued = (scene, milk) => { infoReading = `0||http://192.168.1.2:8090||200|0|0|0.5||0,1,0,0,0,60,30,0,0,0,0,0,0,0,0,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,${scene},${milk}|1|0|-1||`; };
    cued(22, id(50));
    assert.match(tap(3, 2, true), /:cue kind fractal$/);
    run(400);
    assert.ok(shows("Next: ") && shows(names[50].slice(7, 15)), "its name, when the service has picked: " + screen.join(" / "));
    assert.deepEqual([3, 4].map(c => leds[pad(0, c)]), [F_CUT, F_CUT], "Cut and Fade light up");
    assert.match(tap(2, 7, true), /:cue kind next$/);
    assert.match(tap(2, 2, true), /:cue kind any$/);
    assert.match(tap(0, 4), /:auto$/, "Fade plays it");
    assert.ok(shows("On the next bar"), screen.join(" / "));
    press(51); run(3000);
    assert.ok(shows("TinyVisuals") && shows("Next: "), "the main screen says it too: " + screen.join(" / "));
    act(() => press(62));
    assert.match(tap(3, 1, true), /:cue scene 1$/, "a scene");
    assert.match(tap(3, 0, true), /:cue kind any$/, "MilkDrop's pad: a preset");
    assert.match(tap(0, 3, true), /:cue off$/, "Shift + Cut drops it");
    cued(-1, -1);
    run(1500);
    assert.deepEqual([3, 4].map(c => leds[pad(0, c)]), [dark(F_CUT), dark(F_CUT)]);
    assert.match(tap(0, 3, true), /:cut$/, "with nothing lined up it cuts");
    on(-1, -1, [], 0);
    act(() => press(63));
    // Menu goes on from its list, and a change of mode closes it
    tap(3, 0); press(50); run(60);
    assert.ok(vm.runInContext("showTV && !showMilk", ctx));
    press(51); run(60);
    tap(3, 0);
    act(() => { press(62); });
    assert.ok(shows("Pads: Scenes") && !vm.runInContext("showMilk", ctx), screen.join(" / "));
    act(() => press(62));
    infoReading = was;
    run(2100);
}
{   // the buttons in use glow (white lights: how bright, not a colour), the knobs have the pads' colours; Shift shows what it changes
    const lit = (...n) => n.map(x => buttons[x]), was = infoReading;
    run(400);
    assert.deepEqual(lit(49, 50, 51, 58, 62, 63), [64, 64, 64, 124, 64, 64], "Shift, Menu, Back and the arrows can be found in the dark; Loop is bright: a VJ to stop");
    assert.deepEqual(lit(71, 72, 73, 74, 75, 78), [F_SCENE, dark(F_SCENE), F_CUT, F_SHAPE, 118, F_SHAPE], "scene A, on the TV, bright");
    cc(49, 127); run(60);
    assert.deepEqual(lit(49, 50, 51, 58, 62, 63), [124, 124, 124, 124, 16, 16], "Shift held: with Menu, Back and Loop it does something else");
    assert.deepEqual(lit(73, 76, 71), [120, 120, 119], "and with knobs 3 and 6");
    cc(49, 0); run(60);
    press(63); run(60); cc(49, 127); run(60);
    assert.deepEqual(lit(62, 63), [124, 124], "and in Scenes with the arrows");
    cc(49, 0); press(62); run(60);
    assert.deepEqual(lit(49, 58, 73), [64, 124, F_CUT], "let go");
    midi(0x90, 4, 127); run(60);
    assert.equal(buttons[75], 120, "a touched knob is white");
    midi(0x80, 4, 0); press(50); run(60);
    assert.equal(buttons[50], 124, "Menu, while its list is open");
    vm.runInContext("closeScreens(); info.webs = []; castHold = 1e15", ctx); run(60);
    assert.deepEqual(lit(50, 54, 55), [64, 0, 0], "no videos: Up and Down dark");
    vm.runInContext("info.webs = ['a']", ctx); run(60);
    assert.deepEqual(lit(54, 55), [64, 64]);
    vm.runInContext("castHold = 0; look.xf = 100; lookHold = 1e15", ctx); run(60);
    assert.deepEqual(lit(71, 72), [dark(F_SCENE), F_SCENE], "scene B on the TV");
    vm.runInContext("look.xf = 0; lookHold = 0", ctx);
    for (const k in buttons) buttons[k] = -1;        // something else drew over them
    run(4300);
    assert.deepEqual(lit(49, 73), [64, F_CUT], "put right again within a few seconds");
    infoReading = was;
}
infoReading = "0||http://192.168.1.2:8090||200|0|0|0.5||0,1,0,0,0,60,30,0,0,0,2,0";
run(1700);

// Back: a tap closes what is open and never leaves; held, it goes back to Move as it is let go
{
    let left = 0;
    ctx.host_suspend_overtake = () => left++;
    press(50); run(100);
    press(63); run(100);
    assert.ok(shows("Pads: Scenes") && !vm.runInContext("showTV", ctx), "a change of mode shows what the pads do, over a list too: " + screen.join(" / "));
    press(62); run(100);
    assert.ok(shows("Tap a pad: TV reacts"), screen.join(" / "));
    press(50); run(100);
    assert.ok(!shows("Pads: Play") && vm.runInContext("showTV", ctx), "Menu: the TVs");
    press(51); run(100);
    assert.ok(!vm.runInContext("showTV", ctx) && left === 0, "Back closes the list");
    for (let i = 0; i < 5; i++) { press(51); run(60); }
    assert.equal(left, 0, "taps don't leave");
    assert.ok(shows("Hold: back to Move"), screen.join(" / "));
    cc(51, 127); run(600); cc(51, 0); run(20);
    assert.equal(left, 0, "nor a press that is a little long");
    cc(51, 127); run(800);
    assert.ok(shows("Let go: Move") && left === 0, screen.join(" / "));
    cc(51, 0); run(50);
    assert.equal(left, 1, "held and let go: Move");
    assert.ok(!shows("Let go"), "and the line is gone: " + screen.join(" / "));
    const caps = JSON.parse(fs.readFileSync(new URL("../module.json", import.meta.url), "utf8")).capabilities;
    assert.ok(caps.suspend_self_managed && caps.suspend_keeps_js, "the host leaves Back to us");
}

// the screen reader: each screen and what is picked on it, a turned knob once where it stops, never the address
{
    const heard = f => { run(400); said.length = 0; f(); run(400); return said.join(" | "); };
    vm.runInContext("closeScreens(); legend = false; padMode = 0; look.show = 0; noflash = 0; info.cast = CAST.off;", ctx);
    infoReading = "0||http://192.168.1.2:8090||210|0|0|0.5||0,1,40,0,0,60,30,0,0,0,0,0,0,0,0|1|0|-1||One;Two";
    run(3000);
    assert.equal(heard(() => {}), "", "nothing changes, nothing is said");
    assert.equal(heard(() => { for (let i = 0; i < 10; i++) { cc(71 + 5, 1); run(20); } }), "Energy: 70%", "a knob: once, where it stops");
    assert.match(heard(() => press(63)), /^Scenes\. Top two rows: scenes 1 to 16\..*Bottom row: blackout/, "the pads' mode");
    assert.equal(heard(() => { midi(0x90, 93, 100); midi(0x80, 93, 0); }), "Next bar: Acid '89", "a scene, by its whole name");
    assert.match(heard(() => press(63)), /^MilkDrop\. Top row, then the second: Dancer, Drawing, .*Waveform\. Tap one for another/);
    assert.match(heard(() => press(63)), /^Virtual VJ\. Top row: Techno, House, Rave, Rock, Chill, off\./);
    assert.match(heard(() => press(63)), /^Effects\. .*Columns: Echo, Zoom/);
    vm.runInContext("sb.fast = 1; lookHold = Date.now() + 60000", ctx);
    assert.match(heard(() => press(63)), /^Strobe\. Top row: hold to strobe.*Rainbow\. Third row: Whole/);
    assert.match(heard(() => { midi(0x90, pad(2, 4), 90); midi(0x80, pad(2, 4), 0); }), /Colour: Blue/);
    assert.match(heard(() => { midi(0x90, pad(1, 4), 90); midi(0x80, pad(1, 4), 0); }), /Shape: Black and white/);
    press(63);
    assert.equal(heard(() => press(51)), "TinyVisuals, main screen. TV: off. Menu: pick one", "Back: the main screen");
    assert.match(heard(() => press(50)), /^Visuals on a TV\. /);
    assert.match(heard(() => press(50)), /^MilkDrop presets\. /);
    const names = vm.runInContext("MILK_NAMES", ctx);
    vm.runInContext("milkCur = 0", ctx);
    assert.equal(heard(() => cc(14, 1)), vm.runInContext("MILK_KINDS[0][0]", ctx) + ". " + names[0].slice(7), "the preset picked, and the kind that starts there");
    assert.equal(heard(() => cc(14, 1)), names[1].slice(7), "the next: its name alone");
    assert.match(heard(() => press(50)), /^Web Video\. One/);
    assert.equal(heard(() => cc(14, 1)), "Two");
    assert.equal(heard(() => press(50)), "QR code of the phone page", "not where it is");
    assert.equal(heard(() => press(50)), "Options. No flashing: off");
    assert.equal(heard(() => press(3)), "No flashing: on");
    press(3); press(50);
    vm.runInContext("vjLast = 0; look.show = 0; lookHold = Date.now() + 60000", ctx);
    assert.equal(heard(() => press(58)), "VJ: Shift+Loop", "a button's own words");
    press(63); run(400);
    assert.equal(heard(() => press(58)), "VJ: Shift+Loop", "and not the main screen it goes back to, over them");
    press(62); press(51);
    assert.match(heard(() => vm.runInContext("setShow(1, Date.now())", ctx)), /^VJ: Techno\. It runs the mixer/);
    said.length = 0;
}

// the help on the Move (Schwung's viewer): `children` at the top; its lines are never wrapped, so 20 letters or
// their width (its font: the widest are 6 dots with the gap, narrow ones less; from dot 4 of 128), plain ASCII
{
    const help = JSON.parse(fs.readFileSync(new URL("../src/help.json", import.meta.url), "utf8"));
    const dots = t => [...t].reduce((n, c) => n + (/[.,:;'!|il]/.test(c) ? 4 : 6), 0);
    const walk = (n, at) => {
        assert.ok(n.title && n.title.length <= 18, at + " has a short title: " + n.title);
        assert.ok(!n.lines !== !n.children, at + "/" + n.title + " has lines or children");
        for (const l of n.lines || []) assert.ok(/^[ -~]*$/.test(l) && 4 + dots(l) <= 128, `help: "${l}" is too long, or not ASCII`);
        for (const c of n.children || []) walk(c, at + "/" + n.title);
    };
    assert.ok(Array.isArray(help.children) && help.children.length);
    walk(help, "");
    const all = JSON.stringify(help);
    for (const n of vm.runInContext("EFFECTS.concat(SHOWS.slice(1))", ctx)) assert.ok(all.includes(n), "the help names " + n);
}

// parked behind Move: no screen and no LEDs, but Move's transport still goes to the service
ctx.overtakeParked = true;
screen = ["(parked)"];
for (const k in leds) delete leds[k];
for (const k in buttons) delete buttons[k];
clear();
moveInfo = { valid: true, tsUpper: 3, playing: 0 };
run(300, 16);
assert.deepEqual(screen, ["(parked)"], "nothing drawn while parked");
assert.equal(Object.keys(leds).length + Object.keys(buttons).length, 0, "no LEDs while parked");
assert.equal(said.length, 0, "nor said: " + said);
assert.ok(ctl().some(l => l.includes(":move 3 0")), "the transport goes on: " + ctl());
ctx.overtakeParked = false;
ctx.onResume();
run(200);
assert.ok(Object.keys(leds).length >= 16 && buttons[49] === 64 && buttons[71], "LEDs come back on resume, the buttons' too");
run(200);
assert.match(said[0] || "", /^TinyVisuals, main screen/, "and it says where we are");

// while it strobes, the Move's screen flashes as fast as the TV's, on the same beats: the lamp, the pad's message, a bar on the Strobe screen
{
    const was = infoReading, wasMeter = meterReading, mode = vm.runInContext("padMode", ctx), ack = meterReading.split(" ").at(-1);
    const set = (strobe, heard = 0, fx = 2) => { infoReading = "0||http://192.168.1.2:8090||200|0|0|0.5||0,1,0,0,0,60,30,0,0,0,0,0,0,0,0" + ",-1".repeat(12) + `,${fx},${strobe},0,${heard}|1|0|-1||`; };
    const LAMP = r => r[1] === 46 && r[3] === 9 && r[0] > 80 && r[4] === 1, BOX = r => r[1] === 22 && r[3] === 16 && r[4] === 1, BAR = r => r[1] === 55 && r[2] === 128 && r[4] === 1;
    // holds the Strobe pad ms long at bpm (0: Move stopped), and says when what is asked for lit, and for how long
    const strobing = (strobe, ms, bpm, sees, o = {}) => {
        set("0,100,0,0,0,35,100,0", o.heard, 0);
        run(3000);
        set(strobe, o.heard, o.fx);
        const t0 = now, tell = () => { meterReading = `200 50 10 3 30 ${bpm ? ((now - t0) * bpm / 60000).toFixed(3) : "-1.000"} ${(bpm || 120).toFixed(2)} 40 ${ack}`; };
        for (let t = 0; t < 700; t += 2) { tell(); run(2); }
        vm.runInContext(`padMode = ${o.mode ?? 1}; legend = false; dirty = true`, ctx);      // (the Strobe pads only once it is unlocked)
        midi(0x90, o.pad ?? pad(0, 1), 90);
        const from = now, seen = [];
        let on = false, long = 0;
        for (let t = 0; t < ms; t += 2) {
            tell(); run(2);
            const l = rects.some(sees);
            if (l && !on) seen.push((now - t0) * (bpm || 120) / 60000);
            if (l) long += 2;
            on = l;
        }
        midi(0x80, o.pad ?? pad(0, 1), 0);
        run(60);
        assert.ok(!rects.some(sees), "let go: it stops");
        return { n: seen.length, seen, long, from };
    };
    const near = (got, want, what) => assert.ok(Math.abs(got - want) <= 1, `${what}: ${got} flashes, not ${want}`);
    const F = (rate, o = {}) => [rate, o.hz ?? 100, 0, 0, o.pattern ?? 0, 35, 100, 1].join(",");
    let r = strobing(F(1), 4000, 120, LAMP);
    near(r.n, 8, "quarters at 120");
    assert.ok(r.seen.slice(1).every(b => Math.abs(b - Math.round(b)) < 0.03), "on the beat: " + r.seen.map(b => b.toFixed(2)));
    near(strobing(F(3), 4000, 120, LAMP).n, 24, "eighth triplets, 6 a second");
    r = strobing(F(7, { hz: 250 }), 2000, 120, LAMP);
    near(r.n, 50, "25 a second, all of them");
    assert.ok(r.long > 800 && r.long < 1200, "half on, half off: " + r.long);
    near(strobing(F(6), 2000, 180, LAMP).n, 48, "32nds at 180");
    near(strobing(F(6), 2000, 200, LAMP).n, 40, "at 200 they are too fast: 16th triplets, as on the TV");
    near(strobing(F(2, { pattern: 1 }), 4000, 120, LAMP).n, 8, "bursts: every other beat");
    r = strobing(F(4, { pattern: 2 }), 4000, 120, LAMP);
    assert.ok(r.seen.filter(b => b < r.seen[0] + 2).length < r.seen.filter(b => b > r.seen[0] + 4).length / 2, "a build: " + r.seen.map(b => b.toFixed(1)));
    near(strobing("0,100,0,0,0,35,100,0", 4000, 120, LAMP).n, 8, "safe: a beat each");
    near(strobing("0,100,0,0,0,35,100,0", 4000, 170, LAMP).n, 11, "safe, faster: never over 3 a second");
    near(strobing("0,100,0,0,0,35,100,0", 4000, 200, LAMP).n, 7, "safe, faster than that: every other beat");
    near(strobing(F(2), 4000, 0, LAMP, { heard: 90 }).n, 12, "Move stopped: by the tempo heard in the music");
    near(strobing(F(3), 2000, 120, BOX).n, 12, "the pad's message, as long as it is held");
    near(strobing(F(3), 2000, 120, BAR, { mode: 5, pad: pad(3, 3) }).n, 12, "the Strobe screen's bar");
    // from the phone: the lamp; and nothing after the service has ended the hold
    set("0,100,0,0,0,35,100,0", 0, 0); run(3000);
    vm.runInContext("closeScreens(); legend = false; padMode = 1; dirty = true", ctx);
    set(F(7, { hz: 100 })); run(700);
    let flips = 0, last = false;
    for (let t = 0; t < 1000; t += 2) { run(2); const l = rects.some(LAMP); if (l && !last) flips++; last = l; }
    near(flips, 10, "held on the phone");
    set(F(7, { hz: 100 }), 0, 0); run(700);
    for (let t = 0; t < 500; t += 2) { run(2); assert.ok(!rects.some(LAMP), "over"); }
    infoReading = was;
    meterReading = wasMeter;
    vm.runInContext(`sb = { rate: 0, hz: 100, colour: 0, shape: 0, pattern: 0, length: 35, level: 100, fast: 0 }; padMode = ${mode}`, ctx);
    run(3000);
}
{   // the line input instead of the mix: from the options; the main screen says so, and what comes in with no cable
    let cable = true, bridge = "0";
    ctx.host_line_in_connected = () => cable;
    ctx.shadow_get_param = (slot, k) => k === "master_fx:resample_bridge" ? bridge : null;
    const was = infoReading, act = f => { clear(); f(); run(60); return ctl().join(";"); };
    vm.runInContext("closeScreens(); notice = null; toastUntil = 0; showOpt = true; optCur = 0; look.show = 0; lookHold = 0; info.flash = false", ctx);
    act(() => { for (let i = 0; i < 4; i++) cc(14, 1); });
    assert.ok(shows("Options 5/6") && shows("Hear: the Move"), screen.join(" / "));
    assert.match(act(() => press(3)), /:listen 1$/);
    assert.ok(shows("Hear: line in") && shows("Hearing: line in"), screen.join(" / "));
    cable = false;
    run(60);
    assert.ok(shows("Hear: mic (no cable)"), screen.join(" / "));
    assert.match(act(() => press(3)), /:listen 0$/);
    assert.ok(shows("Hearing: the Move"), screen.join(" / "));
    bridge = "2";
    assert.match(act(() => press(3)), /:listen 0$/, "Schwung puts its mix there: it can't");
    assert.ok(shows("Can't hear line in") && shows("Resample to Native") && vm.runInContext("listen", ctx) === 0, screen.join(" / "));
    bridge = "0"; cable = true;
    // kept from last time, or picked on the phone: said once, and on the main screen in turn with the show's name
    vm.runInContext("closeScreens(); notice = null; legend = false; showStrobe = false; toastUntil = 0; look.show = 0; lookHold = 0", ctx);
    const f = infoReading.split("|"), l = f[9].split(",");
    while (l.length < 38) l.push(l.length > 14 && l.length < 27 ? "-1" : "0");
    l[8] = "0"; l[38] = "1"; f[6] = "0"; f[9] = l.join(","); infoReading = f.join("|");
    run(1000);
    assert.ok(shows("Hearing: line in"), screen.join(" / "));
    bridge = "2"; vm.runInContext("listen = 0", ctx); clear(); run(700);
    assert.ok(shows("Can't hear line in") && ctl().join(";").includes(":listen 0"), "the phone can't have it either: " + screen.join(" / "));
    bridge = "0"; vm.runInContext("notice = null; lookHold = 0", ctx); run(700);
    assert.ok(shows("Hearing: line in"), screen.join(" / "));
    run(3000);
    assert.ok(shows("Line in") && !shows("TinyVisuals") && !shows("Hearing"), screen.join(" / "));
    l[8] = "1"; f[9] = l.join(","); infoReading = f.join("|");
    const heads = new Set();
    for (let i = 0; i < 80; i++) { run(100); for (const h of ["Line in", "Techno"]) if (shows(h)) heads.add(h); }
    assert.equal(heads.size, 2, "in turn: " + [...heads]);
    infoReading = was;
    vm.runInContext("lookHold = 0; listen = 0", ctx);
    run(600);
}

console.log("ui: ok");

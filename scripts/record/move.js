// Copyright (c) 2026 Mathew Taylor — Licensed under GPL-3.0-only
// The Move, drawn from what Schwung's display server sends (its /stream-auto?v=2: the screen, and surface_live_shm_t:
// every light as it is lit and every control as it is held).
//
// The colour table, the layout of that data and how the lights' animations read are from Schwung's /mirror page
// (schwung-manager/static/mirror.html), under this licence:
//
//   MIT License
//
//   Copyright (c) 2025-2026 Charles Vestal
//
//   Permission is hereby granted, free of charge, to any person obtaining a copy
//   of this software and associated documentation files (the "Software"), to deal
//   in the Software without restriction, including without limitation the rights
//   to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
//   copies of the Software, and to permit persons to whom the Software is
//   furnished to do so, subject to the following conditions:
//
//   The above copyright notice and this permission notice shall be included in all
//   copies or substantial portions of the Software.
//
//   THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
//   IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
//   FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
//   AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
//   LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
//   OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
//   SOFTWARE.
//
//   ---
//
//   ## Fork Provenance
//
//   Schwung (formerly Move Everything) is a ground-up rewrite that began as a fork
//   of [Move Anything](https://github.com/bobbydigitales/move-anything) by Bobby
//   Digitales. The original SPI communication techniques from that project provided
//   the foundation for accessing Move's hardware. Thanks to @talktogreg, @impbox,
//   @deets, and especially @bobbyd for those contributions.
//
//   ---
//
//   This project includes third-party code under various licenses.
//   See THIRD_PARTY_LICENSES.md for details.

const RGB = "000000ff4032800400c93c00ac1f008c5018491804fadc3bffc516b6ff0e79ff1834c2164f8a0462ff55297d53269e7231adff3663fc1a34ff1c0ce61539993937ff5722ff972bff" +
    "852178ff1032ff2bd4a6342199562887670090821f4a8700007f121853b2624bad733a67f8bcafff9b76ffbf5fd9af71fff480bfba69bccc88aeff997cdd9f89b47d80f3ff7acefc" +
    "68a1d3858fc2bbaaf2cdbbe4ef8bb0859d8c6b756e84909b6a707588859d6c6a759d859c746a749c9d8574756a9d8484756a6a6619142108064603002800005d1700200d00470c00" +
    "1c08003b2b141c130a250e050d0602645817201c07664e082119024866051721013066090f2103144d080619021f37010a11002766220c210b143e29081910004d3600180e134566" +
    "061621152764070c200a14660306210b045c03011d0a1c4c040b1e161666070721220d660b04213c1166130521350d3011040f66061421020666115421051b0000005959591a1a1a" +
    "ffffff595959cccccc4040401414140000ff00ff00ff0000";
const LEVEL = [0,2,4,6,8,10,12,14,16,18,20,22,24,26,28,30,32,34,36,38,40,42,44,46,48,50,52,54,56,58,60,62,64,66,68,70,72,74,76,78,80,80,81,81,82,82,83,83,84,85,85,86,86,87,87,88,88,89,90,90,91,91,92,92,93,93,94,94,95,96,96,97,97,98,98,99,99,100,101,101,102,102,103,103,104,104,105,106,106,107,107,108,108,109,109,110,110,111,112,112,113,113,114,114,115,115,116,117,117,118,118,119,119,120,120,121,122,122,123,123,124,124,125,125,126,126,127,127];
const colour = v => v > 0 && v < 128 ? [0, 2, 4].map(k => parseInt(RGB.substr(v * 6 + k, 2), 16)) : null;
const white = v => v > 0 && v < 128 ? [1, 1, 1].map(() => Math.round(LEVEL[v] / 127 * 255)) : null;
const NOTE = 24, NOTE_ANIM = 152, CC = 280, CC_ANIM = 408, SYSEX = 536, DOWN = 1560, PRESS = 1688, HELD = 1816, TURNS = 1944, SIZE = 2232;
const bytes = s => Uint8Array.from(atob(s || ""), c => c.charCodeAt(0));

export const strip = { w: 1280, h: 400 };             // what makeMove().draw() fills

// The front of the Move as Ableton's manual draws it (1.2.1 Controls), in that drawing's own units
export const FRONT = { x: 13, y: 18, w: 1506, h: 705, r: 14 }, SCREEN = { x: 49, y: 63, w: 162, h: 83 };
const K = (strip.h - 20) / FRONT.h;                    // pixels to a unit
export const ROW = [229, 326, 423, 520], COL = i => 353 + 127.3 * i, STEP = i => 321 + 63.65 * i;
const ROUND = [            // the round buttons: their CC, x, y, r
    [51, 82, 423, 33], [50, 169, 423, 33], [85, 82, 634, 33], [86, 169, 634, 33],
    [52, 1363, 229, 33], [118, 1449, 229, 33], [58, 1363, 326, 33], [88, 1449, 326, 33], [119, 1363, 423, 33], [60, 1449, 423, 33], [56, 1363, 520, 33], [49, 1449, 520, 33],
    [62, 1351, 634, 23], [63, 1461, 634, 23], [55, 1406, 605, 23], [54, 1406, 664, 23]];
const GLYPH = {            // what is printed on them, in a 16 x 16 box
    51: "M10 3.5L5.5 8l4.5 4.5", 50: "M2.5 3.5h11M2.5 8h11M2.5 12.5h11", 85: "M4 2.5l10 5.5-10 5.5z", 86: "M8 2.5a5.5 5.5 0 100 11 5.5 5.5 0 000-11",
    52: "M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10", 118: "M8 7a1 1 0 100 2 1 1 0 000-2M8 6.4a1.6 1.6 0 100 3.2 1.6 1.6 0 000-3.2",
    58: "M5 11.5h-.5a3 3 0 01-3-3v-2a3 3 0 013-3h7a3 3 0 013 3v2a3 3 0 01-3 3H8.5M10.5 9l-2.5 2.5L10.5 14", 88: "M3.5 12.5v-9L8 9.5l4.5-6v9", 119: "M3.5 3.5l9 9M12.5 3.5l-9 9",
    60: "M3 7h6v6H3zM7 3h6v6", 56: "M6 3L2.5 6.5 6 10M2.5 6.5H11a2.5 2.5 0 012.5 2.5v2", 49: "M3 8h.1M8 8h.1M13 8h.1", 62: "M10 3.5L5.5 8l4.5 4.5", 63: "M6 3.5L10.5 8 6 12.5", 55: "M8 3v10M3 8h10", 54: "M3 8h10"};
const PRINT = {            // and under the steps
    0: "M4 2.5h5l3 3v8H4z", 1: "M8 2l5 3v6l-5 3-5-3V5zM8 6.8a1.2 1.2 0 100 2.4 1.2 1.2 0 000-2.4", 2: "M4 9.5a2 2 0 100 4 2 2 0 000-4M12 9.5a2 2 0 100 4 2 2 0 000-4M7 2.5a2 2 0 100 4 2 2 0 000-4M7 6.5L5 9.6",
    4: "M8 2a6 6 0 100 12A6 6 0 008 2M8 5v3h3", 5: "M4 5.5a2.5 2.5 0 100 5 2.5 2.5 0 000-5M12 5.5a2.5 2.5 0 100 5 2.5 2.5 0 000-5", 6: "M2 6.5c3-3 5 2 12-1M2 11c3-3 5 2 12-1", 7: "M2.5 3.5h11v9h-11zM2.5 8h11M8 8v4.5",
    8: "M5 10a2 2 0 100 4 2 2 0 000-4M7 12V3h5", 9: "M2 4h2M7 4h7M8 8h5M9 12h3", 10: "M4 5.5a2.5 2.5 0 100 5 2.5 2.5 0 000-5M9.5 5a5 5 0 010 6M12.5 4a7 7 0 010 8",
    13: "M4 2v6M1 5h6M7 9h7v5H7z", 14: "M6 3h8v7h-3M2 6h8v6H6M8 10l-2 2 2 2", 15: "M3 2v12M6 4h5v3H6zM6 10h7v3H6z"};
const printed = {};
const path = d => printed[d] || (printed[d] = new Path2D(d));

export function makeMove() {
    const oled = document.createElement("canvas"), o = oled.getContext("2d"), img = o.createImageData(128, 64);
    oled.width = 128; oled.height = 64;
    const panel = document.createElement("canvas");
    panel.width = 840; panel.height = strip.h;
    let s = null, view = null, changed = true, drawnAt = 0;
    const at = i => s ? s[i] : 0;
    // 6-10 pulse, 11-15 blink (a light's channel); no tempo comes with it, so at 120 bpm
    function lit(c, anim, now) {
        if (!c || anim < 6 || anim > 14) return anim === 255 ? null : c;
        const ph = now / [167, 250, 500, 1000, 2000][(anim - 6) % 5] % 1;
        return anim > 10 ? (ph < 0.5 ? c : null) : c.map(x => Math.round(x * (0.65 + 0.35 * Math.cos(ph * 2 * Math.PI))));
    }
    function own(ch, i) { const k = SYSEX + (ch * 128 + i) * 4; return at(k + 3) ? [s[k], s[k + 1], s[k + 2]] : null; }
    const note = (n, now) => own(0, n) || lit(colour(at(NOTE + n)), at(NOTE_ANIM + n), now);
    const button = (c, now, rgb) => own(1, c) || lit((rgb ? colour : white)(at(CC + c)), at(CC_ANIM + c), now);
    const css = c => c && c[0] + c[1] + c[2] > 40 ? "rgb(" + c + ")" : null;      // (as good as off: off)
    return {
        screen(d) {
            const raw = bytes(d.data), four = /gray4/.test(d.format);
            for (let y = 0; y < 64; y++) for (let x = 0; x < 128; x++) {
                const v = four ? (raw[y * 64 + (x >> 1)] >> (x & 1 ? 0 : 4) & 15) * 17 : (raw[(y >> 3) * 128 + x] >> (y & 7) & 1) * 255, k = (y * 128 + x) * 4;
                img.data[k] = img.data[k + 1] = img.data[k + 2] = v; img.data[k + 3] = 255;
            }
            o.putImageData(img, 0, 0);
        },
        surface(d) {
            if (d.v !== 1) return;
            const b = bytes(d.data);
            if (b.length >= SIZE) { s = b; view = new DataView(b.buffer); changed = true; }
        },
        // the front alone, k pixels to a unit, its corner (the units' 0,0) at the context's own: for the README's pictures
        picture(g, k) {
            g.save(); g.scale(k, k); body(g, 0);
            g.imageSmoothingEnabled = false; g.drawImage(oled, SCREEN.x, SCREEN.y, SCREEN.w, SCREEN.h); g.restore();
        },
        draw(g, now, logo) {                          // logo: { t, beat }, or null: not now
            g.fillStyle = "#1b1b20"; g.fillRect(0, 0, strip.w, strip.h);
            // its screen, near
            const zx = 22, zy = 14, zw = 412, zh = 212;
            g.fillStyle = "#000"; g.beginPath(); g.roundRect(zx, zy, zw, zh, 12); g.fill();
            g.lineWidth = 2; g.strokeStyle = "#44444c"; g.stroke();
            g.imageSmoothingEnabled = false;
            g.drawImage(oled, zx + 14, zy + 10, 384, 192);
            g.imageSmoothingEnabled = true;
            if (logo) {
                const w = 350, y = 400 - w * TVLOGO.shape - 16;
                g.save(); g.translate(zx + (zw - w) / 2, y); TVLOGO.draw(g, w, logo.t, logo.beat); g.restore();
            }
            // the Move: drawn again only when something on it changed, or a light pulses (the lights' glow is slow to draw)
            if (changed || pulsing() && now - drawnAt > 60) { changed = false; drawnAt = now; front(panel.getContext("2d", { alpha: false }), now); }
            g.drawImage(panel, strip.w - panel.width, 0);
            g.drawImage(oled, strip.w - 10 + (SCREEN.x - FRONT.x - FRONT.w) * K, 10 + (SCREEN.y - FRONT.y) * K, SCREEN.w * K, SCREEN.h * K);
        },
    };
    function pulsing() {
        for (let i = 0; i < 128; i++) if (at(NOTE_ANIM + i) > 5 && at(NOTE_ANIM + i) < 15 || at(CC_ANIM + i) > 5 && at(CC_ANIM + i) < 15) return true;
        return false;
    }
    function front(g, now) {
        g.save();
        g.fillStyle = "#1b1b20"; g.fillRect(0, 0, panel.width, panel.height);
        g.translate(panel.width - 10 - FRONT.w * K, 10); g.scale(K, K); g.translate(-FRONT.x, -FRONT.y);
        body(g, now);
        g.restore();
    }
    function body(g, now) {
        g.fillStyle = "#0b0b0d"; g.beginPath(); g.roundRect(FRONT.x, FRONT.y, FRONT.w, FRONT.h, FRONT.r); g.fill();
        g.lineWidth = 3; g.strokeStyle = "#3a3a42"; g.stroke();
        g.fillStyle = "#000"; g.beginPath(); g.roundRect(SCREEN.x - 5, SCREEN.y - 5, SCREEN.w + 10, SCREEN.h + 10, 4); g.fill();
        g.lineWidth = 1.5; g.stroke();
        const glyph = (d, x, y, r, style) => {
            const q = r * 0.98 / 16;
            g.save(); g.translate(x - 8 * q, y - 8 * q); g.scale(q, q);
            g.lineWidth = 1.7; g.lineCap = g.lineJoin = "round"; g.strokeStyle = style; g.stroke(path(d)); g.restore();
        };
        const round = (x, y, r, held) => {
            g.beginPath(); g.arc(x, y, r, 0, 7);
            g.fillStyle = held ? "#77777f" : "#25252a"; g.fill();
            g.lineWidth = held ? 5 : 2; g.strokeStyle = held ? "#fff" : "#3a3a42"; g.stroke();
        };
        const turn = (x, y, r, i) => {                 // a knob or the wheel: white rim while touched
            round(x, y, r, false);
            if (at(DOWN + i)) { g.lineWidth = 5; g.strokeStyle = "#fff"; g.stroke(); }
            const a = (view ? view.getInt16(TURNS + i * 2, true) : 0) * Math.PI / 12 - Math.PI / 2;
            g.beginPath(); g.moveTo(x + Math.cos(a) * r * 0.4, y + Math.sin(a) * r * 0.4); g.lineTo(x + Math.cos(a) * r * 0.86, y + Math.sin(a) * r * 0.86);
            g.lineWidth = 5; g.lineCap = "round"; g.strokeStyle = "#c8c8cc"; g.stroke();
        };
        const glow = (c, blur) => { if (css(c)) { g.shadowColor = css(c); g.shadowBlur = blur; } };
        for (let i = 0; i < 8; i++) {
            const c = button(71 + i, now, true);
            turn(COL(i), 89, 27, i);
            g.save(); glow(c, 12); g.beginPath(); g.arc(COL(i), 145, 6.5, 0, 7); g.fillStyle = css(c) || "#26262b"; g.fill(); g.restore();
        }
        g.beginPath(); g.arc(1344, 89, 4, 0, 7); g.fillStyle = "#333339"; g.fill();      // (the microphone)
        turn(1449, 98, 35, 8);
        const ring = button(79, now, true);
        if (css(ring)) { g.beginPath(); g.arc(1449, 98, 41, 0, 7); g.lineWidth = 3; g.strokeStyle = css(ring); g.stroke(); }
        turn(126, 277, 63, 9);
        if (at(HELD + 3)) { g.beginPath(); g.arc(126, 277, 63, 0, 7); g.fillStyle = "rgba(255,255,255,.35)"; g.fill(); }
        for (let i = 0; i < 4; i++) {                  // the tracks
            const c = button(43 - i, now, true);
            g.beginPath(); g.roundRect(231, ROW[i] - 41, 37, 81, 18); g.fillStyle = at(HELD + 43 - i) ? "#77777f" : "#25252a"; g.fill();
            g.lineWidth = 2; g.strokeStyle = "#3a3a42"; g.stroke();
            g.save(); glow(c, 12); g.beginPath(); g.roundRect(245.5, ROW[i] - 27, 8, 54, 4); g.fillStyle = css(c) || "#3a3a42"; g.fill(); g.restore();
        }
        for (const [c, x, y, r] of ROUND) {
            const held = at(HELD + c), l = button(c, now, c === 85 || c === 86 || c === 118);
            round(x, y, r, held);
            glyph(GLYPH[c], x, y, r, held ? "#fff" : l && l[0] + l[1] + l[2] > 200 ? css(l) : "#8a8a93");
        }
        for (let i = 0; i < 32; i++) {
            const x = COL(i & 7) - 54, y = ROW[3 - (i >> 3)] - 39, c = note(68 + i, now), v = at(DOWN + 68 + i);
            g.beginPath(); g.roundRect(x, y, 108, 78, 6);
            g.save(); glow(c, 16); g.fillStyle = css(c) || "#33333a"; g.fill(); g.restore();
            if (v) {                                   // held: a rim, thicker the harder
                g.lineWidth = 5 + 9 * Math.max(at(PRESS + 68 + i), v / 2) / 127; g.strokeStyle = c && c[0] + c[1] + c[2] > 600 ? "#3bf" : "#fff"; g.stroke();
            }
        }
        for (let i = 0; i < 16; i++) {
            const c = note(16 + i, now), x = STEP(i);
            round(x, 634, 22.5, at(DOWN + 16 + i));
            g.save(); glow(c, 12); g.fillStyle = css(c) || "#74747d"; g.beginPath(); g.arc(x, 634, css(c) ? 11 : 5, 0, 7); g.fill(); g.restore();
            if (!(i & 3)) { g.fillStyle = "#74747d"; g.fillRect(x - 5, 648, 10, 2.5); }
            if (PRINT[i]) glyph(PRINT[i], x, 690, 19, css(button(16 + i, now)) || "#74747d");
        }
    }
}

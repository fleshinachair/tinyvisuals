// Copyright (c) 2026 Mathew Taylor — Licensed under GPL-3.0-only
// The Move as it is now (through listen.js): its screen and lights, drawn `late` ms after they came, and when each of its
// sound's samples was heard.
import { makeMove } from "/rec/move.js";

export function drawnMove(late, onPeak) {
    const move = makeMove(), queue = [], came = [];
    let screens = 0, stall = 0, from = Infinity;
    new Worker("/rec/listen.js").onmessage = ({ data: m }) => {
        const at = m.at - performance.timeOrigin;            // by this page's clock
        if (m.what !== "count") { screens++; return void queue.push([at + late, m.what, m.data]); }
        const zero = at - m.data[0] / 44.1;                  // when sample 0 was, if this came at once
        if (came.length && Math.abs(zero - came.at(-1)[1]) > 10000) came.length = 0;   // the Move's count began again
        came.push([at, zero]);
        if (at > from) stall = Math.max(stall, (zero - Math.min(...came.map(c => c[1]))) / 1000);
        while (came[0][0] < at - 60000) came.shift();
        onPeak(m.data[1] / 32768);
    };
    return {
        ok: () => screens > 0 && came.length > 10 && performance.now() - came.at(-1)[0] < 2500,
        // how late the worst of it came, in seconds, since watch(): the picture's data came as late
        watch() { stall = 0; from = performance.now(); },
        stalled: () => Math.max(stall, came.length ? (performance.now() - came.at(-1)[0]) / 1000 : 0),
        sampleAt: t => (t - Math.min(...came.map(c => c[1]))) * 44.1,
        draw(g, now, logo) {
            while (queue.length && queue[0][0] <= now) { const q = queue.shift(); move[q[1]](q[2]); }
            move.draw(g, now, logo);
        },
    };
}

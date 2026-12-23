// Copyright (c) 2026 Mathew Taylor — Licensed under GPL-3.0-only
// What the Move sends (its screen and lights, and the count of its sound), in a worker: the page is busy drawing and
// encoding. Each thing goes on with the time it came, by the clock both share.
function follow(url, on) {
    let es = null, heard = 0;
    const now = () => performance.timeOrigin + performance.now();
    function open() {
        if (es) es.close();
        heard = now();
        es = new EventSource(url);
        for (const k of Object.keys(on)) es.addEventListener(k, e => { heard = now(); if (on[k]) postMessage({ what: on[k], at: heard, data: JSON.parse(e.data) }); });
    }
    open();
    setInterval(() => { if (now() - heard > 6000 || es.readyState === 2) open(); }, 2000);
}
follow("/move/stream", { message: "screen", surface: "surface", hb: "" });
follow("/move/count", { message: "count" });

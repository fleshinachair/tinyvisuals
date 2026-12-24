// Copyright (c) 2026 Mathew Taylor — Licensed under GPL-3.0-only
//
// The phone page (remote.html): the Move's pads and knobs for a phone, and the Web Video scene's list. It sends the
// same words ui.js does (launch, set, fx ...) to /api/remote/cmd, and shows what the service says (/api/events,
// state only). The TV page, unlike this, only ever displays.
(function () {
  "use strict";
  var SHOWS = ["Off", "Techno", "House", "Rave", "Rock", "Chill"];            // sidecar/show.go's order (tests/ui_test.mjs checks)
  var MERGES = ["Fade", "Add", "Screen", "Multiply", "Difference", "Lighten", "Wipe", "Split"];
  var MIRRORS = ["Off", "2 way", "4 way", "6 way", "8 way", "2 way splice", "4 way splice", "6 way splice", "8 way splice"];   // splice: every other segment the other deck
  var FOLLOWS = ["Nothing but the music", "The tracks, and their colours", "The tracks, and the song's key"];   // tracks.go follow*
  var LISTENS = ["What the Move plays", "Line in"];       // server.go Listen
  var SCREENS = ["Stats: the mode, knobs, warnings", "Nothing (live show)", "Debug: the device's numbers"];   // dsp.go "screen"
  var KNOBS = [
    { key: "xf", label: "A / B", fmt: function (v) { return v <= 0 ? "A" : v >= 100 ? "B" : v + "%"; } },
    { key: "hue", label: "Colour", fmt: function (v) { return v ? Math.round(v * 3.6) + "°" : "own"; } },
    { key: "energy", label: "Energy" },
    { key: "trails", label: "Trails" },
    { key: "param", label: "Scene knob", fmt: function (v) { return v ? v + "%" : "auto"; } }
  ];
  var SC = self.TVScenes || [];
  var st = { look: {}, fx: {}, webs: [], open: false, remote: true, saved: 0, grid: { run: false, bpm: 120 } };
  var $ = function (id) { return document.getElementById(id); };
  var saving = false, linked = false, drag = {}, held = {}, sendAt = {}, pending = {};

  // ---------------------------------------------------------------- talking to the service
  function api(method, url, body) {
    return fetch(url, { method: method, headers: { "X-TinyVisuals": "1", "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { return { ok: r.ok, status: r.status, j: j }; }); });
  }
  function cmd(text) {
    return api("POST", "/api/remote/cmd", { cmd: text }).then(function (r) {
      if (!r.ok) banner(r.j.error || "That didn't work (" + r.status + ")");
      else banner("");
      return r;
    }, function () { banner("Can't reach the Move. Same Wi-Fi?"); });
  }
  function banner(t) { var b = $("banner"); b.textContent = t; b.style.display = t ? "block" : "none"; }

  // ---------------------------------------------------------------- the buttons
  function make(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; }

  var showBtns = SHOWS.map(function (n, i) {
    var b = make("button", "", n);
    b.onclick = function () { cmd("show " + i); };
    $("shows").appendChild(b);
    return b;
  });
  $("vjStop").onclick = function () { cmd("show " + (st.look && st.look.show ? 0 : st.vjLast | 0)); };   // always on screen: the VJ off, and what is on stays; then back on
  var sceneBtns = SC.map(function (s, i) {
    var b = make("button", "", s.name);
    b.onclick = function () { cmd(!cueing || s.layer === "web" ? "launch " + i : s.short === "Milk01" ? "cue kind any" : "cue scene " + i); };
    return b;
  });
  // MilkDrop first (tapped again, another preset), Web Video last (so it isn't brought in by accident), as on the Move
  function place(i) { return SC[i].short === "Milk01" ? -1 : SC[i].short === "WebVideo" ? SC.length : i; }
  SC.map(function (s, i) { return i; }).sort(function (x, y) { return place(x) - place(y); }).forEach(function (i) { $("scenes").appendChild(sceneBtns[i]); });
  $("cut").onclick = function () { cmd("cut"); };
  $("fade").onclick = function () { cmd("auto"); };

  // The preview: a TV page of its own in a small frame, showing what is lined up (viz.js CUE, sidecar/cue.go). While it is
  // on, a scene or a preset tapped goes there and not to the TV; it stays at the top as the page scrolls. Its page is
  // only there while it is on and this one is looked at: it costs the phone some power, and the Wi-Fi the sound.
  var cueing = false, cueFrame = null;
  function cuePage() {
    var want = cueing && !document.hidden;
    if (want === !!cueFrame) return;
    if (want) {
      cueFrame = make("iframe");
      cueFrame.setAttribute("title", "Preview");
      cueFrame.src = "/?cue=1&hud=0&logo=0&fps=30";
      $("cuePic").appendChild(cueFrame);
    } else {
      $("cuePic").removeChild(cueFrame);
      cueFrame = null;
    }
  }
  function cueMilk(id) { st.cue = { scene: SC.map(function (s) { return s.short; }).indexOf("Milk01"), milk: id }; render(); return cmd("cue milk " + id); }
  $("cueOn").onclick = function () {
    cueing = !cueing;
    cuePage();
    if (!cueing && st.cue) { st.cue = null; cmd("cue off"); }
    render();
  };
  $("cueNext").onclick = function () { cmd("cue kind " + (st.cue && st.cue.milk ? "next" : "any")); };
  $("cuePlay").onclick = function () { if (st.cue) cmd("auto"); };
  function renderCue() {
    var c = st.cue, x = c && c.milk && MILK[milkAt[c.milk]];
    $("cueBox").classList.toggle("live", cueing);
    $("cueOn").textContent = cueing ? "Preview: on" : "Preview: off";
    $("cueOn").classList.toggle("on", cueing);
    $("cueName").textContent = x ? x[1] : c && SC[c.scene] ? SC[c.scene].name : cueing ? "Tap a scene or a preset" : "Nothing lined up";
    $("cuePlay").disabled = !c;
  }

  // a hold: on while the finger is down, wherever it slides. One that lands there while the page moves only scrolls
  (self.TVEffects || []).forEach(function (n, i) { var b = make("button", "hold", n); b.setAttribute("data-fx", "e" + i); $("effects").appendChild(b); });
  $("strength").value = 2;
  function hold(name, on) {                   // black, strobe, freeze; only: the strobe with no visuals; e0.. the effects
    if (name === "only") return cmd("fx strobe " + (on ? 2 : 0));
    cmd(/^e\d$/.test(name) ? "pfx " + name.slice(1) + " " + (on ? +$("strength").value || 2 : 0) : "fx " + name + " " + (on ? 1 : 0));
  }
  Array.prototype.forEach.call(document.querySelectorAll("[data-fx]"), function (b) {
    var name = b.getAttribute("data-fx");
    function on(e) {
      if (scrolling && e.pointerType !== "mouse") return;
      e.preventDefault();
      if (held[name]) return;
      held[name] = true;
      b.classList.add("held");
      try { b.setPointerCapture(e.pointerId); } catch (x) {}
      hold(name, true);
    }
    function off() {
      if (!held[name]) return;
      held[name] = false;
      b.classList.remove("held");
      hold(name, false);
    }
    b.addEventListener("pointerdown", on);
    b.addEventListener("pointerup", off);
    b.addEventListener("pointercancel", off);
    b.addEventListener("lostpointercapture", off);
    b.addEventListener("contextmenu", function (e) { e.preventDefault(); });
  });
  document.addEventListener("visibilitychange", function () {
    cuePage();
    if (document.hidden) Array.prototype.forEach.call(document.querySelectorAll("[data-fx]"), function (b) {
      var n = b.getAttribute("data-fx");
      if (held[n]) { held[n] = false; b.classList.remove("held"); hold(n, false); }
    });
  });

  // knobs, not sliders, so scrolling the page doesn't move one by accident. The dial takes the finger at once and turns
  // whichever way it is dragged (up or right is more), from where it was: a touch or a tap alone changes nothing. Around
  // it, and on its name, a swipe scrolls; and while the page moves, and a moment after, the dials let a finger
  // scroll on (.scrolling). A knob sends where it is at most every 90 ms, and is the player's until a moment after.
  var scrolling = 0;
  document.addEventListener("scroll", function () {
    clearTimeout(scrolling);
    document.body.classList.add("scrolling");
    scrolling = setTimeout(function () { scrolling = 0; document.body.classList.remove("scrolling"); }, 350);
  }, { passive: true });
  var knobEls = {};
  function showKnob(e, v) {
    var a = Math.max(0, Math.min(1, (v - e.lo) / (e.hi - e.lo))) * 270;
    e.v = v;
    e.dial.style.background = "conic-gradient(from 225deg, var(--acc) 0 " + a + "deg, #34344a " + a + "deg 270deg, transparent 270deg)";
    e.ptr.style.transform = "rotate(" + (a - 135) + "deg)";
    e.val.textContent = e.fmt ? e.fmt(v) : v + "%";
  }
  // k: { key, label, fmt } for the mixer's, 0 to 100; or with its own id, range (lo, hi) and send(v)
  function knob(k, where) {
    var lo = k.lo || 0, hi = k.hi || 100, id = k.id || k.key;
    var box = make("div", "knob"), dial = make("div", "dial"), ptr = make("i"), val = make("span", "val"), lab = make("span", "lab", k.label);
    dial.appendChild(ptr); box.appendChild(dial); box.appendChild(val); box.appendChild(lab);
    where.appendChild(box);
    var e = knobEls[id] = { v: -1, lo: lo, hi: hi, dial: dial, ptr: ptr, val: val, fmt: k.fmt };
    showKnob(e, lo);
    var f = null;   // the finger on it: {id, x, y, v0, on: it has moved far enough to mean it}
    function flush() { sendAt[id] = 0; if (k.send) k.send(pending[id]); else cmd("set " + id + " " + pending[id]); }
    function to(v) {
      v = Math.max(lo, Math.min(hi, Math.round(v)));
      if (!f) drag[id] = Date.now() + 700;
      if (v === e.v) return;
      showKnob(e, v);
      pending[id] = v;
      if (!sendAt[id]) sendAt[id] = setTimeout(flush, 90);
    }
    function end(ev) {
      if (!f || ev.pointerId !== f.id) return;
      f = null;
      drag[id] = Date.now() + 700;
      setTimeout(render, 750);                                               // what the service said meanwhile
      box.classList.remove("on");
    }
    dial.addEventListener("pointerdown", function (ev) {
      if (f || (scrolling && ev.pointerType !== "mouse")) return;
      ev.preventDefault();
      f = { id: ev.pointerId, x: ev.clientX, y: ev.clientY, v0: e.v, on: ev.pointerType === "mouse" };
      drag[id] = Infinity;                                                   // the VJ doesn't move it under the finger
      box.classList.add("on");
      try { dial.setPointerCapture(ev.pointerId); } catch (x) {}             // here, not later: see lostpointercapture
    });
    dial.addEventListener("pointermove", function (ev) {
      if (!f || ev.pointerId !== f.id) return;
      var dx = ev.clientX - f.x, dy = ev.clientY - f.y;
      if (f.on) return to(f.v0 + (dx - dy) * (hi - lo) / 200);               // 200 px for the whole turn
      if (Math.max(Math.abs(dx), Math.abs(dy)) > 5) { f.on = true; f.x = ev.clientX; f.y = ev.clientY; }
    });
    dial.addEventListener("pointerup", end);
    dial.addEventListener("pointercancel", end);
    // (it bubbles: the pointer hand's own loss, when the dial takes the finger from it, isn't letting go)
    dial.addEventListener("lostpointercapture", function (ev) { if (ev.target === dial) end(ev); });
    dial.addEventListener("touchmove", function (ev) { if (f && ev.cancelable) ev.preventDefault(); }, { passive: false });
    box.addEventListener("wheel", function (ev) { ev.preventDefault(); to(e.v + (ev.deltaY < 0 ? 2 : -2) * (hi - lo) / 100); }, { passive: false });
    box.addEventListener("contextmenu", function (ev) { ev.preventDefault(); });
  }
  KNOBS.forEach(function (k) { knob(k, $("knobs")); });
  MERGES.forEach(function (n, i) { var o = make("option", "", n); o.value = i; $("merge").appendChild(o); });
  MIRRORS.forEach(function (n, i) { var o = make("option", "", n); o.value = i; $("mirror").appendChild(o); });
  $("merge").onchange = function () { cmd("set mode " + $("merge").value); };
  $("mirror").onchange = function () { cmd("set kal " + $("mirror").value); };
  SCREENS.forEach(function (n, i) { var o = make("option", "", n); o.value = i; $("screen").appendChild(o); });
  FOLLOWS.forEach(function (n, i) { var o = make("option", "", n); o.value = i; $("follow").appendChild(o); });
  ["To suit the music"].concat((self.TVChanges || []).map(function (n, i) { return i ? n : "As the merge"; })).forEach(function (n, i) { var o = make("option", "", n); o.value = i; $("trans").appendChild(o); });
  $("trans").onchange = function () { cmd("trans " + $("trans").value); };
  LISTENS.forEach(function (n, i) { var o = make("option", "", n); o.value = i; $("listen").appendChild(o); });
  $("listen").onchange = function () { cmd("listen " + $("listen").value); };
  $("follow").onchange = function () { cmd("follow " + $("follow").value); };
  $("noflash").onclick = function () { st.noflash = !st.noflash; render(); cmd("noflash " + (st.noflash ? 1 : 0)); };
  $("screen").onchange = function () { cmd("screen " + $("screen").value); };
  // The strobe (sidecar/strobe.go): safe or fast, which asks first; and, once it is fast, a card of its own: the speed (ui.js
  // STROBES), colour, shape and pattern, a tap each, and three knobs.
  var STROBES = ["Safe", "1/4", "1/8", "1/8 trip.", "1/16", "1/16 trip.", "1/32", "Hz"], HZ = 7;
  var STROBE_COLOURS = ["White", "Red", "Amber", "Green", "Blue", "Pink", "Black", "Rainbow"];
  var SWATCHES = ["#fff", "#ff1818", "#ff9a00", "#00ff50", "#1838ff", "#ff20c8", "#000", "linear-gradient(90deg,#ff1818,#ff9a00,#00ff50,#1838ff,#ff20c8)"];
  var STROBE_SHAPES = ["Whole", "Sides", "Squares", "Negative", "B&W", "Stop motion"];
  var STROBE_PATTERNS = ["Steady", "Bursts", "Build", "Random"];
  function sb() { return st.strobe || (st.strobe = { rate: 0, hz: 100, colour: 0, shape: 0, pattern: 0, length: 35, level: 100, fast: false }); }
  function askStrobe(on) { $("strobeAsk").style.display = on ? "block" : "none"; }
  function setStrobe(key, n) { sb()[key] = n; cmd("strobe " + key + " " + n); render(); }
  function picks(id, key, names) {
    return names.map(function (n, i) {
      var b = make("button", "", id === "sbColour" ? "" : n);
      if (id === "sbColour") { b.style.background = SWATCHES[i]; b.setAttribute("aria-label", n); }
      b.onclick = function () { setStrobe(key, i); };
      $(id).appendChild(b);
      return b;
    });
  }
  var strobeBtns = { rate: picks("sbRate", "rate", STROBES), colour: picks("sbColour", "colour", STROBE_COLOURS),
                     shape: picks("sbShape", "shape", STROBE_SHAPES), pattern: picks("sbPattern", "pattern", STROBE_PATTERNS) };
  var SB_KNOBS = [
    { key: "hz", label: "Hz", lo: 10, hi: 250, fmt: function (v) { return (v / 10).toFixed(1) + "/s"; } },
    { key: "length", label: "Flash length", lo: 5, hi: 70 },
    { key: "level", label: "Brightness", lo: 10, hi: 100 }
  ];
  SB_KNOBS.forEach(function (k) {
    k.id = "strobe " + k.key;
    k.send = function (v) {
      sb()[k.key] = v;
      if (k.key === "hz" && sb().rate !== HZ) setStrobe("rate", HZ);        // (it is what plays, then)
      cmd(k.id + " " + v);
    };
    knob(k, $("sbKnobs"));
  });
  function goFast(on) {                       // (the service picks the speed it starts with, and locks it)
    askStrobe(false);
    sb().fast = on;
    sb().rate = on ? 3 : 0;
    cmd("strobe fast " + (on ? 1 : 0));
    render();
  }
  $("strobeMode").onclick = function () { if (sb().fast) goFast(false); else askStrobe(true); };
  $("strobeYes").onclick = function () { goFast(true); };
  $("strobeNo").onclick = function () { askStrobe(false); };
  function renderStrobe(now) {
    var s = sb(), k;
    for (k in strobeBtns) strobeBtns[k].forEach(function (b, i) {
      b.classList.toggle("on", s[k] === i);
    });
    SB_KNOBS.forEach(function (x) {
      if ((drag[x.id] || 0) <= now && knobEls[x.id].v !== s[x.key]) showKnob(knobEls[x.id], s[x.key]);
    });
    $("strobeBox").style.display = s.fast ? "block" : "none";
    $("strobeMode").textContent = s.fast ? "Strobe: fast (tap: back to safe)" : "Strobe: safe";
    $("strobeMode").classList.toggle("on", !!s.fast);
    $("strobeMode").disabled = !!st.noflash;
    if (st.noflash) askStrobe(false);
  }

  var lookBtns = [];
  for (var n = 0; n < 8; n++) (function (n) {
    var b = make("button", "", String(n + 1));
    b.onclick = function () {
      if (saving) { saving = false; cmd("snap save " + n); renderSave(); }
      else if (st.saved >> n & 1) cmd("snap load " + n);
      else $("saveHint").textContent = "Look " + (n + 1) + " is empty. Use Save first.";
    };
    $("looks").appendChild(b);
    lookBtns.push(b);
  })(n);
  function renderSave() {
    $("saveMode").classList.toggle("on", saving);
    $("saveMode").textContent = saving ? "Tap the look to save into" : "Save to a look";
    $("saveHint").textContent = saving ? "The current look goes in the one you tap." : "Tap a look to recall it.";
  }
  $("saveMode").onclick = function () { saving = !saving; renderSave(); };

  // ---------------------------------------------------------------- the touch pad
  // Where the finger is, 0-1000 across and down, to the TV pages (dsp.go "touch"): one request at a time, the
  // newest position when it's done; again every second while the finger stays down, so the TV knows it still is.
  var pad = $("pad"), spot = $("spot"), fing = { x: 500, y: 500, on: false }, busy = false, dirty = false, padId = null, lastTap = 0, alive = null;
  function sendTouch() {
    if (busy) { dirty = true; return; }
    busy = true;
    dirty = false;
    var done = function () { busy = false; if (dirty) setTimeout(sendTouch, 30); };
    cmd("touch " + fing.x + " " + fing.y + " " + (fing.on ? 1 : 0)).then(done, done);
  }
  function placeSpot() { spot.style.left = fing.x / 10 + "%"; spot.style.top = fing.y / 10 + "%"; pad.classList.toggle("down", fing.on); }
  function at(e) {
    var r = pad.getBoundingClientRect(), w = r.width || 1, h = r.height || 1;
    fing.x = Math.round(Math.max(0, Math.min(1, (e.clientX - r.left) / w)) * 1000);
    fing.y = Math.round(Math.max(0, Math.min(1, (e.clientY - r.top) / h)) * 1000);
  }
  function centre() { fing.x = 500; fing.y = 500; fing.on = false; placeSpot(); sendTouch(); }
  pad.addEventListener("pointerdown", function (e) {
    e.preventDefault();
    var t = Date.now();
    if (t - lastTap < 300) { lastTap = 0; padId = null; centre(); return; }   // a double tap: back to the middle
    lastTap = t;
    padId = e.pointerId;
    try { pad.setPointerCapture(e.pointerId); } catch (x) {}
    at(e);
    fing.on = true;
    placeSpot();
    sendTouch();
    clearInterval(alive);
    alive = setInterval(function () { if (fing.on) sendTouch(); }, 1000);
  });
  pad.addEventListener("pointermove", function (e) {
    if (e.pointerId !== padId || !fing.on) return;
    e.preventDefault();
    at(e);
    placeSpot();
    sendTouch();
  });
  function lift(e) {
    if (e && e.pointerId !== padId) return;
    padId = null;
    clearInterval(alive);
    if (!fing.on) return;
    fing.on = false;
    placeSpot();
    sendTouch();
  }
  pad.addEventListener("pointerup", lift);
  pad.addEventListener("pointercancel", lift);
  pad.addEventListener("lostpointercapture", lift);
  pad.addEventListener("contextmenu", function (e) { e.preventDefault(); });
  $("centre").onclick = centre;
  document.addEventListener("visibilitychange", function () { if (document.hidden && fing.on) lift(); });

  // ---------------------------------------------------------------- the Web Video scene's video
  // a link to what the service keeps (server.go ytID): a YouTube playlist's id, "v:" and a YouTube video's, or
  // "vimeo:" and a Vimeo video's number (and its hash, for an unlisted one); "" for a link it can't use
  function webId(s) {
    s = String(s || "").trim();
    var m, h;
    if (/vimeo\.com/i.test(s)) {
      m = /vimeo\.com\/(?:[^?#]*?\/)?(\d{3,12})(?:\/([0-9a-f]{6,24}))?(?=$|[\/?#])/i.exec(s);
      if (!m) return "";
      h = m[2] || ((/[?&]h=([0-9a-f]{6,24})/i.exec(s) || [])[1]);
      return "vimeo:" + m[1] + (h ? "/" + h.toLowerCase() : "");
    }
    if (/youtu\.?be/i.test(s)) {
      if ((m = /[?&]list=([\w-]{12,64})/.exec(s))) return m[1];
      if ((m = /(?:[?&]v=|youtu\.be\/|\/shorts\/|\/live\/|\/embed\/)([\w-]{11})(?![\w-])/.exec(s))) return "v:" + m[1];
      return "";
    }
    if (/^(PL|OL|UU|FL|RD)[\w-]{10,62}$/.test(s)) return s;          // a bare playlist id
    return "";
  }
  function webKind(id) { return id.indexOf("vimeo:") === 0 ? "Vimeo" : id.indexOf("v:") === 0 ? "YouTube video" : "YouTube playlist"; }
  var websKey = "";
  function renderWebs() {                     // the saved videos: tap one to play it; the one playing, marked
    var list = st.webs || [], key = JSON.stringify([list, st.yt || ""]);
    if (key === websKey) return;
    websKey = key;
    var box = $("webs");
    box.textContent = "";
    if (!list.length) { box.appendChild(make("div", "note", "No videos yet. Add a link below.")); return; }
    list.forEach(function (w, n) {
      var on = w.id === st.yt, row = make("div", "clip"), t = make("div", "t"), b = make("b", "", (on ? "\u25b6 " : "") + w.title);
      t.appendChild(b);
      t.appendChild(make("small", "", webKind(w.id) + (on ? " \u00b7 playing" : " \u00b7 tap to play")));
      t.style.cursor = "pointer";
      t.onclick = function () { cmd(on ? "yt -" : "ytsel " + n); };
      if (on) b.style.color = "var(--acc)";
      row.appendChild(t);
      var x = make("button", "small", "Remove");
      x.onclick = function () {               // tap twice (no confirm(): Schwung's Remote UI shows this page in a frame that blocks it)
        if (x.textContent === "Sure?") { cmd("ytdel " + w.id); return; }
        x.textContent = "Sure?";
        setTimeout(function () { x.textContent = "Remove"; }, 3000);
      };
      row.appendChild(x);
      box.appendChild(row);
    });
  }
  $("wset").onclick = function () {
    var msg = $("wmsg"), id = webId($("wurl").value);
    msg.className = "msg";
    if (!id) { msg.textContent = "That isn't a YouTube or Vimeo link I can use."; msg.className = "msg err"; return; }
    $("wset").disabled = true;
    api("POST", "/api/remote/webs", { id: id, title: $("wtitle").value.trim() }).then(function (r) {
      $("wset").disabled = false;
      if (r.ok) { msg.textContent = "Added, and playing in the Web Video scene."; $("wurl").value = ""; $("wtitle").value = ""; }
      else { msg.textContent = r.j.error || "That didn't work"; msg.className = "msg err"; }
    }, function () { $("wset").disabled = false; msg.textContent = "Can't reach the Move. Same Wi-Fi?"; msg.className = "msg err"; });
  };

  // ---------------------------------------------------------------- the MilkDrop presets, one by one
  // Next and Back play the next one of those chosen (all or the kept ones, any kind or one), in the list's order.
  // Keep marks the one on the TV as a favourite. The service keeps the marks.
  var MILK = self.TVMilkNames || [], milkAt = {}, milkOpen = false, milkKey = "", milkRows = [];
  var MKINDS = self.TVMilkKinds || [], milkFind = "", milkFindAt = 0;
  MILK.forEach(function (m, i) { milkAt[m[0]] = i; });
  function option(sel, value, text) { var o = make("option", "", text); o.value = value; $(sel).appendChild(o); }
  option("milkKind", "-1", "All kinds");
  option("milkFrom", "all", "All of them");
  option("milkFrom", "keep", "The ones I kept");
  MKINDS.forEach(function (n, i) {
    option("milkKind", i, n + " (" + MILK.filter(function (m) { return m[2] === i; }).length + ")");
    option("milkFrom", n.toLowerCase(), n);
  });
  $("milkKind").value = "-1";
  option("milkShow", "all", "All");
  option("milkShow", "keep", "Kept");
  $("milkShow").value = "all";
  function kept(id) { return (st.milkKeep || []).indexOf(id) >= 0; }
  function ofKind(id) {
    var x = MILK[milkAt[id]], g = +$("milkKind").value;
    if (g >= 0 && x[2] !== g) return false;
    if (milkFind && x[1].toLowerCase().indexOf(milkFind) < 0) return false;
    return $("milkShow").value !== "keep" || kept(id);
  }
  function milkCur() { return cueing && st.cue && st.cue.milk || st.milk || st.milkNow || ""; }
  function milkPlay(id) {
    if (cueing) return cueMilk(id);
    st.milk = id;
    render();
    return cmd("milk " + id);
  }
  function milkStep(dir) {
    var n = MILK.length, cur = milkCur(), at = cur in milkAt ? milkAt[cur] : dir > 0 ? -1 : n;
    for (var k = 1; k <= n; k++) {
      var m = MILK[(((at + dir * k) % n) + n) % n];
      if (m[0] !== cur && ofKind(m[0])) return milkPlay(m[0]);
    }
    render();
    return null;
  }
  $("milkNext").onclick = function () { milkStep(1); };
  $("milkPrev").onclick = function () { milkStep(-1); };
  $("milkKeep").onclick = function () {       // (tapped again: not kept)
    var id = milkCur(), was = kept(id);
    if (!id) return;
    st.milkKeep = (st.milkKeep || []).filter(function (x) { return x !== id; });
    if (!was) st.milkKeep.push(id);
    render();
    cmd("milkmark " + id + " " + (was ? 0 : 1));
  };
  $("milkAuto").onclick = function () { if (cueing) { cmd("cue kind any"); return; } st.milk = ""; render(); cmd("milk -"); };
  $("milkShow").onchange = $("milkKind").onchange = function () { render(); };
  $("milkFrom").onchange = function () { st.milkFrom = $("milkFrom").value; cmd("milkfrom " + st.milkFrom); };
  $("milkFind").oninput = function () {       // (the list opens as you type, and waits for a pause)
    clearTimeout(milkFindAt);
    milkFindAt = setTimeout(function () { milkFind = $("milkFind").value.trim().toLowerCase(); if (milkFind) milkOpen = true; render(); }, 200);
  };
  $("milkOpen").onclick = function () { milkOpen = !milkOpen; render(); };
  function renderMilk() {
    var cur = milkCur(), m = MILK[milkAt[cur]], v = kept(cur), n = (st.milkKeep || []).filter(function (id) { return id in milkAt; }).length;
    $("milkName").textContent = m ? m[1] : "Not on the TV: tap Next to go through them";
    $("milkInfo").textContent = (m ? (cueing && st.cue && st.cue.milk ? "In the preview" : st.milk || !(st.look && st.look.show) ? "Held" : "The VJ picks") + (v ? " \u00b7 kept" : "") + " \u00b7 " : "") +
      MILK.length + " presets, " + n + " kept";
    $("milkKeep").classList.toggle("on", v);
    $("milkKeep").disabled = !m;
    $("milkAuto").textContent = st.look && st.look.show && !cueing ? "VJ picks" : "Random";
    $("milkAuto").classList.toggle("on", !cueing && !st.milk && !!(st.look && st.look.show));
    $("milkOpen").classList.toggle("on", milkOpen);
    if (document.activeElement !== $("milkFrom")) $("milkFrom").value = st.milkFrom || "all";
    var box = $("milkList");
    box.style.display = milkOpen ? "block" : "none";
    if (!milkOpen) return;
    var key = $("milkShow").value + "|" + $("milkKind").value + "|" + milkFind + "|" + (st.milkKeep || []).join();
    if (key !== milkKey) {
      milkKey = key;
      box.textContent = "";
      milkRows = MILK.filter(function (x) { return ofKind(x[0]); }).map(function (x) {
        var row = make("div", "clip"), t = make("div", "t");
        t.appendChild(make("b", "", x[1]));
        if (kept(x[0])) t.appendChild(make("small", "", "kept"));
        row.style.cursor = "pointer";
        row.onclick = function () { milkPlay(x[0]); };
        row.appendChild(t);
        box.appendChild(row);
        return { id: x[0], row: row };
      });
      if (!milkRows.length) box.appendChild(make("div", "note", "None."));
    }
    milkRows.forEach(function (r) { r.row.style.color = r.id === cur ? "var(--acc)" : ""; });
  }

  // ---------------------------------------------------------------- what the service says
  function render() {
    var l = st.look || {}, now = Date.now(), shown = l.xf >= 50 ? l.b : l.a, other = l.xf >= 50 ? l.a : l.b;
    $("dot").className = "dot " + (linked && st.open ? "ok" : "bad");
    $("status").textContent = !linked ? "Lost the connection. Retrying..." : !st.open ? "The TinyVisuals module isn't open on the Move." :
      "Connected" + (st.grid && st.grid.run ? " · " + st.grid.bpm.toFixed(0) + " bpm" : " · Move stopped");
    var A = SC[l.a], B = SC[l.b];
    $("now").textContent = (A ? A.name : "?") + " / " + (B ? B.name : "?") + "  ·  mix " + l.xf + "%  ·  Virtual VJ: " + (SHOWS[l.show] || "off");
    var stop = $("vjStop");
    stop.style.display = l.show || st.vjLast ? "block" : "none";
    stop.classList.toggle("run", !!l.show);
    stop.textContent = l.show ? "Stop the VJ, stay on this" : "VJ off. Tap for " + SHOWS[st.vjLast | 0];
    showBtns.forEach(function (b, i) { b.classList.toggle("on", i === (l.show || 0)); });
    sceneBtns.forEach(function (b, i) { b.classList.toggle("on", i === shown); b.classList.toggle("cued", !!st.cue && i === st.cue.scene); b.style.opacity = i === other || i === shown ? 1 : .8; });
    KNOBS.forEach(function (k) {
      if ((drag[k.key] || 0) > now) return;
      var e = knobEls[k.key], v = Math.max(0, Math.min(100, l[k.key] | 0));
      if (e.v !== v) showKnob(e, v);
    });
    if (document.activeElement !== $("merge")) $("merge").value = l.mode | 0;
    if (document.activeElement !== $("mirror")) $("mirror").value = l.kal | 0;
    if (document.activeElement !== $("screen")) $("screen").value = st.screen | 0;
    if (document.activeElement !== $("trans")) $("trans").value = st.trans | 0;
    if (document.activeElement !== $("listen")) $("listen").value = st.listen | 0;
    if (document.activeElement !== $("follow")) $("follow").value = st.follow | 0;
    $("noflash").classList.toggle("on", !!st.noflash);
    renderStrobe(now);
    $("noflash").textContent = st.noflash ? "No flashing: on" : "No flashing: off";
    lookBtns.forEach(function (b, i) { b.classList.toggle("on", !!(st.saved >> i & 1)); });
    Array.prototype.forEach.call(document.querySelectorAll("[data-fx]"), function (b) {
      var name = b.getAttribute("data-fx"), on = st.fx && (/^e\d$/.test(name) ? (st.fx.held || [])[+name.slice(1)] : st.fx[name]);
      if (!held[name]) b.classList.toggle("held", !!on);
    });
    renderWebs();
    renderMilk();
    renderCue();
  }
  var es = new EventSource("/api/events?light=1");
  es.onopen = function () { linked = true; render(); };
  es.onerror = function () { linked = false; render(); };
  es.addEventListener("state", function (e) { st = JSON.parse(e.data); render(); });
  setInterval(render, 1000);
  self.TVWebId = webId;                       // for the tests
  renderSave();
  render();
})();

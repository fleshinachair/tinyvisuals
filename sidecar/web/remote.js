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
  var sceneBtns = SC.map(function (s, i) {
    var b = make("button", "", s.name);
    b.onclick = function () { cmd("launch " + i); };
    return b;
  });
  // MilkDrop first (tapped again, another preset), Web Video last (so it isn't brought in by accident), as on the Move
  function place(i) { return SC[i].short === "Milk01" ? -1 : SC[i].short === "WebVideo" ? SC.length : i; }
  SC.map(function (s, i) { return i; }).sort(function (x, y) { return place(x) - place(y); }).forEach(function (i) { $("scenes").appendChild(sceneBtns[i]); });
  $("cut").onclick = function () { cmd("cut"); };
  $("fade").onclick = function () { cmd("auto"); };

  // a hold: on while the finger is down
  (self.TVEffects || []).forEach(function (n, i) { var b = make("button", "hold", n); b.setAttribute("data-fx", "e" + i); $("effects").appendChild(b); });
  $("strength").value = 2;
  function hold(name, on) {                   // black, strobe, freeze; e0.. the effects
    cmd(/^e\d$/.test(name) ? "pfx " + name.slice(1) + " " + (on ? +$("strength").value || 2 : 0) : "fx " + name + " " + (on ? 1 : 0));
  }
  Array.prototype.forEach.call(document.querySelectorAll("[data-fx]"), function (b) {
    var name = b.getAttribute("data-fx");
    function on(e) {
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
    if (document.hidden) Array.prototype.forEach.call(document.querySelectorAll("[data-fx]"), function (b) {
      var n = b.getAttribute("data-fx");
      if (held[n]) { held[n] = false; b.classList.remove("held"); hold(n, false); }
    });
  });

  // knobs, not sliders, so scrolling the page can't move one: a swipe up or down that starts on a knob scrolls and
  // leaves it alone. Drag sideways to turn it (right is more), or rest the finger on it a moment and then drag any
  // way (up or right is more). A mouse turns it at once, and so does its wheel. A knob sends where it is at most
  // every 90 ms, and is the player's until a moment after the last touch.
  var knobEls = {};
  function showKnob(e, v) {
    var a = v * 2.7;
    e.v = v;
    e.dial.style.background = "conic-gradient(from 225deg, var(--acc) 0 " + a + "deg, #34344a " + a + "deg 270deg, transparent 270deg)";
    e.ptr.style.transform = "rotate(" + (a - 135) + "deg)";
    e.val.textContent = e.fmt ? e.fmt(v) : v + "%";
  }
  KNOBS.forEach(function (k) {
    var box = make("div", "knob"), dial = make("div", "dial"), ptr = make("i"), val = make("span", "val"), lab = make("span", "lab", k.label);
    dial.appendChild(ptr); box.appendChild(dial); box.appendChild(val); box.appendChild(lab);
    $("knobs").appendChild(box);
    var e = knobEls[k.key] = { v: -1, dial: dial, ptr: ptr, val: val, fmt: k.fmt };
    showKnob(e, 0);
    var f = null;   // the finger on it: {id, x, y, v0, on}
    function flush() { sendAt[k.key] = 0; cmd("set " + k.key + " " + pending[k.key]); }
    function to(v) {
      v = Math.max(0, Math.min(100, Math.round(v)));
      drag[k.key] = Date.now() + 700;
      if (v === e.v) return;
      showKnob(e, v);
      pending[k.key] = v;
      if (!sendAt[k.key]) sendAt[k.key] = setTimeout(flush, 90);
    }
    function grab(ev) {
      f.on = true; f.v0 = e.v; f.x = f.cx; f.y = f.cy;
      drag[k.key] = Date.now() + 700;
      box.classList.add("on");
      try { box.setPointerCapture(ev ? ev.pointerId : f.id); } catch (x) {}
    }
    function end(ev) {
      if (!f || ev.pointerId !== f.id) return;
      clearTimeout(f.hold);
      f = null;
      box.classList.remove("on");
    }
    box.addEventListener("pointerdown", function (ev) {
      if (f) return;
      f = { id: ev.pointerId, x: ev.clientX, y: ev.clientY, cx: ev.clientX, cy: ev.clientY, v0: e.v, on: false };
      if (ev.pointerType === "mouse") { ev.preventDefault(); grab(ev); return; }
      f.hold = setTimeout(function () { if (f && !f.on) grab(null); }, 250);
    });
    box.addEventListener("pointermove", function (ev) {
      if (!f || ev.pointerId !== f.id) return;
      f.cx = ev.clientX; f.cy = ev.clientY;
      var dx = f.cx - f.x, dy = f.cy - f.y;
      if (!f.on) {
        if (Math.abs(dx) > 10 && Math.abs(dx) > 2 * Math.abs(dy)) { clearTimeout(f.hold); grab(ev); }
        else if (Math.abs(dy) > 10) { clearTimeout(f.hold); f = null; }      // the page scrolling: not ours
        return;
      }
      to(f.v0 + (dx - dy) * 0.5);                                            // 200 px for the whole turn
    });
    box.addEventListener("pointerup", end);
    box.addEventListener("pointercancel", end);
    box.addEventListener("lostpointercapture", end);
    // once it is turning, the page stays still under the finger (a touch that is only scrolling is let through)
    box.addEventListener("touchmove", function (ev) { if (f && f.on && ev.cancelable) ev.preventDefault(); }, { passive: false });
    box.addEventListener("wheel", function (ev) { ev.preventDefault(); to(e.v + (ev.deltaY < 0 ? 2 : -2)); }, { passive: false });
    box.addEventListener("contextmenu", function (ev) { ev.preventDefault(); });
  });
  MERGES.forEach(function (n, i) { var o = make("option", "", n); o.value = i; $("merge").appendChild(o); });
  MIRRORS.forEach(function (n, i) { var o = make("option", "", n); o.value = i; $("mirror").appendChild(o); });
  $("merge").onchange = function () { cmd("set mode " + $("merge").value); };
  $("mirror").onchange = function () { cmd("set kal " + $("mirror").value); };
  SCREENS.forEach(function (n, i) { var o = make("option", "", n); o.value = i; $("screen").appendChild(o); });
  FOLLOWS.forEach(function (n, i) { var o = make("option", "", n); o.value = i; $("follow").appendChild(o); });
  ["To suit the music"].concat((self.TVChanges || []).map(function (n, i) { return i ? n : "As the merge"; })).forEach(function (n, i) { var o = make("option", "", n); o.value = i; $("trans").appendChild(o); });
  $("trans").onchange = function () { cmd("trans " + $("trans").value); };
  $("follow").onchange = function () { cmd("follow " + $("follow").value); };
  $("noflash").onclick = function () { st.noflash = !st.noflash; render(); cmd("noflash " + (st.noflash ? 1 : 0)); };
  $("screen").onchange = function () { cmd("screen " + $("screen").value); };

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
  // Next and Back play the next one of the kind chosen (not checked yet, kept, binned, all), in the list's order.
  // Keep and Bin mark the one on the TV and, when going through them, play the next. The service keeps the marks.
  var MILK = self.TVMilkNames || [], KINDS = ["Not checked yet", "Kept", "Binned", "All"], milkAt = {}, milkOpen = false, milkKey = "", milkRows = [];
  MILK.forEach(function (m, i) { milkAt[m[0]] = i; });
  KINDS.forEach(function (n, i) { var o = make("option", "", n); o.value = i; $("milkShow").appendChild(o); });
  $("milkShow").value = 0;
  function mark(id) { return (st.milkKeep || []).indexOf(id) >= 0 ? 1 : (st.milkBin || []).indexOf(id) >= 0 ? -1 : 0; }
  function ofKind(id) { var k = +$("milkShow").value, m = mark(id); return k === 3 || (k === 0 ? m === 0 : k === 1 ? m > 0 : m < 0); }
  function milkCur() { return st.milk || st.milkNow || ""; }
  function milkStep(dir) {
    var n = MILK.length, cur = milkCur(), at = cur in milkAt ? milkAt[cur] : dir > 0 ? -1 : n;
    for (var k = 1; k <= n; k++) {
      var m = MILK[(((at + dir * k) % n) + n) % n];
      if (m[0] !== cur && ofKind(m[0])) { st.milk = m[0]; render(); return cmd("milk " + m[0]); }
    }
    render();
    return null;
  }
  function milkMark(v) {
    var id = milkCur(), held = !!st.milk, was = mark(id);
    if (!id) return;
    if (was === v) v = 0;                     // tapped again: neither
    var not = function (x) { return x !== id; };
    st.milkKeep = (st.milkKeep || []).filter(not); st.milkBin = (st.milkBin || []).filter(not);
    if (v) (v > 0 ? st.milkKeep : st.milkBin).push(id);
    render();
    cmd("milkmark " + id + " " + v).then(function () { if (held && v) milkStep(1); });
  }
  $("milkNext").onclick = function () { milkStep(1); };
  $("milkPrev").onclick = function () { milkStep(-1); };
  $("milkKeep").onclick = function () { milkMark(1); };
  $("milkBin").onclick = function () { milkMark(-1); };
  $("milkAuto").onclick = function () { st.milk = ""; render(); cmd("milk -"); };
  $("milkShow").onchange = function () { render(); };
  $("milkOpen").onclick = function () { milkOpen = !milkOpen; render(); };
  function renderMilk() {
    var cur = milkCur(), m = MILK[milkAt[cur]], v = mark(cur), done = MILK.filter(function (x) { return mark(x[0]) !== 0; }).length;
    var kept = MILK.filter(function (x) { return mark(x[0]) > 0; }).length;
    $("milkName").textContent = m ? m[1] : "Not on the TV: tap Next to go through them";
    $("milkInfo").textContent = (m ? (st.milk || !(st.look && st.look.show) ? "Held" : "The VJ picks") + (v > 0 ? " \u00b7 kept" : v < 0 ? " \u00b7 binned" : "") + " \u00b7 " : "") +
      done + " of " + MILK.length + " checked, " + kept + " kept";
    $("milkKeep").classList.toggle("on", v > 0);
    $("milkBin").classList.toggle("on", v < 0);
    $("milkKeep").disabled = $("milkBin").disabled = !m;
    $("milkAuto").textContent = st.look && st.look.show ? "VJ picks" : "Random";
    $("milkAuto").classList.toggle("on", !st.milk && !!(st.look && st.look.show));
    $("milkOpen").classList.toggle("on", milkOpen);
    var box = $("milkList");
    box.style.display = milkOpen ? "block" : "none";
    if (!milkOpen) return;
    var key = $("milkShow").value + "|" + (st.milkKeep || []).join() + "|" + (st.milkBin || []).join();
    if (key !== milkKey) {
      milkKey = key;
      box.textContent = "";
      milkRows = MILK.filter(function (x) { return ofKind(x[0]); }).map(function (x) {
        var row = make("div", "clip"), t = make("div", "t"), k = mark(x[0]);
        t.appendChild(make("b", "", x[1]));
        if (k) t.appendChild(make("small", "", k > 0 ? "kept" : "binned"));
        row.style.cursor = "pointer";
        row.onclick = function () { st.milk = x[0]; render(); cmd("milk " + x[0]); };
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
    showBtns.forEach(function (b, i) { b.classList.toggle("on", i === (l.show || 0)); });
    sceneBtns.forEach(function (b, i) { b.classList.toggle("on", i === shown); b.style.opacity = i === other || i === shown ? 1 : .8; });
    KNOBS.forEach(function (k) {
      if ((drag[k.key] || 0) > now) return;
      var e = knobEls[k.key], v = Math.max(0, Math.min(100, l[k.key] | 0));
      if (e.v !== v) showKnob(e, v);
    });
    if (document.activeElement !== $("merge")) $("merge").value = l.mode | 0;
    if (document.activeElement !== $("mirror")) $("mirror").value = l.kal | 0;
    if (document.activeElement !== $("screen")) $("screen").value = st.screen | 0;
    if (document.activeElement !== $("trans")) $("trans").value = st.trans | 0;
    if (document.activeElement !== $("follow")) $("follow").value = st.follow | 0;
    $("noflash").classList.toggle("on", !!st.noflash);
    $("noflash").textContent = st.noflash ? "No flashing: on" : "No flashing: off";
    lookBtns.forEach(function (b, i) { b.classList.toggle("on", !!(st.saved >> i & 1)); });
    Array.prototype.forEach.call(document.querySelectorAll("[data-fx]"), function (b) {
      var name = b.getAttribute("data-fx"), on = st.fx && (/^e\d$/.test(name) ? (st.fx.held || [])[+name.slice(1)] : st.fx[name]);
      if (!held[name]) b.classList.toggle("held", !!on);
    });
    renderWebs();
    renderMilk();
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

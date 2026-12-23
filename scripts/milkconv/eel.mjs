// MilkDrop's equations to JavaScript, as milkdrop-eel-parser 0.0.4 (Jordan Berg, MIT) does it, but quickly: by hand, not with a general parser.
const FUN = { int: "Math.floor", floor: "Math.floor", abs: "Math.abs", sin: "Math.sin", cos: "Math.cos", tan: "Math.tan", asin: "Math.asin", acos: "Math.acos", atan: "Math.atan", exp: "Math.exp", sqr: "sqr", sqrt: "sqrt", log: "Math.log", log10: "log10", sign: "sign", rand: "rand", bnot: "bnot",
  atan2: "Math.atan2", pow: "pow", min: "Math.min", max: "Math.max", sigmoid: "sigmoid", bor: "bor", band: "band", equal: "equal", above: "above", below: "below" };
const TWO = new Set("atan2 pow min max sigmoid bor band equal above below".split(" "));
const VAR = { frating: "rating", fgammaadj: "gammaadj", fdecay: "decay", fvideoechozoom: "echo_zoom", fvideoechoalpha: "echo_alpha", nvideoechoorientation: "echo_orient", nwavemode: "wave_mode", badditivewaves: "additivewave", bwavedots: "wave_dots", bwavethick: "wave_thick", bmodwavealphabyvolume: "modwavealphabyvolume", bmaximizewavecolor: "wave_brighten", btexwrap: "wrap", bdarkencenter: "darken_center", bredbluestereo: "red_blue", bbrighten: "brighten", bdarken: "darken", bsolarize: "solarize", binvert: "invert", fwavealpha: "wave_a", fwavescale: "wave_scale", fwavesmoothing: "wave_smoothing", fwaveparam: "wave_mystery", fmodwavealphastart: "modwavealphastart", fmodwavealphaend: "modwavealphaend", fwarpanimspeed: "warpanimspeed", fwarpscale: "warpscale", fzoomexponent: "zoomexp", nmotionvectorsx: "mv_x", nmotionvectorsy: "mv_y" };
const W = s => s.split(" ");
const FRAME = W("rating gammaadj decay fshader echo_zoom echo_alpha echo_orient additivewave wave_mode wave_dots wave_thick wave_brighten wave_scale wave_smoothing wave_mystery wave_a wave_r wave_g wave_b wave_x wave_y modwavealphabyvolume modwavealphastart modwavealphaend wrap darken_center red_blue brighten darken solarize invert warpanimspeed warpscale monitor zoomexp zoom rot cx cy dx dy warp sx sy ob_size ob_r ob_g ob_b ob_a ib_size ib_r ib_g ib_b ib_a mv_x mv_y mv_dx mv_dy mv_l mv_r mv_g mv_b mv_a b1n b2n b3n b1x b2x b3x b1ed");
const POOL = { frame: FRAME, pixel: FRAME.concat(W("x y rad ang")), shape: W("r g b a r2 g2 b2 a2 x y rad ang border_r border_g border_b border_a additive thickoutline textured tex_zoom tex_ang sides instance num_inst"), wave: W("r g b a samples scaling smoothing sep additive usedots spectrum thick"), point: W("x y r g b a sample value1 value2") };
const GLOBAL = W("time fps frame meshx meshy pixelsx pixelsy aspectx aspecty bass mid treb bass_att mid_att treb_att").concat(Object.keys(FUN));
const EPS = "0.00001", TOK = /\s*(?:(\d+\.\d*|\.\d+|\d+)|([A-Za-z][A-Za-z0-9_]*)|(>=|<=|==|!=|&&|\|\||[-+*\/%]=|[-+*\/%&|=<>!(),;]))/y;
function toks(src) {
  const s = src.split(/\r\n|\n|\r/).map(l => l.replace(/\/\/[\s\S]*/, "").trim()).filter(Boolean).join("").split(";").filter(x => x.trim()).map(x => x + ";").join(""), out = [];
  let i = 0; while (i < s.length) { TOK.lastIndex = i; const m = TOK.exec(s); if (!m) { if (!s.slice(i).trim()) break; throw new Error("equation: " + s.slice(i, i + 30)); } i = TOK.lastIndex; out.push(m[1] !== undefined ? { n: m[1] } : m[2] !== undefined ? { v: m[2] } : { o: m[3] }); }
  return out;
}
export function eel(version, src, pool) {              // { js, vars } the code, and the names that aren't MilkDrop's own
  if (!src || !src.trim()) return { js: "", vars: [] };
  const T = toks(src); let i = 0, id = 0; const seen = new Set();
  const is = o => i < T.length && T[i].o === o, eat = o => { if (!is(o)) throw new Error("equation: " + o + " wanted, not " + JSON.stringify(T[i] || "the end")); i++; }, name = k => i < T.length && T[i].v !== undefined && T[i].v.toLowerCase() === k;
  const num = t => { let [a, b] = t.split("."); a = (a || "0").replace(/^0+(?=\d)/, ""); return b === undefined ? a : a + "." + (b || "0"); };
  const sym = v => { v = v.toLowerCase(); v = VAR[v] || v; seen.add(v); return "a." + v; };
  const neg = s => s[0] === "-" ? "(" + s + ")" : s;
  function block(end) {                                // statements up to a comma or bracket: [code of all but the last, the last as a value]
    const L = []; do { L.push(inner()); while (is(";")) i++; } while (!end.some(is)); return L;
  }
  const value = L => L.length === 1 ? L[0].x : "(function(){" + L.slice(0, -1).map(s => s.x + ";").join(" ") + " return " + L[L.length - 1].x + "})()";
  function inner() {
    if (name("exec2") || name("exec3")) { i++; eat("("); const L = []; for (;;) { L.push(...block([",", ")"])); if (is(",")) { i++; continue; } break; } eat(")"); return { x: value(L) }; }
    return { x: assign() };
  }
  function loop() { i++; eat("("); const c = bit(); eat(","); const L = block([")"]); eat(")"); const v = "mdparser_idx" + id++; return "(function(){for(var " + v + "=0;" + v + "<" + c + ";" + v + "++){" + L.map(s => s.x + ";").join(" ") + "}return 0})()"; }
  function loopTop() { i++; eat("("); const c = bit(); eat(","); const L = block([")"]); eat(")"); const v = "mdparser_idx" + id++; return "for(var " + v + "=0;" + v + "<" + c + ";" + v + "++){" + L.map(s => s.x + ";").join(" ") + "}"; }
  function whiles() { i++; eat("("); const s = value(block([")"])); eat(")"); const v = "mdparser_idx" + id, n = "mdparser_count" + id++; return "(function(){var " + v + ";var " + n + "=0;do{" + n + "+=1;" + v + "=" + s + "}while(Math.abs(" + v + ")>" + EPS + "&&" + n + "<1048576);}())"; }
  function assign() {                                  // lhs op rhs, or a value
    const at = i, n = T[i] && T[i].v;
    if (n !== undefined && !FUN[n.toLowerCase()] || n !== undefined && T[i + 1] && T[i + 1].o !== "(") {
      const k = n.toLowerCase(); let lhs = null, keep = new Set(seen);
      if (k === "megabuf" || k === "gmegabuf") lhs = buf(); else if (!["loop", "while", "if", "memcpy", "exec2", "exec3"].includes(k) && !(T[i + 1] && T[i + 1].o === "(")) { i++; lhs = sym(n); }
      if (lhs && i < T.length && /^[-+*\/%]?=$/.test(T[i].o || "")) { const op = T[i++].o; return lhs + op + assign(); }
      i = at; seen.clear(); keep.forEach(x => seen.add(x));
    }
    if (name("loop")) return loop(); if (name("while")) return whiles();
    if (name("memcpy")) { i++; eat("("); const A = [assign()]; while (is(",")) { i++; A.push(assign()); } eat(")"); return "memcpy(a.megabuf, " + A.join(", ") + ")"; }
    return bit();
  }
  function buf() { const k = T[i++].v.toLowerCase(); eat("("); const x = bit(); eat(")"); return "a." + k + "[Math.floor(" + x + ")]"; }
  function bit() { let l = cmp(); while (is("&&") || is("||")) { const o = T[i++].o; l = "((" + l + o + cmp() + ")?1:0)"; } return l; }
  function cmp() { let l = bitop(); while (i < T.length && /^([<>]=?|[=!]=)$/.test(T[i].o || "")) { const o = T[i++].o, r = bitop(); l = o === "==" || o === "!=" ? "((Math.abs((" + l + ")-(" + r + "))<" + EPS + (o === "==" ? ")?1:0)" : ")?0:1)") : "((" + l + o + r + ")?1:0)"; } return l; }
  function bitop() { let l = add(); while (is("&") || is("|")) { const o = T[i++].o; l = (o === "|" ? "bitor(" : "bitand(") + l + "," + add() + ")"; } return l; }
  function add() { let l = mul(); while (is("+") || is("-")) { const o = T[i++].o; l = "(" + l + o + neg(mul()) + ")"; } return l; }
  function mul() { let l = fac(); while (is("*") || is("/") || is("%")) { const o = T[i++].o, r = fac(); l = o === "*" ? "(" + l + "*" + neg(r) + ")" : (o === "/" ? "div(" : "mod(") + l + "," + r + ")"; } return l; }
  function fac() {
    let m = false, not = false; for (;;) { if (is("-")) { m = !m; i++; } else if (is("+")) i++; else break; }
    if (is("!")) { not = true; i++; }
    const t = T[i]; if (!t) throw new Error("equation: ends early"); let x;
    if (t.n !== undefined) { i++; x = num(t.n); }
    else if (is("(")) { i++; x = assign(); if (is(";")) i++; eat(")"); if (/^a\.\w+(\[.*\])?[-+*\/%]?=(?!=)/.test(x)) x = "(" + x + ")"; }
    else if (t.v !== undefined) {
      const k = t.v.toLowerCase(), call = T[i + 1] && T[i + 1].o === "(";
      if (k === "megabuf" || k === "gmegabuf") x = buf();
      else if (k === "if" && call) { i++; eat("("); const c = bit(); eat(","); const a = value(block([","])); eat(","); const b = value(block([")"])); eat(")"); x = "((Math.abs(" + c + ")>" + EPS + ")?(" + a + "):(" + b + "))"; }
      else if (k === "loop" && call) x = loop(); else if (k === "while" && call) x = whiles();
      else if ((k === "exec2" || k === "exec3") && call) x = inner().x;
      else if (call) { const f = version === 1 && k === "rand" ? "randint" : FUN[k]; if (!f) throw new Error("equation: no function " + k); i += 2; const A = [assign()]; while (is(",")) { i++; A.push(assign()); } eat(")"); if (A.length < (TWO.has(k) ? 2 : 1)) throw new Error("equation: " + k + " wants more"); x = f + "(" + A.join(", ") + ")"; }
      else { i++; x = sym(t.v); }
    } else throw new Error("equation: unexpected " + t.o);
    if (not) x = "bnot(" + x + ")";
    return m ? "-" + neg(x) : x;
  }
  const out = []; while (i < T.length) { if (is(";")) { i++; continue; } const x = name("loop") && T[i + 1] && T[i + 1].o === "(" ? loopTop() : assign() + ";"; if (i < T.length) { if (is(";")) i++; else if (!/^(for|\(function|\(\(Math)/.test(x)) throw new Error("equation: ; wanted, not " + JSON.stringify(T[i])); } out.push(x); }
  const own = new Set(GLOBAL.concat(POOL[pool] || []));
  return { js: out.join(" "), vars: [...seen].filter(v => !own.has(v) && (pool === "frame" || pool === "pixel" || !/^reg\d\d$/.test(v))) };
}
const zero = (...L) => [...new Set(L.flatMap(x => x.vars))].map(v => "a." + v + "=0;").join("");
export function equations(q) {                          // from milkdrop-preset-utils' splitPreset(): what Butterchurn reads
  const v = q.presetVersion, I = eel(v, q.presetInit, "frame"), F = eel(v, q.perFrame, "frame"), P = eel(v, q.perVertex, "pixel");
  const on = s => s.baseVals.enabled !== 0 && s.baseVals.enabled !== undefined;
  return { init_eqs_str: zero(F, P) + I.js, frame_eqs_str: F.js, pixel_eqs_str: P.js,
    waves: q.waves.map(w => { if (!on(w)) return { baseVals: { enabled: 0 } }; const i = eel(v, w.init_eqs_str, "wave"), f = eel(v, w.frame_eqs_str, "wave"), p = eel(v, w.point_eqs_str, "point"); return { baseVals: w.baseVals, init_eqs_str: zero(f, p) + i.js, frame_eqs_str: f.js, ...(p.js ? { point_eqs_str: p.js } : {}) }; }),
    shapes: q.shapes.map(w => { if (!on(w)) return { baseVals: { enabled: 0 } }; const i = eel(v, w.init_eqs_str, "shape"), f = eel(v, w.frame_eqs_str, "shape"); return { baseVals: w.baseVals, init_eqs_str: zero(f) + i.js, frame_eqs_str: f.js }; }) };
}

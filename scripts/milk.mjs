// Copyright (c) 2026 Mathew Taylor — Licensed under GPL-3.0-only
// Builds the lists of the MilkDrop scene's presets from scripts/milkpack.json:  node scripts/milk.mjs
//   sidecar/web/milk.js        what the TV page picks by (the presets themselves are sidecar/web/milk/<id>.json)
//   sidecar/web/milknames.js   the phone page's list, by kind
//   src/ui/ui.js               the Move's own (MILK_KINDS and MILK_NAMES, at its end)
// The ones binned with scripts/preview.mjs (milk-picks.json) are left out, and their files deleted.
//
// A line of milkpack.json: [id, name, kind, m, f, s, from, t].
//   id    the first 6 hex digits of the SHA-1 of its name: what a player kept or binned is saved by it, so never change one
//   m     how much its picture moves, 0 the calmest of them .. 1 the busiest; the page picks by it (scenes.js milkNext())
//   f     1: all its light flickers (left out with no flashing on)
//   s     1: it hardly carries off the light the pads paint in it
//   from  "butterchurn-presets" (2.4.7, MIT, already in Butterchurn's own form), or its place in Cream of the Crop,
//         projectM's collection of .milk files, turned into that form by scripts/milkconv (its README says how, and how
//         they were chosen)
//   t     1: it answers a tap well (scripts/milkconv/taps.mjs): the Virtual VJ taps in it (sidecar/taps.go)
import fs from "node:fs";

const at = f => new URL(f, import.meta.url), read = f => JSON.parse(fs.readFileSync(at(f), "utf8"));
const file = id => at(`../sidecar/web/milk/${id}.json`);
const binned = new Set(fs.existsSync(at("milk-picks.json")) ? read("milk-picks.json").bin : []);
// the name to show: the authors and the title, without mash0000's second titles, nor swearing
const show = n => n.replace(/^[^A-Za-z0-9]+/, "").replace(/ - mash0000 - .*/, " + mash0000").replace(/\.milk$/i, "").replace(/fuck/gi, "f***").replace(/_+/g, " ").replace(/\s+/g, " ").trim();
const all = read("milkpack.json"), low = s => s.toLowerCase();
if (new Set(all.map(x => x[0])).size !== all.length) throw new Error("two presets with one id");
const out = all.filter(x => !binned.has(x[0])).map(([id, name, kind, m, f, s, , t]) => ({ id, name: show(name), kind, m, f, s, t }))
    .sort((a, b) => (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : low(a.name) < low(b.name) ? -1 : 1));
for (const x of out) if (!fs.existsSync(file(x.id))) throw new Error("no file for " + x.id + " " + x.name);
const wanted = new Set(out.map(x => x.id + ".json"));
for (const f of fs.readdirSync(at("../sidecar/web/milk/"))) if (!wanted.has(f)) fs.unlinkSync(at("../sidecar/web/milk/" + f));

const kinds = [...new Set(out.map(x => x.kind))], lines = l => "[\n" + l.map(x => JSON.stringify(x)).join(",\n") + "\n]";
fs.writeFileSync(at("../sidecar/web/milk.js"),
    "// The MilkDrop scene's presets, each by the authors in its name: milk/<id>.json. Made by scripts/milk.mjs.\nself.TVMilkKinds = " + JSON.stringify(kinds) + ";\nself.TVMilk = " +
    lines(out.map(({ id, name, kind, m, f, s, t }) => ({ id, name, k: kinds.indexOf(kind), m, f, ...(s ? { s } : {}), ...(t ? { t } : {}) }))) + ";\n");
fs.writeFileSync(at("../sidecar/web/milknames.js"),
    "// The MilkDrop scene's presets, [id, name, kind]. Made by scripts/milk.mjs.\nself.TVMilkKinds = " + JSON.stringify(kinds) + ";\nself.TVMilkNames = " +
    lines(out.map(x => [x.id, x.name, kinds.indexOf(x.kind)])) + ";\n");
// the Move's: "id name", as its screen can show it, and where each kind starts
const ui = fs.readFileSync(at("../src/ui/ui.js"), "utf8"), oled = n => n.replace(/[^\x20-\x7e]/g, "?").replace(/\s+/g, " ").trim().slice(0, 48).trim();
const block = /const MILK_KINDS = [\s\S]*?\];\nconst MILK_NAMES = \[[\s\S]*?\n\];/;
if (!block.test(ui)) throw new Error("no MILK_KINDS and MILK_NAMES in ui.js");
fs.writeFileSync(at("../src/ui/ui.js"), ui.replace(block, () =>
    "const MILK_KINDS = [" + kinds.map(k => JSON.stringify([k, out.findIndex(x => x.kind === k)])).join(", ") + "];\n" +
    "const MILK_NAMES = [\n" + out.map(x => "    " + JSON.stringify(x.id + " " + oled(x.name))).join(",\n") + "\n];"));
console.log(out.length + " presets: " + kinds.map(k => k + " " + out.filter(x => x.kind === k).length).join(", "));

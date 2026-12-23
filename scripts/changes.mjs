// Copyright (c) 2026 Mathew Taylor — Licensed under GPL-3.0-only
// Builds sidecar/web/glt.js, the scene changes drawn on the GPU, from a copy of GL Transitions (gl-transitions.com):
//   node scripts/changes.mjs <gl-transitions>/transitions
// The choice is below: [the name on the Move's screen, the transition, the change of fx.js that stands in for it where
// there is no WebGL (or it is too slow), "flash" if it isn't for the no flashing option]. Their order is trans.go's too.
import fs from "node:fs";
import path from "node:path";

const PICK = JSON.parse(fs.readFileSync(new URL("changes.json", import.meta.url), "utf8"));
const dir = process.argv[2];
if (!dir) throw new Error("where is gl-transitions/transitions?");
const out = PICK.map(([name, file, as, flash]) => {
    const src = fs.readFileSync(path.join(dir, file + ".glsl"), "utf8").replace(/\r/g, "");
    const by = /^\/\/\s*Author:\s*(.*)$/mi.exec(src)?.[1].replace(/<[^>]*>/g, "").trim(), licence = /^\/\/\s*License:\s*(.*)$/mi.exec(src)?.[1].trim();
    if (!by || licence !== "MIT") throw new Error(file + ": " + by + ", " + licence);
    const glsl = src
        // its settings, as they come: numbers in the shader
        .replace(/^\s*uniform\s+(\w+)\s+(\w+)\s*;\s*\/\/\s*=\s*([^\n;]+).*$/gm, (m, type, id, v) => `const ${type} ${id}=${type === "float" && /^-?\d+$/.test(v.trim()) ? v.trim() + ".0" : v.trim()};`)
        .replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "").replace(/[ \t]+/g, " ").replace(/ ?([=+*\/,;(){}<>?:-]) ?/g, "$1").replace(/\n\s*/g, "\n").trim();
    if (/uniform/.test(glsl)) throw new Error(file + " wants a setting with no number, or a picture");
    return { name, by, as, ...(flash ? { flash: 1 } : {}), glsl };
});
fs.writeFileSync(new URL("../sidecar/web/glt.js", import.meta.url),
    "// Scene changes from GL Transitions (https://gl-transitions.com), each by the author named with it (`by`), MIT License:\n" +
    "// sidecar/LICENSE-GLTRANSITIONS.txt. Made by scripts/changes.mjs; fx.js draws them.\nself.TVGLT = [\n" + out.map(x => JSON.stringify(x)).join(",\n") + "\n];\n");
console.log(out.length + " changes: " + out.map(x => x.name).join(", "));

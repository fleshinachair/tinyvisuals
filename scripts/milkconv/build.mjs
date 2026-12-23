// Builds the shader part of the converter:  node scripts/milkconv/build.mjs <packages>
// <packages>: a folder with milkdrop-shader-converter 0.0.8 unpacked in it (README.md says where it comes from).
// Its two libraries are compiled as they are, with zig, and main.cpp here in place of the Node addon.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const dir = path.resolve(process.argv[2] || "."), pack = "milkdrop-shader-converter-0.0.8", H = pack + "/hlsl2glslfork", G = pack + "/glsl-optimizer";
if (!fs.existsSync(path.join(dir, pack))) { console.error("no " + pack + " in " + dir); process.exit(1); }
const own = process.platform === "win32" ? "Windows" : "Linux";
const files = (base, subs) => subs.flatMap(s => fs.readdirSync(path.join(dir, base, s)).filter(f => /\.c(pp)?$/.test(f) && f !== "main.cpp").map(f => `${base}/${s}/${f}`));
const flags = (...inc) => ["-O2", "-w", "-DNDEBUG", "-fno-sanitize=all", "-fno-strict-aliasing", ...inc.map(i => "-I" + i)];
const hlsl = flags(H, H + "/include", H + "/hlslang", H + "/hlslang/MachineIndependent", H + "/hlslang/OSDependent/" + own);
const glsl = flags(G + "/include", G + "/src/mesa", G + "/src/mapi", G + "/src/glsl", G + "/src");
const jobs = [
    ...files(H + "/hlslang", ["GLSLCodeGen", "MachineIndependent", "MachineIndependent/preprocessor", "OSDependent/" + own]).map(f => [f, hlsl]),
    ...files(G + "/src", ["glsl", "glsl/glcpp", "mesa/main", "mesa/program", "util"]).map(f => [f, glsl]),
    [fileURLToPath(new URL("main.cpp", import.meta.url)), flags(pack)]
];
const zig = args => new Promise((yes, no) => spawn("zig", args, { cwd: dir, stdio: "inherit" }).on("error", no).on("exit", c => (c ? no(new Error("zig " + args.join(" "))) : yes())));
fs.mkdirSync(path.join(dir, "obj"), { recursive: true });
const objs = jobs.map((j, i) => `obj/${i}.o`);
let next = 0;
await Promise.all(Array.from({ length: Math.max(1, os.availableParallelism() >> 1) }, async () => {
    while (next < jobs.length) {
        const i = next++, [file, how] = jobs[i];
        await zig([...(file.endsWith(".c") ? ["cc", "-std=gnu99"] : ["c++", "-std=gnu++14"]), ...how, "-c", file, "-o", objs[i]]);
    }
}));
const exe = process.platform === "win32" ? "shconv.exe" : "shconv";
await zig(["c++", "-O2", ...objs, "-o", exe]);
console.log("built " + path.join(dir, exe) + " from " + jobs.length + " files");

// MilkDrop's .milk files into Butterchurn's form:  node scripts/milkconv/convert.mjs <packages> <list.json> <out.jsonl> [workers]
//   <packages>  the folder build.mjs built shconv in, with milkdrop-preset-utils 0.2.1 unpacked in it
//   <list.json> [[id, path], ...]
//   <out.jsonl> a line for each: {id, tex, p}: the preset, and the textures its shaders ask for. Those that can't be
//               converted go to <out.jsonl>.err, with why.
import { spawn } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { equations } from "./eel.mjs";

if (isMainThread) {
    const [packages, listFile, outFile, workers = 6] = process.argv.slice(2);
    if (!outFile) { console.error("node convert.mjs <packages> <list.json> <out.jsonl> [workers]"); process.exit(1); }
    const list = JSON.parse(fs.readFileSync(listFile, "utf8")), out = fs.createWriteStream(outFile), errs = fs.createWriteStream(outFile + ".err"), t = Date.now();
    let next = 0, ok = 0;
    await Promise.all(Array.from({ length: +workers }, () => new Promise((yes, no) => {
        const w = new Worker(new URL(import.meta.url), { workerData: path.resolve(packages) });
        const give = () => w.postMessage(next < list.length ? list[next++] : null);
        w.on("message", m => { if (m.p) ok++; (m.p ? out : errs).write(JSON.stringify(m) + "\n"); give(); });
        w.on("error", no); w.on("exit", yes);
        give();
    })));
    out.end(); errs.end();
    console.log(`${ok} of ${list.length} in ${((Date.now() - t) / 1000).toFixed(0)} s`);
} else {
    const utils = createRequire(import.meta.url)(path.join(workerData, "milkdrop-preset-utils-0.2.1/dist/milkdrop-preset-utils.min.js"));
    const exe = path.join(workerData, process.platform === "win32" ? "shconv.exe" : "shconv");
    let cp = null, buf = Buffer.alloc(0), wait = null;
    const answer = (f, x) => { const w = wait; wait = null; if (w) { clearTimeout(w.t); w[f](x); } };
    const start = () => {
        const me = cp = spawn(exe, { stdio: ["pipe", "pipe", "ignore"] });
        buf = Buffer.alloc(0);
        me.stdin.on("error", () => {});
        me.on("error", e => answer("no", e));
        me.on("exit", () => { if (cp === me) { cp = null; answer("no", new Error("the converter crashed")); } });
        me.stdout.on("data", d => {
            if (cp !== me) return;
            buf = Buffer.concat([buf, d]);
            const i = buf.indexOf(10);
            if (i < 0 || !wait) return;
            const [ok, n] = buf.subarray(0, i).toString().split(" ").map(Number);
            if (buf.length < i + 1 + n) return;
            const s = buf.subarray(i + 1, i + 1 + n).toString("latin1");
            buf = buf.subarray(i + 1 + n);
            if (ok) answer("yes", s); else answer("no", new Error("shader: " + s.replace(/\s+/g, " ").slice(0, 200)));
        });
    };
    const ask = s => new Promise((yes, no) => {
        if (!cp) start();
        const b = Buffer.from(s, "latin1");           // (a few send it round in circles)
        wait = { yes, no, t: setTimeout(() => { const c = cp; cp = null; c.kill(); answer("no", new Error("the converter took over 12 s")); }, 12000) };
        cp.stdin.write(b.length + "\n"); cp.stdin.write(b);
    });
    const shader = async src => {
        if (!src) return "";
        const r = utils.processOptimizedShader(await ask(utils.prepareShader(src).replace("shader_body", "xlat_main")));
        if (!r) throw new Error("empty shader");
        return r;
    };
    parentPort.on("message", async job => {
        if (!job) { if (cp) cp.kill(); process.exit(0); }
        const [id, file] = job;
        try {
            const q = utils.splitPreset(fs.readFileSync(file, "latin1"));
            const p = { baseVals: q.baseVals, ...equations(q), warp: await shader(q.warp), comp: await shader(q.comp) };
            const tex = [...new Set((p.warp + p.comp).match(/uniform sampler\w+ \w+/g) || [])].map(x => x.split(" ")[2]);
            parentPort.postMessage({ id, tex, p });
        } catch (e) { parentPort.postMessage({ id, e: String(e.message || e) }); }
    });
}

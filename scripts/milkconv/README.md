# MilkDrop presets, converted

This turns MilkDrop's own `.milk` files into the form [Butterchurn](https://github.com/jberg/butterchurn) reads. It made the 649 presets in `sidecar/web/milk/` that came from [Cream of the Crop](https://github.com/projectM-visualizer/presets-cream-of-the-crop). You only need it to add more.

- `eel.mjs`: the equations to JavaScript. It gives what `milkdrop-eel-parser` 0.0.4 gives, much faster.
- `main.cpp`: the shaders, HLSL to GLSL, with the libraries of `milkdrop-shader-converter` 0.0.8.
- `build.mjs` builds the shader program, `convert.mjs` runs both over a list of files.

## Add presets

Needs zig and Node. Use an empty folder outside this repository, `work` below.

1. Unpack two npm packages by Jordan Berg (MIT) in it, each in a folder with its name and version:

   ```
   npm pack milkdrop-shader-converter@0.0.8 milkdrop-preset-utils@0.2.1
   ```

   That makes `work/milkdrop-shader-converter-0.0.8` and `work/milkdrop-preset-utils-0.2.1`.
2. `node scripts/milkconv/build.mjs work`
3. Write `list.json`: `[["<id>", "<path to the .milk>"], ...]`. The id is the first 6 hex digits of the SHA-1 of the file's name without `.milk`.
4. `node scripts/milkconv/convert.mjs work list.json out.jsonl`
5. Save each line's `p` as `sidecar/web/milk/<id>.json`, add its line to `scripts/milkpack.json` (`scripts/milk.mjs` says what the fields are), and run `node scripts/milk.mjs`.
   Its last field, whether it answers a tap (the Virtual VJ then taps in it), is the `t` that `node scripts/milkconv/taps.mjs taps.jsonl` gives: Chrome plays each preset with and without taps and compares the pictures (all 888: 5 minutes).
6. `node tests/milkfast_test.mjs` runs every preset through both engines. Then look at the new ones: `node scripts/preview.mjs`.

A shader's `tex` (in `out.jsonl`) names the textures it asks for. One that needs a picture file of its own won't look right: leave it out.

## How the 649 were chosen

- 4,080 candidates were converted and played for a few seconds each to the same made-up music, in Chrome.
- Out went the ones that failed to run, stayed black, white, flat or nearly still, moved frantically, or flashed.
- Then the lookalikes: near-identical pictures, long families of edits, and too many by one author.
- The rest were looked at, and played a second time for 12 s each to measure what `milkpack.json` keeps: how much they move, whether their light flickers, how well they carry the pads' light, and what they cost the graphics chip.
- The new ones cost it the same as the 239 that were here before (at 1280x720 on a PC: a median of 3.8 ms a frame against 3.9).

# TinyVisuals: feasibility report

Club-style visuals for whatever is playing on the Move, drawn by a Chromecast.
Sources: Schwung snapshot at `C:/Github/TinyK/schwung` (its `release.json` says 1.7.3; the Move runs **1.10.0**, and every hook relied on below was found in the device's own `shadow_ui`, `shadow_ui.js` and `schwung-shim.so`), TinyKaraoke at `C:/Github/TinyKaraoke`, and the web pages listed at the end.
Nothing on the Move was changed; it was only read over SSH.

## Answers

| # | Question | Answer |
|---|---|---|
| 1a | Audio FX in a slot | **Yes, but only that slot** (or the one Move track routed to it under Move→Schwung). |
| 1b | Master FX | **Only Schwung's bus**, unless Move→Schwung routing is on: `fx_target = rebuild_from_la ? mailbox_audio : me_unity_i16` (`schwung_shim.c:3580`), and the MFX loop processes `fx_target` (`:3745`). |
| 1c | `unity_view` | **Not from a module.** It is a stack array inside the mix function (`schwung_shim.c:3816`). A copy goes to the `/schwung-audio-live` ring (`host/audio_live_shm.h`: the full mix at unity, which another process could read), but only while the web Mirror is on (`schwung_shim.c:173`). Treat it as a fallback. |
| 1d | Overtake reading audio in, with Move set to Resample | **No.** The shim copies the hardware jack into the module's input every block (`schwung_shim.c:2642`, `host/audio_in_restore.h`), so Move's Resample setting never reaches it. |
| **1e** | **An overtake module whose library is an audio FX, with `capabilities.end_of_chain`** | **Yes: this is the route.** It processes the final mix, Move's tracks plus the slots, after they are summed (`schwung_shim.c:3582-3593`, `:3800`; set from `module.json` in `shadow_ui.js:9416`). Two catches: the library must **not** also export `move_plugin_init_v2`, because the generator is tried first (`schwung_shim.c:1993` vs `:2050`); and this signal follows the master volume knob (comment at `:3791`), so levels need normalising. |
| 2 | Keeps running while I play the Move | **Yes.** With `capabilities.suspend_keeps_js`, Back parks the module without unloading its DSP (`shadow_ui.js:8996-9086`), and `end_of_chain` is only cleared on a full exit (`:9337`). Parked `tick()`s keep running at about 60 Hz (`shadow_ui.c:4389-4390`), with drawing and LED calls swapped for no-ops (`shadow_ui.js:28490-28550`). A parked module gets **no pad, knob or button events**. The Go service runs independently: schwung-manager starts and supervises it on cores 0-2 (seen on the device: `tinykaraoke-queue` is a child of `schwung-manager`). Catch: there is only one overtake-DSP slot (`shadow_ui.js:9153`), so opening another overtake module (TinyKaraoke, for example) unloads ours. |
| 3 | Tempo, transport, beat and bar | **Yes, from Move's own clock.** `host->get_beat_position()` gives beats since Start, interpolated per block, and `< 0` when stopped (`plugin_api_v1.h:267`, `host/shadow_transport.c:135`). `get_bpm()` (`:215`). Both are fed from Move's cable-0 MIDI clock whether or not MIDI Clock Out is on (`schwung_shim.c:1505`). `host_get_move_info()` / `move_info.h` adds `tsUpper`, `playing`, `songBeats`, master dB and the mute/solo/volume of all 4 tracks (`docs/API.md:438`). **Unknown:** bar alignment when the module loads while Move is already playing (the code runs "unanchored" until the next Start, `shadow_transport.c:95`). Test T3 settles it. |
| 4 | Controls | **Foreground: everything** (details below). **Background (parked): no hardware controls**, but `host_get_move_info()` works in the parked tick, so Move's own track mutes and volumes can steer the visuals. A **phone page** from the service is the background controller. **Co-run with `CORUN_TARGET_MOVE_NATIVE`** could let the module keep the 8 knobs while Move keeps pads, steps, transport and the OLED (`docs/CORUN.md`); **unknown**, test T4. |
| 5 | Chromecast drawing | **2D canvas: yes. WebGL: probably not on Chromecast dongles.** Google's Cast UX guidelines say a Web Receiver is "a Chrome browser optimized for video playback… WebGL… not currently supported", on "a low-power device with memory, CPU and GPU limitations". Butterchurn needs WebGL 2, so it is **unknown** even on Google TV models. Test T5 settles it per device. |
| 5b | Move→TV delay | **Unknown until measured**, estimated 60-250 ms. TinyKaraoke's 180 ms is not a measurement of this: it covers that page's 90 ms report spacing (TinyKaraoke `CLAUDE.md`, Notes). Measure with test T6; hide it with beat scheduling (below). |
| 6 | Licences | **Butterchurn engine: MIT.** **`butterchurn-presets`: MIT on the package**, but the presets are works by many MilkDrop artists with no stated licence. Bundling them is **unknown/risky**: ship our own or presets cleared author by author. projectM is LGPL-2.1 (presets unclear the same way). Hydra is AGPL-3.0 and needs WebGL. TinyKaraoke is GPL-3.0, which can include MIT code. |

## Recommended architecture

```
Move (SPI audio thread, core 3)                shadow_ui (QuickJS)         Go service (cores 0-2)          Chromecast
tinyvisuals.so  = audio FX, end_of_chain       ui.js                        tinyvisuals-svc                 page (2D canvas)
 process_block: pass audio untouched           pads/knobs/jog/steps  ──┐    socket /tmp/tinyvisuals.sock   SSE or WebSocket
 3-band LR4 power, bass onset (kick),          LEDs + OLED = instant    │    beat grid in its own clock ──► schedules every event at its
 get_beat_position(), get_bpm()                feedback                 │    "next kick" prediction          time, minus TV delay
 seqlock snapshot ──► link thread (from        one control blob a tick ─┘    control state + memory          reports fps, WebGL, clock offset
                      link.c) 100 Hz NDJSON    via host_module_set_param    autopilot                       (telemetry only)
                                                                             phone controller page ◄── phone
```

- **DSP (Opus work).** Exports only `move_audio_fx_init_v2`. `process_block` leaves the audio alone, mixes it to mono, and runs two Linkwitz-Riley 4th-order crossovers (180 Hz and 2.5 kHz, as `viz.c` does, but per block), band power, and a bass onset with an adaptive threshold. About 10 biquads × 128 samples is tens of µs against roughly 2370 µs of slack (`MODULES.md` Threading). The shim already times it (`spi_overtake_fx_max`, `schwung_shim.c:3611`). The DSP publishes `{sample_count, bands, onset, kick count, beat_pos, bpm, running}` through a seqlock. A link thread copied from `link.c` (demoted to `SCHED_OTHER` on cores 0-2) sends it at 100 Hz. Normalise levels adaptively (slow per-band percentile, like `viz.c`), with `masterDb` as a hint.
- **ui.js.** Owns the hardware. It sends **one batched control blob per tick** (overtake `set_param` is fire-and-forget over one shared slot and loses rapid writes: `shadow_ui.js:9465`; `host_module_set_params` exists). Lights LEDs at once, and keeps to TinyKaraoke's budget of ≤ 12 LED changes a tick plus one pad re-sent every 4 ticks (TinyKaraoke `ui.js:514-528`). `button_passthrough: [85]` keeps Play with Move.
- **Service.** Reuse TinyKaraoke's `discover.go`, `cast.go` (DashCast `84912283`, forced navigation) and the `server.go` skeleton. **All look state lives here** (scenes, knob physics targets, memory, autopilot), and a page that reconnects gets the full state on connect. It maps the DSP's sample counter to its own monotonic clock, keeps the beat grid, and stamps every event with `at`.
- **Page.** A canvas of 256×144 (or 320×180) scaled up, ≤ 30 fps, with the step-down from `ambient.js` (draw > 10 ms or < 14 fps over 90 frames → half the lines → off). It syncs its clock to the service (a ping every 2 s, keeping the lowest-round-trip sample) and plays continuous levels from a ~100 ms jitter buffer. It may **report** fps, tier, WebGL support and clock offset back to the service. That is telemetry, not control, so the page stays a display.

### Making a pad press feel instant
1. The Move's pad LED and step LED change in the same tick: that is the instant feedback.
2. The service puts the hit on the **next grid point at least `L` ahead**, where `L` = network + jitter buffer + TV delay, about 150-250 ms. At 120 BPM an 8th note is 250 ms, so a hit lands on the next 8th, or the next beat when quantise is 1/4. The step LED of the target 16th blinks until then, so you can see what is queued.
3. Kicks: the service learns which 16ths of the bar carry kicks (a histogram over the last 4 bars against beat position) and sends predicted kicks ahead of time, so bass hits on the TV land on the kick. Hits it didn't predict play late, by `L`.
4. TV delay trim: Shift + jog, saved by the service.

## The hardware (from source)

| Control | What arrives | Source |
|---|---|---|
| 32 pads (notes 68-99, 8×4) | note on with velocity (after the host's velocity curve), **polyphonic aftertouch `0xA0` per pad**, note off | TinyKaraoke `ui.js:753`, shim `:10961`, `API.md` "Aftertouch" |
| 8 encoders (CC 71-78) | relative: `d2 < 64 ? d2 : d2-128`. Speed = detents per unit time, timestamped in tick (500 Hz in the foreground) | `ui.js:728`, `shadow_ui.c:4389` |
| Encoder touch | capacitive notes 0-7 on/off (master 8, jog 9) | `ui.js:757`, `CORUN.md` groups |
| Jog | CC 14 turn, click, touch note 9 | `ui.js:729` |
| Buttons | Shift 49, Menu 50, Back 51 (exit or suspend), Capture 52, Up/Down 54/55, Undo 56, Loop 58, Copy 60, Left/Right 62/63, Play 85, Rec 86, Mute 88, Sample 118, Delete 119, Track 40-43; 16 step buttons (notes 16-31) **with LEDs** | `MODULES.md` "LED Addresses" |
| Master volume | goes to Move unless `shadow_set_overtake_suppress_master_volume(1)`; leave it with Move | `CORUN.md` |
| OLED | 128×64, 1-bit | `ARCHITECTURE.md` |
| LEDs | pads RGB by palette index; buffer about 60 packets; ≤ 12 changes a tick | `MODULES.md` "Progressive LED", TinyKaraoke `CLAUDE.md` Pads |

## Control surface proposal

**Principle:** the **pads are the screen**, the **knobs are physics**, the **steps are time**, the **jog is the master**. Shift is the only mode, and it is momentary, so nothing gets stuck in a mode in the dark.

| Control | What it does | How it feels |
|---|---|---|
| Pad (8×4 = the screen in 8 columns × 4 rows, top row = top of screen) | spawns the current **brush** at that place on the next grid point; velocity = size and brightness | hitting the screen where you want light |
| Pad aftertouch | holds the brush as a light source; pressure = swell and morph (ripple → bloom); release decays | a sustained chord of light |
| Two pads held | a **beam** (line or arc) between them; four corners = full-screen wash | stretching light between fingers |
| Pad held + knob turned | that knob acts only on that pad's region (hue, chaos…) | painting one corner |
| Shift + pad (momentary) | **bank page**: rows = layers (bg, mid, particles, post), columns = 8 variants; picks the brush or scene | like a cue bank on a lighting desk |
| K1 Energy | speed of everything | throttle |
| K2 Chaos | noise warp amount | turbulence |
| K3 Hue drift | how fast the palette rotates; a flick is a colour whip | spinning a colour wheel |
| K4 Density | particle and light count | crowd |
| K5 Trails | feedback decay | smear vs crisp |
| K6 Symmetry | kaleidoscope 1-8 segments (detented) | folding the image |
| K7 Zoom/depth | feedback zoom; a flick is a zoom punch | flying in |
| K8 Follow | how strongly the visuals follow the music | from free-running to locked to the music |
| Knob physics | each knob is a mass on a spring: detents add velocity, damping settles it; above a speed threshold a **shockwave** fires in that knob's dimension | a fast flick hits, a slow turn drifts |
| Knob touch | OLED shows name and value; the TV shows it small for 1 s (option, off by default) | you find a knob without looking |
| Shift + knob | second page: saturation, strobe division, particle size, feedback rotate, warp speed, glow, grain, beat-pulse depth | |
| Jog turn / click | master intensity (down to black) / quantised blackout toggle | the grand master fader |
| Shift + jog | TV delay trim (calibration) | |
| 16 steps | one bar; the playhead is the lit step. Tap a step to toggle a **chase accent** on that 16th: the strobe/flash generator fires on the programmed steps every bar | a drum machine for light |
| Track buttons 1-4 | layer on/off (tap latches, hold is momentary) | channel mutes |
| Sample (hold) | strobe at the step division | flash button |
| Mute (hold) / Shift+Mute | momentary blackout / latched | |
| Capture | store the current look (also stored automatically after 4 bars without change) | |
| Copy | **mutate**: branch the look with a small random walk, quantised to the bar | "give me a variation" |
| Undo | back to the previous look | |
| Loop | autopilot on/off (LED pulses while it drives) | |
| Left/Right, Up/Down | palette prev/next, bank prev/next | |
| Play | passed to Move (`button_passthrough`) | |
| Back | suspend (visuals keep running) | |

**Memory and evolution (service).** Every hit adds heat to an 8×4 map that decays over about 8 bars. Autonomous sparkles spawn where the heat is, and regions keep the colour used there, so a set develops a look. Knob positions you hold for a while become the resting point that the physics drifts back to.

**Autopilot.** After N bars with no input (default 8), the service morphs between the last 4-6 stored looks on bar boundaries, and spawns brushes from the heat map on predicted kicks. Any input takes over at once, as a DMX auto-chase hands back to manual.

**Feasibility of the ideas.** All of them are possible. Their cost on the audio thread is **zero**: controls go JS → service, and the DSP only forwards one blob per tick. Dropped: knob-driven TV overlays as a default, because they clutter the picture; per-pad "region energy" LED glow in real time, because 32 pads × 30 Hz is far over the LED budget (a coarse version at 4-8 Hz with ≤ 12 changes per tick works).

**Played blind:** pads as the screen (position is muscle memory), hold-to-strobe, hold-to-blackout, the jog as the master, knobs whose names appear on touch. Avoid modes that change what the pads mean, other than the momentary Shift.

**LED sketch** (pad colour = what is live there; `·` dim palette colour, `○` brighter where the heat map is hot, `●` white = held now, `◆` queued, blinking until it lands):
```
row 4  ·  ·  ○  ·  ·  ·  ·  ·        steps:  ■ □ □ □ ■ □ □ □ ■ □ □ ■ ■ □ □ □   (■ chase accents, the playhead step brighter, a queued hit blinks)
row 3  ·  ○  ●  ○  ·  ·  ◆  ·        tracks: [BG] [MID] [PART] [POST]  lit = layer on
row 2  ·  ·  ○  ·  ·  ·  ·  ·        knob rings: ring colour = palette; Loop pulses in autopilot
row 1  ·  ·  ·  ·  ·  ·  ·  ·        Shift held: rows recolour to the 4 layers, the lit pad = the variant in use
```

**In the background.** The parked tick (60 Hz, no LEDs or drawing) reads `host_get_move_info()`. Move's track mutes and solos switch layers, track volumes become layer intensities, the selected track becomes the accent colour, and stopping the transport fades to an idle glow. Playing the Move normally then plays the visuals. Live control in the background goes to a **phone page from the service** (XY "screen" pad, intensity, blackout, strobe, scenes, look memory); yes, it should be the background controller. If test T4 passes, a "performance co-run" (we keep the knobs; Move keeps pads, steps, transport and the OLED) gives physical knobs while you play.

## What the cheapest Chromecast can draw (2D canvas, 30 fps), cheapest first

| Rank | Effect | Cost | Where |
|---|---|---|---|
| 1 | colour wash, flash, strobe, blackout, palette | 1 fill | every model |
| 2 | soft lights / bokeh (`ambient.js`), ripples, beams | tens of gradient arcs or lines | every model |
| 3 | particle bursts (≤ 200 copies of a pre-drawn glow sprite) | drawImage per particle | every model; cap by fps |
| 4 | trails / feedback zoom-rotate (MilkDrop's core trick in 2D: draw the last frame scaled 1.02× and rotated, then fade) | 1 full-canvas drawImage | probably every model; T5 decides |
| 5 | kaleidoscope (N mirrored wedges) | N drawImages | 2nd/3rd gen at low N; Google TV higher |
| 6 | per-pixel warps (plasma, tunnel, `drawSwirl`) | JS per pixel at 1/5 of the lines | weakest models: small canvas only |
| 7 | shader scenes, Butterchurn, Hydra | WebGL / WebGL 2 | only where T5 finds WebGL; likely none of the dongles |

**Models.** Chromecast 2nd gen (2015) and 3rd gen (2018), plus Ultra: dongles, a Chrome-based receiver, no WebGL per Google. Chromecast with Google TV 4K (2020) and HD (2022): Mali-G31 MP2. Google TV Streamer (2024): MediaTek MT8696, GPU reportedly an Imagination GE9215. Google stopped making Chromecasts in 2024. The two Google TV models are the only realistic Butterchurn targets.

**If the dongle is too weak:** a phone browser can render the WebGL scenes and screen-mirror to the Chromecast. That costs more delay (probably 200-300 ms+) and the phone's battery, but the service and the beat scheduling stay the same.

## Open source worth porting

- **TinyKaraoke `ambient.js`** (ours, GPL-3.0): proven 2D light scenes and the step-down. This is the base.
- **sheep-viz** (MIT per its site; check its LICENSE file): 16 browser visualizers, 2D canvas or WebGL, Web MIDI. Mine it for 2D scenes.
- **Butterchurn** (MIT, WebGL 2): optional tier for devices that pass T5; feed it a waveform synthesised from our bands.
- **projectM** (LGPL-2.1, Emscripten build) and **Hydra** (AGPL-3.0): both need WebGL, so skip them for Chromecast.
- No open-source visualizer built as a Chromecast receiver turned up. `shokimble/cast-canvas` streams a canvas as video instead (the phone-mirroring idea above).

## Device tests that settle the unknowns (smallest first)

| Test | Settles | How |
|---|---|---|
| T1 | whole mix | spike DSP; the OLED shows a 3-band meter; play a Move clip and a Schwung slot; mute each in turn |
| T2 | background | Back to suspend; the service log keeps receiving frames while you play the Move |
| T3 | beat and bar | the OLED shows `beat mod 4`, bar and bpm against Move's metronome; start/stop; load the module while Move is playing; see whether `songBeats` gives bar alignment |
| T4 | co-run | `shadow_corun_begin_cede(CORUN_TARGET_MOVE_NATIVE, track, everything except KNOBS)`: do the pads still play Move normally, and do our knobs arrive? |
| T5 | Chromecast | cast a probe page: `webgl`/`webgl2` contexts, `UNMASKED_RENDERER`, requestAnimationFrame fps for ranks 1-6; the page posts the results to the service and the Move OLED shows them |
| T6 | delay | "flash test": white flash on every beat plus Move's metronome; film the TV and the Move with a phone in 240 fps slow motion; frames between click and flash × 4.2 ms = residual delay; trim with Shift + jog until it is 0 |

## First spike (then stop)

1. `tinyvisuals.so`: audio FX only, `end_of_chain` and `suspend_keeps_js` under `capabilities` (TinyKaraoke has the latter at the top level, which is why it never suspends). Measures bass power and bass onsets; reads beat position and bpm; link thread at 100 Hz.
2. `ui.js`: OLED meter + beat readout (tests T1-T3); **one pad** → `burst` with velocity; that pad's LED flashes at once; the target step LED blinks until the burst lands.
3. Service: cast (reused), the clock, the next-beat scheduler, `/api/probe`.
4. Page: full-screen colour that flashes with the bass, one burst at the scheduled time, the probe readout (T5), flash-test mode (T6).

Success: the burst lands on the beat on the TV however late it was sent; the probe shows WebGL support and fps; the delay is measured.

## Opus or Sonnet

- **Opus:** the DSP analysis and onset detection, the link thread and seqlock, the scheduling protocol and clock sync, kick prediction, co-run handling.
- **Sonnet:** the scenes, palettes and brushes on the page, the OLED layouts, help text, the phone controller page.

## Web sources
- Google Cast UX guidelines (WebGL, low-power device): https://developers.google.com/cast/docs/ux_guidelines
- Butterchurn (MIT, WebGL 2): https://github.com/jberg/butterchurn , https://unpkg.com/butterchurn@2.6.7/README.md
- Butterchurn presets credits / licence: https://churn.leyanlo.com/credits
- projectM (LGPL-2.1): https://github.com/projectM-visualizer/projectm
- Hydra (AGPL-3.0): https://github.com/hydra-synth/hydra-synth
- sheep-viz (MIT): https://sheep-xi.vercel.app/about.html
- cast-canvas: https://github.com/shokimble/cast-canvas
- Chromecast hardware: https://www.cnx-software.com/2020/10/01/google-chromecast-with-google-tv-runs-android-tv-os-ships-with-a-remote-control/ , https://www.androidauthority.com/google-tv-streamer-processor-3468418
- Receiver WebGL note and 30 fps mirror cap: https://github.com/jussikinnula/scorch/issues/248

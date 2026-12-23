# TinyVisuals

**Turn your Ableton Move into a VJ.** Play something, and your TV fills with visuals that follow the beat, the kick and the drops.

<p align="center">
  <img src="docs/img/milkdrop.jpg" alt="A MilkDrop preset: swirling orange, green and blue shapes" width="49%">
  <img src="docs/img/ink.jpg" alt="The Ink scene: bright coloured inks swirling together" width="49%">
</p>

- **24 scenes and 239 MilkDrop presets**, mixed like a VJ's two decks
- **Pads you paint with**: slide your fingers and the picture follows
- **A Virtual VJ** that runs the show for you: Techno, House, Rave, Rock or Chill
- **YouTube and Vimeo videos** as visuals: paste a link on the phone page and mix it with everything else
- **On a Chromecast or in any browser**, with a touch remote for your phone

TinyVisuals is an overtake module for [Schwung](https://github.com/charlesvestal/schwung). It's an early release, so expect a few rough edges.

> **Flashing lights:** some visuals flash and strobe. "No flashing" (press Menu until you reach the options) cuts it down a lot, but can't promise none.

## Install

You need a Move running Schwung 1.10 or newer.

1. Open Schwung Manager (`http://move.local:7700`) and go to **Modules**.
2. At the bottom, open **Install Custom Module**, paste `fleshinachair/tinyvisuals` and press **Install from GitHub**.
3. Restart Schwung.

## Get going

1. Open **TinyVisuals** from Schwung's overtake section.
2. Press **Menu**, turn the jog to your Chromecast, and click. TVs with Chromecast built in, as most Android TVs and Google TVs have, should show up there too. No Chromecast? Open `http://move.local:8090` in any browser on the same Wi-Fi.
3. Play some music, and slide your fingers over the pads.

## The controls

![The Move's front panel, with a label on each control TinyVisuals uses](docs/img/controls.png)

| Knob | Does |
|---|---|
| **1, 2** Scene A, Scene B | Pick the two scenes |
| **3** A / B | Fades between them. **Shift + turn**: a smooth fade on the next bar |
| **4** Merge | How the two mix |
| **5** Colour | Turns the colours round |
| **6** Energy | How wild it gets. **Shift + turn**: the list of MilkDrop presets (click the jog to play one), or the scene's own setting |
| **7** Trails | How long the picture lingers |
| **8** Mirror | Kaleidoscopes, and mirrors that splice both scenes |

| Button | Does |
|---|---|
| **Left / Right** | Change what the pads do |
| **Menu** | Steps through your TVs, the MilkDrop presets, your videos, a QR code for the phone remote, and the options. **Shift + Menu**: stats on the TV |
| **Shift + Loop** | The next Virtual VJ |
| **Up / Down** | Next or previous YouTube or Vimeo video ([add links on your phone](#your-phone-and-videos)) |
| **Back** | Hold it and let go: back to Move, visuals still running. **Shift + Back**: quit |
| **Loop** | A flash test. If the TV is off the beat, hold Shift and turn the jog until the flash meets the click |

There's help on the Move too: **Global Settings → System → Help**. If you use Schwung's screen reader, TinyVisuals speaks its menus, knobs and buttons.

## Your phone, and videos

Press **Menu** until the QR code shows and scan it, or open `http://move.local:8090/r`. The same page is in Schwung Manager, under **Remote UI**, in the **Tool** tab.

![The phone page in three parts: a touch pad with the Virtual VJ under it, buttons for the effects with the mixer's knobs, and a list of saved videos](docs/img/phone.png)

- **Touch:** drag a finger and the picture on the TV moves with it.
- **Everything else:** the scenes, the MilkDrop presets, the effects, the mixer and the Virtual VJ.
- **Web Video:** paste a link to a YouTube video or playlist, or a Vimeo video, press **Add and play**, and pick the **Web Video** scene.

Up to 24 videos stay saved, **Up / Down** on the Move steps through them, and the Virtual VJ can bring them into the show. They play without sound, and some can't be played outside their own site.

## The pads

**Left** and **Right** go through four layouts. The Move's screen says what each row does.

### Play

![Play: every pad is a spot on the picture, with a lit trail behind a sliding finger](docs/img/pads-play.png)

On MilkDrop, slide rather than tap: a single tap won't do much there.

### Scenes

![Scenes: 16 scenes on the top two rows, saved looks on the third, live controls on the bottom](docs/img/pads-scenes.png)

### Virtual VJ

![Virtual VJ: the styles on the top row, how much it plays the pads on the second, your own taps on the third, live controls on the bottom](docs/img/pads-vj.png)

Turn a knob to take it back from the VJ for 30 seconds.

### Effects

![Effects: eight effects, one to a column, stronger the higher the pad, and live controls on the bottom](docs/img/pads-effects.png)

## Share a clip

Record the TV picture, your Move and its sound as an MP4 small enough for Discord. You need this repository on a PC with Chrome and Node, and an SSH key on your Move:

```
MOVE_HOST=move.local node scripts/record.mjs
```

Press Record, play, and the file lands in your Videos folder. YouTube and Vimeo videos can't be recorded, so MilkDrop shows in their place.

## Build it yourself

With zig, Go and Node:

```
bash scripts/build.sh
MOVE_HOST=move.local bash scripts/install.sh
```

## Thanks

MilkDrop is by Ryan Geiss, and it runs here on [Butterchurn](https://github.com/jberg/butterchurn) by Jordan Berg. Each preset is by the authors in its name. The beat tracking is [aubio](https://aubio.org).

TinyVisuals is licensed under [GPL-3.0](LICENSE).

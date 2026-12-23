# TinyVisuals

**Turn your Ableton Move into a VJ.** Play something, and your TV fills with visuals that follow the beat, the kick and the drops.

<p align="center">
  <img src="docs/img/milkdrop.jpg" alt="A MilkDrop preset: swirling orange, green and blue shapes" width="49%">
  <img src="docs/img/ink.jpg" alt="The Ink scene: bright coloured inks swirling together" width="49%">
</p>

TinyVisuals is an overtake module for [Schwung](https://github.com/charlesvestal/schwung). It's an early build, so expect a few rough edges.

> **Flashing lights:** some visuals flash and strobe. "No flashing" (in the options) cuts it down a lot, but can't promise none.

## Get going

1. Open **TinyVisuals** from Schwung's overtake section.
2. Press **Menu**, turn the jog to your Chromecast, and click. No Chromecast? Open `http://move.local:8090` in any browser on the same Wi-Fi.
3. Play some music. It starts on MilkDrop, changing presets as the music goes.

Hits landing off the beat? Press **Loop** for a flash test, then hold Shift and turn the jog until the flash meets the click.

## Play with it

**Drag your fingers across the pads.** This is the fun bit, especially on the MilkDrop presets: a single tap won't do much there, but a drag paints colour into the picture and pulls it around. In Ink, the pads are like fingers in water. Press harder for more.

| I want to... | Do this |
|---|---|
| Let it run itself | **Shift + Loop** picks a Virtual VJ: Techno, House, Rave, Rock or Chill |
| Let the VJ play the pads too | In the **Virtual VJ** pads, the second row sets how much. In Play you see its fingers move across your pads |
| Change what the pads do | **Left / Right**: Play, Scenes, Virtual VJ, Effects |
| Mix two scenes | **Knobs 1 and 2** pick them, **knob 3** fades between them |
| Change the look | **Knobs 4 to 8**: merge, colour, energy, trails, mirror |
| Pick a MilkDrop preset | **Shift + knob 6** while MilkDrop is on, or **Menu** twice. Scroll, then click to play. Nobody sees you browsing. It stays on until you pick another, or a Virtual VJ takes over |
| Save a look | In Scenes, **Shift + a pad** in the third row. Press it later to bring the look back |
| Use my phone | Press **Menu** until the QR code shows, and scan it |
| Play a YouTube or Vimeo video | Add the link on the phone page |
| See what's playing | **Shift + Menu** shows text on the TV: the scene, the preset's name and the beat |
| Go back to Move | **Hold Back** for a second and let go: the visuals keep running. **Shift + Back** stops them. A tap only closes a list |

There are 24 scenes and 239 MilkDrop presets, so have a wander.

## Share a clip

Record the TV picture, your Move and its sound as an MP4 that fits on Discord. On a PC with Chrome and Node, and an SSH key on your Move:

```
MOVE_HOST=move.local node scripts/record.mjs
```

Press Record, play, and the file lands in your Videos folder. Web Video isn't recorded.

## Install

You need a Move running Schwung 1.10 or newer. To build it you need zig, Go and Node:

```
bash scripts/build.sh
MOVE_HOST=move.local bash scripts/install.sh
```

Restart Schwung the first time.

## Thanks

MilkDrop is by Ryan Geiss, and it runs here on [Butterchurn](https://github.com/jberg/butterchurn) by Jordan Berg. Each preset is by the authors in its name. The beat tracking is [aubio](https://aubio.org).

TinyVisuals is licensed under [GPL-3.0](LICENSE).

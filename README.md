# TinyVisuals

**Turn your Ableton Move into a VJ.** Play something, and your TV fills with visuals that follow the beat, the kick and the drops.

<p align="center">
  <img src="docs/img/milkdrop.jpg" alt="A MilkDrop preset: swirling orange, green and blue shapes" width="49%">
  <img src="docs/img/ink.jpg" alt="The Ink scene: bright coloured inks swirling together" width="49%">
</p>

- **24 scenes and 888 MilkDrop presets**, mixed like a VJ's two decks, with 51 ways to change from one to the next
- **Pads you paint with**: slide your fingers and the picture follows
- **A Virtual VJ** that runs the show for you: Techno, House, Rave, Rock or Chill
- **YouTube and Vimeo videos** as visuals: paste a link on the phone page and mix it with everything else
- **On a Chromecast or in any browser**, with a touch remote for your phone

TinyVisuals is an overtake module for [Schwung](https://github.com/charlesvestal/schwung). It's an early release, so expect a few rough edges.

> **Flashing lights:** some visuals flash and strobe. "No flashing" (press Menu until you reach the options) cuts it down a lot, but can't promise none.
>
> The strobe stays at 3 flashes a second or fewer unless you unlock the fast one. See [Strobe](#strobe).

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
| **6** Energy | How hard the picture moves with the beat: hardly at 0, wild at 100. **Shift + turn**: the list of MilkDrop presets (the [MilkDrop pads](#milkdrop) are quicker), or the scene's own setting |
| **7** Trails | How long the picture lingers |
| **8** Mirror | Kaleidoscopes, and mirrors that splice both scenes |

| Button | Does |
|---|---|
| **Left / Right** | Change what the pads do |
| **Menu** | Steps through your TVs, the MilkDrop presets, your videos, a QR code for the phone remote, and the options. **Shift + Menu**: stats on the TV |
| **Loop** | Stops the Virtual VJ and stays on what the TV shows. Press it again and the VJ is back. It works on every screen. **Shift + Loop**: the next Virtual VJ |
| **Up / Down** | Next or previous YouTube or Vimeo video ([add links on your phone](#your-phone-and-videos)) |
| **Back** | Hold it and let go: back to Move, visuals still running. **Shift + Back**: quit |

The buttons you can use glow, so you can find them in the dark, and **Loop** is bright while the VJ runs. Hold **Shift** and the buttons and knobs it changes light up.

### Visuals for a DJ mixer, or anything else

TinyVisuals moves to what the Move plays. To have it move to something else, plug that into the Move's **line in**: a spare output of a DJ mixer (record or booth), a phone or another instrument. Press **Menu** until the options show, go to **Hear: the Move** and click, so it says **line in**. Your phone has it too, under **Listen to**.

The Move only listens: it doesn't play the sound, so your speakers stay where they are. Keep the Move stopped, and the visuals go by the beat they hear. With nothing plugged in, the Move's microphone hears the room.

**TV behind the sound?** Press **Menu** until the options show and click **Flash test**, the last one: the TV flashes on each beat. Hold **Shift** and turn the jog until the flash meets the click. The kicks go by this too.

There's help on the Move too: **Global Settings → System → Help**. If you use Schwung's screen reader, TinyVisuals speaks its menus, knobs and buttons.

## Your phone, and videos

Press **Menu** until the QR code shows and scan it, or open `http://move.local:8090/r`. The same page is in Schwung Manager, under **Remote UI**, in the **Tool** tab.

![The phone page in three parts: a touch pad with the Virtual VJ under it, buttons for the effects with the mixer's knobs, and a list of saved videos](docs/img/phone.png)

- **Preview:** see the next scene or preset on your phone first, to the same music, then press **Play on TV**.
- **Touch:** drag a finger and the picture on the TV moves with it.
- **MilkDrop:** search the presets by name or by kind, keep your favourites, and choose what the VJ plays: all of them, your favourites or one kind.
- **Everything else:** the scenes, the changes between them, the effects, the mixer and the Virtual VJ.
- **Web Video:** paste a link to a YouTube video or playlist, or a Vimeo video, press **Add and play**, and pick the **Web Video** scene.

Up to 24 videos stay saved, **Up / Down** on the Move steps through them, and the Virtual VJ can bring them into the show. They play without sound, and some can't be played outside their own site.

## The pads

**Left** and **Right** go through five layouts, and a sixth once you unlock the [fast strobe](#strobe). The Move's screen says what each row does.

### Play

![Play: every pad is a spot on the picture, with a lit trail behind a sliding finger](docs/img/pads-play.png)

On MilkDrop, slide rather than tap: about a third of the presets answer a tap, the rest want a finger drawn across them.

### Scenes

![Scenes: 16 scenes on the top two rows, saved looks on the third, live controls on the bottom](docs/img/pads-scenes.png)

### Fade, held

![Hold the Fade pad: 24 ways to change scene on the top three rows, flowing ones first, then shapes, then hard ones](docs/img/pads-fade.png)

A tap on **Fade** picks a way for you. Hold it and tap one of these, and the picture fades to the other scene that way on the next bar. It works in every layout but Play.

### MilkDrop

![MilkDrop: a kind of preset on each of the first ten pads, then any kind, back and next, your own presets on the third row, live controls on the bottom](docs/img/pads-milkdrop.png)

The quick way through all 888. Tap a kind for a preset, and again for another. To find one by name, turn the jog and click.

### Line up what's next

Hold **Shift** and tap a scene or a kind of preset, and it waits while the TV stays as it is. **Cut** plays it at once, **Fade** on the next bar. Keep pressing **Cut** to go back and forth between two presets: each carries on from where it left off.

### Virtual VJ

![Virtual VJ: the styles on the top row, how much it plays the pads on the second, your own taps on the third, live controls on the bottom](docs/img/pads-vj.png)

Like what you see? Press **Loop** and the VJ stops there, from any screen. Press it again to bring the VJ back. Or turn a knob to take just that one back for 30 seconds. While it's on, every screen on the Move has a small tag that says which one: **VJT** (Techno), **VJH** (House), **VJR** (Rave), **VJK** (Rock) or **VJC** (Chill). The three bars in it show how much it plays the pads.

The lamps on the main screen light up when a picture is showing (**TV**, blinking while it waits for one), when something is lined up (**NEXT**), and for the mirror (**MIR**), freeze (**FRZ**) and strobe (**STRB**).

### Effects

![Effects: eight effects, one to a column, stronger the higher the pad, and live controls on the bottom](docs/img/pads-effects.png)

### Strobe

The **Strobe** pad on the bottom row flashes white on the beat, at 3 flashes a second or fewer.

For club speeds, press **Menu** until the options show, go to **Strobe: safe** and click. The Move warns you, and a second click unlocks it. Then the strobe has a layout of its own:

![Strobe: eight speeds on the top row, eight colours on the second, six shapes and two patterns on the third, live controls on the bottom](docs/img/pads-strobe.png)

Hold a pad on the top row and the TV flashes at that speed. Slide to the next pad to change speed without a break. **Safe** is the slow one, the next six are notes from 1/4 to 1/32 (it starts at 1/8T), and **Hz** ignores the beat and flashes as often as knob 2 says, up to 25 a second.

**Hold a colour** for the strobe on its own: the visuals go dark and only that colour flashes, until you let go. A quick tap is a flick of it. While the strobe is already on, a colour pad just changes its colour.

- **Shapes:** the whole picture, its two sides in turn, squares in turn, the picture as a negative, or **B&W**: the picture in stark black and white, every other flash its negative. Pick a colour and it's black and that colour. **Stop motion** is the dark club: black, with one still of the picture in each flash. It looks best at 1/8T, or at 6 to 10 a second.
- **Patterns:** bursts (a beat on, a beat off), a build that gets faster and faster, or random (knob 5). Tap the lit pad again for steady flashes.
- **Knobs:** 1 speed, 2 Hz, 3 colour, 4 shape, 5 pattern, 6 brightness, 7 flash length. Hold **Shift** for the mixer's knobs.

While you hold it, the Move's screen flashes at the same speed as the TV. The **Strobe** pad in the other layouts uses the same settings, and the phone page has them too. The Virtual VJ also presses it now and then, set the way you left it: for a bar at most, on a drop or at the end of a phrase, and at least 45 seconds apart. Chill never does.

**Fast flashing can cause seizures**, also in people who never had one. Ask everyone who can see the TV before you unlock it. A line on the TV says when it's on. Click **Strobe: FAST** in the options to go back to safe.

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

MilkDrop is by Ryan Geiss, and it runs here on [Butterchurn](https://github.com/jberg/butterchurn) by Jordan Berg. Each preset is by the authors in its name; most come from [Cream of the Crop](https://github.com/projectM-visualizer/presets-cream-of-the-crop), ISOSCELES' pick of the best, kept by the [projectM](https://github.com/projectM-visualizer) project. If one is yours and you'd rather it wasn't here, open an issue and it goes. Most of the changes between scenes are from [GL Transitions](https://gl-transitions.com). The beat tracking is [aubio](https://aubio.org).

TinyVisuals is licensed under [GPL-3.0](LICENSE).

# Better Theater (Custom)

A personal fork of [Better Theater](https://github.com/TitiMonky/titimonky-foundry-modules) 1.4.1 by
[TitiMonky](https://github.com/TitiMonky), with extra staging tools. It has its own module id
(`better-theater-custom`), so its settings and stage are separate from the original. **Do not enable both modules at
the same time.**

Install in Foundry with this manifest URL:

```
https://github.com/El1xio/better-theater-custom/releases/latest/download/module.json
```

## What this fork adds

- **Drag portraits anywhere.** Everyone can drag any portrait out of the oval and drop it anywhere on their own
  screen. Positions are per player and follow window resizes. **Double-click** a portrait to send it back to the oval.
  Because of this, portraits no longer let clicks through to the map.
- **Portrait size, shared then free.**
  - The GM sets a portrait's size for everyone with a slider (50% to 500%) or buttons in its menu: **0** (100%),
    **1 to 5** (configurable presets, 120/140/160/180/200% by default) and **original image size** (1 image pixel =
    1 screen pixel, shrunk only if larger than the screen). It stacks with spotlight.
  - Each player can then change the size of any portrait on their own screen. A link button brings them back to the
    GM's size.
  - Whenever the GM picks a size again (even the same one), everyone rejoins it.
- **No crop, no compression.** Portraits show the original image file, whole, with the frame following the image's
  proportions.
- **Appearance settings** (per player): floating on/off, portrait opacity, and edge fade amount (0 = whole image, no
  fade).

## Putting someone on stage

- The **🎭 button** next to the chat opens the theater menu.
- From a character sheet: **Add to theater** in the sheet's header menu.
- From a token: the theater button in the token's right-click panel.
- From the Actors tab: right-click a character, **Add to theater**.
- Or simply drag a character from the Actors tab and drop it on the 🎭 button.

The portrait uses the character's artwork and name, and follows them if they change. Portraits chosen in Theatre
Inserts or in the original Better Theater are picked up automatically.

## For players

- Add your own character (or choose among yours if you have several).
- Click your portrait to open its menu: **emotion** badge, **mirror**, **open the sheet**, **remove**, raise your hand,
  and the size controls (for you only).
- Click someone else's portrait to change its size on your screen.
- **Hide one portrait**: the eye on its name plate hides it on your screen until you reload; click the crossed eye
  to bring it back.
- **Hide for me**: hides the theater on your screen only (eye button next to 🎭, or Alt+H).

## For the GM

- **Add an image**: pick any picture; its file name becomes the portrait's name.
- **Add a character**: a searchable list, player characters first.
- Click any portrait to **hide it for everyone** (you still see it, faded), **spotlight** it, **rename** it, set its size for everyone, set an emotion, mirror it, open the
  sheet or remove it.
- **Hide for everyone**: lowers the curtain. Players no longer see the theater; you still see it, faded.
- **Clear the theater**: removes every portrait at once (asks for confirmation first).

## Speech bubbles

When a character on stage speaks in the chat, their line appears for a few seconds in a bubble next to their
portrait. No bubble for dice rolls, private messages, or `/ooc` lines.

## Raise your hand

- Press **Alt+L**, or use the ✋ button in your portrait's menu. Press again to lower your hand.
- A ✋ with your place in line appears on your portrait and next to your name in the players list.
- The GM hears a short sound, sees the count on the 🎭 button, and can **give the floor** or lower hands.

## Settings

| Setting | Who | What it does |
|---|---|---|
| Maximum portraits shown | GM, whole table | Beyond that, the GM's oldest images are tucked into a "+N" badge. |
| Speech bubbles | GM, whole table | Turn chat bubbles on or off. |
| Size buttons 1 to 5 (%) | GM, whole table | Five percentages for the size buttons (50 to 500). |
| Portrait size | Each player | Small, normal or large, on your own screen. |
| Floating portraits | Each player | Turn the gentle swaying on or off. |
| Portrait opacity (%) | Each player | 10 to 100. |
| Edge fade (%) | Each player | 0 = whole image, higher = wider, softer oval fade. |
| Raised hand sound | GM | The little sound when a player raises their hand. |

## Good to know

- Character sheets and dialog windows always stay in front of the theater.
- The GM needs to be connected for shared changes to go through.
- Images are shown at full quality: very large images use more memory on every player's computer.

## Compatibility

Foundry VTT v12, v13 and v14. Works with any game system; no other module needed.

## License

MIT, © 2026 TitiMonky (original Better Theater). Fork changes under the same license.

## Changelog

### 1.4.1-custom.5

- New **hide for everyone** button (eye) in a portrait's menu, for the GM: players no longer see that portrait; the GM
  still sees it, faded, and clicks the button again to bring it back.
- Fixed the eye icon on the name plates, which showed as an empty box.

### 1.4.1-custom.4

- New **eye button on each portrait's name plate** (shows on hover): hides that portrait on your screen only, until
  you reload. Only its name plate stays, with a crossed eye to bring it back.

### 1.4.1-custom.3

- New **eye button** next to the 🎭 button: hides / shows the portraits on your screen in one click (same as Alt+H).
  It turns gold with a crossed eye while the theater is hidden.

### 1.4.1-custom.2

- Enlarged portraits in the oval no longer overflow past the top (or the sides and bottom) of the screen: they are
  pushed back inside, keeping their place in the oval as much as possible.

### 1.4.1-custom.1

- First release of the fork: draggable portraits for everyone, GM-shared portrait size (50–500%, buttons 0–5,
  original size) with local player overrides, full-quality uncropped images, per-player appearance settings.

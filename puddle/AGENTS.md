# Puddle film — notes for AI agents (Codex, Claude Code, …)

A short animated film made in three.js, played at rotted.org/puddle. The maker directs it in plain
English and is not a programmer: keep explanations short and plain, and show the result.

## Files (this folder only — don't touch the rest of the site)
- `index.html` — the page, deliberately plain (browser-default text and buttons on black, heading "movie"):
  the film's stage plus Play/Pause and Fullscreen. film.js also needs the hidden Replay, Sound, scrubber,
  time and Slow-mo elements and the hidden #pal/#grad divs, so keep them in the page.
- `viewer.js` — starts the film paused; the first Play also turns the sound on. Fullscreen (F key, Space = play/pause).
- `loop.js` — the loop button ("Loop from here" → "Loop to here" → "Stop loop") and the red loop mark under the timeline.
- `film.js` — the whole film: models, animation, cameras, effects, sound. Almost every change goes here.
- `director.js` — a settings/undo layer the film is built on. Rarely needs changing.
There is no build step: plain ES modules, three.js 0.160 from a CDN (see the import map in index.html).

## The film (about 102 s, one continuous timeline)
Night desert; a red creature made of flowing strings (the "string guy") dives into a puddle. Day: a sunburnt
flea (a salmon box with thin black stick legs and arms, black square eyes, angry brows) runs in, skids, spits,
bends to drink, sees his reflection and winks at himself, dunks his hot head (steam douse), looks into the
water from below, the string guy darts up and bursts out, the flea kicks off into a long flight, lands,
looks parched and annoyed, the string guy crawls at him on all fours, he sighs, spits and runs off west
with a dust trail while a strand reaches out of the dust behind him.
Shot ids, in order: night, sunrise, skid, spit, reveal, mouth, bend, pov-drink, silhouette, under-face,
under-hold, dart, burst-side, burst-wide, burst-far, look-up, pov-fall, kick, flight, lips, eyes-water,
water, eyes-creature, crawl, sigh-run, run-front (the list with lengths is DEFAULT_SHOTS at the top of film.js).

## How film.js works
- Everything lives inside `export function start(ctx)`, split into sections that begin with
  `//@section name — description`. **Keep those marker lines** (the copy of the film inside Claude uses them).
- `t` is film time in seconds. Moments have time variables made in the "shots" section, e.g. T3, T_SPIT,
  T_PRESS (face into the water), T_PULLQ, T_RUN, T_LAND. `shotAt(t)` gives `{shot:{id,start,dur}, lt}`.
- Helpers: `V(x,y,z)`, `C(hex)`, `flat(color, opts)` (flat unlit material), `lerp`, `cl(x,min,max)`,
  `ss(a,b,x)` (smoothstep), `rngF(seed)`. Scene objects: `scene`, `cam`, `F` (the flea's parts), `PX`/`PCZ`
  (puddle centre). y is up, ground is y = 0.
- `render(t)` draws one frame. `extrasFrame(t)` (section "extras") runs every frame: a good home for new things.

## Rules (these are what keep it from glitching)
- **Deterministic:** the picture must depend only on `t`. Scrubbing jumps around, so nothing may build up
  frame to frame (except the existing spring simulations, which re-simulate from 0).
- Anything new must hide itself outside its own moment, and meshes are created once, never per frame.
- **Sound goes through the existing system only:** one-shots in the sound-events list
  (`E.push([time, ()=>FX.name(volume)])`), new one-shot sounds added to `FX` using `nz()`/`tone()`,
  continuous sounds as a layer in `sndInit` with its volume set in `sndFrame`. Never create another
  AudioContext; sound must obey the Sound button. Typical volumes are 0.05–0.4.
- Look: hard flat colours, no lighting, no textures, chunky readable shapes. Match what's there.
- Keep existing `layer(...)` calls. Make the smallest change in the place it belongs.

## Testing before you finish
1. Serve the folder (e.g. `python3 -m http.server` in the repo root) and open `/puddle/`.
2. Check the browser console for errors while it plays, and scrub through every shot.
3. `index.html?still&t=45.3` opens paused at a time; `window.__setT(45.3)` jumps there from the console.
4. Look at the moments you changed, and at least one moment before and after them.

## Publishing
This is a GitHub Pages site: pushing to `main` puts it live at rotted.org/puddle. Use clear commit messages.

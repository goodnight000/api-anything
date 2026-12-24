// The pictures the README shows. `node docs/media/draw.mjs` writes them all; `node docs/media/draw.mjs
// race wall` only those. Each is drawn for a desktop column in light and dark, and once for a phone in
// colours that follow the page: when a reader forces a theme, GitHub rewrites every <source> that names
// a colour scheme and drops its width, so the phone's source may only name a width.
import { repair, writes } from "./guards.mjs";
import { hero } from "./hero.mjs";
import { how } from "./how.mjs";
import { ADAPTIVE, THEMES } from "./kit.mjs";
import { race } from "./race.mjs";
import { wall } from "./wall.mjs";
import { weight } from "./weight.mjs";

const PICTURES = { hero, how, weight, wall, race, repair, writes };

/** name -> () => { file name: SVG } */
export const readme = Object.fromEntries(
  Object.entries(PICTURES).map(([name, draw]) => [
    name,
    () => ({
      [`${name}-light.svg`]: draw(THEMES.light, true),
      [`${name}-dark.svg`]: draw(THEMES.dark, true),
      [`${name}-phone.svg`]: draw(ADAPTIVE, false),
    }),
  ]),
);

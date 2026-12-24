// What the README's pictures share: two themes, an inlined font, text that can be measured, and a
// timeline. Each picture is a function of (theme, wide) and is drawn for a desktop column (1000 units)
// and a phone (400 units), so a unit is about a CSS pixel on both.
import { readFileSync } from "node:fs";
import { join } from "node:path";

const font = (name) => readFileSync(join(import.meta.dirname, "..", "fonts", `${name}.woff2`)).toString("base64");
// Geist and Geist Mono (fonts/OFL.txt), the Latin variable faces of @fontsource-variable cut down to
// U+0020-007E, U+00A0-00FF and a few signs with pyftsubset.
// Inlined because an SVG in an <img> can load nothing. System faces stand in where data: fonts are blocked.
const FACES = ["geist", "geist-mono"]
  .map(
    (f) =>
      `@font-face{font-family:${f};font-weight:100 900;font-display:swap;src:url(data:font/woff2;base64,${font(f)})}`,
  )
  .join("");
export const SANS = "geist, -apple-system, 'Segoe UI', Helvetica, Arial, sans-serif";
export const MONO = "geist-mono, ui-monospace, Menlo, Consolas, 'Liberation Mono', monospace";

// The website's colours: warm neutrals, orange for a browser, blue for API Anything.
export const THEMES = {
  light: {
    bg: "#f5f4f0",
    panel: "#ffffff",
    line: "#dddbd3",
    text: "#0b0b0b",
    text2: "#55534d",
    muted: "#706e67",
    api: "#2a78d6",
    apiText: "#1f63b8",
    onApi: "#ffffff",
    browser: "#eb6834",
    browserText: "#b2430f",
    ok: "#1a7f37",
    solid: "#0b0b0b",
    onSolid: "#f5f4f0",
    slab: "#0f0f0e",
  },
  dark: {
    bg: "#171716",
    panel: "#242422",
    line: "#3a3a37",
    text: "#f1f0eb",
    text2: "#b9b8b0",
    muted: "#98978f",
    api: "#3987e5",
    apiText: "#7db4f5",
    onApi: "#ffffff",
    browser: "#e5703e",
    browserText: "#f2935f",
    ok: "#4cc563",
    solid: "#f1f0eb",
    onSolid: "#171716",
    slab: "#0a0a09",
  },
};
/** Colours as CSS variables, set by svg() for whichever theme the page is in. */
export const ADAPTIVE = Object.fromEntries(Object.keys(THEMES.light).map((k) => [k, `var(--${k})`]));
const VARIABLES = ((set) => `${set("light")}@media (prefers-color-scheme:dark){${set("dark")}}`)(
  (mode) =>
    `:root{${Object.entries(THEMES[mode])
      .map(([k, v]) => `--${k}:${v}`)
      .join(";")}}`,
);
/** Colours on the slab, which is dark in both themes. */
export const SLAB = {
  text: "#f1f0eb",
  muted: "#a3a29a",
  line: "#33332f",
  api: "#4d97ee",
  num: "#7db4f5",
  ok: "#4cc563",
};

export const OUT = "cubic-bezier(.16,1,.3,1)";
export const INOUT = "cubic-bezier(.77,0,.175,1)";
export const SINE = "cubic-bezier(.37,0,.63,1)";

export const r1 = (n) => Math.round(n * 10) / 10;
export const esc = (s) =>
  String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// Advance widths of Geist at weight 500, for U+0020 to U+007E, in thousandths of an em.
const ADVANCE = [
  243, 228, 361, 515, 643, 810, 649, 186, 290, 290, 427, 562, 213, 418, 213, 494, 673, 406, 630, 625, 629, 641, 604,
  531, 624, 606, 302, 302, 546, 544, 546, 570, 925, 689, 688, 713, 701, 609, 595, 713, 716, 280, 607, 656, 583, 890,
  745, 751, 657, 745, 680, 654, 568, 694, 688, 968, 633, 594, 561, 361, 470, 361, 438, 558, 258, 565, 608, 563, 608,
  576, 412, 607, 591, 256, 284, 609, 282, 885, 591, 588, 608, 608, 394, 537, 410, 586, 560, 829, 607, 553, 552, 395,
  274, 395, 523,
];
/** Width of a line of Geist; `ls` is letter-spacing in em. Bold is about 2% wider than 500. */
export const width = (s, size, ls = 0) =>
  [...s].reduce((w, c) => w + (ADVANCE[c.charCodeAt(0) - 32] ?? 600) / 1000 + ls, 0) * size * 1.02;
export const monoWidth = (s, size) => s.length * size * 0.6;

/** <text>. `s` is a string or runs of [string, fill, weight]. Spaces are kept. */
export function text(x, y, s, o = {}) {
  const keep = (t) => esc(t).replace(/^ | $| {2}/g, (m) => "\u00a0".repeat(m.length));
  const body = Array.isArray(s)
    ? s
        .map(([t, fill, weight]) => {
          const a = `${fill ? ` fill="${fill}"` : ""}${weight ? ` font-weight="${weight}"` : ""}`;
          return `<tspan${a}>${keep(t)}</tspan>`;
        })
        .join("")
    : keep(s);
  const a = [
    o.weight ? ` font-weight="${o.weight}"` : "",
    o.mono ? ` font-family="${MONO}"` : "",
    o.anchor ? ` text-anchor="${o.anchor}"` : "",
    o.ls ? ` letter-spacing="${r1(o.ls * o.size * 10) / 10}"` : "",
    o.cls ? ` class="${o.cls}"` : "",
  ].join("");
  return `<text x="${r1(x)}" y="${r1(y)}" font-size="${r1(o.size)}" fill="${o.fill}"${a}>${body}</text>`;
}

export const rect = (x, y, w, h, fill, o = {}) =>
  `<rect x="${r1(x)}" y="${r1(y)}" width="${r1(w)}" height="${r1(h)}"${o.rx ? ` rx="${o.rx}"` : ""} fill="${fill}"` +
  `${o.stroke ? ` stroke="${o.stroke}" stroke-width="${o.sw ?? 1.5}"` : ""}${o.cls ? ` class="${o.cls}"` : ""}/>`;
export const group = (cls, body, extra = "") => `<g${cls ? ` class="${cls}"` : ""}${extra}>${body}</g>`;

/** The mark, `*`: to a programmer it means "anything". Drawn around 0,0. */
export function asterisk(arm, w, fill, cls) {
  const d = [0, 60, 120]
    .map((deg) => {
      const a = (deg * Math.PI) / 180;
      const [dx, dy] = [r1(arm * Math.sin(a)), r1(arm * Math.cos(a))];
      return `M${-dx},${-dy}L${dx},${dy}`;
    })
    .join("");
  return `<path class="${cls}" d="${d}" stroke="${fill}" stroke-width="${w}" stroke-linecap="round"/>`;
}

/**
 * One loop of `total` seconds that every moving element shares, so nothing drifts apart. `still` is the
 * second a reader who asked for reduced motion sees, held; `from` is where the loop starts on load.
 */
export class Timeline {
  constructor(total, { still = 0, from = 0 } = {}) {
    Object.assign(this, { total, still, from, css: "", seen: new Map() });
  }

  /**
   * A class whose element starts as `init` and follows `steps`, each [start, seconds, props, easing].
   * Props: x, y (px), s, sx, sy (scale), r (degrees), o (opacity), dash (stroke-dashoffset), fill.
   * `hold` overrides what the still frame shows.
   */
  move(init, steps, { origin, hold } = {}) {
    const frames = [[0, init]];
    let state = init;
    let still = init;
    for (const [at, secs, props, ease] of steps) {
      frames.push([at, state, ease ?? OUT]);
      state = { ...state, ...props };
      frames.push([at + Math.max(secs, 0.01), state]);
      if (at <= this.still) still = state;
    }
    frames.push([this.total, state]);
    const keys = new Set([init, ...steps.map((s) => s[2])].flatMap((p) => Object.keys(p)));
    const body = frames
      .map(([at, props, ease]) => {
        const pct = Math.round((Math.min(at, this.total) / this.total) * 1e5) / 1e3;
        return `${pct}%{${declare(props, keys)}${ease ? `;animation-timing-function:${ease}` : ""}}`;
      })
      .join("");
    const base = `${declare({ ...still, ...hold }, keys)}${origin ? `;transform-box:fill-box;transform-origin:${origin}` : ""}`;
    const id = base + body;
    if (!this.seen.has(id)) {
      const name = `m${this.seen.size}`;
      this.seen.set(id, name);
      this.css += `@keyframes ${name}{${body}}.${name}{${base};animation:${name} ${r1(this.total)}s linear ${-this.from}s infinite}`;
    }
    return this.seen.get(id);
  }
}

function declare(p, keys) {
  const out = [];
  if (["x", "y", "s", "sx", "sy", "r"].some((k) => keys.has(k))) {
    const t = [`translate(${r1(p.x ?? 0)}px,${r1(p.y ?? 0)}px)`];
    if (keys.has("r")) t.push(`rotate(${p.r ?? 0}deg)`);
    if (keys.has("s") || keys.has("sx") || keys.has("sy")) t.push(`scale(${p.sx ?? p.s ?? 1},${p.sy ?? p.s ?? 1})`);
    out.push(`transform:${t.join(" ")}`);
  }
  if (keys.has("o")) out.push(`opacity:${p.o ?? 1}`);
  if (keys.has("dash")) out.push(`stroke-dashoffset:${r1(p.dash ?? 0)}`);
  if (keys.has("fill")) out.push(`fill:${p.fill}`);
  return out.join(";");
}

export function svg({ w, h, label, t, body, css = "", defs = "" }) {
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" font-family="${SANS}">` +
    `<title>${esc(label)}</title>` +
    `<style>${FACES}${t === ADAPTIVE ? VARIABLES : ""}${css}@media (prefers-reduced-motion:reduce){*{animation:none!important}}</style>` +
    `<defs>${defs}</defs>${rect(0, 0, w, h, t.bg, { rx: w > 500 ? 20 : 14 })}${body}</svg>\n`
  );
}

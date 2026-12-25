// The hero: the name's second word becomes one site after another, while the same call goes out below
// and its answer comes back.
import { asterisk, group, INOUT, monoWidth, r1, rect, SLAB, svg, Timeline, text, width } from "./kit.mjs";
import { siteCount } from "./sites.mjs";

/**
 * Real answers over plain HTTP, api-anything 0.10.1, 2026-12-24: the first record, a few of its fields.
 * `args` is split where a phone breaks the line; `more` counts the records after the first.
 */
const CALLS = [
  {
    word: "Google Maps",
    args: ["google-maps searchPlaces", 'query="ramen in vancouver"'],
    row: { name: "KINTON RAMEN ROBSON", rating: 4.6, reviews: 2025 },
    more: "19 more places",
    ms: 814,
  },
  {
    word: "Steam",
    args: ["steam getApp", "appid=504230"],
    row: { name: "Celeste", finalPrice: "CDN$ 6.49", discount: "-75%" },
    ms: 293,
  },
  {
    word: "X",
    args: ["x getUser", "screen_name=NASA"],
    row: { "core.name": "NASA", "relationship_counts.followers": 92017192, "tweet_counts.tweets": 74693 },
    ms: 224,
  },
  {
    word: "IMDb",
    args: ["imdb search", "q=dune"],
    row: { name: "Dune", year: 2021, type: "feature" },
    more: "7 more titles",
    ms: 86,
  },
];
const INTRO = 2.4;
const EACH = 3.7;
const ROLL = 0.75;

export const alt =
  "API Anything. Website data in one call, no API key. A call to Google Maps for ramen in Vancouver comes back as JSON: KINTON RAMEN ROBSON, rating 4.6, 2,025 reviews. Then the same for Steam, X and IMDb.";

export function hero(t, wide) {
  const W = wide ? 1000 : 400;
  const H = wide ? 548 : 504;
  const m = wide ? 52 : 24;
  const total = INTRO + EACH * CALLS.length;
  const tl = new Timeline(total);

  // the headline
  const words = ["Anything", ...CALLS.map((c) => c.word)];
  const ls = -0.055;
  const size = wide ? 112 : 61;
  const wordX = wide ? m + width("API", size, ls) + size * 0.17 : m - 2;
  const wordY = wide ? 142 : 144;
  const travel = size * 1.3;
  const starts = words.map((_, i) => (i ? INTRO + (i - 1) * EACH : 0));
  const headline = words
    .map((word, i) => {
      const end = starts[i + 1] ?? total;
      const steps = i
        ? [
            [starts[i] - ROLL, ROLL, { y: 0 }, INOUT],
            [end - ROLL, ROLL, { y: -travel }, INOUT],
          ]
        : [
            [end - ROLL, ROLL, { y: -travel }, INOUT],
            [end + 1, 0, { y: travel }],
            [total - ROLL, ROLL, { y: 0 }, INOUT],
          ];
      const cls = tl.move({ y: i ? travel : 0 }, steps);
      return text(wordX, wordY, word, { size, weight: 600, ls, fill: i ? t.apiText : t.text, cls });
    })
    .join("");
  const spin = tl.move(
    { r: 0 },
    [...starts.slice(1), total].map((s, i) => [s - ROLL, ROLL + 0.15, { r: (i + 1) * 60 }, INOUT]),
  );
  const mark = wide ? [W - m - 24, 194, 22, 10] : [W - m - 18, 62, 16, 7.5];
  const tagline = wide
    ? text(m + 2, 204, "Website data in one call, no API key.", { size: 32, ls: -0.02, fill: t.text2 })
    : text(m, 179, "Website data in one call, no API key.", { size: 19, ls: -0.02, fill: t.text2 });

  // the call, on the slab
  const top = wide ? 246 : 204;
  const pad = wide ? 36 : 18;
  const x = (wide ? 20 : 10) + pad;
  const right = W - x;
  const code = wide ? 19 : 14;
  const big = wide ? 27 : 16;
  const lineY = wide ? top + 50 : top + 38;
  const prefix = "$ api-anything call ";
  const trackY = wide ? top + 82 : top + 100;
  const rowY = (n) => trackY + (wide ? 54 + n * 42 : 38 + n * 31);
  const footY = H - (wide ? 44 : 28);

  let body = rect(wide ? 20 : 10, top, W - (wide ? 40 : 20), H - top - (wide ? 20 : 10), t.slab, {
    rx: wide ? 14 : 10,
  });
  body += text(
    x,
    lineY,
    [
      ["$ ", SLAB.muted],
      ["api-anything call", SLAB.text],
    ],
    { size: code, mono: true, fill: SLAB.text },
  );
  body += rect(x, trackY, right - x, 2, SLAB.line);

  // before the first site: what there is to call
  const idle = tl.move(
    { o: 1 },
    [
      [INTRO - 0.5, 0.3, { o: 0 }],
      [total - 0.35, 0.35, { o: 1 }],
    ],
    { hold: { o: 0 } },
  );
  const idleSize = wide ? 46 : 27;
  const idleText = { size: idleSize, weight: 600, ls: -0.035 };
  body += group(
    idle,
    text(x, rowY(0) + (wide ? 18 : 10), `${siteCount} sites work on install.`, { ...idleText, fill: SLAB.text }) +
      text(x, rowY(0) + (wide ? 18 : 10) + idleSize * 1.2, "Teach it more.", { ...idleText, fill: SLAB.muted }),
  );

  CALLS.forEach((c, i) => {
    const s = starts[i + 1];
    const end = s + EACH;
    const hold = { o: i ? 0 : 1 };
    const lines = wide ? [c.args.join(" ")] : c.args;
    const typed = lines
      .map((l, n) => {
        const cx = wide ? x + monoWidth(prefix, code) : x + monoWidth("  ", code);
        const cy = lineY + (wide ? 0 : 22 * (n + 1));
        const w = monoWidth(l, code) + 14;
        const at = s - 0.45 + n * 0.28;
        const secs = wide ? 0.55 : 0.28;
        const cursor = tl.move({ o: 0 }, [
          [at, 0, { o: 1 }],
          [at + secs, 0, { o: 0 }],
        ]);
        const cover = tl.move({ x: 0 }, [[at, secs, { x: w }, `steps(${Math.ceil(l.length / 2)})`]], {
          hold: { x: w },
        });
        // the cover slides off in steps, so the text appears typed; its left edge is the cursor
        return (
          `<svg x="${r1(cx)}" y="${cy - 20}" width="${r1(w)}" height="28">` +
          text(0, 20, l, { size: code, mono: true, fill: SLAB.num }) +
          group(cover, rect(0, 0, w + 2, 28, t.slab) + rect(1, 5, code * 0.55, 19, SLAB.text, { cls: cursor })) +
          "</svg>"
        );
      })
      .join("");
    const len = wide ? 150 : 80;
    const comet = tl.move({ x: x - len, o: 0 }, [
      [s + 0.12, 0.05, { o: 1 }],
      [s + 0.17, 0.42, { x: right - len }, "cubic-bezier(.5,0,.3,1)"],
      [s + 0.59, 0.15, { o: 0 }],
    ]);
    const rows = Object.entries(c.row)
      .map(([key, value], n) => {
        const cls = tl.move({ x: wide ? 90 : 40, o: 0 }, [[s + 0.72 + n * 0.1, 0.6, { x: 0, o: 1 }]], {
          hold: { x: 0, ...hold },
        });
        const isText = typeof value === "string";
        const chars = `"${key}": ${JSON.stringify(value)}`.length;
        return text(
          x,
          rowY(n),
          [
            [`"${key}": `, SLAB.muted],
            [isText ? `"${value}"` : String(value), isText ? SLAB.text : SLAB.num, 500],
          ],
          { size: Math.min(big, (right - x) / (chars * 0.602)), mono: true, fill: SLAB.text, cls },
        );
      })
      .join("");
    const foot = tl.move({ o: 0 }, [[s + 1.1, 0.4, { o: 1 }]], { hold });
    const scene = tl.move(
      { o: 0 },
      [
        [s - 0.45, 0, { o: 1 }],
        [end - 0.8, 0.25, { o: 0 }],
      ],
      { hold },
    );
    body += group(
      scene,
      typed +
        group(comet, rect(0, trackY - 1, len, 4, "url(#comet)", { rx: 2 })) +
        rows +
        group(
          foot,
          text(x, footY, c.more ? `and ${c.more}` : "", { size: wide ? 18 : 14, fill: SLAB.muted }) +
            text(
              right,
              footY,
              [
                ["plain HTTP, no browser, ", SLAB.muted],
                [`${c.ms} ms`, SLAB.ok, 500],
              ].slice(wide ? 0 : 1),
              {
                size: wide ? 18 : 14,
                anchor: "end",
                fill: SLAB.muted,
              },
            ),
        ),
    );
  });

  const clipY = wordY - size * 0.98;
  body +=
    (wide
      ? text(m - 4, wordY, "API", { size, weight: 600, ls, fill: t.text })
      : text(m - 2, 84, "API", { size, weight: 600, ls, fill: t.text })) +
    `<g clip-path="url(#word)">${headline}</g>` +
    `<g transform="translate(${mark[0]},${mark[1]})">${asterisk(mark[2], mark[3], t.text, spin)}</g>` +
    tagline;
  return svg({
    w: W,
    h: H,
    t,
    label: alt,
    body,
    css: tl.css,
    defs:
      `<clipPath id="word"><rect x="0" y="${r1(clipY)}" width="${W}" height="${r1(size * 1.24)}"/></clipPath>` +
      `<linearGradient id="comet"><stop offset="0" stop-color="${SLAB.api}" stop-opacity="0"/><stop offset="1" stop-color="${SLAB.api}"/></linearGradient>`,
  });
}

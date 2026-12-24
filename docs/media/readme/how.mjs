// The mechanism, on a request a page really makes: hn.algolia.com sends 16 for a search, the ninth has
// the stories, and its body starts {"query":"sqlite"}. Bundled as hacker-news.search.
import { group, INOUT, monoWidth, rect, svg, Timeline, text } from "./kit.mjs";

const PAGE = { address: "hn.algolia.com/?q=", requests: 16, carrier: 9, loads: ["sqlite", "postgres"] };
const REQUEST = { key: '"query": "', blank: "{query}", to: "POST algolia.net/1/indexes/Item_dev/query" };
/** The first story of each answer, api-anything 0.10.1, 2026-12-24. A phone breaks the title in two. */
const ANSWERS = [
  { value: "duckdb", title: ["The DuckDB Local UI"], points: "926 points" },
  { value: "world cup", title: ["Argentina Wins the World Cup"], points: "373 points" },
  { value: "rust", title: ["Why Discord is switching", "from Go to Rust"], points: "1,582 points" },
];
const STEPS = [
  ["The page sends 16", "requests. One has the data."],
  ["Load it again. What", "changed becomes a blank."],
  ["Fill in the blank.", "No page, no browser."],
];

export const alt =
  "How it works, on Hacker News search. One: the page makes 16 requests, and one has the data. Two: load it again with another word; the part that changed becomes a blank. Three: fill in the blank and send only that request, with no page and no browser. duckdb answers The DuckDB Local UI, 926 points.";

export function how(t, wide) {
  const W = wide ? 1000 : 400;
  const H = wide ? 500 : 432;
  const m = wide ? 52 : 24;
  const T = [0, 5, 9.6, 16]; // when each step starts, and the end
  const tl = new Timeline(T[3], { still: 11.6, from: 1.1 });
  let body = "";

  // three bars that fill as the steps go by, and the sentence for each
  const gap = 8;
  const barW = (W - 2 * m - 2 * gap) / 3;
  const capSize = wide ? 43 : 28;
  STEPS.forEach((lines, i) => {
    const bx = m + i * (barW + gap);
    const fill = tl.move(
      { sx: 0, o: 1 },
      [
        [T[i], T[i + 1] - T[i] - (i === 2 ? 0.4 : 0), { sx: 1 }, "linear"],
        [T[3] - 0.4, 0.3, { o: 0 }],
      ],
      { origin: "0 50%", hold: { sx: 1 } },
    );
    body +=
      rect(bx, wide ? 40 : 24, barW, 4, t.line, { rx: 2 }) +
      rect(bx, wide ? 40 : 24, barW, 4, t.text, { rx: 2, cls: fill });
    const out = [T[i + 1] - 0.3, 0.25, { o: 0, y: -14 }];
    const cap = i
      ? tl.move({ o: 0, y: 22 }, [[T[i], 0.6, { o: 1, y: 0 }], out])
      : tl.move({ o: 1, y: 0 }, [out, [T[3] - 1, 0, { y: 22 }], [T[3] - 0.45, 0.45, { o: 1, y: 0 }]]);
    const shown = wide ? [lines.join(" ")] : lines;
    body += group(
      cap,
      shown
        .map((l, n) =>
          text(m, (wide ? 108 : 70) + n * capSize * 1.12, l, { size: capSize, weight: 600, ls: -0.04, fill: t.text }),
        )
        .join(""),
    );
  });

  // the page: a browser window whose results are empty until a request brings them
  const b = wide ? { x: m, y: 160, w: 372, h: 300 } : { x: m, y: 130, w: 262, h: 176 };
  const bar = wide ? 48 : 34;
  const addr = wide ? 16 : 11;
  const page = tl.move({ o: 1, x: 0, s: 1 }, [
    [T[2] - 0.15, 0.55, { o: 0, x: -60, s: 0.94 }, INOUT],
    [T[3] - 1, 0, { x: 0, s: 1 }],
    [T[3] - 0.5, 0.45, { o: 1 }],
  ]);
  let win = rect(b.x, b.y, b.w, b.h, t.panel, { rx: wide ? 14 : 10, stroke: t.line });
  for (const k of [0, 1, 2])
    win += `<circle cx="${b.x + 18 + k * (wide ? 15 : 11)}" cy="${b.y + bar / 2}" r="${wide ? 4.5 : 3.2}" fill="${t.line}"/>`;
  const ax = b.x + (wide ? 72 : 52);
  win += rect(ax, b.y + bar * 0.2, b.x + b.w - ax - 12, bar * 0.6, t.bg, { rx: bar * 0.3 });
  win += text(ax + 11, b.y + bar / 2 + addr * 0.35, PAGE.address, { size: addr, mono: true, fill: t.muted });
  const swap = T[1] + 0.7;
  PAGE.loads.forEach((word, i) => {
    const cls = i
      ? tl.move({ o: 0, y: 10 }, [
          [swap, 0.35, { o: 1, y: 0 }],
          [T[3] - 1, 0, { o: 0, y: 10 }],
        ])
      : tl.move({ o: 1, y: 0 }, [
          [swap, 0.25, { o: 0, y: -10 }],
          [T[3] - 1, 0, { o: 1, y: 0 }],
        ]);
    win += text(ax + 11 + monoWidth(PAGE.address, addr), b.y + bar / 2 + addr * 0.35, word, {
      size: addr,
      mono: true,
      weight: 600,
      fill: t.browserText,
      cls,
    });
  });
  const load = tl.move(
    { sx: 0, o: 1 },
    [
      [0.15, 2, { sx: 1 }, "cubic-bezier(.3,.1,.3,1)"],
      [2.2, 0.3, { o: 0 }],
      [swap - 0.05, 0, { sx: 0 }],
      [swap, 0, { o: 1 }],
      [swap + 0.05, 0.9, { sx: 1 }, "cubic-bezier(.3,.1,.3,1)"],
      [swap + 1, 0.3, { o: 0 }],
      [T[3] - 1, 0, { sx: 0 }],
      [T[3] - 0.1, 0.05, { o: 1 }],
    ],
    { origin: "0 50%" },
  );
  win += rect(b.x + 1, b.y + bar, b.w - 2, 3, t.browser, { cls: load });
  const rowH = (b.h - bar - (wide ? 34 : 22)) / 4;
  for (let k = 0; k < 4; k++) {
    const y = b.y + bar + (wide ? 24 : 16) + k * rowH;
    const filled = tl.move({ o: 0.45 }, [
      [2.5 + k * 0.08, 0.4, { o: 1 }],
      [swap, 0.2, { o: 0.45 }],
      [swap + 0.8 + k * 0.08, 0.4, { o: 1 }],
      [T[3] - 1, 0, { o: 0.45 }],
    ]);
    win += group(
      filled,
      rect(b.x + 20, y, b.w * [0.7, 0.55, 0.78, 0.48][k], wide ? 13 : 8, t.line, { rx: 4 }) +
        rect(b.x + 20, y + (wide ? 22 : 13), b.w * 0.26, wide ? 9 : 5, t.line, { rx: 3 }),
    );
  }
  body += group(page, win);

  // its 16 requests, flying out of the window; the ninth is the one
  const rq = wide
    ? { x: b.x + b.w + 44, y: b.y + 8, step: 18.4, h: 8, w: 420 }
    : { x: b.x + b.w + 14, y: b.y + 6, step: 10.6, h: 4.5, w: 78 };
  const lens = [0.34, 0.5, 0.62, 0.44, 0.7, 0.4, 0.3, 0.26, 0.86, 0.74, 0.3, 0.52, 0.8, 0.8, 0.38, 0.38];
  const pick = 3.1;
  for (let k = 0; k < PAGE.requests; k++) {
    const y = rq.y + k * rq.step;
    const one = k === PAGE.carrier - 1;
    const at = 0.3 + k * 0.1;
    const cls = tl.move(
      { x: -90, o: 0, sx: 0.3 },
      [
        [at, 0.7, { x: 0, o: 1, sx: 1 }],
        one ? [pick + 0.35, 0.4, { o: 0 }] : [pick - 0.6 + (k % 4) * 0.03, 0.4, { o: 0.35 }],
        [pick + 0.45, 0.35, { o: 0 }],
      ],
      { origin: "0 50%" },
    );
    body += rect(rq.x, y - (one ? rq.h * 0.4 : 0), rq.w * lens[k], rq.h * (one ? 1.8 : 1), one ? t.api : t.muted, {
      rx: rq.h / 2,
      cls,
    });
  }

  // that request, read out: it grows from its bar, waits for the second load, then takes the stage
  const size = wide ? 42 : 25;
  const at0 = { x: rq.x, y: rq.y + (PAGE.carrier - 1) * rq.step + 6 };
  const at1 = wide ? { x: rq.x, y: 312 } : { x: m, y: 376 };
  const at2 = wide ? { x: m, y: 252 } : { x: m, y: 196 };
  const grow = wide ? 1.4 : 1.08;
  const place = tl.move({ ...at0, s: 0.25, o: 0 }, [
    [pick + 0.35, 0.7, { ...at1, s: 1, o: 1 }],
    [T[2] - 0.15, 0.85, { ...at2, s: grow }, INOUT],
    [T[3] - 0.7, 0.3, { o: 0 }],
  ]);
  const cw = size * 0.6;
  const vx = REQUEST.key.length * cw;
  const quote = (n) => text(vx + n * cw, 0, '"', { size, mono: true, weight: 500, fill: t.muted });
  const blankAt = T[1] + 2.5;
  let line = text(0, -size * 1.35, REQUEST.to, { size: wide ? 15.5 : 12.5, mono: true, fill: t.muted });
  line += text(0, 0, REQUEST.key, { size, mono: true, weight: 500, fill: t.muted });
  PAGE.loads.forEach((word, i) => {
    const w = word.length * cw;
    const cls = i
      ? tl.move({ o: 0, y: size * 0.7 }, [
          [swap + 0.75, 0.45, { o: 1, y: 0 }],
          [blankAt, 0.2, { o: 0 }],
        ])
      : tl.move({ o: 1, y: 0 }, [[swap + 0.7, 0.25, { o: 0, y: -size * 0.7 }]]);
    line += group(
      cls,
      rect(vx - 3, -size * 0.92, w + 6, size * 1.24, t.browser, { rx: 6 }).replace("/>", ' fill-opacity=".16"/>') +
        text(vx, 0, word, { size, mono: true, weight: 600, fill: t.browserText }) +
        quote(word.length),
    );
  });
  const pill = (word, cls) =>
    group(
      cls,
      rect(vx - size * 0.1, -size * 0.95, word.length * cw + size * 0.2, size * 1.3, t.api, { rx: size * 0.24 }) +
        text(vx, 0, word, { size, mono: true, weight: 600, fill: t.onApi }) +
        text(vx + word.length * cw + size * 0.08, 0, '"', { size, mono: true, weight: 500, fill: t.muted }),
    );
  const each = (T[3] - 0.7 - (T[2] + 0.9)) / ANSWERS.length;
  const fillAt = (i) => T[2] + 0.9 + i * each;
  line += pill(
    REQUEST.blank,
    tl.move({ o: 0, y: 0 }, [
      [blankAt, 0.35, { o: 1 }],
      [fillAt(0), 0.25, { o: 0, y: -size * 0.6 }],
    ]),
  );
  ANSWERS.forEach((a, i) => {
    const steps = [[fillAt(i) + 0.05, 0.4, { o: 1, y: 0 }]];
    if (ANSWERS[i + 1]) steps.push([fillAt(i + 1), 0.25, { o: 0, y: -size * 0.6 }]);
    line += pill(a.value, tl.move({ o: 0, y: size * 0.6 }, steps));
  });
  body += group(place, line);

  // the answers, with nothing left of the page
  const trackY = wide ? 312 : 232;
  const show = tl.move({ o: 0 }, [
    [T[2] + 0.5, 0.4, { o: 1 }],
    [T[3] - 0.7, 0.3, { o: 0 }],
  ]);
  const len = wide ? 180 : 90;
  let stage = rect(m, trackY, W - 2 * m, 2, t.line);
  ANSWERS.forEach((a, i) => {
    const s = fillAt(i);
    const comet = tl.move({ x: m - len, o: 0 }, [
      [s + 0.25, 0.04, { o: 1 }],
      [s + 0.29, 0.4, { x: W - m - len }, "cubic-bezier(.5,0,.3,1)"],
      [s + 0.7, 0.12, { o: 0 }],
    ]);
    stage += `<g clip-path="url(#track)">${group(comet, rect(0, trackY - 1, len, 4, "url(#out)", { rx: 2 }))}</g>`;
    const steps = [[s + 0.75, 0.55, { o: 1, x: 0 }]];
    if (ANSWERS[i + 1]) steps.push([fillAt(i + 1) + 0.05, 0.2, { o: 0 }]);
    const cls = tl.move({ o: 0, x: wide ? 80 : 40 }, steps);
    const lines = wide ? [a.title.join(" ")] : a.title;
    const s2 = wide ? 40 : 25;
    stage += group(
      cls,
      lines
        .map((l, n) =>
          text(m, trackY + (wide ? 72 : 48) + n * s2 * 1.2, l, { size: s2, weight: 600, ls: -0.03, fill: t.text }),
        )
        .join("") +
        text(m, trackY + (wide ? 116 : 82) + (lines.length - 1) * s2 * 1.2, a.points, {
          size: wide ? 26 : 19,
          weight: 500,
          fill: t.ok,
        }),
    );
  });
  body += group(
    show,
    stage + text(W - m, H - (wide ? 34 : 24), "plain HTTP", { size: wide ? 18 : 15, anchor: "end", fill: t.muted }),
  );

  return svg({
    w: W,
    h: H,
    t,
    label: alt,
    body,
    css: tl.css,
    defs:
      `<clipPath id="track"><rect x="${m}" y="${trackY - 4}" width="${W - 2 * m}" height="10"/></clipPath>` +
      `<linearGradient id="out"><stop offset="0" stop-color="${t.api}" stop-opacity="0"/><stop offset="1" stop-color="${t.api}"/></linearGradient>`,
  });
}

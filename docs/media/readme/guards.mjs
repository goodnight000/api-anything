// Two small ones: what happens to a write, and what happens when a site changes.
import { asterisk, group, INOUT, r1, rect, svg, Timeline, text } from "./kit.mjs";

/**
 * The same write asked for three times. Answers from the local test site of docs/demos, 0.10.1,
 * 2026-12-24: class refused / write not_sent, then write applied, then class duplicate / write not_sent.
 */
const TRIES = [
  { when: "By default", word: "refused", what: "nothing was sent", passes: false },
  { when: "You allow writes", word: "applied", what: "sent once, then read back", passes: true },
  { when: "The same write again", word: "duplicate", what: "nothing was sent", passes: false },
];

export const writesAlt =
  "A write asked for three times. By default it is refused and nothing is sent. Once you allow writes it is applied: sent once, then read back. The same write again is a duplicate, and nothing is sent.";

export function writes(t, wide) {
  const W = wide ? 1000 : 400;
  const m = wide ? 52 : 24;
  const cellW = wide ? 272 : W - 2 * m;
  const cellH = wide ? 262 : 166;
  const H = wide ? 300 : 20 + TRIES.length * cellH;
  const tl = new Timeline(11, { still: 9, from: 0.2 });
  let body = "";
  TRIES.forEach((k, i) => {
    const x = wide ? m + i * (cellW + 40) : m;
    const y = wide ? 44 : 24 + i * cellH;
    const s = 0.4 + i * 2.5;
    const lane = y + (wide ? 92 : 62);
    const gate = x + cellW * 0.52;
    const site = x + cellW - (wide ? 44 : 38);
    const box = wide ? 44 : 38;
    const color = k.passes ? t.ok : t.browser;
    const half = wide ? 30 : 23;
    const part = half * (wide ? 0.72 : 0.5);
    body += text(x, y + (wide ? 20 : 16), k.when, { size: wide ? 22 : 18, weight: 600, ls: -0.02, fill: t.text });
    body += rect(x, lane - 1, cellW - box, 2, t.line);
    const lit = tl.move(
      { fill: t.line },
      k.passes
        ? [
            [s + 1.05, 0.3, { fill: t.ok }],
            [10.4, 0.4, { fill: t.line }],
          ]
        : [],
    );
    body += rect(site, lane - box / 2, box, box, t.line, { rx: 10, cls: k.passes ? lit : "" });
    body += text(site + box / 2, lane - box / 2 - 9, "site", { size: wide ? 16 : 14, anchor: "middle", fill: t.muted });
    // the gate: two leaves that part only when writes are allowed
    for (const dir of [-1, 1]) {
      const cls = k.passes
        ? tl.move(
            { y: 0 },
            [
              [s + 0.1, 0.4, { y: dir * part }, INOUT],
              [s + 1.5, 0.4, { y: 0 }, INOUT],
            ],
            { hold: { y: dir * part } },
          )
        : tl.move({ x: 0 }, [
            [s + 0.5, 0.07, { x: 5 }],
            [s + 0.57, 0.35, { x: 0 }],
          ]);
      body += rect(gate - 4, dir < 0 ? lane - half : lane, 8, half, t.text, { rx: 4, cls });
    }
    const r = wide ? 11 : 9;
    const stop = gate - 6 - r - x;
    const dot = tl.move(
      { x: r, o: 0 },
      k.passes
        ? [
            [s - 0.1, 0.2, { o: 1 }],
            [s + 0.4, 0.75, { x: site + box / 2 - x }, INOUT],
            [s + 1.1, 0.12, { o: 0 }],
          ]
        : [
            [s - 0.1, 0.2, { o: 1 }],
            [s + 0.1, 0.42, { x: stop }, "cubic-bezier(.5,0,.9,.6)"],
            [s + 0.52, 0.6, { x: stop - 34 }],
            [10.4, 0.4, { o: 0 }],
          ],
    );
    body += `<circle class="${dot}" cx="${x}" cy="${lane}" r="${r}" fill="${k.passes ? t.api : t.browser}"/>`;
    const check = tl.move({ dash: 40, o: 0 }, [
      [s + 1.15, 0.01, { o: 1 }],
      [s + 1.15, 0.4, { dash: 0 }],
      [10.4, 0.4, { o: 0 }],
    ]);
    if (k.passes) {
      const cx = site + box / 2;
      body += `<path class="${check}" d="M${r1(cx - 9)},${lane}l6,7l12,-14" fill="none" stroke="${t.bg}" stroke-width="4" stroke-linecap="round" stroke-linejoin="round" stroke-dasharray="40"/>`;
    }
    const word = tl.move({ o: 0, y: 14 }, [
      [s + (k.passes ? 1.25 : 0.55), 0.5, { o: 1, y: 0 }],
      [10.4, 0.4, { o: 0 }],
    ]);
    const wy = y + (wide ? 178 : 116);
    body += group(
      word,
      text(x, wy, k.word, { size: wide ? 40 : 28, weight: 600, ls: -0.04, fill: k.passes ? color : t.browserText }) +
        (wide
          ? text(x, wy + 34, k.what, { size: 20, fill: t.text2 })
          : text(W - m, wy, k.what, { size: 15.5, anchor: "end", fill: t.text2 })),
    );
    if (!wide && i) body += rect(m, y - 14, cellW, 1, t.line);
  });
  return svg({ w: W, h: H, t, label: writesAlt, body, css: tl.css });
}

const REPAIR = [
  ["A read", "that works."],
  ["The site changes.", "The read fails."],
  ["It learns the", "request again,"],
  ["and saves it only", "if it answers."],
];
export const repairAlt =
  "When a site changes: a read you use stops working, API Anything learns the request again, and saves the new one only if it answers.";

export function repair(t, wide) {
  const W = wide ? 1000 : 400;
  const H = wide ? 300 : 360;
  const m = wide ? 52 : 24;
  const T = [0, 2.6, 5.2, 8, 11.4];
  const tl = new Timeline(T[4], { still: 9.8, from: 0.4 });
  let body = "";
  const size = wide ? 38 : 28;
  REPAIR.forEach((lines, i) => {
    const out = [T[i + 1] - 0.25, 0.22, { o: 0, y: -12 }];
    const cls = i
      ? tl.move({ o: 0, y: 20 }, [[T[i], 0.5, { o: 1, y: 0 }], out])
      : tl.move({ o: 1, y: 0 }, [out, [T[4] - 1, 0, { y: 20 }], [T[4] - 0.4, 0.4, { o: 1, y: 0 }]]);
    body += group(
      cls,
      lines
        .map((l, n) => text(m, (wide ? 138 : 56) + n * size * 1.16, l, { size, weight: 600, ls: -0.04, fill: t.text }))
        .join(""),
    );
  });
  // the caller on the left, the site's wall on the right with one door in it
  const [cx, wallX, top, bottom] = wide ? [440, 860, 36, 264] : [46, 336, 136, 330];
  const mid = (top + bottom) / 2;
  const reach = (bottom - top) / 2;
  const d1 = mid;
  const d2 = mid + reach * 0.52;
  const door = wide ? 38 : 32;
  const moved = T[1] + 0.2;
  const back = T[4] - 0.55;
  const slide = tl.move({ y: 0 }, [
    [moved, 0.7, { y: d2 - d1 }, INOUT],
    [back, 0.5, { y: 0 }, INOUT],
  ]);
  const wallW = wide ? 88 : 40;
  body += rect(wallX, top, wallW, bottom - top, t.solid, { rx: 12 });
  body += wide
    ? text(wallX + wallW / 2, top + 38, "site", { size: 23, weight: 600, ls: -0.02, anchor: "middle", fill: t.onSolid })
    : `<g transform="translate(${wallX + wallW / 2 + 6},${top + 38}) rotate(-90)">${text(0, 0, "site", { size: 19, weight: 600, anchor: "middle", fill: t.onSolid })}</g>`;
  body += rect(wallX - 1, d1 - door / 2, wallW * 0.55, door, t.bg, { cls: slide });
  const node = wide ? 34 : 26;
  // reads while it works
  const flight = (at, y, color) => {
    const cls = tl.move({ x: cx + node, y: mid, o: 0 }, [
      [at, 0.04, { o: 1 }],
      [at + 0.04, 0.5, { x: wallX + wallW * 0.3, y }, INOUT],
      [at + 0.56, 0.15, { o: 0 }],
      [at + 0.75, 0, { x: cx + node, y: mid }],
    ]);
    return `<circle class="${cls}" r="${wide ? 9 : 7}" fill="${color}"/>`;
  };
  const reachX = wallX + wallW * 0.3;
  const curve = (y) => `M${cx + node},${mid}C${(cx + wallX) / 2},${mid} ${(cx + wallX) / 2},${y} ${reachX},${y}`;
  const first = tl.move({ o: 1 }, [
    [moved + 0.35, 0.3, { o: 0 }],
    [T[4] - 0.5, 0.45, { o: 1 }],
  ]);
  body += `<path class="${first}" d="${curve(d1)}" fill="none" stroke="${t.api}" stroke-width="4" stroke-linecap="round"/>`;
  body += flight(0.55, d1, t.api) + flight(1.45, d1, t.api);
  // the old request meets a wall
  const miss = T[1] + 1.1;
  const stop = wallX - (wide ? 16 : 13);
  const hit = tl.move({ x: cx + node, y: mid, o: 0 }, [
    [miss, 0.04, { o: 1 }],
    [miss + 0.04, 0.45, { x: stop }, "cubic-bezier(.5,0,.9,.6)"],
    [miss + 0.5, 0.5, { x: stop - (wide ? 46 : 30) }],
    [T[2], 0.25, { o: 0 }],
  ]);
  body += `<circle class="${hit}" r="${wide ? 10 : 8}" fill="${t.browser}"/>`;
  // learning again: dotted tries along the wall until one finds the door
  [-0.72, -0.3, 0.12, 0.52].forEach((f, n) => {
    const y = mid + reach * f;
    const found = n === 3;
    const at = T[2] + 0.2 + n * 0.5;
    const cls = tl.move({ o: 0 }, [
      [at, 0.2, { o: 1 }],
      [at + (found ? 0.8 : 0.45), 0.3, { o: 0 }],
    ]);
    const d = found ? curve(y) : curve(y).replace(new RegExp(`${r1(reachX)},`), `${stop},`);
    body += `<path class="${cls}" d="${d}" fill="none" stroke="${t.browser}" stroke-width="${wide ? 5 : 4}" stroke-linecap="round" stroke-dasharray="0 ${wide ? 11 : 9}"/>`;
  });
  const len = 700;
  const draw = tl.move({ dash: len, o: 1 }, [
    [T[2] + 2.45, 0.7, { dash: 0 }, INOUT],
    [back, 0.35, { o: 0 }],
    [back + 0.4, 0, { dash: len }],
  ]);
  body += `<path class="${draw}" d="${curve(d2)}" fill="none" stroke="${t.api}" stroke-width="4" stroke-linecap="round" stroke-dasharray="${len}"/>`;
  body += flight(T[3] + 0.35, d2, t.api);
  const saved = tl.move(
    { o: 0, s: 0.8 },
    [
      [T[3] + 0.95, 0.45, { o: 1, s: 1 }, "cubic-bezier(.34,1.56,.64,1)"],
      [back, 0.3, { o: 0 }],
    ],
    { origin: "50% 50%" },
  );
  const bx = wide ? cx - 48 : m - 4;
  const by = wide ? mid + 78 : mid + 62;
  body += group(
    saved,
    rect(bx, by - 21, wide ? 96 : 82, wide ? 38 : 32, t.ok, { rx: 19 }) +
      text(bx + (wide ? 48 : 41), by + (wide ? 5 : 1), "saved", {
        size: wide ? 21 : 18,
        weight: 600,
        anchor: "middle",
        fill: t.bg,
      }),
  );
  body += `<circle cx="${cx}" cy="${mid}" r="${node}" fill="${t.panel}" stroke="${t.line}" stroke-width="1.5"/>`;
  const spin = tl.move({ r: 0 }, [[T[2], 2.4, { r: 360 }, INOUT]]);
  body += `<g transform="translate(${cx},${mid})">${asterisk(node * 0.42, node * 0.2, t.text, spin)}</g>`;
  return svg({ w: W, h: H, t, label: repairAlt, body, css: tl.css });
}

// The same questions, answered with a browser and with API Anything, on one clock.
import { group, r1, rect, SINE, svg, Timeline, text } from "./kit.mjs";

/**
 * From bench/README.md, medians in seconds. Replace these to redraw the race; the scale, the clock and
 * the SVG's own title follow; README.md repeats them in its alt text and the paragraph below. `tie` marks a row whose times are too close to call.
 */
const RACE = {
  agent: "Claude Code with Opus 5.6",
  date: "December 23, 2026",
  runs: 5,
  tasks: [
    { site: "Google Maps", ask: "5 most reviewed of 20 places", browser: 18.2, api: 5.6 },
    { site: "Google Flights", ask: "cheapest nonstop on 5 dates", browser: 46.7, api: 14.3 },
    { site: "YouTube", ask: "3 most viewed of a search", browser: 10.4, api: 9.6, tie: true },
  ],
  note: "All answers were right, except one Flights run with the browser, stopped at 10 minutes.",
};
const SPEED = 9; // times faster than life

const secs = (n) => `${n} s`;
export const alt = `Time to answer, median of ${RACE.runs} runs, ${RACE.agent}, ${RACE.date}. ${RACE.tasks.map((k) => `${k.site}, ${k.ask}: browser ${secs(k.browser)}, API Anything ${secs(k.api)}${k.tie ? ", a tie" : ""}`).join(". ")}. ${RACE.note}`;

export function race(t, wide) {
  const W = wide ? 1000 : 400;
  const m = wide ? 52 : 24;
  const longest = Math.max(...RACE.tasks.flatMap((k) => [k.browser, k.api]));
  const run = longest / SPEED;
  const start = 0.5;
  const tl = new Timeline(start + run + 4.6, { still: start + run + 1, from: 0.35 });
  const end = tl.total - 0.45;
  const x0 = wide ? 316 : m;
  const x1 = wide ? 838 : 292;
  const px = (x1 - x0) / longest; // units per measured second
  const top = wide ? 158 : 176;
  const rowH = wide ? 112 : 128;
  const H = top + RACE.tasks.length * rowH + (wide ? 62 : 78);
  const num = wide ? 34 : 24;

  const title = { size: wide ? 43 : 28, weight: 600, ls: -0.04, fill: t.text };
  let body = (wide ? ["Same question, same agent"] : ["Same question,", "same agent"])
    .map((l, i) => text(m, (wide ? 82 : 50) + i * 33, l, title))
    .join("");
  const ky = wide ? 120 : 114;
  const ks = wide ? 20 : 16;
  const k2 = wide ? m + 190 : m;
  const y2 = wide ? ky : ky + 24;
  body +=
    wave(m, ky - 6, 34, wide ? 5 : 4, 17, t.browser, wide ? 4.5 : 4) +
    text(m + 46, ky, "a browser", { size: ks, weight: 500, fill: t.browserText }) +
    rect(k2, y2 - 9, 34, wide ? 5 : 4, t.api, { rx: 2 }) +
    text(k2 + 46, y2, "API Anything", { size: ks, weight: 500, fill: t.apiText });

  // the clock: every whole second of the race, stacked in a window one line high
  const n = Math.ceil(longest);
  const cs = title.size;
  const cy = wide ? 82 : 50;
  const tick = tl.move({ y: 0, o: 1 }, [
    [start, run, { y: -n * cs * 1.2 }, `steps(${n})`],
    [end, 0.3, { o: 0 }],
    [end + 0.32, 0, { y: 0 }],
    [tl.total - 0.1, 0.08, { o: 1 }],
  ]);
  const digits = Array.from({ length: n + 1 }, (_, i) =>
    text(W - m, cy + i * cs * 1.2, i === n ? secs(longest) : `${i} s`, {
      size: cs,
      weight: 600,
      ls: -0.03,
      anchor: "end",
      fill: t.text,
    }),
  ).join("");
  body += `<g clip-path="url(#clock)">${group(tick, digits)}</g>`;

  RACE.tasks.forEach((k, i) => {
    const y = top + i * rowH;
    if (wide) {
      body += text(m, y + 42, k.site, { size: 27, weight: 600, ls: -0.03, fill: t.text });
      body += text(m, y + 68, k.ask, { size: 16.5, fill: t.text2 });
    } else {
      body += text(m, y + 18, k.site, { size: 20, weight: 600, ls: -0.02, fill: t.text });
      body += text(m, y + 39, k.ask, { size: 14.5, fill: t.text2 });
    }
    if (i) body += rect(m, y - (wide ? 0 : 10), W - 2 * m, 1, t.line);
    const lanes = [
      ["browser", y + (wide ? 38 : 64)],
      ["api", y + (wide ? 80 : 98)],
    ];
    for (const [side, ly] of lanes) {
      const browser = side === "browser";
      const len = k[side] * px;
      const dur = k[side] / SPEED;
      const go = tl.move({ x: -len, o: 1 }, [
        [start, dur, { x: 0 }, "linear"],
        [end, 0.3, { o: 0 }],
        [end + 0.32, 0, { x: -len }],
        [tl.total - 0.1, 0.08, { o: 1 }],
      ]);
      const headX = tl.move({ x: 0 }, [
        [start, dur, { x: len }, "linear"],
        [end + 0.32, 0, { x: 0 }],
      ]);
      const id = `l${i}${side}`;
      const color = browser ? t.browser : t.api;
      const amp = wide ? 11 : 8;
      const quarter = wide ? 15 : 11;
      // the lane is uncovered from the left at the measured pace
      const path = browser
        ? wave(x0, ly, len, amp, quarter * 4, color, wide ? 5 : 4)
        : rect(x0, ly - 2.5, len, 5, color, { rx: 2.5 });
      body +=
        `<clipPath id="${id}"><rect class="${go}" x="${x0 - 4}" y="${ly - 20}" width="${r1(len + 4)}" height="40"/></clipPath>` +
        `<g clip-path="url(#${id})">${path}</g>`;
      const swing = [];
      if (browser) {
        // the head rides the wave: a quarter period at a time, there and back
        const qt = quarter / px / SPEED;
        let up = true;
        let at = start;
        let first = true;
        while (at < start + dur - 0.001) {
          const d = Math.min(first ? qt : qt * 2, start + dur - at);
          const whole = d >= (first ? qt : qt * 2) - 0.001;
          swing.push([
            at,
            d,
            { y: whole ? (up ? -amp : amp) : sineAt((at - start + d) / qt, amp) },
            first ? "cubic-bezier(.12,.6,.6,1)" : SINE,
          ]);
          at += d;
          up = !up;
          first = false;
        }
        swing.push([end + 0.32, 0, { y: 0 }]);
      }
      const show = tl.move({ o: 1 }, [
        [end, 0.3, { o: 0 }],
        [tl.total - 0.1, 0.08, { o: 1 }],
      ]);
      const dotR = wide ? 9 : 6.5;
      body += group(
        show,
        group(
          headX,
          `<circle${browser ? ` class="${tl.move({ y: 0 }, swing)}"` : ""} cx="${x0}" cy="${ly}" r="${dotR}" fill="${color}"/>`,
        ),
      );
      const done = tl.move({ o: 0, x: -14 }, [
        [start + dur, 0.45, { o: 1, x: 0 }],
        [end, 0.3, { o: 0 }],
      ]);
      body += text(x0 + len + (wide ? 22 : 14), ly + num * 0.35, secs(k[side]), {
        size: num,
        weight: 600,
        ls: -0.035,
        fill: browser ? t.browserText : t.apiText,
        cls: done,
      });
    }
    if (k.tie) {
      const at = start + Math.max(k.browser, k.api) / SPEED + 0.35;
      const cls = tl.move(
        { o: 0, s: 0.9 },
        [
          [at, 0.4, { o: 1, s: 1 }],
          [end, 0.3, { o: 0 }],
        ],
        { origin: "0 50%" },
      );
      const tx = x0 + Math.max(k.browser, k.api) * px + (wide ? 122 : 92);
      const mid = (lanes[0][1] + lanes[1][1]) / 2;
      const [tw, th] = wide ? [66, 36] : [52, 28];
      body += group(
        cls,
        rect(tx, mid - th / 2, tw, th, "none", { rx: th / 2, stroke: t.muted }) +
          text(tx + tw / 2, mid + th * 0.18, "a tie", {
            size: wide ? 20 : 15.5,
            weight: 500,
            anchor: "middle",
            fill: t.text2,
          }),
      );
    }
  });
  const foot = wide
    ? [`${RACE.agent}. Median of ${RACE.runs} runs a side, ${RACE.date}. Played ${SPEED} times faster.`]
    : [`${RACE.agent}.`, `Median of ${RACE.runs} runs a side,`, `${RACE.date}. ${SPEED}× speed.`];
  foot.forEach((l, i) => {
    body += text(m, H - (wide ? 26 : 20) - (foot.length - 1 - i) * 20, l, { size: wide ? 17 : 14.5, fill: t.muted });
  });
  return svg({
    w: W,
    h: H,
    t,
    label: alt,
    body,
    css: tl.css,
    defs: `<clipPath id="clock"><rect x="${W - 260}" y="${r1(cy - cs * 0.88)}" width="260" height="${r1(cs * 1.14)}"/></clipPath>`,
  });
}

const sineAt = (quarters, amp) => -Math.sin((quarters * Math.PI) / 2) * amp;
/** A dotted sine wave: a browser agent gets there, but not in a straight line. */
function wave(x, y, len, amp, period, color, dot) {
  const pts = [];
  for (let dx = 0; dx <= len; dx += 2) pts.push(`${r1(x + dx)},${r1(y + sineAt((dx / period) * 4, amp))}`);
  return `<polyline points="${pts.join(" ")}" fill="none" stroke="${color}" stroke-width="${dot}" stroke-linecap="round" stroke-linejoin="round" stroke-dasharray="0 ${dot * 2}"/>`;
}

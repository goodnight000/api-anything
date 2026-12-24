// How much each side downloads, as squares drawn to one scale of area.
import { group, OUT, r1, rect, svg, Timeline, text } from "./kit.mjs";

/** Kilobytes: `curl` with Chrome's user agent, and the call's answer. docs/REFERENCE.md has the table. */
const MEASURED = "December 23, 2026";
const PAGES = [
  { site: "Google Flights", page: 3900, answer: 2 },
  { site: "YouTube", page: 1500, answer: 3 },
  { site: "Google Maps", page: 217, answer: 3 },
  { site: "X", page: 15, answer: 1 },
];
const size = (kb) => (kb >= 1000 ? `${kb / 1000} MB` : `${kb} KB`);

export const alt = `What curl downloads and what a call answers, as squares to scale, measured ${MEASURED}. ${PAGES.map((p) => `${p.site}: ${size(p.page)} against ${size(p.answer)}`).join(". ")}.`;

export function weight(t, wide) {
  const W = wide ? 1000 : 400;
  const H = wide ? 492 : 552;
  const m = wide ? 52 : 24;
  const tl = new Timeline(9, { still: 6, from: 0.3 });
  const k = (wide ? 236 : 168) / Math.sqrt(PAGES[0].page);
  const s = wide ? 27 : 20;
  const title = { size: wide ? 43 : 28, weight: 600, ls: -0.04, fill: t.text };
  let body =
    text(
      m,
      wide ? 82 : 50,
      [["What curl gets,", t.browserText], ...(wide ? [[" and what you get here", t.apiText]] : [])],
      title,
    ) + (wide ? "" : text(m, 83, "and what you get here", { ...title, fill: t.apiText }));
  const at = wide
    ? [m, 362, 584, 806].map((x) => ({ x, base: 362 }))
    : [
        { x: m, base: 282 },
        { x: 232, base: 282 },
        { x: m, base: 452 },
        { x: 232, base: 452 },
      ];
  PAGES.forEach((p, i) => {
    const { x, base } = at[i];
    const side = k * Math.sqrt(p.page);
    const dot = Math.max(k * Math.sqrt(p.answer), 3.5);
    const s0 = 0.2 + i * 0.35;
    const block = tl.move(
      { sy: 0, o: 1 },
      [
        [s0, 1.1, { sy: 1 }, OUT],
        [8.3, 0.4, { o: 0 }],
      ],
      { origin: "50% 100%" },
    );
    const label = tl.move({ o: 0, y: 10 }, [
      [s0 + 0.5, 0.5, { o: 1, y: 0 }],
      [8.3, 0.4, { o: 0 }],
    ]);
    const pop = tl.move(
      { s: 0.2, o: 0 },
      [
        [2.6 + i * 0.3, 0.5, { s: 1, o: 1 }, "cubic-bezier(.34,1.56,.64,1)"],
        [8.3, 0.4, { o: 0 }],
      ],
      { origin: "50% 50%" },
    );
    const ring = tl.move(
      { s: 0.3, o: 0 },
      [
        [2.6 + i * 0.3, 0.02, { o: 0.9 }],
        [2.65 + i * 0.3, 0.9, { s: 1, o: 0 }],
      ],
      { origin: "50% 50%" },
    );
    const small = tl.move({ o: 0, x: -8 }, [
      [2.75 + i * 0.3, 0.45, { o: 1, x: 0 }],
      [8.3, 0.4, { o: 0 }],
    ]);
    const dx = x + side + (wide ? 16 : 9);
    const w1 = size(p.page);
    body +=
      group(
        block,
        rect(x, base - side, side, side, t.browser) +
          (side > 40 ? rect(x, base - side, side, side, "url(#grain)") : ""),
      ) +
      `<circle class="${ring}" cx="${r1(dx + dot / 2)}" cy="${r1(base - dot / 2)}" r="${wide ? 26 : 18}" fill="none" stroke="${t.api}" stroke-width="2"/>` +
      rect(dx, base - dot, dot, dot, t.api, { cls: pop }) +
      group(
        label,
        text(x, base + (wide ? 34 : 26), p.site, { size: wide ? 21 : 16, weight: 600, ls: -0.01, fill: t.text }) +
          text(x, base + (wide ? 68 : 50), w1, { size: s, weight: 600, ls: -0.03, fill: t.browserText }),
      ) +
      text(x + w1.length * s * 0.56 + (wide ? 14 : 9), base + (wide ? 68 : 50), size(p.answer), {
        size: s,
        weight: 600,
        ls: -0.03,
        fill: t.apiText,
        cls: small,
      });
  });
  body += text(m, H - (wide ? 24 : 22), `Areas to scale. ${MEASURED}.`, { size: wide ? 16 : 14, fill: t.muted });
  return svg({
    w: W,
    h: H,
    t,
    label: alt,
    body,
    css: tl.css,
    defs: `<pattern id="grain" width="10" height="10" patternUnits="userSpaceOnUse"><circle cx="5" cy="5" r="1.5" fill="#fff" fill-opacity=".35"/></pattern>`,
  });
}

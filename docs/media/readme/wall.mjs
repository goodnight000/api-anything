// The wall: every bundled site as a tile, a row to a category, drifting. Regenerated from sites/*.json.
import { group, r1, rect, svg, text, width } from "./kit.mjs";
import { siteCount, siteRows } from "./sites.mjs";

const PACE = 24; // units a second

export const alt = `A moving wall of ${siteCount} sites by category. ${siteRows()
  .map(([row, sites]) => `${row}: ${sites.slice(0, 4).join(", ")}`)
  .join(". ")}, and more.`;

export function wall(t, wide) {
  const rows = siteRows();
  const W = wide ? 1000 : 400;
  const m = wide ? 52 : 20;
  const tile = wide ? { h: 42, gap: 8, pad: 17, size: 20, rx: 9 } : { h: 36, gap: 7, pad: 13, size: 17, rx: 8 };
  const step = wide ? tile.h + 9 : tile.h + 34;
  const top = wide ? 132 : 122;
  const H = top + rows.length * step + (wide ? 26 : 4);
  const x0 = wide ? 232 : 0;
  const view = W - x0;
  let css = "@keyframes drift{to{transform:translateX(var(--w))}}";
  let body = text(m, wide ? 84 : 52, wide ? `${siteCount} sites, ready on install` : `${siteCount} sites,`, {
    size: wide ? 44 : 34,
    weight: 600,
    ls: -0.04,
    fill: t.text,
  });
  if (!wide) body += text(m, 88, "ready on install", { size: 34, weight: 600, ls: -0.04, fill: t.text });
  let tiles = "";
  rows.forEach(([label, sites], i) => {
    const y = top + i * step + (wide ? 0 : 26);
    let x = 0;
    let strip = "";
    sites.forEach((name, n) => {
      const w = Math.round(width(name, tile.size, -0.01) + tile.pad * 2);
      strip +=
        rect(x, y, w, tile.h, n ? t.panel : t.solid, { rx: tile.rx }) +
        text(x + tile.pad, y + tile.h / 2 + tile.size * 0.35, name, {
          size: tile.size,
          weight: 500,
          ls: -0.01,
          fill: n ? t.text : t.onSolid,
        });
      x += w + tile.gap;
    });
    // enough copies to fill the view plus one, so the loop has no seam
    const copies = Math.ceil((view + 40) / x) + 1;
    const back = i % 2 === 1;
    css += `.w${i}{--w:${-x}px;animation:drift ${r1(x / PACE)}s linear ${back ? "reverse " : ""}infinite}`;
    const uses = Array.from({ length: copies }, (_, c) =>
      c ? `<use href="#r${i}" x="${c * x}"/>` : `<g id="r${i}">${strip}</g>`,
    ).join("");
    tiles += `<g transform="translate(${wide ? x0 + 22 : m},0)">${group(`w${i}`, uses)}</g>`;
    body += wide
      ? text(m, y + tile.h / 2 + 6.5, label, { size: 19, weight: 600, ls: -0.02, fill: t.text2 })
      : text(m, y - 9, label, { size: 15.5, weight: 600, ls: -0.01, fill: t.text2 });
  });
  body += `<g mask="url(#edge)">${tiles}</g>`;
  const [a, b] = wide ? [x0 / W, (x0 + 22) / W] : [0, 0.05];
  const defs =
    `<linearGradient id="fade"><stop offset="${r1(a * 1000) / 1000}" stop-color="#000"/><stop offset="${r1(b * 1000) / 1000}" stop-color="#fff"/><stop offset=".94" stop-color="#fff"/><stop offset="1" stop-color="#000"/></linearGradient>` +
    `<mask id="edge" maskUnits="userSpaceOnUse" x="0" y="0" width="${W}" height="${H}"><rect width="${W}" height="${H}" fill="url(#fade)"/></mask>`;
  return svg({ w: W, h: H, t, label: alt, body, css, defs });
}

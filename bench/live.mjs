// The answer keys and graders of maps-1, flights-5 and youtube-1. A key is read from the rendered page in a
// Chrome window this script drives: no API Anything code and no agent is involved.
// Usage: xvfb-run -a node bench/live.mjs <task>   (prints one key)
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

export const FLIGHT_DATES = ["2027-04-13", "2027-04-14", "2027-04-15", "2027-04-16", "2027-04-17"];

// What the graders allow for pages that move between an answer and its key.
export const ALLOW = {
  // a Maps review count may differ from the key's by 2%, a rating by 0.1
  reviews: 0.02,
  rating: 0.1,
  // YouTube cuts counts short on the page (1,236,252 is shown as 1.2M), so views may differ by 10%
  views: 0.1,
  // Google showed the same flight at $118 and $123 a minute apart, so a fare may differ by 5 dollars
  fare: 5,
  // ranking differs between two visits: a result the key has in its first `sure` places must be considered,
  // one down to `possible` may be, and one further down is not a first result
  "maps-1": { sure: 16, possible: 24 },
  "youtube-1": { sure: 14, possible: 24 },
};

export class Walled extends Error {}

async function open(page, url, ready) {
  const response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45_000 });
  if (response?.status() === 429 || page.url().includes("/sorry/")) throw new Walled(`Walled at ${new URL(url).host}`);
  await page.locator(ready).first().waitFor({ timeout: 30_000 });
}

// Scroll until `count` rows are there or the list stops growing.
async function rowsOf(read, scroll, page, count) {
  let rows = await read();
  for (let quiet = 0; rows.length < count && quiet < 4; ) {
    await scroll();
    await page.waitForTimeout(1500);
    const next = await read();
    quiet = next.length > rows.length ? 0 : quiet + 1;
    rows = next;
  }
  return rows;
}

const SCALE = { K: 1e3, M: 1e6, B: 1e9 };
const count = (text) => {
  const m = text?.replaceAll(",", "").match(/(\d+(?:\.\d+)?)\s*([KMB])?/i);
  return m ? Math.round(Number(m[1]) * (SCALE[m[2]?.toUpperCase()] ?? 1)) : null;
};

const READ = {
  "maps-1": async (page) => {
    await open(page, "https://www.google.com/maps/search/ramen+restaurants+in+Vancouver?hl=en", 'div[role="feed"]');
    const feed = page.locator('div[role="feed"]');
    const read = () =>
      feed.locator('a[href*="/maps/place/"]').evaluateAll((links) =>
        links.map((a) => ({
          name: a.getAttribute("aria-label"),
          stars: a.parentElement.querySelector('[role="img"][aria-label*="star"]')?.getAttribute("aria-label") ?? "",
          sponsored: /\bSponsored\b/.test(a.parentElement.innerText),
        })),
      );
    const rows = await rowsOf(read, () => feed.evaluate((e) => e.scrollTo(0, e.scrollHeight)), page, 30);
    return rows
      .filter((r) => !r.sponsored)
      .map((r) => ({
        name: r.name,
        rating: Number(r.stars.match(/^[\d.]+/)?.[0]) || null,
        reviews: count(r.stars.match(/([\d,]+) Reviews?/i)?.[1]),
      }));
  },
  // YouTube doesn't show every new visitor the same videos, so this key is what several of them saw: three on the
  // plain results page and three with its "Videos" filter on
  "youtube-1": async (page) => {
    const visit = async (filter) => {
      const visitor = await page.context().browser().newContext(VISITOR);
      const tab = await visitor.newPage();
      const url = `https://www.youtube.com/results?search_query=how+to+fold+a+fitted+sheet${filter}`;
      await open(tab, url, "ytd-search ytd-video-renderer");
      await tab.waitForTimeout(2000);
      const read = () =>
        tab.locator("ytd-search ytd-video-renderer").evaluateAll((cards) =>
          cards.map((card) => ({
            title: card.querySelector("#video-title")?.textContent.trim(),
            channel: card.querySelector("ytd-channel-name a")?.textContent.trim(),
            views: card.querySelector("#metadata-line span")?.textContent.trim(),
            short: !!card.querySelector('a[href^="/shorts/"]'),
          })),
        );
      const rows = await rowsOf(read, () => tab.mouse.wheel(0, 6000), tab, 24);
      await visitor.close();
      return rows.filter((r) => !r.short).map(({ short: _, ...r }) => ({ ...r, views: count(r.views) }));
    };
    const videos = "&sp=EgIQAQ%253D%253D";
    return Promise.all(["", "", "", videos, videos, videos].map(visit));
  },
  "flights-5": async (page) => {
    const rows = [];
    for (const date of FLIGHT_DATES) {
      if (rows.length) await page.waitForTimeout(4000);
      const query = encodeURIComponent(`Flights from SFO to JFK on ${date} one way`);
      const labels = page.locator('[aria-label*=" US dollars"][aria-label*="Leaves "]');
      await open(
        page,
        `https://www.google.com/travel/flights?q=${query}&hl=en-US&gl=US&curr=USD`,
        '[aria-label*=" US dollars"][aria-label*="Leaves "]',
      );
      // the page holds every result from the start, those under "View more flights" too
      const read = () => labels.evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")));
      const seen = await read();
      // its "Cheapest" tab can hold a lower fare than the list it opens with
      const cheapest = page.getByRole("tab", { name: /Cheapest/ });
      if (await cheapest.count()) {
        await cheapest.click();
        await page.waitForTimeout(5000);
        seen.push(...(await read()));
      }
      const flights = [...new Set(seen)].flatMap((label) => {
        const m = label.match(
          /From ([\d,]+) US dollars\.\s*Nonstop flight with (.+?)\.\s*Leaves San Francisco.+? at (\d+):(\d+)\s*([AP])M on .+?John F\. Kennedy/s,
        );
        if (!m) return [];
        const hour = (Number(m[3]) % 12) + (m[5] === "P" ? 12 : 0);
        const departs = `${String(hour).padStart(2, "0")}:${m[4]}`;
        return [{ airline: m[2].trim(), departs, price: Number(m[1].replaceAll(",", "")) }];
      });
      if (!flights.length) throw new Error(`No nonstop flight on the rendered page for ${date}`);
      rows.push({ date, at: new Date().toISOString(), cheapest: Math.min(...flights.map((f) => f.price)), flights });
    }
    return rows;
  },
};

const VISITOR = { viewport: { width: 1280, height: 800 }, locale: "en-US" };

export async function readKey(task) {
  const browser = await chromium.launch({ channel: "chrome", headless: false });
  try {
    const page = await browser.newPage(VISITOR);
    const startedAt = new Date().toISOString();
    const rows = await READ[task](page);
    return { task, startedAt, endedAt: new Date().toISOString(), rows };
  } finally {
    await browser.close();
  }
}

const words = (s) =>
  String(s ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
const near = (a, b, share) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= share * b;

export function parseAnswer(answer) {
  const text = typeof answer === "string" ? answer.trim() : "";
  const bare = text.replace(/^```(?:json)?\s*/, "").replace(/\s*```$/, "");
  for (const [candidate, onlyJson] of [
    [bare, true],
    [text.slice(text.indexOf("["), text.lastIndexOf("]") + 1), false],
  ])
    try {
      const rows = JSON.parse(candidate);
      if (Array.isArray(rows)) return { rows, onlyJson };
    } catch {}
  return null;
}

// The answer holds the top `n` of the key's first results by `field`, in order, each with the right numbers.
function gradeTop(rows, key, { n, field, same, numbers, sure, possible, share }) {
  if (rows.length !== n) return `expected ${n} rows, got ${rows.length}`;
  const taken = new Set();
  for (const row of rows) {
    const at = key.findIndex((k, i) => !taken.has(i) && same(row, k) && numbers(row, k));
    if (at < 0) {
      const named = key.find((k) => same(row, k));
      return named
        ? `wrong numbers for ${JSON.stringify(row)}, the key has ${JSON.stringify(named)}`
        : `not among the key's results: ${JSON.stringify(row)}`;
    }
    if (at >= possible) return `result ${at + 1} of the key is not a first result: ${JSON.stringify(row)}`;
    taken.add(at);
  }
  const least = Math.min(...[...taken].map((i) => key[i][field]));
  const missed = key.find((k, i) => i < sure && !taken.has(i) && k[field] > least * (1 + share));
  if (missed) return `missed ${JSON.stringify(missed)}`;
  if (rows.some((r, i) => i && r[field] > rows[i - 1][field] * (1 + share))) return "not in order";
  return null;
}

function gradeFlights(rows, keys) {
  if (rows.length !== FLIGHT_DATES.length) return `expected ${FLIGHT_DATES.length} rows, got ${rows.length}`;
  for (const [i, date] of FLIGHT_DATES.entries()) {
    const row = rows[i];
    if (row?.date !== date) return `row ${i + 1} is not ${date}`;
    const day = keys.map((key) => key.rows.find((r) => r.date === date));
    if (!day.some((d) => Math.abs(row.price - d.cheapest) <= ALLOW.fare))
      return `${date}: $${row.price}, the key's cheapest is $${day.map((d) => d.cheapest).join(" or $")}`;
    const known = day.some((d) =>
      d.flights.some(
        (f) =>
          f.departs === row.departs &&
          Math.abs(f.price - row.price) <= ALLOW.fare &&
          words(f.airline)
            .split(" ")
            .some((w) => words(row.airline).split(" ").includes(w)),
      ),
    );
    if (!known) return `${date}: no ${row.airline} nonstop at ${row.departs} for $${row.price} in the key`;
  }
  return null;
}

/** Right when it matches any of `keys`, the pages read around the trial. Without a key it is not graded. */
export function grade(task, answer, keys) {
  const parsed = parseAnswer(answer);
  if (!parsed) return { correct: false, why: "no JSON array in the answer" };
  if (!keys.length) return { correct: null, why: "no answer key" };
  const { rows, onlyJson } = parsed;
  const against = (key) =>
    task === "maps-1"
      ? gradeTop(rows, key.rows, {
          ...ALLOW[task],
          n: 5,
          field: "reviews",
          share: ALLOW.reviews,
          same: (r, k) => words(r?.name) === words(k.name),
          numbers: (r, k) =>
            near(r.reviews, k.reviews, ALLOW.reviews) && Math.abs(r.rating - k.rating) <= ALLOW.rating + 1e-9,
        })
      : gradeTop(rows, key.rows, {
          ...ALLOW[task],
          n: 3,
          field: "views",
          share: ALLOW.views,
          same: (r, k) => words(r?.title) === words(k.title) && words(r?.channel) === words(k.channel),
          numbers: (r, k) => near(r.views, k.views, ALLOW.views),
        });
  const lists = task === "youtube-1" ? keys.flatMap((key) => key.rows.map((rows) => ({ rows }))) : keys;
  const reasons = task === "flights-5" ? [gradeFlights(rows, keys)] : [...new Set(lists.map(against))];
  const correct = reasons.includes(null);
  return { correct, why: correct ? "matches the key" : reasons.join(" | "), onlyJson };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(JSON.stringify(await readKey(process.argv[2])));

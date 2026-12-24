// Which row of the wall each site is on. The names and the count come from sites/*.json. A site that is
// not listed here is placed by its description and reported, so a new one shows up without an edit.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** Row -> spec names, the best known first: it gets the solid tile. */
const ROWS = {
  Travel:
    "google-flights airbnb booking kayak google-maps kiwi trip flixbus megabus jet2holidays openstreetmap wikivoyage agoda flightaware rome2rio thetrainline resy recreationgov",
  Shopping:
    "amazon target ikea nike costco apple uniqlo zalando ulta vinted craigslist gumtree amazon-ca amazon-in auchan bestbuy ebay trustpilot samsung dell newegg flipkart myntra olx",
  "Homes and cars": "redfin rightmove idealista autoscout24 autotrader-ca copart",
  Food: "allrecipes instacart mcdonalds bbcgoodfood aldi waitrose dominos-au chownow openfoodfacts",
  Jobs: "linkedin greenhouse lever ashby workday workable smartrecruiters hays hh indeed wellfound ycombinator kwork arbeitsagentur alljobs",
  Developers:
    "github npm huggingface pypi dockerhub crates mdn docsrs pkggodev pythondocs ietf rfceditor github-rest toscrape stackoverflow kaggle openrouter artificialanalysis osv nvd rubygems packagist nuget maven endoflife",
  Research:
    "wikipedia arxiv wikidata clinicaltrials archive courtlistener federalregister openlibrary commons wiktionary wikiquote nasa-images healthline pubmed openalex crossref europepmc fda govinfo usaspending sam datagov worldbank ons gutenberg",
  "Design and 3D": "polyhaven civitai fab freesound printables makerworld",
  Social:
    "x reddit youtube tiktok instagram bluesky hacker-news mastodon pinterest substack habr threads telegram twitch",
  News: "bbc guardian cnn npr aljazeera bing duckduckgo google-play appstore",
  Films:
    "netflix imdb spotify disneyplus steam rottentomatoes metacritic justwatch tmdb goodreads musicbrainz fandango soundcloud apple-podcasts myanimelist anilist fandom nexusmods",
  Money:
    "yahoo-finance nasdaq tradingview ecb zoho-books stockanalysis polymarket kalshi binance fred treasury nse screener dexscreener pumpfun cbr",
  Learning: "khan-academy coursera edx",
  "Sport and events": "espn flashscore ticketmaster eventbrite meetup sofascore 365scores chesscom",
  Weather: "weathergov usgs-earthquakes yandex timeanddate",
};
/** Rows short enough to share a line on the wall. */
const MERGED = {
  "News and search": ["News"],
  "Films and music": ["Films"],
  "Money and courses": ["Money", "Learning"],
  "Sport and weather": ["Sport and events", "Weather"],
};
/** Display names that say more than a tile needs. */
const SHORT = {
  aldi: "ALDI",
  aljazeera: "Al Jazeera",
  apple: "Apple",
  arbeitsagentur: "Arbeitsagentur",
  appstore: "App Store",
  ashby: "Ashby",
  auchan: "Auchan",
  bbc: "BBC",
  binance: "Binance",
  commons: "Wikimedia Commons",
  costco: "Costco",
  "dominos-au": "Domino's Australia",
  flashscore: "Flashscore",
  fred: "FRED",
  "github-rest": "GitHub API",
  "google-play": "Google Play",
  greenhouse: "Greenhouse",
  hays: "Hays",
  healthline: "Healthline",
  hh: "HeadHunter",
  ietf: "IETF",
  ikea: "IKEA",
  lever: "Lever",
  mcdonalds: "McDonald's",
  mdn: "MDN",
  megabus: "Megabus",
  "nasa-images": "NASA Images",
  npm: "npm",
  nvd: "NVD",
  ons: "UK Statistics (ONS)",
  pkggodev: "pkg.go.dev",
  pypi: "PyPI",
  pythondocs: "Python docs",
  smartrecruiters: "SmartRecruiters",
  target: "Target",
  tmdb: "TMDB",
  treasury: "U.S. Treasury",
  toscrape: "toscrape.com",
  uniqlo: "UNIQLO",
  usaspending: "USAspending",
  "usgs-earthquakes": "USGS Earthquakes",
  weathergov: "National Weather Service",
  wikiquote: "Wikiquote",
  wiktionary: "Wiktionary",
  workable: "Workable",
  workday: "Workday",
  worldbank: "World Bank",
  x: "X",
  zalando: "Zalando",
};
/** For a site not in ROWS: the first row whose words its description uses. */
const GUESS = [
  ["Jobs", /\b(jobs?|careers?|vacanc|salar|recruit)/i],
  ["Travel", /\b(flights?|hotels?|travel|stays|trains?|restaurants?|airports?|trips?)\b/i],
  ["Films", /\b(movies?|films?|tv|games?|anime|manga|music|songs?|albums?|books?|podcasts?|lyrics)\b/i],
  ["Sport and events", /\b(sports?|football|scores|league|chess|concerts?|events?)\b/i],
  ["Money", /\b(stocks?|crypto|coins?|exchange|market data|funds?|filings?|currenc|prices? history)\b/i],
  ["Developers", /\b(packages?|developer|source code|librar(y|ies)|models?|api docs|software)\b/i],
  ["Research", /\b(papers?|research|studies|government|statistics|encyclop|patents?|court|dataset)/i],
  ["Food", /\b(recipes?|groceries|grocery|food|menus?)\b/i],
  ["Social", /\b(posts?|profiles?|communit|social|videos?|creators?|threads?)\b/i],
  ["Shopping", /\b(products?|listings?|shop|store|homes?|cars?|property|retail)/i],
  ["News", /\b(news|articles?|headlines?)\b/i],
];

const dir = join(import.meta.dirname, "..", "..", "..", "sites");
const specs = readdirSync(dir)
  .filter((f) => f.endsWith(".json"))
  .map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")));
export const siteCount = specs.length;

/** [row label, [site label, ...]] for the wall. */
export function siteRows() {
  const byName = new Map(specs.map((s) => [s.name, s]));
  const label = (s) => SHORT[s.name] ?? s.displayName ?? s.name;
  const rows = {};
  for (const [row, names] of Object.entries(ROWS)) {
    rows[row] = names.split(" ").flatMap((n) => {
      const spec = byName.get(n);
      byName.delete(n);
      return spec ? [label(spec)] : [];
    });
  }
  for (const spec of byName.values()) {
    const row = GUESS.find(([, words]) => words.test(`${spec.description} ${spec.displayName}`))?.[0] ?? "Research";
    rows[row].push(label(spec));
    console.warn(`${spec.name}: not in docs/media/readme/sites.mjs, placed under ${row}`);
  }
  const merged = Object.values(MERGED).flat();
  return [
    ...Object.entries(rows).filter(([row]) => !merged.includes(row)),
    ...Object.entries(MERGED).map(([row, parts]) => [row, parts.flatMap((p) => rows[p])]),
  ];
}

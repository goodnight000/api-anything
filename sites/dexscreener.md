No account is needed. Find a token with `searchPairs`, then use its `chain` and `pairAddress` or `baseAddress`. Addresses are case-sensitive on Solana.

- Every value named `...Usd` is in U.S. dollars; `priceInQuote` is in the quote token. Prices are live at the moment of the call, and the site gives no time of its own.
- `changePercent`, `volumeUsd` and `trades` hold the last 5 minutes, 1 hour, 6 hours and 24 hours (`m5`, `h1`, `h6`, `h24`). A window with no trades is missing.
- `createdAtMs` is milliseconds since 1970. `marketCapUsd` and `liquidityUsd` are missing when the site does not know them.
- Anyone can create a token with a known name. Compare `baseAddress`, `liquidityUsd` and `volumeUsd` before treating a match as the real one.
- The website's trending and new-pairs tables are not covered. `listBoostedTokens` ranks by paid boosts.
- The site allows 300 pair requests a minute, and 60 for boosts and profiles.

## Maintainer notes

2026-12-24, signed out, tier 1. All reads are DexScreener's public API on api.dexscreener.com, which needs no key. dexscreener.com itself answers a Cloudflare challenge ("Just a moment...") here, so its page could not be compared and its screener tables (sent over a websocket) could not be learned.

Compared with values not used for learning: WIF on Solana was $0.1146 in `getTokens` and $0.1148 on CoinGecko in the same minute; PEPE on Ethereum $0.000003868 and $0.00000387. A search for `WIF` lists same-named tokens on other chains above the real one, hence the warning.

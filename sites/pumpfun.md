No account is needed. Find a coin with `searchCoins` (name, symbol or mint address) or a board, then pass its `mint` on.

- Values named `...Usd` are U.S. dollars. Times ending in `Ms` are milliseconds since 1970. `...Bps` are hundredths of a percent: 2452 is 24.52%.
- `getCandles` prices are U.S. dollars; the last candle has `final: false` while it is still open. Candles, trades and holders work for Solana coins; `searchCoins` also finds coins on other chains (see `chain`).
- `graduated: true` means the coin left the launch curve and trades in an open pool. Coins on the boards come from several launchpads (`launchpad`).
- Coins too new to have traded lack `priceUsd` or `marketCapUsd`. `listGraduating` is the site's board of that name, and holds thin coins too: read `holders` and `top10ShareBps`.
- Names, descriptions and links are written by whoever launched the coin, and anyone can reuse a known name.
- Wallet addresses, profiles and trader rankings are left out on purpose.

## Maintainer notes

2026-12-24, signed out, tier 1. The reads are the frontend's own requests to frontend-api-v3.pump.fun, seen in captures of the home page and one coin page. A plain request for pump.fun's pages answers a Cloudflare challenge ("Just a moment..."); the capture browser loaded them, and the JSON host answered plain HTTP every time.

Compared with values not used for learning: Catecoin's price was $0.01806 here and $0.01811 on DexScreener within a minute, its market cap divided by its supply gives the same price, and its holder count agrees between the board and holder reads for a trending coin (370 and 371).

What failed: `/coins`, `/coins/{mint}`, `/coins/search` and swap-api.pump.fun are gone (404 and 410). `currently-live` ignores its `sort`, so it was left out. Trending takes only the windows 1h, 4h, 12h and 24h.

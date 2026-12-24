No account or key is needed. A pair is the coin and what it is priced in, joined: BTCUSDT is bitcoin in USDT, a token that follows the U.S. dollar; ETHEUR is ether in euros. Every price is in the second currency.

- `getTicker` covers the 24 hours from `windowStartMs` to `asOfMs` (milliseconds since 1970, UTC). `volumeBase` counts coins, `volumeQuote` money.
- `getCandles`: the last candle is still open when `closeTimeMs` is in the future.
- `getOrderBook`: each level is `[price, amount]`, best first.
- These are Binance's own prices. For a price across exchanges, or a token not listed there, use dexscreener.
- An unknown pair is refused. Delisted pairs answer with zeros.

## Maintainer notes

2026-12-24, signed out, tier 1. data-api.binance.vision is the host Binance documents for public market data only; api.binance.com gives the same answers but refuses some countries, the United States included.

Compared with values not used for learning: SOLUSDT was 60.27 while Coinbase's SOL-USD was 60.28.

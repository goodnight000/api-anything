No account is needed. Rates are Russian rubles. Numbers have a decimal comma: `82,3692` is 82.3692.

- `rubles` is the price of `units` of the currency (100 yen, for example); `rublesPerUnit` is for one.
- `getRates` and `getRateHistory` take `DD/MM/YYYY`, `getKeyRate` takes `DD.MM.YYYY`. A rate is set the working day before, so the next day's rate can already be out, and a weekend answers the last rate set.
- Take `currencyId` from `getRates`. History skips days with no new rate; a range with none is refused as no results.
- These are official accounting rates, not market or exchange-office prices.

## Maintainer notes

2026-12-24, signed out, tier 1. The exchange rates are the bank's documented XML scripts, the key rate its English web page.

Compared with values not used for learning: the 25 December rates equal the ones on the bank's daily rates page for the U.S. dollar, euro and yuan, and the key rate went from 19 to 21 on 28 October 2024, as the bank announced.

XML is read with an html recipe, whose selectors must be lower case (`valute`, not `Valute`).

Needs an account: every read calls the signed-in Zoho Books web API. Read-only: nothing is created,
changed or deleted.

- `api-anything login books.zoho.com` imports your everyday Chrome session. If Zoho logs that session
  out, the browser is logged out too.
- Every request carries `organization_id=`. With no arg, Zoho answers for the organization last
  opened in the browser (the imported `zalb_zid` cookie). `listActiveOrganizations` lists the
  account's organizations; pass one of its `organization_id` values to read another.
- This spec covers `books.zoho.com` (the US data center). A Zoho Books account on another data center
  uses another host and another cookie set, which this spec does not cover.
- Get ops take ids from the matching list op. `listBankTransactions` takes an `account_id` from
  `listBankAccounts`; `getReport` takes a report slug from `listReports`.
- Lists return the first page only (25 invoices, 100 contacts and 200 expenses were observed).
  `page` is fixed at 1 in each request; no op exposes a page argument yet.

## Maintainer notes

Verified live on 2026-12-05 from a signed-in Windows Chrome session, with its cookies imported into a
clean `API_ANYTHING_HOME`:

- All 25 reads answered `ok` at tier 1 over plain HTTP, using only the cookies plus the app's static
  `x-zb-source` and `x-zoho-include-formatted` headers. `x-role-id`, `x-zcsrf-token` and
  `x-zb-asset-version` were not needed for GET; they remain in the raw learned capture in
  `~/.api-anything/sites/zoho-books.json` but are not in the bundled spec.
- Without a session the same call answers `401 {"code":14,...}` and is classified `auth`, with a
  `nextCall` to log in.
- `include=html` was dropped from the four single-record ops: plain JSON has the same fields and less
  noise (`getInvoice` was 10.5 KB instead of 31.6 KB in the captured account).
- `getQuote` and `getExpense` were learned with the wrong extract paths (`estimate.comments`,
  `expense.comments[0]`); they now extract `estimate` and `expense`.
- The capture carried `page=1` in every list URL; the bundled ops keep that literal value. Exposing
  it as a page arg is left for a later change, so each list reads the first page.
- The raw capture had 65 operations, three of them writes, and 325 KB. The bundled spec keeps 25
  reads, has no response `shape` blocks, and carries no record id in an example or check.

| group | ops |
|---|---|
| invoices | `listInvoices`, `getInvoice` |
| customers | `listCustomers`, `getCustomer` |
| items and accounts | `listItems`, `getItem`, `listAccounts`, `getAccount`, `listBankAccounts`, `getBankAccount` |
| sales documents | `listQuotes`, `getQuote`, `listCustomerPayments`, `getCustomerPayment` |
| expenses and banking | `listExpenses`, `getExpense`, `listBankTransactions` |
| reports | `getProfitAndLoss`, `getCashflow`, `getArAgingSummary`, `getApAgingSummary`, `listReports`, `getReport`, `getReportMetadata` |
| account | `listActiveOrganizations` |

These reads cover Australian Domino's store lookup by longitude/latitude (`findStores`), delivery-store
lookup by street address (`findDeliveryStore`), and a store's menu (`getMenu`). `storeNo` from a
lookup feeds `getMenu`; `serviceMethod` is `Pickup` or `Delivery`, and prices differ between them.
Menu items and prices are what the store published when read, not stock, availability, or a quote.
No cart, order, payment or account operation is included.

The address and menu reads are marked as learned logged in in this spec; keep their session values
current, or re-run the trigger when they go stale.

## Maintainer notes

This file had no caller notes before the trigger-wait change on 2026-11-28. The delivery-address
trigger now waits for the visible street-number input (up to 5 s) instead of a fixed 3 s sleep
before filling the address. Checked offline against the spec and `test/trigger-wait.test.ts`; no live
browser replay is claimed for this wait change, and its live date and login state are unknown. The
spec marks `findDeliveryStore` and `getMenu` as learned logged in, and `findStores` as learned signed
out.

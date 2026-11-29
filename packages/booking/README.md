# @mango/booking

Booking code shared by the apps (docs/phase-3-plan.md, decision 15).

**What writes an order is server-only**: `book-online`, `charges` and
`order-lines` each `import "server-only"`, so a browser bundle that reaches
one of them fails to build. **`booking-inputs`, `pricing-inputs`, `coupons`
and `try-again` are not marked**: they are pure functions over rows the
caller has already read, and the platform's browser code uses them (the
price check and the pricing form price in the browser with `quote()`; the
extras editor reads `try-again`). They hold no client, no key and no call
that writes; marking them would break those screens.

- `book-online`: `bookOnline()`, **the one entry point for online bookings**
  (`booking_page`, `marketplace`, `api`). It asks `offer()` in `@mango/core`
  first and only then calls `platform.create_order()` with the service role.
  `src/book-online.test.ts` walks both apps and every package and fails if any
  other file could be a path to `create_order()` for an online channel.
- `booking-inputs`, `pricing-inputs`, `coupons`: the reads it needs, turned
  into what `@mango/core` takes. The platform's staff path and its price
  screens use them too (not server-only, above).
- `charges`, `order-lines`: the charge `create_order()` stores, from a quote
  snapshot, and its lines (one per bike). Server-only.
- `try-again`: which database errors mean "nothing was written, send it again".

No app imports and no `@/` alias (ESLint). Import one module at a time:

```ts
import { bookOnline } from "@mango/booking/book-online";
```

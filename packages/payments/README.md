# @mango/payments

The one way to a payment provider. Server-only. It holds no key, writes no
log, and knows no table and no screen.

```ts
import { paymentsFor } from "@mango/payments";

const payments = paymentsFor({ provider: "pretend", account: "acct_a" });
const answer = await payments.standing(ref);
```

## The eight calls

| Call           | What                                                                      |
| -------------- | ------------------------------------------------------------------------- |
| `openPage`     | A page of the provider's where the customer pays, or places a hold        |
| `closePage`    | Close it. `already_paid` if somebody was faster                           |
| `standing`     | **How does this payment stand?**                                          |
| `takeFromHold` | Take a part or all, once; the rest is let go                              |
| `letGoHold`    | Let all of it go                                                          |
| `refund`       | Give back; `not_supported` where the key may not                          |
| `readMessage`  | Is this message genuine, and which page is it about? Never what it says   |
| `changedSince` | Every page on which anything moved since then: finds what no message told |

Beside them `abilities` (card, PromptPay, hold, take a part, refund), and
`compare()`: is this the payment our row is about, and is it written? The
states and the answer are in `src/types.ts`, which screens may import as `@mango/payments/types`.

## Rules

- **No call without an account**: by type, and `account_missing` at run time.
- **Whatever moves money carries a `key`**: our own row's id, never made up at
  the call. The same key again: it happened once. A key is remembered for 24
  hours; after that ask `standing()` first. After a real "no", a new key.
- **Send the same again means the same**: `closesAt` is kept in our row before
  the call. A new time under the old key is `key_reused`.
- **After `no_answer` and `not_understood` money may have moved**, after every
  other refusal nothing did. `not_understood`: the provider answered, and we
  don't know what it means. Asking again rarely helps: a person must be told.
- **No state is final.** `expired` can become `paid`, `done` can become `failed`.
  A page that is `canceled` and one that is `expired` are treated alike.
- **A second press while the first is on its way is `no_answer`, never `busy`.**
- **Money that has arrived is always written.** `compare(standing, row)` says
  `write: true` also for another amount than our page asked for: written as it
  arrived, with a red line (`wrong_amount`). `write: false` is only for what
  isn't ours: another account, reference, site, kind or currency. That is a red
  line too. `row.amount` is what **our page asked for**, kept in our own row,
  never what the order costs by now.
- An answer with a hole in it is `not_understood`. A time carries its zone (`Z` or
  an offset), or it is `invalid_request`.
- A refusal is a code and nothing else. What a provider throws goes no
  further, so no key, card number or name can reach an error or a log.

## For the parts that build on this (not built here)

- Part 1 takes "is this site live" from the shop's account row, never from
  `PAYMENTS_ENVIRONMENT`.
- Part 1 drops an answer that was asked for earlier than the one already
  written.
- `changedSince()` reads at most six hours in one call. While `until` lies
  before now, ask again **from exactly `until`**. Once it is now, the next
  round asks from a few minutes earlier (less than five), for a change that
  Stripe listed late.
- Part 7 looks for our `reference` before a refund is sent again after 24
  hours.

## The pretend provider

`@mango/payments/pretend`, for tests: a provider with its customers, bank and
Dashboard, in memory. A test says what goes wrong and when
(`world.faults.next()`, `world.messages.next()`); nothing happens by chance.

**It never runs where money is real.** `PAYMENTS_ENVIRONMENT` must be `local`,
`test`, `preview` or `staging`; unset, `live` or any other word means no. It
also refuses where `PAPERS_ENVIRONMENT` is `live` or any setting holds a live
payment key, whatever the site is called. That is asked when a provider is
made and at every call. Its payments say `live: false`, so `compare()`
calls them `wrong_site` on the real one, and nothing is written.

Its memory is one server process's, so it is not for a hosted test site: that
uses Stripe's own test mode.

## Stripe

`src/stripe/`, on Stripe's own library, for one account with one restricted
key. `standing()` reads everything from Stripe at the moment of asking.

| File          | What                                                                             |
| ------------- | -------------------------------------------------------------------------------- |
| `key.ts`      | **The only place where the key is chosen.** Connect would change this file       |
| `states.ts`   | Stripe's words into ours, one table. A word that isn't in it is `not_understood` |
| `standing.ts` | How a page stands: the page, and all charges, refunds and disputes under it      |
| `messages.ts` | The signature, the 18 events, `changedSince()`                                   |
| `calls.ts`    | The API version, pinned once; what Stripe's errors mean                          |
| `index.ts`    | The eight calls                                                                  |

Server settings: `STRIPE_RESTRICTED_KEY`, `STRIPE_ACCOUNT_ID`,
`STRIPE_MESSAGE_SECRET`, `STRIPE_MESSAGE_SECRET_NEW` (only while the secret is
changed: both hold), and `PAYMENTS_ENVIRONMENT`. Refused before any call, as
a `PaymentsSetupError`: another account than the one named, a key that isn't
restricted, a live key where the site isn't `live`, a test key where it is.

- **Ours is what carries our mark** (`mango_reference`, `mango_kind`) on the
  page. Other software in the same account is `not_ours`, and its messages are
  nothing to us.
- `refund()` is `not_supported`: the key has no such right. Refunds made in
  the Dashboard are read, with `reference: null` and `doneAt: null`.
- Stripe has one word for a closed page. Before its time it reads `canceled`,
  after it `expired`, also when we closed it.
- A key sent twice at the same moment waits a little for the first one's
  answer; nothing else is sent again by itself.
- A question costs one read while nobody has begun to pay, four after that.
  `changedSince()` costs one for every 100 events, and one more for a payment
  whose page had no event of its own. Stripe's allowance is at least 10,000
  reads a month: every five minutes is 8,640.
- A stretch of `changedSince()` that is too much for one call is halved, down
  to five minutes. Nothing is left out between two stretches.
- A payment by Link is read as a card's. A hold by Link is `not_understood`.
- What is odd is asked once more at once, because the customer may pay between
  two of our questions. Still odd: `not_understood`.
- `changedSince()` doesn't name a page that was only opened: Stripe has no
  event for that.

**The suite runs twice.** In `npm test` against a stand-in on this computer
(`tests/stripe/stand-in.ts`), whose answers have the shape Stripe's pages
show; what no page says is marked ASSUMED there. And against Stripe's own test
mode, never by itself:

```sh
npm run test:stripe --workspace @mango/payments
```

It takes the same two settings, refuses anything but a restricted test key,
prints none, and skips by name what it can't bring about. Nobody but a person
can pay on Stripe's page: with `STRIPE_TRIAL_WITH_A_PERSON=yes` it says what to
do there, and waits.

## A new provider

1. Its code in `src/<name>/`, answering `Provider` (`src/provider.ts`), and a
   line in `paymentsFor()`. Its library is refused everywhere else by ESLint
   (`mango-entries/payment-provider-only`): add its name there.
2. `providerSuite()` (`tests/provider-suite.ts`) with a bench that brings
   about what customers and banks do. What it can't bring about is named with
   the reason, and those tests are skipped by name.

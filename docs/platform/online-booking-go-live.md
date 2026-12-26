# Online booking: before a real shop's page opens

What the booking page (`/book/<shop>`, part 3) still needs before customers of a real shop use it. Today it opens only where `BOOKING_ENVIRONMENT` names a place that isn't the real site.

- [ ] **The tap in the email first (part 8).** While nothing is paid, anybody can book in any name. A real shop's page without payment opens only once a booking counts after a tap in an email.
- [ ] **A limit per internet address at the host.** The page itself has none for looking, only for booking (5 a day). Set one at the host (Netlify) for `/book/*`.
- [ ] **One trip, one price.** An extra that is one trip, like delivery, is charged once for each bike today: two bikes, two deliveries. It goes with the tick "Ask where to bring it" (with the photos, part 4).
- [ ] **The two server settings:** `BOOKING_ENVIRONMENT` and `BOOKING_DB_SECRET`, and the secret's SHA-256 in `platform_private.server_secrets` under the name `booking`.
- [ ] **Sent emails after a customer's delete:** the email provider and the shop's own inbox keep sent emails after a customer is deleted; that belongs in the privacy text, and the provider's shortest keeping time is set.
- [ ] **`RESEND_WEBHOOK_SECRET`,** the signing secret of Resend's webhook to `/api/webhooks/resend` (events `email.bounced`, `email.complained`, `email.suppressed` and `email.delivered`), set before `EMAIL_SENDING` is switched on: without it no returned email is ever reported, and without `email.delivered` the Dashboard's red line about the shop's own address stays until the address is changed.
- [ ] **Resend's own list of blocked addresses:** after a lasting bounce or a complaint Resend itself sends nothing more to that address, the shop's own too. Somebody takes it off there ("Remove from Suppression List") once the address works again.
- [ ] **`EMAIL_SENDING_SINCE`,** the moment `EMAIL_SENDING` is switched on, set together with it: without it the order page doesn't tell of a "Booked" that was never tried.

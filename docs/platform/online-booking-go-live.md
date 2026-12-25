# Online booking: before a real shop's page opens

What the booking page (`/book/<shop>`, part 3) still needs before customers of a real shop use it. Today it opens only where `BOOKING_ENVIRONMENT` names a place that isn't the real site.

- [ ] **The tap in the email first (part 8).** While nothing is paid, anybody can book in any name. A real shop's page without payment opens only once a booking counts after a tap in an email.
- [ ] **A limit per internet address at the host.** The page itself has none for looking, only for booking (5 a day). Set one at the host (Netlify) for `/book/*`.
- [ ] **One trip, one price.** An extra that is one trip, like delivery, is charged once for each bike today: two bikes, two deliveries. It goes with the tick "Ask where to bring it" (with the photos, part 4).
- [ ] **The two server settings:** `BOOKING_ENVIRONMENT` and `BOOKING_DB_SECRET`, and the secret's SHA-256 in `platform_private.server_secrets` under the name `booking`.

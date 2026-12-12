# Neon move: sign-in and key runbook

What to do, by hand, for sign-in (Better Auth) and the key the Data API trusts, per environment. Written at step 4.7 (`neon-move-plan.md` §8b.9 row 4.7), 12 Dec 2026. The design and its reasons are in `neon-move-plan.md` §8b (above all §8b.7 and §8b.11); this file is the steps. **Nothing here is done yet on staging or live.** Until stage 8 every site runs with the switch off (`NEXT_PUBLIC_MW_SIGN_IN` unset), on Supabase.

Steps marked *(inferred)* were built from the code and the vendors' documentation, not from a run: check them the first time.

Words used here:

| Word | Means |
| --- | --- |
| **the two sites** | Moto Mangos (Netlify site `bike-booking-th`, `apps/marketplace`) and the platform (Netlify site `mango-works-platform`, `apps/platform`) |
| **environment** | local and CI, staging, live. **Never the same key, secret, client or channel secret in two environments** (K1) |
| **the switch** | `NEXT_PUBLIC_MW_SIGN_IN=better-auth`: sign-in and the data path together (Q1 (a)) |
| **the key** | one ES256 (P-256) key pair per environment, the same in both sites (K1) |
| **key file** | `https://<site address>/.well-known/jwks/<version>.json`, written at build time from `MW_JWKS` (§8b.11) |

## 1. Mark's decisions written here (12 Dec 2026)

- **Separate Google Cloud projects for Moto Mangos and Mango Works.** Brand verification and Search Console domain proof are done per project. Test clients (local, staging) stay unverified.
- **Moto Mangos' live address is `https://www.motomangos.com`**; the bare `motomangos.com` redirects to `www`. So on live Moto Mangos `MW_SITE_URL=https://www.motomangos.com`, and the callbacks are `https://www.motomangos.com/auth/api/callback/google` and `https://www.motomangos.com/auth/api/callback/line`. **Neon is given the `www` address only** (a redirect is an outage for Neon, T2).
- **Live Moto Mangos reuses today's LINE Login channel** (the one under the same LINE provider as the Messaging API channel), so users keep their LINE user ids for stages 7 and 8. LINE gives a user id per provider; a channel under another provider would make a second user of the same person.
- **`bot_prompt=aggressive` on Moto Mangos** (the add-friend screen after consent). The platform sends none.
- **One LINE channel and one Google client per environment** (K13). *Read with the first decision:* each brand's Google Cloud project holds that brand's OAuth client for each environment, and both sites of an environment use one LINE channel. **Mark to confirm this reading** (see the open questions at the end).

## 2. What each site needs, per environment

Every value lives only in that site's Netlify environment for that context (and the private key also in Mark's password manager). None is committed and none is a GitHub secret. Names only here; never write a value into a file, a chat or a ticket.

| Variable | Secret | Platform | Moto Mangos | What |
| --- | --- | --- | --- | --- |
| `NEXT_PUBLIC_MW_SIGN_IN` | no | `better-auth` | `better-auth` | The switch. Unset until stage 8 |
| `MW_JWT_PRIVATE_KEY` | **yes** | the environment's key | **the same** | The private JWK, one line (§3). Read only by the signer |
| `MW_JWKS` | no | the set | **the same set** | `{"version":…,"keys":[…]}` (+ `previous` during a rotation). With the switch on, a build without it is refused (step 4.7) |
| `MW_DATA_API_URL` | no | the branch's Data API address, ending `/rest/v1` | the same | Server only |
| `MW_BETTER_AUTH_SECRET` | **yes** | its own | **its own** (never the platform's) | Signs that site's session cookies. Changing it signs that site's users out (§8b.7) |
| `MW_BETTER_AUTH_DATABASE_URL` | **yes** | `better_auth_login` on the pooled address | the same | Better Auth's own connection (§8b.5) |
| `MW_SITE_URL` | no | the platform's address | live: `https://www.motomangos.com` | An origin: no path, no trailing slash. Fixed per site (see §9 for deploy previews) |
| `MW_SIGN_IN_EMAIL` | no | `resend` | `resend` | Production default; `capture` only in tests |
| `RESEND_API_KEY` | **yes** | a key for the platform's sending domain | Moto Mangos' | |
| `EMAIL_FROM` | no | `Mango Works <…@…>` | `Moto Mangos <…@…>` | Must hold an address; checked when the instance is built |
| `MW_GOOGLE_CLIENT_ID`, `MW_GOOGLE_CLIENT_SECRET` | secret: **yes** | Mango Works' project's client | Moto Mangos' project's client | A provider is offered only when both of its pair are set |
| `MW_LINE_CHANNEL_ID`, `MW_LINE_CHANNEL_SECRET` | secret: **yes** | the environment's channel | the same channel | The channel secret also checks LINE's ID token (our HS256 check) |
| `NEXT_PUBLIC_AUTH_PROVIDERS` | no | `line,google` | `line,google` | The buttons shown; list only providers whose pair is set |
| `ADMIN_EMAILS` | no | — | as today | Moto Mangos' admin list (`sync_admin_role`) |
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` | key: yes | as today | as today | Still read with the switch on: photo uploads and photo addresses until stage 6 |

**Per Netlify context:** "Production" holds live's values; "Deploy Previews" and "Branch deploys" hold staging's (a PR's code can do anything to staging, which is why staging has no real data, §8b.7). Local development uses `apps/<app>/.env.local` with a local key from the stack.

## 3. Making the key

- **Live: Mark only** (K8). On his own machine, from a checkout of `main`:

  ```powershell
  node packages/db/jwks/new-key-pair.mts live-2026-12
  ```

  It prints a private JWK (for `MW_JWT_PRIVATE_KEY`) and a public JWK (for `MW_JWKS`) and writes nothing. The `kid` names the environment and the month (`^[a-z0-9][a-z0-9._-]{0,63}$`). Copy the private JWK into the password manager first, then into the two sites' **Production** context, then clear the terminal. No AI session, laptop file, CI job or GitHub secret ever holds live's private key.
- **Staging:** the same script, `staging-2026-12`, by Mark or a build session; the private half in the two sites' non-production contexts, and in the git-ignored env file of whoever runs a proof test against staging.
- **Local and CI:** made new at each stack start (`npm run stack:up -w @mango/db`, `packages/db/stack/make-keys.mts`), never committed.

`MW_JWKS` for the first deploy: `{"version":"v1","keys":[<public JWK>]}`. The build refuses a private key whose public half (same `kid`) is in no file it serves, and a variable that does not parse.

## 4. Netlify, per site

1. **Visitor access must be Public on every deploy Neon or a provider reads** (spike point 16). A new site in the team starts with team login on its deploys, which answers the key file with a login page (Neon: every call fails 401) and stops Google's and LINE's callbacks. Site → **Site configuration → Access & security → Visitor access** → **Public**, for production and for previews/branch deploys. Check it on every environment before blaming the token.
2. **Read the key file back after every deploy** (§6). `check-addresses.mts` shows a login page as a non-200 or a redirect.
3. **No redirect in front of the key file.** Neon is given the address the site answers on directly: `https://www.motomangos.com/...` (not the bare domain, not `bike-booking-th.netlify.app`, which redirects to the primary domain once one is set); the platform's Netlify address until it has a domain. Neither `netlify.toml` has `[[redirects]]`; keep it so.
4. **A build hook per site**, for rotations: Site configuration → Build & deploy → Build hooks → **Add build hook** (name `key rotation`, branch `release`). The address is a secret of its own: keep it in the password manager.
5. **Every deploy of a rotation is started with the build hook or "Clear cache and deploy site", never a plain "Deploy site"**: changing a variable starts no build, and a plain "Deploy site" can skip the build through the ignore script, leaving the old files live (§8b.11).
6. **Proxy runtime (open, step 4.7):** both apps' `proxy.ts` open Better Auth's `pg` pool with the switch on. Netlify runs Next's middleware through an Edge Function; whether a Node proxy that opens TCP sockets works there is not documented. One deploy preview with the switch on settles it (the PR's questions), before stage 8.

## 5. Registering the key files with Neon

For each environment's Neon project (staging's project: the two staging sites; live's project: the two production sites):

1. Neon Console → the project → the branch → **Data API** → **Authentication** → add a provider: **Other provider**, with the JWKS URL *(inferred: the Console's names; the API is `POST /projects/{project_id}/jwks` with `jwks_url`, `provider_name`, `branch_id`, `role_names`, https://neon.com/docs/reference/api/projects/add-project-jwks.md)*. Add **both** sites' key files: `https://<platform address>/.well-known/jwks/v1.json` and `https://www.motomangos.com/.well-known/jwks/v1.json` (live). The exact path: no trailing slash.
2. Read the entry list back (Console, or `GET /projects/{project_id}/jwks`): exactly the two addresses.
3. **Never change either site's domain, its primary domain, or the key file's path without registering the new address with Neon first**, and reading it back. A registered address that answers 404 or redirects makes Neon refuse every key from it after one unknown-`kid` token (T2); with both down, every call fails.

## 6. Reading a deploy back

After each deploy of either site, and at every rotation step that says so:

```powershell
node packages/db/jwks/check-addresses.mts https://www.motomangos.com/.well-known/jwks/v1.json https://mango-works-platform.netlify.app/.well-known/jwks/v1.json
```

It prints each address's status, whether it redirects (it never follows one), whether any key has a private part, the kids, and whether both files hold the same keys; no key material. Exit 1 on anything wrong. **Compare the kids with the intended set**, not each site with its own variable. Any "accepted" or "refused" check against Neon is made over at least 60 calls: Neon caches keys on several instances.

## 7. Rotation

When: once a year; when anyone who could read a site's variables leaves; at once on any suspicion (K9). Sessions are untouched: nobody is signed out (§8b.7).

**Two rules for every rotation:**

- **After a rotation, never publish, or roll back to, a deploy built before the private key was switched.** Such a deploy signs with the old key (and, after step 4.7 or emergency step 7, Neon no longer trusts it: every call fails). Netlify's "Publish deploy" on an old deploy and an instant rollback both do this.
- **Each deploy of a rotation goes through the site's build hook or "Clear cache and deploy site"** (§4.5), then is read back (§6).

### Routine (with an overlap; about an hour)

1. Mark makes a new pair (§3), a new `kid`. The private half into the password manager.
2. Add the new public key to `MW_JWKS` on **both** sites, same version (the set now holds two keys). Deploy both. Read both back: 200, no redirect, both files equal to the intended set (both kids).
3. Change `MW_JWT_PRIVATE_KEY` on **one** site; deploy it (its build is refused unless its file serves the new key's public half). Check it over 60 calls (its admin page shows the new `kid` from stage 5.6): its calls through the Data API answer. Then the other site the same way.
4. Fifteen minutes later (longer than any token lives), the old key leaves, in this order:
   1. Set `MW_JWKS` on both sites to the new key only under **a new version** (`v2`), with the old set as `previous` (`{"version":"v2","keys":[new],"previous":{"version":"v1","keys":[old,new]}}`). Deploy both: the new path is served and the old path still answers 200 with its old set.
   2. Read both **new** addresses back: 200, no redirect, both files equal to the new key only.
   3. Register both new addresses with Neon (§5).
   4. Read the `kid` each app signs with, on both apps: the new one.
   5. Delete the old entries in Neon.
   6. Read Neon's entry list back: exactly the two new addresses. About a minute later, over 60 calls each, both apps' calls through the Data API still answer.
   7. **A later deploy** drops `previous` (`MW_JWKS` = `{"version":"v2","keys":[new]}`), removing the old file. Never before step 6.

### Emergency (a key may have leaked)

1. Mark makes a new pair, a new `kid`.
2. Deploy both sites with `MW_JWKS` = the new key only at a **new version**, the old set as `previous`; the private key not changed yet.
3. Read both new addresses back: 200, no redirect, both files equal to the new key only.
4. Register both new addresses with Neon.
5. Switch `MW_JWT_PRIVATE_KEY` on one site and deploy it; check over 60 calls (calls answer, the new `kid` shown); then the other site.
6. Once both deploys are live and both apps show the new `kid`, delete the old entries in Neon.
7. Read Neon's entry list back: exactly the two new addresses.
8. A later deploy drops `previous`.

**If the key is known to be in use by someone else**, do step 6 straight after step 4 (and step 7 with it): every call fails until step 5's deploys are live (minutes), and the old key is dead about 35 s after step 6. Mark chooses at the time. Then rotate the other variables of the same sites too (`MW_BETTER_AUTH_SECRET`, the Supabase and Resend keys, the provider secrets).

## 8. Better Auth's login role

On each Neon database, `better_auth_login` is made by the bootstrap with no password. The owner sets it **with psql's `\password better_auth_login`** (the password is hashed by the client), never with a plain `alter role … password '…'` (which sends it in the clear and can land in logs; Fable's N7 on PR 177). Its address (the pooled one) goes into both sites as `MW_BETTER_AUTH_DATABASE_URL`.

## 9. Deploy previews with the switch on

`MW_SITE_URL` is fixed per site, and Google and LINE take exact callback addresses (no wildcard), so a deploy preview's own address can't sign in with the switch on: Better Auth's trusted origin, its links and its callbacks all name `MW_SITE_URL`. **Proposal (not built):** deploy previews keep the switch off; a switch-on test of staging uses **one branch deploy at a fixed address** (e.g. branch `neon-staging`, `https://neon-staging--<site>.netlify.app`), whose `MW_SITE_URL`, Google and LINE callbacks and Neon key-file address are registered once like any other environment's. Nothing is loosened in the code. To be decided by the coordinator and Mark.

## 10. Consoles, per environment

Built from the code (`packages/db/src/auth/better-auth/providers.ts`, `instance.ts`, `mail.ts`) and step 4.5's notes; PR 183's report list was not found, so every console step below is *(inferred)*. Nothing is made by a build session (K15 and the build rules): Mark makes each, click by click.

### Google Cloud (one project per brand)

For each of the two projects (Mango Works; Moto Mangos):

1. **APIs & Services → OAuth consent screen** (Google Auth Platform → Branding): app name, support email, the brand's home page, privacy and terms addresses, the authorised domain (`motomangos.com` for Moto Mangos; the platform's domain once chosen). Scopes: `openid`, `email`, `profile`.
2. **Brand verification** (live only): submit the brand for verification; **Search Console domain proof** for the authorised domain, in this project. Test clients stay unverified (up to 100 test users; add the testers).
3. **Clients → Create client → Web application**, one per environment (`… local`, `… staging`, `… live`):
   - Authorised redirect URI: `<MW_SITE_URL>/auth/api/callback/google` (live Moto Mangos: `https://www.motomangos.com/auth/api/callback/google`; local: `http://localhost:<port>/auth/api/callback/google`).
   - No JavaScript origins are needed (the sign-in starts on the server).
4. Client id and secret into that environment's `MW_GOOGLE_CLIENT_ID` and `MW_GOOGLE_CLIENT_SECRET` on that brand's site.

### LINE Developers

One LINE Login channel per environment, used by both sites (K13):

- **Live: today's channel** (the one Supabase's `custom:line` uses, under the provider of the Messaging API channel). Do not make a new one.
- Staging and local: a channel each, under the same provider as live's if LINE allows it (so test accounts behave alike).

For each channel:

1. **LINE Login → Callback URL:** both sites' `<MW_SITE_URL>/auth/api/callback/line`, one per line (live: `https://www.motomangos.com/auth/api/callback/line` and the platform's). Today's Supabase callback stays until the cutover.
2. **OpenID Connect → Email address permission:** apply (the form needs the privacy policy and a screenshot of the consent screen). Without it LINE's token carries no email, and the user gets the placeholder (`<sub>@line.invalid`, step 4.5).
3. **Linked LINE Official Account** (Basic settings → **Linked OA**): Moto Mangos' Official Account, so `bot_prompt=aggressive` shows the add-friend screen (nothing shows without the link, T5).
4. Channel id and secret into `MW_LINE_CHANNEL_ID` and `MW_LINE_CHANNEL_SECRET` on **both** sites of that environment.

### Resend

Per brand: the sending domain verified (DNS records), one API key per site and environment (sending access only), `EMAIL_FROM` naming an address on that domain.

### Netlify

§4, per site: Visitor access Public; the build hook; the variables of §2 in the right context; `MW_SITE_URL` equal to the primary domain (live Moto Mangos `https://www.motomangos.com`, with the bare domain redirecting to `www`).

### Neon

Per environment's project: the Data API on while the database is empty, exposed schemas `public, platform` (read back through the API), the bootstrap and the baseline (stage 2's order, `neon-move-plan.md` "Stage 2 in detail"), `better_auth_login`'s password (§8), both key files registered (§5).

## Open questions (for Mark)

- §1, last point: one Google client per brand per environment (two per environment in all), and one LINE channel per environment shared by both sites: is that the reading?
- §4.6 and §9: the proxy runtime check on one deploy preview, and the deploy-preview proposal.

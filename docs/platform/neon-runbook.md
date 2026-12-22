# Neon move: sign-in and key runbook

What to do by hand for sign-in (Better Auth) and the key the Data API trusts, per environment. Written at step 4.7 (`neon-move-plan.md` §8b.9 row 4.7), 12 Dec 2026. **Step 5.7 (13 Dec 2026) added the data path**: section 3's data-path table, the open line in 5.6, and section 12 (the one switch, the 8-second line, where live is checked after a publish). The design and its reasons are in `neon-move-plan.md` §8b, above all §8b.7 and §8b.11; this file is the steps.

**Nothing here is done yet on staging or live.** Until stage 8, every site runs with the switch off (`NEXT_PUBLIC_MW_SIGN_IN` unset), on Supabase.

Steps marked *(inferred)* were built from the code and the vendors' documentation, not from a run: check them the first time. **Nobody but Mark creates a project, client, channel, key or variable.** A build session writes the steps; it creates nothing.

**Key material is never written down here.** It is never shown, not even as an example. Section 4 says where each key comes from and where it goes.

## 1. Sites and addresses

| | Platform (Netlify site `mango-works-platform`, `apps/platform`) | Moto Mangos (Netlify site `bike-booking-th`, `apps/marketplace`) |
| --- | --- | --- |
| **Local** (`npm run dev`) | `http://localhost:3200` (the port is in `apps/platform/package.json`) | `http://localhost:3000` (Next's default) |
| **Local built-app tests** | `http://localhost:` + `MW_BUILT_PLATFORM_PORT` (`.env.stack.local`) | `http://localhost:` + `MW_BUILT_MARKETPLACE_PORT` |
| **Staging** (decided 12 Dec 2026: the branch deploy of branch `neon-staging`) | `https://neon-staging--mango-works-platform.netlify.app` | `https://neon-staging--bike-booking-th.netlify.app` |
| **Live** | `https://www.dummyducky.com`; the bare `dummyducky.com` redirects to `www` (decided by Mark, 12 Dec 2026) | `https://www.motomangos.com`; the bare `motomangos.com` redirects to `www` |

In every environment, each site's `MW_SITE_URL` is exactly its address in this table: an origin, with no path and no trailing slash. The callbacks and the key file are found under that address:

- Google's callback: `/auth/api/callback/google`;
- LINE's callback: `/auth/api/callback/line`;
- the key file: `/.well-known/jwks/v1.json`.

**Neon is given the `www` address only.** A redirect is an outage for Neon (T2).

Live platform: `MW_SITE_URL=https://www.dummyducky.com`; Google's callback `https://www.dummyducky.com/auth/api/callback/google`, LINE's `https://www.dummyducky.com/auth/api/callback/line`, the key file `https://www.dummyducky.com/.well-known/jwks/v1.json`.

**The platform's name, and so its domain, may still change before stage 8; nothing is registered for it on live until then.**

## 2. Mark's decisions (12 Dec 2026)

- **Google: one Google Cloud project per brand**, Moto Mangos and Mango Works.
  - Each project has one OAuth client per environment.
  - Brand verification and Search Console domain proof are done per project.
  - The local and staging clients stay unverified.
- **LINE: one LINE Login channel per brand per environment, all under the same LINE provider.** A user's LINE id is per provider, so it is the same on both sites.
  - **Live Moto Mangos keeps today's LINE Login channel**, the one under the provider of the Messaging API channel.
  - **Mango Works gets its own new channel on live and on staging.**
  - Each channel lists only its own site's callback, and applies for the email permission separately.
- **`bot_prompt=aggressive` on Moto Mangos.** The platform sends none.
- **Moto Mangos live is `https://www.motomangos.com`.**
- **Deploy previews keep the switch off.** A deploy preview's address changes with every PR, while `MW_SITE_URL`, Google's and LINE's callbacks and Neon's key-file address are fixed per site. Staging's switch-on environment is therefore one branch deploy per site at a fixed address: branch `neon-staging` (section 1).

## 3. What each site needs, per environment

Every value lives only in that site's Netlify environment variables, in the context named below. Live's private key is also kept in Mark's password manager. No value is committed, and none is a GitHub secret.

| Variable | Secret | Value |
| --- | --- | --- |
| `NEXT_PUBLIC_MW_SIGN_IN` | no | `better-auth`. Unset until stage 8 |
| `MW_JWT_PRIVATE_KEY` | **yes** | The private line that `new-key-pair.mts` printed for this environment (section 4). **The same on both sites of one environment** |
| `MW_JWKS` | no | A JSON object: `"version"` is `"v1"`, and `"keys"` is a list holding the public line that `new-key-pair.mts` printed (section 4). The same on both sites. With the switch on, a build without it is refused |
| `MW_DATA_API_URL` | no | The Neon branch's Data API address, ending `/rest/v1` (Neon Console → the branch → Data API). Read on the server only (no `NEXT_PUBLIC_` name). The data path's one new variable (stage 5): see the table below |
| `MW_BETTER_AUTH_SECRET` | **yes** | 32 random bytes as hex, **different on each site**. Changing it signs that site's users out |
| `MW_BETTER_AUTH_DATABASE_URL` | **yes** | The branch's **pooled** address for the role `better_auth_login` (section 8) |
| `MW_SITE_URL` | no | The site's address from section 1. On the platform it is also the address QR stickers are printed with, whatever the switch: unset, a hosted site prints none. The staff test site (the branch deploy of `main`) has its own value, `https://main--mango-works-platform.netlify.app` |
| `MW_SIGN_IN_EMAIL` | no | `resend` |
| `RESEND_API_KEY` | **yes** | A Resend key for the brand's sending domain, sending access only |
| `EMAIL_FROM` | no | As the site has it today (the brand's sender on its verified domain) |
| `MW_GOOGLE_CLIENT_ID`, `MW_GOOGLE_CLIENT_SECRET` | secret: **yes** | This brand's Google project's client for this environment |
| `MW_LINE_CHANNEL_ID`, `MW_LINE_CHANNEL_SECRET` | secret: **yes** | **This brand's** LINE Login channel for this environment |
| `NEXT_PUBLIC_AUTH_PROVIDERS` | no | `line,google`. List only providers whose pair is set |
| `ADMIN_EMAILS` | no | Moto Mangos only, as today |
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` | key: yes | As today. Photo uploads and photo addresses still read them until stage 6 |
| `MW_DIRECT_DATABASE_URL` | **yes** | **Never set in a site, in any context.** The direct (pooled) owner address is for scripts only (`@mango/db/direct`: the seed, the copy, the cutover checks, the smoke runner), from an env file on the machine that runs them, never committed |

**The data path's variables, per environment** (stage 5). With the switch on, a site reaches Neon's Data API with tokens it signs itself: the signing key is the one it already has from stage 4 (sign-in and the data path use the same key and the same `kid`), and the only new variable is the API's address. Nothing else: no database address, no service key.

| Environment | `MW_DATA_API_URL` | Signing key (`MW_JWT_PRIVATE_KEY`, `MW_JWKS`) | Direct address |
| --- | --- | --- | --- |
| **Local** (`npm run dev`) | The stack's proxy, `http://127.0.0.1:` + `MW_STACK_PROXY_PORT` + `/rest/v1`, in each app's `.env.local` | The stack's key A (`packages/db/stack/.env`, made by `make-keys.mts`) and its public set | Only in a script's own env file (the stack's superuser address) |
| **Local built-app tests** | Set by the harness (`dataPathEnv()`, `packages/db/testing`) | Set by the harness: the stack's key A | Not used by the apps |
| **Staging** (branch `neon-staging`) | Staging's Neon branch's Data API, a branch value for `neon-staging` on both sites | Staging's key from section 4, the same on both sites | **Never on a site.** Scripts only, from an env file |
| **Live** (Production context) | Live's Neon branch's Data API, on both sites | Live's key from section 4, the same on both sites | **Never on a site.** Scripts only, from an env file |

**Contexts:**

- **Live** values go in the **Production** context.
- **Staging** values go in a **branch value for `neon-staging`** only. Netlify's docs say a branch value is used "for deploy permalinks, Deploy Previews, and branch deploys for the specified branch". No PR is ever opened from `neon-staging`.
- The **Deploy Previews** context never gets `NEXT_PUBLIC_MW_SIGN_IN`.
- **Local** values go in `apps/platform/.env.local` and `apps/marketplace/.env.local`, with a local key from the stack.

## 4. Making the key

**Live: Mark only (K8).** On his own machine, from a checkout of `main`, in a terminal of his own:

```powershell
node packages/db/jwks/new-key-pair.mts live-2026-12
```

It prints two lines and writes nothing:

1. The first line is the private key. Copy it into the password manager first, then into `MW_JWT_PRIVATE_KEY` in **both** sites' Production context.
2. The second line is the public key. Put it into `MW_JWKS`'s `"keys"` list on both sites.

Then close the terminal. No AI session, laptop file, CI job or GitHub secret ever holds live's private key.

**Staging:** Mark runs the same command with `staging-2026-12`. The private line goes into both sites' `neon-staging` branch value. It also goes into the git-ignored env file of whoever runs a proof test against staging.

**Local and CI:** a new key is made at each stack start by `npm run stack:up -w @mango/db` (`packages/db/stack/make-keys.mts`). It is never committed.

**What the build checks** (`packages/db/jwks/write.mts`). It refuses the build when:

- `MW_JWKS` doesn't parse;
- `MW_JWT_PRIVATE_KEY`'s public half (same `kid`) is in no file the build serves;
- since step 4.7, `MW_JWKS` is absent while the switch is on.

## 5. Netlify, per site

1. **Visitor access must be Public on every deploy that Neon, Google or LINE reads** (spike point 16).
   - A new site starts with team login, which answers the key file with a login page. Neon then fails every call with 401, and Google's and LINE's callbacks stop.
   - Where: Project configuration → Access & security → Visitor access → **Public**, for production and for branch deploys *(inferred: the labels change)*.
   - Check this on every environment before blaming the token.
2. **Branch deploys for `neon-staging` only.**
   - Project configuration → Developer settings → Continuous deployment → Branches and deploy contexts → **Configure**. Under Branch deploys, choose **Let me add individual branches** and add `neon-staging` → **Save**.
   - The path is from Netlify's docs; the last two labels are *(inferred)*.
   - A branch deploy's address is the branch name, `--`, then the site's Netlify name (section 1).
3. **No redirect in front of the key file.**
   - Neon gets the address the site answers on directly: `https://www.motomangos.com/.well-known/jwks/v1.json`, not the bare domain and not `bike-booking-th.netlify.app`; for the platform, `https://www.dummyducky.com/.well-known/jwks/v1.json`, not `dummyducky.com` and not `mango-works-platform.netlify.app`.
   - Neither `netlify.toml` has `[[redirects]]`; keep it that way.
4. **A build hook per site, for rotations.**
   - Project configuration → Build & deploy → Build hooks → **Add build hook**: name `key rotation`, branch `release` (live) or `neon-staging` (staging).
   - The hook's address is a secret of its own: keep it in the password manager.
5. **Every deploy of a rotation is started with the build hook or "Clear cache and deploy site", never a plain "Deploy site".**
   - Changing a variable starts no build.
   - A plain "Deploy site" can skip the build through the ignore script and leave the old files live (§8b.11).
6. **Proxy runtime: the proxy runs on the Edge and no longer touches the database (step 5.8).**
   - Netlify runs each app's `proxy.ts` as an Edge Function on Deno (`___netlify-edge-handler-node-middleware`); only the pages run on Node (`___netlify-server-handler`). The coordinator read this from PR 192's deploy on 13 Dec 2026.
   - With the switch on, the proxy reads cookies only: the session cookie, and the cookie cache's signature (with `MW_BETTER_AUTH_SECRET`) and expiry. No `pg`, no Better Auth instance, no database adapter (step 5.8, Mark's option B). A guard test and the built-apps job hold it.
   - When the cache has run out (5 minutes) or doesn't check, a page navigation goes through `/auth/refresh`, a route handler on Node, which reads the session from the database, sets a new cache and sends the browser on. Signed out there: to the sign-in page.
   - So the Edge Function reads `MW_BETTER_AUTH_SECRET` and `MW_SITE_URL` (for `__Secure-` on https). Netlify gives a site's variables to its Edge Functions too; keep both in the Functions scope.
   - **The hop is bounded by `mw-refreshed`.** `/auth/refresh` sets it for 30 seconds when it found a session, and a page that would be refreshed but carries it passes through, as any non-navigation does. Without it, an Edge that can never check the cache Node sets would send every signed-in page round `/auth/refresh` until the browser stops on too many redirects. Forging it gains nothing a non-navigation doesn't already get: pages check the session on Node, RLS guards the data.
   - **When a site's switch first goes on (staging's `neon-staging` deploy first):** sign in, open a few pages over two minutes, and watch the network panel. More than one hop through `/auth/refresh` a minute on every page means the Edge can't check the cache: check `MW_BETTER_AUTH_SECRET` (the same value, at least 32 characters, in the Functions scope) and `MW_SITE_URL` (exactly the site's `https` address) on the Edge.

## 6. Registering the key files with Neon

For each environment's Neon project:

1. Neon Console → the project → the branch → **Data API** → **Authentication** → add a provider: **Other provider**, with the JWKS URL *(inferred: the Console's labels. The API is `POST /projects/{project_id}/jwks`, with `jwks_url`, `provider_name`, `branch_id` and `role_names`.)* Add **both** sites' key files:

   | Environment | Platform | Moto Mangos |
   | --- | --- | --- |
   | Staging | `https://neon-staging--mango-works-platform.netlify.app/.well-known/jwks/v1.json` | `https://neon-staging--bike-booking-th.netlify.app/.well-known/jwks/v1.json` |
   | Live | `https://www.dummyducky.com/.well-known/jwks/v1.json` | `https://www.motomangos.com/.well-known/jwks/v1.json` |

2. Read the entry list back, in the Console or with `GET /projects/{project_id}/jwks`. It must hold exactly the two addresses.
3. **Never change either site's domain, its primary domain, or the key file's path without first registering the new address with Neon and reading it back.**
   - Neon refuses every key from a registered address that answers 404 or redirects, after one token with an unknown `kid` (T2).
   - With both addresses down, every call fails.

## 7. Reading a deploy back

After each deploy of either site, and at every rotation step that says so. Staging:

```powershell
node packages/db/jwks/check-addresses.mts https://neon-staging--mango-works-platform.netlify.app/.well-known/jwks/v1.json https://neon-staging--bike-booking-th.netlify.app/.well-known/jwks/v1.json
```

Live:

```powershell
node packages/db/jwks/check-addresses.mts https://www.dummyducky.com/.well-known/jwks/v1.json https://www.motomangos.com/.well-known/jwks/v1.json
```

For each address the script prints:

- its status, and whether it redirects (it never follows one);
- whether any key has a private part;
- the kids;
- whether both files hold the same keys.

It prints no key material, and exits 1 on anything wrong.

**Compare the kids with the intended set**, not each site with its own variable. Make any "accepted" or "refused" check against Neon over at least 60 calls: Neon caches keys on several instances.

During a rotation the version in the path moves to `v2`, `v3` and so on. Use the new path in these commands.

## 8. Better Auth's login role

On each Neon database, the bootstrap makes `better_auth_login` with no password.

- The owner sets it **with psql's `\password better_auth_login`**, so the client hashes the password.
- Never use a plain `alter role ... password`: it sends the password in the clear and can land in logs (Fable's N7 on PR 177).

Its pooled address goes into both sites as `MW_BETTER_AUTH_DATABASE_URL`.

## 9. Rotation

When: once a year; when anyone who could read a site's variables leaves; at once on any suspicion (K9). Sessions are untouched, so nobody is signed out (§8b.7).

**Two rules for every rotation:**

- **After a rotation, never publish, or roll back to, a deploy built before the private key was switched.** Such a deploy signs with the old key; once Neon stops trusting it, every call fails. Netlify's "Publish deploy" on an old deploy and an instant rollback both do this.
- **Each deploy of a rotation goes through the site's build hook or "Clear cache and deploy site"** (section 5.5), then is read back (section 7).

### Routine (with an overlap; about an hour)

1. Mark makes a new pair (section 4) with a new `kid`, and puts the private line into the password manager.
2. Add the new public line to `MW_JWKS`'s `"keys"` on **both** sites, keeping version `v1`, so the list holds two keys.
   - Deploy both sites, then read both back: 200, no redirect, both files equal to the intended set (both kids).
3. Change `MW_JWT_PRIVATE_KEY` on **one** site and deploy it. Its build is refused unless its file serves the new key's public half.
   - Check it over 60 calls: its Data API calls answer, and its admin page (stage 5.6) shows the new `kid`.
   - Then do the other site the same way.
4. Fifteen minutes later (longer than any token lives), the old key leaves, in this order:
   1. On both sites, set `MW_JWKS` to version `v2` with only the new public line in `"keys"`. Add `"previous"`, holding the whole old object (version `v1` and both keys). Deploy both sites: the new path is served, and the old path still answers 200 with its old set.
   2. Read both **new** addresses (`/.well-known/jwks/v2.json`) back: 200, no redirect, both files equal to the new key only.
   3. Register both new addresses with Neon (section 6).
   4. Read the `kid` each app signs with, on both apps: it must be the new one.
   5. Delete the old entries in Neon.
   6. Read Neon's entry list back: exactly the two new addresses. About a minute later, check over 60 calls each that both apps' Data API calls still answer.
   7. **In a later deploy**, drop `"previous"`, which removes the old file. Never before step 6.

### Emergency (a key may have leaked)

1. Mark makes a new pair with a new `kid`.
2. Deploy both sites with `MW_JWKS` holding only the new public line at a **new version**, with the old object as `"previous"`. Don't change the private key yet.
3. Read both new addresses back: 200, no redirect, both files equal to the new key only.
4. Register both new addresses with Neon.
5. Switch `MW_JWT_PRIVATE_KEY` on one site and deploy it. Check over 60 calls that calls answer and the new `kid` shows. Then do the other site.
6. Once both deploys are live and both apps show the new `kid`, delete the old entries in Neon.
7. Read Neon's entry list back: exactly the two new addresses.
8. In a later deploy, drop `"previous"`.

**If the key is known to be in use by someone else**, do step 6 straight after step 4 (and step 7 with it).

- Every call fails until step 5's deploys are live, which takes minutes.
- The old key is dead about 35 seconds after step 6.
- Mark chooses at the time.

Then rotate the same sites' other secrets too: `MW_BETTER_AUTH_SECRET`, the Supabase and Resend keys, and the provider secrets.

## 10. Consoles, per environment

Built from the code (`packages/db/src/auth/better-auth/providers.ts`, `instance.ts`, `mail.ts`) and step 4.5's notes. PR 183's report list was not found, so every console label below is *(inferred)*. Mark makes each item himself, click by click.

### Google Cloud: one project per brand, one client per environment

In each brand's project (Mango Works' and Moto Mangos'):

1. **Google Auth Platform → Branding:**
   - the app name;
   - the support email;
   - the home page, privacy and terms addresses;
   - the authorised domain: `motomangos.com` for Moto Mangos; the platform's domain once chosen.

   Scopes: `openid`, `email`, `profile`.
2. **Live only:** submit the brand for verification, and prove the authorised domain in **Search Console**, in this same project.
3. **Local and staging:** the clients stay unverified. Add the testers as test users.
4. **Clients → Create client → Web application**, one per environment. Give each one exactly one authorised redirect URI:

   | Client | Moto Mangos project | Mango Works project |
   | --- | --- | --- |
   | Local | `http://localhost:3000/auth/api/callback/google` | `http://localhost:3200/auth/api/callback/google` |
   | Staging | `https://neon-staging--bike-booking-th.netlify.app/auth/api/callback/google` | `https://neon-staging--mango-works-platform.netlify.app/auth/api/callback/google` |
   | Live | `https://www.motomangos.com/auth/api/callback/google` | `https://www.dummyducky.com/auth/api/callback/google` |

   No JavaScript origins are needed: the sign-in starts on the server.
5. Each client's id and secret go into that site's `MW_GOOGLE_CLIENT_ID` and `MW_GOOGLE_CLIENT_SECRET`, in that environment's context.

### LINE Developers: one LINE Login channel per brand per environment

All channels sit under **the same LINE provider**: the one that holds Moto Mangos' Messaging API channel and today's LINE Login channel.

| Channel | Moto Mangos | Mango Works |
| --- | --- | --- |
| Live | **Today's LINE Login channel.** Don't make a new one | A new channel |
| Staging | A new channel | A new channel |
| Local (optional) | A new channel, or none (the tests fake LINE) | A new channel, or none |

For each channel:

1. **LINE Login → Callback URL:** **only its own site's callback**. For live Moto Mangos that is `https://www.motomangos.com/auth/api/callback/line`. Today's Supabase callback stays on live Moto Mangos' channel until the cutover.

   | Channel | Callback |
   | --- | --- |
   | Moto Mangos staging | `https://neon-staging--bike-booking-th.netlify.app/auth/api/callback/line` |
   | Mango Works staging | `https://neon-staging--mango-works-platform.netlify.app/auth/api/callback/line` |
   | Mango Works live | `https://www.dummyducky.com/auth/api/callback/line` |
   | Local | `http://localhost:3000/auth/api/callback/line` (Moto Mangos), `http://localhost:3200/auth/api/callback/line` (Mango Works) |

2. **OpenID Connect → Email address permission:** apply **for each channel separately**. The form needs the privacy policy and a screenshot of the consent screen.
   - Without the permission, LINE's token carries no email, and the user gets a placeholder address ending `@line.invalid` (step 4.5).
3. **Moto Mangos' channels only:** Basic settings → **Linked LINE Official Account**: Moto Mangos' Official Account. Without the link, `bot_prompt=aggressive` shows no add-friend screen (T5).
4. Each channel's id and secret go into **its own site's** `MW_LINE_CHANNEL_ID` and `MW_LINE_CHANNEL_SECRET`, in that environment's context.

### Resend

For each brand:

- the sending domain is verified (its DNS records);
- there is one API key per site and environment, with sending access only;
- `EMAIL_FROM` is an address on that domain.

### Netlify

Per site, as in section 5:

- Visitor access is Public;
- branch deploys are on for `neon-staging`;
- the build hook is made;
- the variables of section 3 are in the right context;
- `MW_SITE_URL` equals the address in section 1.

### Neon

For each environment's project:

- the Data API is on, made while the database is empty, with the exposed schemas `public, platform` (read back through the API);
- the bootstrap and the baseline, in stage 2's order (`neon-move-plan.md`, "Stage 2 in detail");
- `better_auth_login`'s password is set (section 8);
- both key files are registered (section 6).

## 11. Checks before the cutover

Each one is read back and ticked in PROGRESS before stage 8 switches a site:

- **Supabase "Secure email change" is on, on staging and on live** (Supabase dashboard → Authentication → Email). With it on, GoTrue's own verify address needs both addresses' links before an email changes. Today that address is reachable directly while the switch is off (step 4.7's finding).
- Visitor access is Public on every deploy in section 6's table (section 5.1).
- Neon's key-file list is read back as exactly the two addresses per project (section 6.2), and `check-addresses.mts` passes on both (section 7).
- Each LINE channel's email permission is granted (section 10).
- Each Google live client's brand is verified (section 10).
- The proxy-runtime question (section 5.6) is settled, and sign-in survives a cookie-cache expiry on that environment's deploy.
- The smoke checks pass on that environment's Neon branch (`npm run test:smoke -w @mango/db`, section 12.3), with the three timeout readings at 8 s.

## 12. The data path (stage 5)

### 12.1 One switch

**`NEXT_PUBLIC_MW_SIGN_IN` moves sign-in and the data path together on a site** (Q1, decided (a)): `better-auth` means Better Auth's sign-in and the Neon Data API, unset or `supabase` means Supabase's for both. There is no second switch, and a site never runs one side of each. **Rolling a site back is that one value**: set it back to unset (or `supabase`) in the site's context and deploy with "Clear cache and deploy site" (section 5.5); nothing else changes. Any other value is refused by the switch's reader, never read as either side.

### 12.2 The 8-second line

**On Neon every Data API request runs with the login role's statement timeout, 8 s, whatever role its token names, and we cannot change it** (spike point 6; role-level settings are ignored, CLAUDE.md). The booking functions' 6-second lock timeout stays under it **only because Neon's default equals Supabase's** (8 s): a lock wait gives up with `55P03` and the app answers "try again" before the API would cut the statement off.

The smoke checks read it on every run: `timeout_anon`, `timeout_authenticated` and `timeout_service_role` each pass only on exactly `8s`. **If Neon's default ever changes, any of those three failing stops a publish, or the cutover, until the lock rules (CLAUDE.md, "Lock order") have been looked at again.** Do not lengthen or shorten a function's `lock_timeout` to fit a new default without that review.

### 12.3 Where live is checked after a publish

- **The platform: `/admin/checks`** (platform admins only; anyone else gets "not found"). After every publish of a site with the switch on, open it on live and press **Run the checks**: the six live-safe checks run from the site's own server against its own Data API (no token answers 401; a signed-out read; the 8-second timeout as each of the three roles; a price writer refused `42501` with your own token). Nothing is written. Every line must say **Pass**. The page also shows the `kid` the site signs with.
- **Moto Mangos: `/admin`** (its admins only) shows the `kid` it signs with. It runs no checks: the platform's page covers the shared Data API.
- **After a key rotation** (section 9), read the `kid` on both pages before the old entries are deleted: both must show the new one.
- **On a Neon branch** (staging, or a throwaway one), the smoke runner (`npm run test:smoke -w @mango/db`, with that branch's own env file at the repo root as `.env.smoke`) runs the same six checks and, on a throwaway branch with a `smoke…` kid and only when all six passed in the same run, the four row checks and the held lock. It refuses live outright (`packages/db/smoke/target.mts`). **Live's and staging's Neon endpoint ids go into its marker lists once those projects exist.**

## Open questions (for Mark)

- **The platform's live address: decided** (Mark, 12 Dec 2026): `https://www.dummyducky.com`, the bare `dummyducky.com` redirecting to `www`. Sections 1, 6, 7 and 10 carry it. The name, and so the domain, may still change before stage 8; nothing is registered for it on live until then.

# @mango/db

Supabase client factories and the generated `Database` types for the one shared
Supabase project (migrations live in `/supabase/migrations`).

| Import | Use |
| --- | --- |
| `@mango/db/server` | Server Components, Server Functions, Route Handlers; acts as the signed-in user (RLS) |
| `@mango/db/client` | Client Components (anon key, RLS) |
| `@mango/db/public` | Public reads on the server with no session; safe inside `"use cache"` |
| `@mango/db/admin` | Service role, server only (`server-only` breaks the build if a client imports it) |
| `@mango/db/product-photos` | The photos of a shop's models: the one place that reads, writes and addresses them (server only), so that their store can change |
| `@mango/db/rows` | `exactlyOne()` and `atMostOne()`: use these, never `.single()` or `.maybeSingle()` (they count the rows themselves; ESLint enforces it) |
| `@mango/db/database.types` | Generated types |

After a migration, regenerate the types against local Supabase:

```bash
npm run db:types
```

## The migration runner (new stack)

`migrate/` holds the runner for the local new stack and Neon (`npm run migrate -- --target …` from the root). Supabase keeps `supabase db push`. How-to: [`docs/platform/migration-runner.md`](../../docs/platform/migration-runner.md).

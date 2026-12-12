/**
 * Moto Mangos, built and served against the local new stack with the switch
 * on (Neon move step 5.2; neon-move-plan.md §7.5, "Stage 5 build outline",
 * row 5.2): its real `npm run build` and `next start`, its data through
 * PostgREST (testing/built-app.mts).
 *
 * A signed-out page reads public data with the anon token: a shop page,
 * read on the request (a shop made after the app started), shows a live
 * shop and nothing of a draft one, which RLS keeps from anon; the home page
 * shows the stations (the baseline's reference rows) from station_list().
 *
 * Moto Mangos signed in is not part of this step (step 4.7 adds it).
 *
 * Heavy (a production build): not in the unit run. npm run
 * test:built-apps -w @mango/db, with the stack up and every migration
 * loaded; CI runs it in its own job.
 */
import { randomUUID } from "node:crypto";
import type http from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  bringUpApp,
  freePort,
  startPassThroughProxy,
  type RunningApp,
} from "../testing/built-app.mts";
import { withStackDb } from "../testing/stack.mts";

const run = randomUUID().slice(0, 8);
const LIVE = { id: randomUUID(), name: `Built live shop ${run}`, slug: `built-live-${run}` };
const DRAFT = { id: randomUUID(), name: `Built draft shop ${run}`, slug: `built-draft-${run}` };

let proxy: http.Server;
let app: RunningApp;
let station = "";

async function page(path: string) {
  const answer = await fetch(`${app.origin}${path}`, { redirect: "manual" });
  return { status: answer.status, html: await answer.text() };
}

beforeAll(async () => {
  proxy = await startPassThroughProxy();
  const port = Number(process.env.MW_BUILT_MARKETPLACE_PORT ?? (await freePort()));
  app = await bringUpApp("marketplace", port, {
    build: process.env.MW_BUILT_SKIP_BUILD !== "1",
  });
  await withStackDb(async (c) => {
    await c.query(
      `insert into public.shops (id, name, slug, status)
       values ($1, $2, $3, 'live'), ($4, $5, $6, 'draft')`,
      [LIVE.id, LIVE.name, LIVE.slug, DRAFT.id, DRAFT.name, DRAFT.slug],
    );
    const { rows } = await c.query<{ name: string }>(
      "select name_en as name from public.stations order by name_en limit 1",
    );
    station = rows[0].name;
  });
}, 900_000);

afterAll(async () => {
  await app?.stop();
  proxy?.close();
  await withStackDb((c) =>
    c.query("delete from public.shops where id = any($1::uuid[])", [[LIVE.id, DRAFT.id]]),
  );
});

describe("Moto Mangos, built with the switch on, against the new stack, signed out", () => {
  it("a shop page reads the live shop with the anon token, on the request", async () => {
    const shop = await page(`/shops/${LIVE.slug}`);
    expect(shop.status).toBe(200);
    expect(shop.html.includes(LIVE.name), "the page names " + LIVE.name).toBe(true);
  });

  it("a draft shop, which RLS keeps from anon, is not shown", async () => {
    const shop = await page(`/shops/${DRAFT.slug}`);
    expect(shop.html.includes(DRAFT.name), "the page names " + DRAFT.name).toBe(false);
  });

  it("the home page shows the stations, read with the anon token", async () => {
    const home = await page("/");
    expect(home.status).toBe(200);
    expect(home.html.includes(station), "the page names " + station).toBe(true);
  });
});

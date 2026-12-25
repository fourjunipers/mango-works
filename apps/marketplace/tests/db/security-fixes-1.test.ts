import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  anonClient,
  bangkokDay,
  createUser,
  dbContainer,
  deleteUser,
  seed,
  serviceClient,
  signedInClient,
  userIdOf,
  vendorCall,
  type Db,
} from "./helpers";

/**
 * Security fixes 1 (20270101001300_platform_security_fixes_1.sql and
 * 20270101001400_marketplace_vendor_upload_policies.sql): Moto Mangos' share
 * of M3 and L1 to L3, from a private review. Each test marked RED failed on
 * the schema as it stood before those migrations; the others are controls.
 */

const DENIED = "42501";
const DAY = 86_400_000;

/** SQL straight in this checkout's local database, as its superuser (on either stack). */
function psql(statements: string): Promise<{ out: string; failed: string }> {
  return new Promise((resolve) => {
    const child = spawn("docker", [
      "exec",
      "-i",
      dbContainer(),
      "psql",
      "-U",
      "postgres",
      "-At",
      "-v",
      "ON_ERROR_STOP=1",
    ]);
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (err += chunk));
    child.on("error", (error) => resolve({ out, failed: String(error) }));
    child.on("close", (code) =>
      resolve({ out: out.trim(), failed: code === 0 ? "" : err || "failed" }),
    );
    child.stdin.end(statements);
  });
}

let anon: Db;
let service: Db;
let bsrOwner: Db;
let draftOwner: Db;
let stranger: { id: string; email: string; db: Db };
/** A model of BSR's that the seeded booking does not hold. */
let model: string;
const madeShops: string[] = [];
const madeUsers: string[] = [];
const madeRepairs: string[] = [];

beforeAll(async () => {
  anon = anonClient();
  service = serviceClient();
  const user = await createUser("sec1-stranger");
  madeUsers.push(user.id);
  [bsrOwner, draftOwner] = await Promise.all([
    signedInClient(seed.users.bsrOwner),
    signedInClient(seed.users.draftOwner),
  ]);
  stranger = { ...user, db: await signedInClient(user.email) };
  const { data, error } = await service
    .from("bike_models")
    .select("id")
    .eq("shop_id", seed.bsrShop)
    .eq("visible", true)
    .neq("id", seed.bsrPcx)
    .gte("qty", 1)
    .order("id")
    .limit(1);
  if (error || data.length !== 1) throw new Error("No second model at BSR");
  model = data[0].id;
});

afterAll(async () => {
  for (const id of madeRepairs)
    await service.from("bike_model_downtime").delete().eq("id", id);
  await service.from("shop_hours").delete().eq("shop_id", seed.draftShop);
  await service.from("shop_invites").delete().eq("shop_id", seed.bsrShop);
  for (const id of madeUsers)
    await service.from("shop_members").delete().eq("user_id", id);
  for (const id of madeShops) await service.from("shops").delete().eq("id", id);
  for (const id of madeUsers) await deleteUser(id);
});

/** A repair entry on the model, removed after the file. */
async function repair(backOn: string | null) {
  const { data, error } = await service
    .from("bike_model_downtime")
    .insert({ bike_model_id: model, units: 1, back_on: backOn })
    .select("id");
  if (error) throw error;
  madeRepairs.push(data[0].id);
}

describe("M3: the hidden vendor area", () => {
  it("RED a signed-in user may not call create_shop", async () => {
    const { data, error } = await stranger.db.rpc("create_shop", {
      p_name: "Sec One Rentals",
    });
    if (data) madeShops.push(data);
    expect(error?.code).toBe(DENIED);
  });

  it("RED nor submit_shop, for their own shop", async () => {
    const { error } = await draftOwner.rpc("submit_shop", {
      p_shop_id: seed.draftShop,
      p_accept_terms: false,
    });
    expect(error?.code).toBe(DENIED);
  });

  it("RED nor create_shop_invite, as the shop's owner", async () => {
    const { error } = await bsrOwner.rpc("create_shop_invite", {
      p_shop_id: seed.bsrShop,
    });
    expect(error?.code).toBe(DENIED);
  });

  it("RED nor accept_shop_invite", async () => {
    const { error } = await stranger.db.rpc("accept_shop_invite", {
      p_token: randomUUID(),
    });
    expect(error?.code).toBe(DENIED);
  });

  it("the four still do their work for the caller the claims name (run as the database's owner)", async () => {
    const made = await vendorCall(stranger.id, {
      fn: "create_shop",
      args: { p_name: "Sec One Kept Rentals" },
    });
    expect(made.error).toBeNull();
    madeShops.push(made.data!);
    const { data: members } = await service
      .from("shop_members")
      .select("user_id, role")
      .eq("shop_id", made.data!);
    expect(members).toEqual([{ user_id: stranger.id, role: "owner" }]);
    const missing = await vendorCall<string[]>(stranger.id, {
      fn: "submit_shop",
      args: { p_shop_id: made.data!, p_accept_terms: false },
    });
    expect(missing.data).toEqual(["terms"]);

    const invite = await vendorCall(await userIdOf(seed.users.bsrOwner), {
      fn: "create_shop_invite",
      args: { p_shop_id: seed.bsrShop },
    });
    expect(invite.error).toBeNull();
    const invited = await createUser("sec1-invited");
    madeUsers.push(invited.id);
    const accept = { fn: "accept_shop_invite", args: { p_token: invite.data! } } as const;
    expect((await vendorCall(invited.id, accept)).data).toBe(seed.bsrShop);
    expect((await vendorCall(invited.id, accept)).error).not.toBeNull();
  });

  it("an owner's upload into the shop's own folder is refused, and the two delete policies remain", async () => {
    // RED. Supabase only: the new stack has no Storage (stack-skips.ts).
    const uploads = [
      ["shop-photos", `${seed.bsrShop}/${randomUUID()}.webp`],
      ["model-photos", `${seed.bsrShop}/${seed.bsrPcx}/${randomUUID()}.webp`],
    ] as const;
    for (const [bucket, path] of uploads) {
      const { error } = await bsrOwner.storage
        .from(bucket)
        .upload(
          path,
          new Blob([new Uint8Array([82, 73, 70, 70])], { type: "image/webp" }),
          { contentType: "image/webp" },
        );
      const cut = path.lastIndexOf("/");
      const { data: listed } = await service.storage
        .from(bucket)
        .list(path.slice(0, cut), { search: path.slice(cut + 1) });
      // On a database without the rule the file is there: take it away.
      if ((listed ?? []).length > 0) await service.storage.from(bucket).remove([path]);
      expect(error, bucket).not.toBeNull();
      expect(listed, bucket).toEqual([]);
    }
    const { out } = await psql(`
      select string_agg(policyname, ', ' order by policyname)
      from pg_policies
      where schemaname = 'storage' and tablename = 'objects'
        and policyname in ('Owners delete shop photos', 'Members delete model photos');`);
    expect(out).toBe("Members delete model photos, Owners delete shop photos");
  });

  it("no upload policy for the shop's or the models' photos is left", async () => {
    // RED on Supabase. The new stack never had them: a plain check there.
    const { out, failed } = await psql(`
      select count(*) from pg_policies
      where schemaname = 'storage' and tablename = 'objects'
        and policyname in ('Owners upload shop photos', 'Members upload model photos');`);
    expect(failed).toBe("");
    expect(out).toBe("0");
  });
});

describe("L1: the units in repair are the shop's own number", () => {
  const inRepair = (client: Db, date: string) =>
    client.rpc("units_in_repair", { p_bike_model_id: model, p_date: date });
  const free = async (client: Db) => {
    const { data, error } = await client.rpc("model_offer", {
      p_bike_model_id: model,
      p_start: new Date(Date.now() + 40 * DAY).toISOString(),
      p_end: new Date(Date.now() + 42 * DAY).toISOString(),
    });
    if (error || data.length !== 1) throw new Error(`model_offer: ${error?.message}`);
    return data[0].free;
  };
  let before: number;
  // Read once: at midnight in Bangkok a second reading is another day.
  const [yesterday, today] = [bangkokDay(-1), bangkokDay(0)];

  beforeAll(async () => {
    before = await free(anon);
    await repair(null);
    await repair(today);
  });

  it("RED a signed-in user of no shop gets 0", async () => {
    const { data, error } = await inRepair(stranger.db, yesterday);
    expect(error).toBeNull();
    expect(data).toBe(0);
  });

  it("the shop's owner and the server get the count; an entry is not counted on its back-on day", async () => {
    expect((await inRepair(bsrOwner, yesterday)).data).toBe(2);
    expect((await inRepair(service, yesterday)).data).toBe(2);
    expect((await inRepair(bsrOwner, today)).data).toBe(1);
    expect((await inRepair(service, today)).data).toBe(1);
  });

  it("RED a caller with no claims at all (a job inside the database) gets the count, as the server does", async () => {
    const { out, failed } = await psql(
      `select public.units_in_repair('${model}', '${yesterday}');`,
    );
    expect(failed).toBe("");
    expect(out.trim()).toBe("2");
  });

  it("RED claims with a user id and no role are no server's: a user of no shop gets 0", async () => {
    const { out, failed } = await psql(`
      select set_config('request.jwt.claims', '{"sub":"${stranger.id}"}', false);
      select public.units_in_repair('${model}', '${yesterday}');`);
    expect(failed).toBe("");
    expect(out.trim().split("\n").at(-1)).toBe("0");
  });

  it("a signed-out visitor's offer still leaves the unit in repair out", async () => {
    expect(before).toBeGreaterThanOrEqual(1);
    expect(await free(anon)).toBe(before - 1);
    expect(await free(stranger.db)).toBe(before - 1);
    expect(await free(service)).toBe(before - 1);
  });
});

describe("L2: opening hours are answered for a shop whose numbers the caller may read", () => {
  // Noon in Bangkok, three days on.
  const noon = new Date(`${bangkokDay(3)}T12:00:00+07:00`).toISOString();
  const openAt = async (client: Db, shop: string) =>
    (await client.rpc("shop_open_at", { p_shop_id: shop, p_at: noon })).data;

  beforeAll(async () => {
    const { error } = await service.from("shop_hours").upsert(
      [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
        shop_id: seed.draftShop,
        weekday,
        open: "08:00",
        close: "20:00",
      })),
    );
    if (error) throw error;
  });

  it("RED a draft shop inside its hours: not for a visitor or another user, still for its owner and the server; a live shop as before", async () => {
    expect(await openAt(service, seed.draftShop)).toBe(true);
    expect(await openAt(draftOwner, seed.draftShop)).toBe(true);
    expect(await openAt(anon, seed.draftShop)).toBe(false);
    expect(await openAt(stranger.db, seed.draftShop)).toBe(false);
    expect(await openAt(anon, seed.bsrShop)).toBe(await openAt(service, seed.bsrShop));
  });
});

describe("L3: a window of 400 days at most", () => {
  const start = Date.now() + 5 * DAY;
  const offer = (from: string, to: string) =>
    anon.rpc("model_offer", { p_bike_model_id: model, p_start: from, p_end: to });
  const at = (ms: number) => new Date(ms).toISOString();

  it("RED model_offer: 400 days answers, a second more does not, nor 401 days", async () => {
    const exact = await offer(at(start), at(start + 400 * DAY));
    expect(exact.error).toBeNull();
    expect(exact.data).toHaveLength(1);
    const over = await offer(at(start), at(start + 400 * DAY + 1000));
    expect(over.error).toBeNull();
    expect(over.data).toEqual([]);
    const longer = await offer(at(start), at(start + 401 * DAY));
    expect(longer.error).toBeNull();
    expect(longer.data).toEqual([]);
  });

  it("RED search_offers: a window of 399 days answers, 401 days does not", async () => {
    // With a start and no end the window runs to a day from now, and the
    // rows are the no-dates ones: the window alone decides.
    const from = (daysAgo: number) =>
      anon.rpc("search_offers", {
        p_start: at(Date.now() - daysAgo * DAY),
        p_shop_id: seed.bsrShop,
      });
    const within = await from(398);
    expect(within.error).toBeNull();
    expect(within.data!.length).toBeGreaterThan(0);
    const over = await from(400);
    expect(over.error).toBeNull();
    expect(over.data).toEqual([]);
    const dated = await anon.rpc("search_offers", {
      p_start: at(start),
      p_end: at(start + 401 * DAY),
      p_shop_id: seed.bsrShop,
    });
    expect(dated.error).toBeNull();
    expect(dated.data).toEqual([]);
  });

  it("RED a window that is not finite answers nothing, with no error", async () => {
    for (const [from, to] of [
      [at(start), "infinity"],
      ["-infinity", at(start)],
      ["-infinity", "infinity"],
    ]) {
      const one = await offer(from, to);
      expect(one.error, `${from} to ${to}`).toBeNull();
      expect(one.data, `${from} to ${to}`).toEqual([]);
      const found = await anon.rpc("search_offers", {
        p_start: from,
        p_end: to,
        p_shop_id: seed.bsrShop,
      });
      expect(found.error, `${from} to ${to}`).toBeNull();
      expect(found.data, `${from} to ${to}`).toEqual([]);
    }
  });
});

/**
 * Fleet care 5a: the reminder queue and a renewal that is corrected
 * (migration 20270101002100_platform_job_costs; issue 337).
 *
 *  - A message's key names the renewal, its kind, its expiry date and the
 *    reminder day, so a corrected renewal gets its new message.
 *  - A changed date, kind or vehicle, or a delete, cancels what is still
 *    queued, by whatever path. A sent message is never cancelled and never
 *    sent again; one in the sender's hands is the sender's to finish.
 *  - The deploy: rows with the old key get the new one, nothing is queued
 *    twice and nothing is lost.
 *  - The queue run and a correction at the same moment, each order forced.
 *
 * The queue works through every shop in the database; each test reads only
 * its own renewal's rows. Its own shop in Bangkok, vehicles of its own.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  closedGate,
  createTenant,
  deleteTenant,
  GATE_TIMEOUTS,
  holding,
  seenWaitingForLock,
  sql,
  sqlBackground,
  sqlValue,
  type Db,
  type TestTenant,
} from "./helpers";
import {
  addModel,
  addUnit,
  asOwner,
  BANGKOK_SHOP,
  dbNow,
  service,
  tag,
  tried,
} from "./fleet-care";

vi.setConfig(GATE_TIMEOUTS);

let shop: TestTenant;
let modelId: string;

/** Noon in Bangkok on that day. */
const noon = (day: string) => `${day}T05:00:00Z`;

const run = async (at: string) => {
  const { error } = await service.rpc("queue_renewal_notifications", {
    p_now: at,
  });
  expect(error).toBeNull();
};

/** A renewal on a vehicle of its own, recorded by the owner. */
async function renewal(expires_at: string, kind = "road_tax") {
  const unit = await addUnit(shop, modelId);
  const { data, error } = await shop.members.owner.db.rpc("record_renewal", {
    p_tenant_id: shop.id,
    p_renewal: { unit_id: unit, kind, expires_at },
  });
  if (error) throw error;
  return { id: (data as { id: string }).id, unit };
}

const correct = async (
  id: string,
  expires_at: string,
  kind = "road_tax",
  db: Db = shop.members.staff.db,
) => {
  const { data, error } = await db.rpc("update_renewal", {
    p_tenant_id: shop.id,
    p_renewal: {
      id,
      kind,
      provider: null,
      reference_no: null,
      starts_at: null,
      expires_at,
    },
  });
  expect(error).toBeNull();
  expect(data).toEqual({ id });
};

/** The renewal's messages, oldest first: "kind date what status". */
const messages = (id: string) => {
  const out = sqlValue(`
    select coalesce(string_agg((payload ->> 'renewal_kind') || ' ' || (payload ->> 'expires_at') || ' '
      || coalesce(payload ->> 'days_before', 'expired') || ' ' || status, E'\\n' order by id), '')
    from platform.notification_outbox where payload ->> 'renewal_id' = '${id}';`);
  return out === "" ? [] : out.split("\n");
};
const setStatus = (id: string, columns: string) =>
  asOwner(
    `update platform.notification_outbox set ${columns} where payload ->> 'renewal_id' = '${id}';`,
  );
const SENT = "status = 'sent', sent_at = now(), held_reason = null";

const deadlocks = () =>
  Number(
    sql(
      `select pg_stat_force_next_flush(); select deadlocks from pg_stat_database where datname = current_database();`,
    )
      .out.split("\n")
      .pop(),
  );
async function deadlocksReported() {
  await new Promise((r) => setTimeout(r, 1200));
  return deadlocks();
}

beforeAll(async () => {
  shop = await createTenant("renewal-queue", BANGKOK_SHOP);
  modelId = await addModel(shop);
}, 120_000);

afterAll(async () => {
  await deleteTenant(shop);
});

describe("a corrected expiry date", () => {
  it("road tax typed as 10 January 2027, its 30-day reminder queued, then corrected to 10 January 2028: the old message is cancelled, and in December 2027 the new one is queued", async () => {
    const { id } = await renewal("2027-01-10");
    await run(noon("2026-12-11"));
    expect(messages(id)).toEqual(["road_tax 2027-01-10 30 queued"]);
    await correct(id, "2028-01-10");
    expect(messages(id)).toEqual(["road_tax 2027-01-10 30 cancelled"]);
    // The rest of the old year: nothing about the old date.
    await run(noon("2026-12-27"));
    await run(noon("2027-01-11"));
    expect(messages(id)).toEqual(["road_tax 2027-01-10 30 cancelled"]);
    await run(noon("2027-12-11"));
    await run(noon("2027-12-12"));
    expect(messages(id)).toEqual([
      "road_tax 2027-01-10 30 cancelled",
      "road_tax 2028-01-10 30 queued",
    ]);
    expect(
      sqlValue(
        `select string_agg(dedupe_key || ' ' || coalesce(held_reason, 'not held') || ' ' || (due_at at time zone 'Asia/Bangkok'), E'\\n' order by id) from platform.notification_outbox where payload ->> 'renewal_id' = '${id}';`,
      ).split("\n"),
    ).toEqual([
      `renewal:${id}:road_tax:2027-01-10:30 not held 2026-12-11 00:00:00`,
      `renewal:${id}:road_tax:2028-01-10:30 sending_off 2027-12-11 00:00:00`,
    ]);
  });

  it("the expired message is the same: cancelled by the correction, and queued again when the new date passes", async () => {
    const { id } = await renewal("2027-01-10");
    await run(noon("2027-01-11"));
    expect(messages(id)).toEqual(["road_tax 2027-01-10 expired queued"]);
    await correct(id, "2028-01-10");
    await run(noon("2027-01-12"));
    expect(messages(id)).toEqual(["road_tax 2027-01-10 expired cancelled"]);
    await run(noon("2028-01-11"));
    expect(messages(id)).toEqual([
      "road_tax 2027-01-10 expired cancelled",
      "road_tax 2028-01-10 expired queued",
    ]);
  });

  it("a message already sent is not cancelled, and is not sent again when the renewal is corrected back", async () => {
    const { id } = await renewal("2027-01-10");
    await run(noon("2026-12-11"));
    setStatus(id, SENT);
    await correct(id, "2028-01-10");
    expect(messages(id)).toEqual(["road_tax 2027-01-10 30 sent"]);
    await correct(id, "2027-01-10");
    await run(noon("2026-12-12"));
    expect(messages(id)).toEqual(["road_tax 2027-01-10 30 sent"]);
    // One the sender gave up on stays given up on.
    setStatus(id, "status = 'failed', failed_at = now()");
    await run(noon("2026-12-12"));
    expect(messages(id)).toEqual(["road_tax 2027-01-10 30 failed"]);
  });

  it("two corrections: each cancels what was queued before it", async () => {
    const { id } = await renewal("2027-01-10");
    await run(noon("2026-12-11"));
    await correct(id, "2027-01-08");
    await run(noon("2026-12-11"));
    await correct(id, "2027-01-09");
    await run(noon("2026-12-11"));
    expect(messages(id)).toEqual([
      "road_tax 2027-01-10 30 cancelled",
      "road_tax 2027-01-08 30 cancelled",
      "road_tax 2027-01-09 30 queued",
    ]);
  });

  it("corrected away and back before anything was sent: the cancelled message is queued again, once, as new", async () => {
    const { id, unit } = await renewal("2027-01-10");
    await run(noon("2026-12-11"));
    await correct(id, "2028-01-10");
    await correct(id, "2027-01-10");
    expect(messages(id)).toEqual(["road_tax 2027-01-10 30 cancelled"]);
    asOwner(
      `update platform.units set plate = 'NEW-${tag}' where id = '${unit}';`,
    );
    await run(noon("2026-12-12"));
    await run(noon("2026-12-12"));
    expect(messages(id)).toEqual(["road_tax 2027-01-10 30 queued"]);
    expect(
      sqlValue(
        `select held_reason || ' ' || (payload ->> 'plate') || ' ' || (claimed_until is null and next_attempt_at is null) from platform.notification_outbox where payload ->> 'renewal_id' = '${id}';`,
      ),
    ).toBe(`sending_off NEW-${tag} true`);
  });

  it("a save that changes neither date, kind nor vehicle cancels nothing", async () => {
    const { id } = await renewal("2027-01-10");
    await run(noon("2026-12-11"));
    await correct(id, "2027-01-10");
    asOwner(
      `update platform.unit_renewals set provider = 'Other' where id = '${id}';`,
    );
    expect(messages(id)).toEqual(["road_tax 2027-01-10 30 queued"]);
  });
});

describe("the other changes, and the other paths", () => {
  it("a corrected kind: the old message is cancelled and the right one queued, sent or not", async () => {
    const { id } = await renewal("2027-01-10");
    await run(noon("2026-12-11"));
    await correct(id, "2027-01-10", "inspection");
    await run(noon("2026-12-11"));
    expect(messages(id)).toEqual([
      "road_tax 2027-01-10 30 cancelled",
      "inspection 2027-01-10 30 queued",
    ]);
    setStatus(id, SENT);
    await correct(id, "2027-01-10", "voluntary_insurance");
    await run(noon("2026-12-11"));
    expect(messages(id).at(-1)).toBe(
      "voluntary_insurance 2027-01-10 30 queued",
    );
  });

  it.each(["staff", "mechanic"] as const)(
    "a %s who updates the renewal directly, not through the function, cancels it too",
    async (role) => {
      const { id } = await renewal("2027-01-10");
      await run(noon("2026-12-11"));
      const { data, error } = await shop.members[role].db
        .from("unit_renewals")
        .update({ expires_at: "2028-01-10" })
        .eq("id", id)
        .select("id");
      expect(error).toBeNull();
      expect(data).toEqual([{ id }]);
      expect(messages(id)).toEqual(["road_tax 2027-01-10 30 cancelled"]);
    },
  );

  it("a renewal moved to another vehicle: the message naming the old one is cancelled, then queued again with the new one", async () => {
    const { id } = await renewal("2027-01-10");
    await run(noon("2026-12-11"));
    const unit = await addUnit(shop, modelId);
    asOwner(
      `update platform.unit_renewals set unit_id = '${unit}' where id = '${id}';`,
    );
    expect(messages(id)).toEqual(["road_tax 2027-01-10 30 cancelled"]);
    await run(noon("2026-12-11"));
    expect(
      sqlValue(
        `select status || ' ' || (payload ->> 'unit_id') from platform.notification_outbox where payload ->> 'renewal_id' = '${id}';`,
      ),
    ).toBe(`queued ${unit}`);
  });

  it("a renewal deleted, by itself or with its vehicle: what is queued is cancelled, what was sent stays sent; another renewal's message is untouched", async () => {
    const [alone, withUnit, sent, kept] = await Promise.all([
      renewal("2027-01-10"),
      renewal("2027-01-10"),
      renewal("2027-01-10"),
      renewal("2027-01-10"),
    ]);
    await run(noon("2026-12-11"));
    setStatus(sent.id, SENT);
    const owner = shop.members.owner.db;
    for (const { id } of [alone, sent])
      expect(
        (await owner.from("unit_renewals").delete().eq("id", id)).error,
      ).toBeNull();
    expect(
      (await owner.from("units").delete().eq("id", withUnit.unit)).error,
    ).toBeNull();
    expect(messages(alone.id)).toEqual(["road_tax 2027-01-10 30 cancelled"]);
    expect(messages(withUnit.id)).toEqual(["road_tax 2027-01-10 30 cancelled"]);
    expect(messages(sent.id)).toEqual(["road_tax 2027-01-10 30 sent"]);
    expect(messages(kept.id)).toEqual(["road_tax 2027-01-10 30 queued"]);
  });

  it("a shop with queued messages is still deleted whole", async () => {
    const leaving = await createTenant("renewal-queue-gone", BANGKOK_SHOP);
    const unit = await addUnit(leaving, await addModel(leaving));
    const { error } = await leaving.members.owner.db.rpc("record_renewal", {
      p_tenant_id: leaving.id,
      p_renewal: { unit_id: unit, kind: "road_tax", expires_at: "2027-01-10" },
    });
    expect(error).toBeNull();
    await run(noon("2026-12-11"));
    const left = () =>
      sqlValue(
        `select count(*) from platform.notification_outbox where tenant_id = '${leaving.id}';`,
      );
    expect(left()).toBe("1");
    await deleteTenant(leaving);
    expect(left()).toBe("0");
  }, 60_000);
});

describe("a message in the sender's hands when the correction comes", () => {
  /** One reading of the clock: the message is due today and claimed now. */
  async function claimed() {
    const now = dbNow();
    const [expires, later] = sqlValue(
      `select string_agg(((timestamptz '${now}' at time zone 'Asia/Bangkok')::date + n)::text, ' ' order by n) from unnest(array[30, 400]) n;`,
    ).split(" ") as [string, string];
    const { id } = await renewal(expires);
    await run(now);
    // A claim says which messages, not what is in them (20270101003200).
    const message = Number(
      sqlValue(
        `select id from platform.notification_outbox where payload ->> 'renewal_id' = '${id}';`,
      ),
    );
    const claim = async (at: string) => {
      const { data, error } = await service.rpc("claim_outbox_messages", {
        p_now: at,
        p_tenant_id: shop.id,
        p_limit: 500,
      });
      expect(error).toBeNull();
      return (
        data as {
          messages: { id: number; attempt: number }[];
        }
      ).messages.find((m) => m.id === message);
    };
    const mine = await claim(now);
    expect(mine).toBeDefined();
    const finish = async (outcome: string) => {
      const { data, error } = await service.rpc("finish_outbox_message", {
        p_id: mine!.id,
        p_attempt: mine!.attempt,
        p_outcome: outcome,
        ...(outcome === "retry" ? { p_retry_at: now } : {}),
      });
      expect(error).toBeNull();
      return data;
    };
    return { id, now, expires, later, claim, finish };
  }

  it("it is not cancelled, and the sender records it as sent; corrected back, it is not sent again", async () => {
    const m = await claimed();
    await correct(m.id, m.later);
    expect(messages(m.id)).toEqual([`road_tax ${m.expires} 30 queued`]);
    expect(await m.finish("sent")).toEqual({ ok: true });
    await correct(m.id, m.expires);
    await run(m.now);
    expect(messages(m.id)).toEqual([`road_tax ${m.expires} 30 sent`]);
  });

  it("if the sending failed it is not tried again: the next claim marks it expired; corrected back, it is queued again", async () => {
    const m = await claimed();
    await correct(m.id, m.later);
    expect(await m.finish("retry")).toEqual({ ok: true });
    expect(await m.claim(dbNow())).toBeUndefined();
    expect(messages(m.id)).toEqual([`road_tax ${m.expires} 30 expired`]);
    await correct(m.id, m.expires);
    await run(m.now);
    expect(messages(m.id)).toEqual([`road_tax ${m.expires} 30 queued`]);
  });

  it("a lease that has run out holds nothing: the message is cancelled, and the late sender's answer is refused", async () => {
    const m = await claimed();
    setStatus(m.id, "claimed_until = now() - interval '1 second'");
    await correct(m.id, m.later);
    expect(messages(m.id)).toEqual([`road_tax ${m.expires} 30 cancelled`]);
    expect(await m.finish("sent")).toEqual({
      ok: false,
      reason: "stale_claim",
    });
  });

  it("a message that expired by itself is not queued again", async () => {
    const { id } = await renewal("2027-01-10");
    await run(noon("2027-01-11"));
    setStatus(id, "status = 'expired', expired_at = now(), held_reason = null");
    await run(noon("2027-01-19"));
    expect(messages(id)).toEqual(["road_tax 2027-01-10 expired expired"]);
  });
});

describe("the deploy: messages with the old key", () => {
  const MIGRATION = readFileSync(
    fileURLToPath(
      new URL(
        "../../../../supabase/migrations/20270101002100_platform_job_costs.sql",
        import.meta.url,
      ),
    ),
    "utf8",
  );

  it("the migration's own two statements: every row gets the key the queue would give it, so the next run queues nothing twice; one about a date the renewal no longer has is cancelled, and the right one is queued", async () => {
    const rows =
      /-- Every renewal message there is[\s\S]*?(?=alter table platform\.notification_outbox)/.exec(
        MIGRATION,
      )![0];
    const [queued, sent, moved, expired] = await Promise.all([
      renewal("2027-01-10"),
      renewal("2027-01-10"),
      renewal("2027-01-10"),
      renewal("2026-12-10"),
    ]);
    const mine = [queued, sent, moved, expired].map((r) => `'${r.id}'`).join();
    await run(noon("2026-12-11"));
    setStatus(sent.id, SENT);
    const list = `select 'row ' || case payload ->> 'renewal_id' when '${queued.id}' then 'queued' when '${sent.id}' then 'sent' when '${moved.id}' then 'moved' else 'lapsed' end
        || ' ' || split_part(dedupe_key, ':', 4) || ':' || split_part(dedupe_key, ':', 5) || ' ' || status
      from platform.notification_outbox where payload ->> 'renewal_id' in (${mine}) order by 1;`;
    const { out, failed } = sql(`
      begin;
      set local lock_timeout = '5s';
      alter table platform.notification_outbox drop constraint notification_outbox_renewal_key_check;
      -- As the old queue wrote them.
      update platform.notification_outbox
      set dedupe_key = 'renewal:' || (payload ->> 'renewal_id') || ':' || coalesce(payload ->> 'days_before', 'expired')
      where payload ->> 'renewal_id' in (${mine});
      -- Corrected before the deploy: the old message stayed.
      set local session_replication_role = replica;
      update platform.unit_renewals set expires_at = '2027-01-09' where id = '${moved.id}';
      set local session_replication_role = origin;
      ${rows}
      select platform_private.queue_renewal_notifications('${noon("2026-12-11")}');
      ${list}
      rollback;`);
    expect(failed).toBe("");
    expect(out.split("\n").filter((l) => l.startsWith("row "))).toEqual([
      "row lapsed 2026-12-10:expired queued",
      "row moved 2027-01-09:30 queued",
      "row moved 2027-01-10:30 cancelled",
      "row queued 2027-01-10:30 queued",
      "row sent 2027-01-10:30 sent",
    ]);
  });

  it("the outbox refuses a renewal message with the old key, so a run of the old queue that waited behind the deploy queues nothing; other messages keep their keys", async () => {
    const insert = (kind: string, key: string) =>
      tried(
        `insert into platform.notification_outbox (tenant_id, kind, dedupe_key, payload) values ('${shop.id}', '${kind}', '${key}', '{}')`,
      );
    const id = "00000000-0000-4000-8000-000000000001";
    for (const [kind, what] of [
      ["renewal_reminder", "30"],
      ["renewal_expired", "expired"],
    ] as const) {
      expect(insert(kind, `renewal:${id}:${what}`)).toMatch(
        /^23514 .*\[notification_outbox_renewal_key_check\]$/,
      );
      expect(insert(kind, `renewal:${id}:road_tax:2027-01-10:${what}`)).toBe(
        "passed",
      );
    }
    expect(insert("renewal_digest", "digest:2031-01")).toBe("passed");
  });
});

describe("the queue run and a correction at the same moment (each order forced)", () => {
  let markers = 0;
  /** A session that runs `statements` and waits at a gate, its transaction open. */
  async function held(statements: string) {
    const gate = await closedGate();
    const marker = `renewal-queue-${tag}-${++markers}`;
    const session = sqlBackground(
      ["begin;", statements, gate.wait(marker), "commit;"].join("\n"),
    );
    await holding(marker, session);
    return async () => {
      await gate.open();
      expect((await session).failed).toBe("");
    };
  }
  const asStaff = (statement: string) => `
    select set_config('request.jwt.claims', '{"sub":"${shop.members.staff.id}","role":"authenticated"}', true);
    set local role authenticated;
    ${statement}
    reset role;`;
  const correction = (id: string, on: string) =>
    asStaff(
      `select platform.update_renewal('${shop.id}', '{"id":"${id}","kind":"road_tax","provider":null,"reference_no":null,"starts_at":null,"expires_at":"${on}"}'::jsonb);`,
    );
  const runNow = (day: string) =>
    `select platform_private.queue_renewal_notifications('${noon(day)}');`;

  it("the correction first: the run does not wait, passes the renewal over and queues the others'; the next run queues the new date only", async () => {
    const [{ id }, other] = await Promise.all([
      renewal("2027-01-10"),
      renewal("2027-01-10"),
    ]);
    const before = deadlocks();
    const release = await held(correction(id, "2027-01-09"));
    await run(noon("2026-12-11"));
    expect(messages(id)).toEqual([]);
    expect(messages(other.id)).toEqual(["road_tax 2027-01-10 30 queued"]);
    await release();
    expect(messages(id)).toEqual([]);
    await run(noon("2026-12-11"));
    expect(messages(id)).toEqual(["road_tax 2027-01-09 30 queued"]);
    expect(await deadlocksReported()).toBe(before);
  });

  it("the run first: the correction waits for it, then finds its message and cancels it", async () => {
    const { id } = await renewal("2027-01-10");
    const before = deadlocks();
    const release = await held(runNow("2026-12-11"));
    const second = correct(id, "2028-01-10");
    await seenWaitingForLock("update_renewal");
    await release();
    await second;
    expect(messages(id)).toEqual(["road_tax 2027-01-10 30 cancelled"]);
    expect(await deadlocksReported()).toBe(before);
  });

  it("the run first, then a delete: the same", async () => {
    const { id } = await renewal("2027-01-10");
    const before = deadlocks();
    const release = await held(runNow("2026-12-11"));
    const second = Promise.resolve(
      shop.members.owner.db.from("unit_renewals").delete().eq("id", id),
    );
    await seenWaitingForLock("unit_renewals");
    await release();
    expect((await second).error).toBeNull();
    expect(messages(id)).toEqual(["road_tax 2027-01-10 30 cancelled"]);
    expect(await deadlocksReported()).toBe(before);
  });

  it("the correction committed after the run had read the renewal and before it held it: the old date is not queued", async () => {
    const { id } = await renewal("2027-01-10");
    const before = deadlocks();
    // The run stops where it first needs the outbox, which is after it has
    // read the renewals.
    const release = await held(
      "lock table platform.notification_outbox in access exclusive mode;",
    );
    const queueing = sqlBackground(runNow("2026-12-11"));
    await seenWaitingForLock("queue_renewal_notifications");
    // The trigger would wait for the outbox as well, so it is left out: it
    // has nothing to cancel yet.
    asOwner(`
      begin;
      set local session_replication_role = replica;
      update platform.unit_renewals set expires_at = '2027-01-09' where id = '${id}';
      commit;`);
    await release();
    expect((await queueing).failed).toBe("");
    expect(messages(id)).toEqual([]);
    await run(noon("2026-12-11"));
    expect(messages(id)).toEqual(["road_tax 2027-01-09 30 queued"]);
    expect(await deadlocksReported()).toBe(before);
  });

  it("a shop being deleted: the run passes it over without waiting, and the other shops get theirs", async () => {
    const leaving = await createTenant("renewal-queue-leaves", BANGKOK_SHOP);
    const unit = await addUnit(leaving, await addModel(leaving));
    const recorded = await leaving.members.owner.db.rpc("record_renewal", {
      p_tenant_id: leaving.id,
      p_renewal: { unit_id: unit, kind: "road_tax", expires_at: "2027-01-10" },
    });
    expect(recorded.error).toBeNull();
    const { id } = await renewal("2027-01-10");
    // The shop's row alone, as its delete takes it first.
    const release = await held(
      `select id from platform.tenants where id = '${leaving.id}' for update;`,
    );
    await run(noon("2026-12-11"));
    expect(messages((recorded.data as { id: string }).id)).toEqual([]);
    expect(messages(id)).toEqual(["road_tax 2027-01-10 30 queued"]);
    await release();
    await deleteTenant(leaving);
  });
});

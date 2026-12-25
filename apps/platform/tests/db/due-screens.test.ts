/**
 * Fleet care 7: the screens that say which vehicles need work now (issue
 * 337): the due list on Maintenance and on its own page, the bike card, the
 * Dashboard's services, the Fleet list's marker, and where a sticker leads.
 *
 * The real pages are rendered as each signed-in member against the real
 * database. As in fleet-care-screens.test.ts only the session's cookie is
 * stood in for (and the router and the messages, which need a running app).
 * What each state is, is held by service-basis.test.ts and
 * lib/due-list.test.ts; here it is who sees it, on which page, and that a
 * failed read is said and never looks like "nothing due".
 */
import { createElement, type ReactElement } from "react";
import { renderToReadableStream } from "react-dom/server.edge";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { NextIntlClientProvider } from "next-intl";
import {
  createTenant,
  createUser,
  deleteTenant,
  deleteUser,
  orderWithRental,
  sqlValue,
  type TestTenant,
  type TestUser,
} from "./helpers";
import {
  addGear,
  addModel,
  addPlace,
  asOwner,
  BANGKOK_SHOP,
  builtInTasks,
  dayAt,
  NO_SUCH,
  ok,
  ownerLastDone,
  reading,
  saveSchedule,
  type TaskCode,
} from "./fleet-care";
import { bike, costSettings, key, openJob, voidJob } from "./maintenance-jobs";
import en from "@/messages/en.json";

const signedIn = vi.hoisted(() => ({
  user: null as null | { id: string; db: unknown },
  /** The database functions asked for, by name. */
  asked: [] as string[],
  /** One that fails, as when the API's time runs out; or a table's reads. */
  fails: null as null | string,
  /** Run once, straight after this function has answered. */
  after: null as null | { name: string; run: () => void },
  /** What the bike card's buttons were last given. */
  buttons: null as null | {
    ticked: string[];
    help?: string;
    shop: { tasks: { id: string }[] };
  },
}));
vi.mock("@/components/care/unit-card-actions", async (original) => {
  const { UnitCardActions: Real } =
    await original<typeof import("@/components/care/unit-card-actions")>();
  return {
    UnitCardActions: (props: Parameters<typeof Real>[0]) => {
      signedIn.buttons = props;
      return createElement(Real, props);
    },
  };
});
vi.mock("@mango/db/platform-server", () => ({
  createClient: async () =>
    new Proxy(signedIn.user!.db as Record<string, unknown>, {
      get: (db, name) => {
        const own = db[name as string];
        if (typeof own !== "function") return own;
        return (...args: unknown[]) => {
          if (name === "rpc") {
            signedIn.asked.push(String(args[0]));
            if (args[0] === signedIn.fails)
              return Promise.resolve({ data: null, error: { code: "57014" } });
            const { after } = signedIn;
            if (args[0] === after?.name)
              return own.apply(db, args).then((answer: unknown) => {
                signedIn.after = null;
                after!.run();
                return answer;
              });
          }
          if (name === "from" && args[0] === signedIn.fails)
            return own.apply(db, ["no_such_table"]);
          return own.apply(db, args);
        };
      },
    }),
}));
vi.mock("@mango/db/auth/server", () => ({
  getSessionUser: async () => signedIn.user && { id: signedIn.user.id },
}));
// The vehicle page asks for its own address, for the sticker's code.
vi.mock("next/headers", async (original) => ({
  ...(await original<typeof import("next/headers")>()),
  headers: async () => new Headers({ host: "shop.example" }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  useRouter: () => ({ push() {}, replace() {}, refresh() {}, prefetch() {} }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("next-intl/server", async () => {
  const { createTranslator } = await import("next-intl");
  const { default: messages } = await import("@/messages/en.json");
  return {
    getLocale: async () => "en",
    getTranslations: async (namespace: "FleetDue") =>
      createTranslator({ locale: "en", messages, namespace }),
  };
});

import DashboardPage from "@/app/[tenant]/dashboard/page";
import FleetPage from "@/app/[tenant]/fleet/page";
import VehiclePage from "@/app/[tenant]/fleet/units/[id]/page";
import DuePage from "@/app/[tenant]/maintenance/due/page";
import MaintenancePage from "@/app/[tenant]/maintenance/page";
import BikeCardPage from "@/app/[tenant]/maintenance/units/[id]/page";
import StickerPage from "@/app/q/[token]/page";
import { dashboardTabs, type DashboardTab } from "@/lib/dashboard";
import { roles, type Role } from "@/lib/roles";
import { asWritten } from "../as-written";

const readers = roles.filter((role) => role !== "driver");
const FAILED = en.FleetDue.failed.replace("'", "&#x27;");
const NOT_FOUND = "NEXT_HTTP_ERROR_FALLBACK;404";

let shop: TestTenant;
let other: TestTenant;
let stranger: TestUser;
let tasks: Record<TaskCode, string>;
let model: string;
let theirs: string;
let helmet: string;
const units = {} as Record<
  "over" | "now" | "soon" | "fine" | "none",
  { id: string; plate: string }
>;

type Page = (props: never) => Promise<unknown>;
/** A page rendered whole, as the browser is sent it. */
async function html(
  page: Page,
  params: object = {},
  query: object = {},
): Promise<string> {
  const node = (await page({
    params: Promise.resolve({ tenant: shop.slug, ...params }),
    searchParams: Promise.resolve(query),
  } as never)) as ReactElement;
  const stream = await renderToReadableStream(
    createElement(
      NextIntlClientProvider,
      { locale: "en", messages: en, timeZone: "UTC" } as never,
      node,
    ),
    {
      onError: (error) => {
        throw error;
      },
    },
  );
  await stream.allReady;
  return new Response(stream).text();
}
/**
 * The open job's parts, 71_350: on the screen, and as the database
 * keeps it. Never the digits alone: a page's ids can hold them.
 */
const PARTS_COST = asWritten("713.50", "713.5", "71350");
const text = (part: string) =>
  part
    .replace(/<!--.*?-->/g, "")
    .replace(/<[^>]+>/g, " ")
    .replaceAll("&#x27;", "'")
    .replace(/\s+/g, " ")
    .trim();
/** The text of every element that starts with `open`, up to the next one or `end`. */
const parts = (page: string, open: string, end: string) =>
  page
    .split(open)
    .slice(1)
    .map((part) => part.split(end)[0]!);
const as = (role: Role) => {
  signedIn.user = shop.members[role];
};
const digestOf = (run: Promise<unknown>) =>
  run.then(
    () => "opened",
    (error: { digest?: string }) => error.digest ?? String(error),
  );
/** The due list's lines: which vehicle, and what is said of it. */
const lines = (page: string) =>
  parts(page.split('data-testid="due-lines"')[1] ?? "", "<li", "</li>").map(
    (line) => text(`<li${line}`),
  );
const has = (page: string, href: string) => page.includes(`href="${href}"`);
const vehiclePage = (id: string) => `/${shop.slug}/fleet/units/${id}`;
const card = (id: string) => `/${shop.slug}/maintenance/units/${id}`;

beforeAll(async () => {
  [shop, other, stranger] = await Promise.all([
    createTenant("due-screens", BANGKOK_SHOP),
    createTenant("due-screens-b", BANGKOK_SHOP),
    createUser("due-screens-stranger"),
  ]);
  tasks = await builtInTasks(shop);
  model = await addModel(shop);
  const bare = await addModel(shop);
  const every = {
    enabled: true,
    every_km: null,
    every_days: null,
    every_months: null,
    warn_km: null,
    warn_days: null,
  };
  await ok(
    saveSchedule(shop.members.owner.db, shop.id, {
      product_id: model,
      tasks: [
        { ...every, task_id: tasks.oil, every_km: 3000 },
        { ...every, task_id: tasks.brakes, every_days: 30 },
      ],
    }),
  );
  for (const [name, productId] of [
    ["over", model],
    ["now", model],
    ["soon", model],
    ["fine", model],
    ["none", bare],
  ] as const) {
    const plate = `${name}-${shop.slug.slice(-8)}`.toUpperCase();
    units[name] = { id: await bike(shop, productId, 13_000, { plate }), plate };
  }
  const today = dayAt("Asia/Bangkok");
  const last = (unit: string, task: string, day: string, km: number) =>
    ownerLastDone(shop.id, unit, task, day, km);
  // Overdue by 340 km, and its brakes due in 3 days.
  last(units.over.id, tasks.oil, today, 9_660);
  last(units.over.id, tasks.brakes, dayAt("Asia/Bangkok", -27), 12_000);
  // Due by its distance: 200 km left.
  last(units.now.id, tasks.oil, today, 10_200);
  last(units.now.id, tasks.brakes, today, 13_000);
  // Its brakes due in 5 days.
  last(units.soon.id, tasks.oil, today, 13_000);
  last(units.soon.id, tasks.brakes, dayAt("Asia/Bangkok", -25), 12_500);
  last(units.fine.id, tasks.oil, today, 13_000);
  last(units.fine.id, tasks.brakes, today, 13_000);
  costSettings(shop.id, true, false);
  await ok(
    openJob(shop.members.owner.db, shop.id, {
      unit_id: units.over.id,
      idempotency_key: key(),
      tasks: [{ task_id: tasks.belt, note: null }],
      notes: "Waiting for the belt",
      parts_cost: 71_350,
    }),
  );
  theirs = await bike(other, await addModel(other));
  helmet = (await addGear(shop)).unitIds[0]!;
}, 180_000);
beforeEach(() => {
  signedIn.asked = [];
  signedIn.fails = null;
  signedIn.after = null;
  signedIn.buttons = null;
});
afterAll(async () => {
  await Promise.all([
    deleteTenant(shop),
    deleteTenant(other),
    deleteUser(stranger),
  ]);
}, 60_000);

describe("the due list", () => {
  it.each(readers)(
    "%s: the vehicles that need work, worst first, from one read",
    async (role) => {
      as(role);
      const page = await html(DuePage);
      const found = lines(page);
      expect(found).toHaveLength(3);
      expect(found[0]).toContain(units.over.plate);
      expect(found[0]).toContain("Oil change: overdue by 340 km");
      expect(found[0]).toContain("Brakes: due in 3 days");
      expect(found[0]).toMatch(/Open job since .*: Belt/);
      expect(found[1]).toContain(units.now.plate);
      expect(found[1]).toContain("Oil change: due in 200 km");
      expect(found[1]).not.toContain("Brakes");
      expect(found[2]).toContain(units.soon.plate);
      expect(found[2]).toContain("Brakes: due in 5 days");
      // One that can never show as due is counted, not passed over.
      expect(text(page)).toContain("1 vehicle has no service task switched on");
      expect(page).not.toContain(units.fine.plate);
      expect(
        signedIn.asked.filter((name) => name === "service_basis"),
      ).toHaveLength(1);
      // The table for a computer holds the same vehicles.
      expect(
        parts(page, 'data-testid="due-vehicle"', "</tbody>").map(
          (row) =>
            Object.values(units).find(({ plate }) => row.includes(plate))
              ?.plate,
        ),
      ).toEqual([units.over.plate, units.now.plate, units.soon.plate]);
      const to = role === "mechanic" ? card : vehiclePage;
      expect(has(page, to(units.over.id))).toBe(true);
      expect(
        has(page, (role === "mechanic" ? vehiclePage : card)(units.over.id)),
      ).toBe(false);
    },
  );

  it("a driver is sent home; a stranger and another shop's owner find no page", async () => {
    as("driver");
    expect(await digestOf(html(DuePage))).toContain(`/${shop.slug}/dashboard`);
    expect(await digestOf(html(MaintenancePage))).toContain(
      `/${shop.slug}/dashboard`,
    );
    for (const user of [stranger, other.members.owner]) {
      signedIn.user = user;
      expect(await digestOf(html(DuePage))).toBe(NOT_FOUND);
    }
    expect(signedIn.asked).not.toContain("service_basis");
  });

  it("the filters narrow the vehicles, and one the shop doesn't have is no filter", async () => {
    as("staff");
    const plates = async (query: object) =>
      lines(await html(DuePage, {}, query)).map(
        (line) =>
          Object.entries(units).find(([, { plate }]) =>
            line.includes(plate),
          )![0],
      );
    expect(await plates({ state: "overdue" })).toEqual(["over"]);
    expect(await plates({ task: tasks.brakes })).toEqual(["over", "soon"]);
    expect(await plates({ task: tasks.brakes, state: "overdue" })).toEqual([]);
    expect(await plates({ task: NO_SUCH, state: "fine" })).toEqual([
      "over",
      "now",
      "soon",
    ]);
  });

  it("on Maintenance too; a search result opens the card for a mechanic, the vehicle page for the others", async () => {
    for (const role of readers) {
      as(role);
      const page = await html(MaintenancePage, {}, { plate: units.fine.plate });
      expect(lines(page), role).toHaveLength(3);
      expect(has(page, card(units.fine.id)), role).toBe(role === "mechanic");
      expect(has(page, vehiclePage(units.fine.id)), role).toBe(
        role !== "mechanic",
      );
    }
  });

  it("a failed read is said, and nothing says that nothing is due", async () => {
    as("staff");
    signedIn.fails = "service_basis";
    for (const page of [await html(DuePage), await html(MaintenancePage)]) {
      expect(page).toContain(FAILED);
      expect(page).not.toContain(en.FleetDue.none);
      expect(page).not.toContain(en.FleetDue.noSchedule);
    }
    signedIn.fails = "open_jobs";
    const page = text(await html(DuePage));
    expect(page).toContain(en.FleetDue.jobsFailed);
    expect(page).toContain("overdue by 340 km");
  });
});

describe("the bike card", () => {
  const open = (id: string) => html(BikeCardPage, { id });

  it.each(readers)(
    "%s: what is due, the open job, the four buttons",
    async (role) => {
      as(role);
      const page = await open(units.over.id);
      const said = text(page);
      expect(said).toContain(units.over.plate);
      expect(said).toContain("13,000 km");
      const due = text(
        page.split('data-testid="card-due"')[1]!.split("</ul>")[0]!,
      );
      expect(due).toMatch(
        /Oil change: overdue by 340 km.*Brakes: due in 3 days/,
      );
      expect(said).toContain("Waiting for the belt");
      const buttons = parts(
        page.split('data-testid="card-actions"')[1]!,
        "<button",
        "</button>",
      ).map((button) => text(`<button${button}`));
      for (const name of [
        "Update odometer",
        "Log a job",
        "Record a renewal",
        "In / out of maintenance",
      ])
        expect(buttons).toContain(name);
      expect(has(page, vehiclePage(units.over.id))).toBe(true);
      // Staff see no cost in this shop (its second switch is off).
      expect(PARTS_COST.test(page)).toBe(role !== "staff");
      expect(
        signedIn.asked.filter((name) => name === "service_basis"),
      ).toHaveLength(1);
    },
  );

  it("nothing due is said only when it was read; no task switched on is said as that", async () => {
    as("mechanic");
    expect(text(await open(units.fine.id))).toContain(en.FleetDue.card.nothing);
    const bare = text(await open(units.none.id));
    expect(bare).toContain(en.FleetDue.card.noTasks);
    expect(bare).not.toContain(en.FleetDue.card.nothing);
    signedIn.fails = "service_basis";
    const failed = await open(units.over.id);
    expect(failed).toContain(FAILED);
    expect(failed).not.toContain(en.FleetDue.card.nothing);
  });

  /** The buttons in the card's first box. */
  const buttons = (page: string) =>
    parts(
      page.split('data-testid="card-actions"')[1]!.split("<section")[0]!,
      "<button",
      "</button>",
    ).map((button) => text(`<button${button}`));

  it.each(["open_jobs", "maintenance_jobs"])(
    "%s fails: the card opens with what is due and its buttons, says so, and ticks nothing",
    async (name) => {
      as("mechanic");
      signedIn.fails = name;
      const said = text(await open(units.over.id));
      expect(said).toContain("Oil change: overdue by 340 km");
      expect(said).toContain("The open jobs couldn't be read.");
      expect(said).not.toContain(en.FleetDue.card.noJobs);
      expect(signedIn.buttons!.shop.tasks.length).toBeGreaterThan(0);
      expect(signedIn.buttons!.ticked).toEqual([]);
      expect(signedIn.buttons!.help).toContain("no task is ticked");
    },
  );

  it.each(["open_jobs", "maintenance_jobs"])(
    "%s fails: the vehicle page opens too, and says so",
    async (name) => {
      as("mechanic");
      signedIn.fails = name;
      const said = text(await html(VehiclePage, { id: units.over.id }));
      expect(said).toContain("The jobs couldn't be read.");
      expect(said).not.toContain(en.FleetJobs.none);
      expect(said).toContain("Log a job");
    },
  );

  it("a due task on an open job starts unticked, and the help line says why", async () => {
    as("mechanic");
    await open(units.over.id);
    expect(signedIn.buttons!.ticked).toEqual([tasks.oil]);
    expect(signedIn.buttons!.help).toBe(en.FleetDue.card.ticked);
    const { db } = shop.members.owner;
    const { job_id: job } = await ok(
      openJob(db, shop.id, {
        unit_id: units.over.id,
        idempotency_key: key(),
        tasks: [{ task_id: tasks.oil, note: null }],
      }),
    );
    try {
      await open(units.over.id);
      expect(signedIn.buttons!.ticked).toEqual([]);
      expect(signedIn.buttons!.help).toMatch(/on an open job is not ticked/);
      expect(signedIn.buttons!.help).not.toContain(en.FleetDue.card.ticked);
    } finally {
      await ok(voidJob(db, shop.id, job as string));
    }
  });

  it("a task archived between the card's reads is neither ticked nor on the form", async () => {
    as("mechanic");
    const archived = (at: string) =>
      asOwner(
        `update platform.service_tasks set archived_at = ${at} where id = '${tasks.oil}';`,
      );
    signedIn.after = { name: "service_basis", run: () => archived("now()") };
    try {
      await open(units.over.id);
      expect(signedIn.after).toBeNull();
      expect(signedIn.buttons!.shop.tasks.map(({ id }) => id)).not.toContain(
        tasks.oil,
      );
      expect(signedIn.buttons!.ticked).toEqual([]);
      expect(signedIn.buttons!.help).toBe("");
    } finally {
      archived("null");
    }
  });

  it("a sold and a retired vehicle: only a job that was done, and no ticks", async () => {
    const id = await bike(shop, model, 13_000);
    ownerLastDone(shop.id, id, tasks.oil, dayAt("Asia/Bangkok"), 9_000);
    try {
      as("mechanic");
      await open(id);
      expect(signedIn.buttons!.ticked).toEqual([tasks.oil]);
      for (const status of ["sold", "retired"]) {
        asOwner(`
          begin;
          set local session_replication_role = replica;
          update platform.units set status = '${status}' where id = '${id}';
          commit;`);
        for (const role of ["mechanic", "owner"] as const) {
          as(role);
          const page = await open(id);
          expect(buttons(page), status).toEqual(["Log a job"]);
          expect(signedIn.buttons!.ticked, status).toEqual([]);
          expect(signedIn.buttons!.help, status).toBe("");
          expect(text(page), status).toContain(en.FleetCare.vehicle.gone);
        }
      }
    } finally {
      asOwner(`
        begin;
        set local session_replication_role = replica;
        update platform.units set status = 'active' where id = '${id}';
        commit;
        delete from platform.units where id = '${id}';`);
    }
  });

  it("no cost for anyone while the shop doesn't track them, whatever the staff switch says", async () => {
    costSettings(shop.id, false, true);
    try {
      for (const role of readers) {
        as(role);
        expect(await open(units.over.id), role).not.toMatch(PARTS_COST);
      }
    } finally {
      costSettings(shop.id, true, false);
    }
  });

  it("no card for a driver, a stranger, another shop's vehicle, gear or a wrong address", async () => {
    as("driver");
    expect(await digestOf(open(units.over.id))).toContain(
      `/${shop.slug}/dashboard`,
    );
    for (const user of [stranger, other.members.owner]) {
      signedIn.user = user;
      expect(await digestOf(open(units.over.id))).toBe(NOT_FOUND);
    }
    as("owner");
    for (const id of [theirs, helmet, NO_SUCH, "x"])
      expect(await digestOf(open(id)), id).toBe(NOT_FOUND);
  });
});

describe("a vehicle that is out on a rental", () => {
  it("is marked on the list, and its card says until when, or since when it is late", async () => {
    const plate = `OUT-${shop.slug.slice(-8)}`.toUpperCase();
    const id = await bike(shop, model, 13_000, { plate });
    ownerLastDone(shop.id, id, tasks.oil, dayAt("Asia/Bangkok"), 9_000);
    const rent = async (starts: string, ends: string) => {
      const { orderId, rentalId } = await orderWithRental(shop.id, {
        product_id: model,
        location_id: shop.locationId,
        starts_at: starts,
        ends_at: ends,
      });
      const period = `tstzrange('${starts}', '${ends}', '[)')`;
      asOwner(`
        begin;
        set local session_replication_role = replica;
        delete from platform.unit_blocks where unit_id = '${id}';
        with r as (
          insert into platform.reservations (
            tenant_id, booking_id, rental_id, product_id, product_type, location_id,
            starts_at, ends_at, block_period, quantity, channel, mode, state)
          values (
            '${shop.id}', '${orderId}', '${rentalId}', '${model}', 'vehicle',
            '${shop.locationId}', '${starts}', '${ends}', ${period}, 1, 'walk_in', 'staff', 'out')
          returning id)
        insert into platform.unit_blocks (tenant_id, unit_id, kind, period, reservation_id)
        select '${shop.id}', '${id}', 'allocation', ${period}, r.id from r;
        commit;`);
    };
    const said = async () => {
      const line = lines(await html(DuePage)).find((x) => x.includes(plate))!;
      expect(line).toContain("Oil change: overdue by 1,000 km");
      expect(line).toContain(en.FleetDue.out);
      return text(await html(BikeCardPage, { id }));
    };
    as("mechanic");
    try {
      await rent("2026-01-05T03:00:00Z", "2099-02-03T03:00:00Z");
      expect(await said()).toMatch(/Out on a rental until Feb 3, 2099, 10:00/);
      await rent("2026-01-05T03:00:00Z", "2026-01-07T03:00:00Z");
      expect(await said()).toMatch(
        /Out on a rental\. It was due back Jan 7, 2026, 10:00/,
      );
    } finally {
      // The other tests count this shop's vehicles and what is on its board.
      asOwner(`
        begin;
        set local session_replication_role = replica;
        delete from platform.unit_blocks where unit_id = '${id}';
        delete from platform.reservations where tenant_id = '${shop.id}';
        delete from platform.rentals where tenant_id = '${shop.id}';
        delete from platform.orders where tenant_id = '${shop.id}';
        commit;
        delete from platform.units where id = '${id}';`);
    }
  });
});

describe("a new odometer", () => {
  it("the list, the card, the Dashboard and the vehicle's page say the same: from what the distance counts since", async () => {
    const plate = `NEW-${shop.slug.slice(-8)}`.toUpperCase();
    const id = await bike(shop, model, 30_500, { plate });
    try {
      ownerLastDone(shop.id, id, tasks.oil, dayAt("Asia/Bangkok"), 30_000);
      await reading(shop.id, id, 0, { confirm: true });
      await reading(shop.id, id, 2_800);
      const words =
        /Last done \w+ \d+, \d{4}\. Distance counts from 0 km since the odometer was changed\./;
      as("mechanic");
      const list = await html(DuePage);
      const line = lines(list).find((x) => x.includes(plate))!;
      expect(line).toContain("Oil change: due in 200 km");
      const said = words.exec(text(await html(VehiclePage, { id })))![0];
      expect(line).toContain(said);
      expect(
        text(
          parts(list, 'data-testid="due-vehicle"', "</tbody>").find((row) =>
            row.includes(plate),
          )!,
        ),
      ).toContain(said);
      expect(text(await html(BikeCardPage, { id }))).toContain(said);
      const board = await html(DashboardPage);
      const item = parts(board, 'data-kind="service"', "</li>").find((x) =>
        x.includes(plate),
      )!;
      expect(text(`<li${item}`)).toContain(said);
      // Only where it is so: a vehicle whose odometer was never changed says none.
      expect(
        lines(list).find((x) => x.includes(units.now.plate)),
      ).not.toContain("odometer was changed");
    } finally {
      asOwner(`delete from platform.units where id = '${id}';`);
    }
  });
});

describe("a sticker", () => {
  it("opens the card for a mechanic, the vehicle page for the others, nothing for anyone outside", async () => {
    const token = sqlValue(
      `select qr_token from platform.units where id = '${units.over.id}';`,
    );
    const scan = () => digestOf(html(StickerPage, { token }));
    for (const role of roles) {
      as(role);
      const to = role === "mechanic" ? card : vehiclePage;
      expect(await scan(), role).toContain(`;${to(units.over.id)};`);
    }
    for (const user of [stranger, other.members.owner]) {
      signedIn.user = user;
      expect(await scan()).toBe(NOT_FOUND);
    }
  });
});

describe("the Dashboard", () => {
  /** All four tabs are in the page; the ones not chosen are hidden. */
  const panel = (page: string, view: DashboardTab) =>
    page.split('role="tabpanel"')[1 + dashboardTabs.indexOf(view)]!;
  const services = (page: string, view: DashboardTab) =>
    parts(panel(page, view), 'data-kind="service"', "</li>").map((item) =>
      text(`<li${item}`),
    );

  it.each(readers)(
    "%s: each vehicle once, on its most urgent day",
    async (role) => {
      as(role);
      const page = await html(DashboardPage);
      const late = services(page, "late");
      expect(late).toHaveLength(1);
      expect(late[0]).toContain(units.over.plate);
      expect(late[0]).toContain(
        "Oil change: overdue by 340 km · Brakes: due in 3 days",
      );
      const today = services(page, "today");
      expect(today).toHaveLength(1);
      expect(today[0]).toContain(units.now.plate);
      expect(services(page, "tomorrow")).toEqual([]);
      const upcoming = services(page, "upcoming");
      expect(upcoming).toHaveLength(1);
      expect(upcoming[0]).toContain(units.soon.plate);
      // The tabs count them: nothing else is on this shop's board.
      expect(
        [...text(page).matchAll(/\(\s*(\d+) items?\s*\)/g)].map(([, n]) =>
          Number(n),
        ),
      ).toEqual([1, 0, 1, 1]);
      expect(
        signedIn.asked.filter((name) => name === "service_basis"),
      ).toHaveLength(1);
    },
  );

  it("Late has the overdue in the due list's order; an expired renewal stands by its date among those over by days", async () => {
    const day = (days: number) => dayAt("Asia/Bangkok", days);
    const made: string[] = [];
    const plate = (name: string) =>
      `${name}-${shop.slug.slice(-8)}`.toUpperCase();
    const overdue = async (name: string, km: number, brakes: number) => {
      const id = await bike(shop, model, 13_000, { plate: plate(name) });
      made.push(id);
      ownerLastDone(shop.id, id, tasks.oil, day(0), km);
      ownerLastDone(shop.id, id, tasks.brakes, day(brakes), 5_000);
      return id;
    };
    try {
      await overdue("a5days", 13_000, -35);
      await overdue("b15days", 13_000, -45);
      await overdue("a50km", 9_950, -70);
      const most = await overdue("z900km", 9_100, 0);
      const { error } = await shop.members.owner.db
        .from("unit_renewals")
        .insert({
          tenant_id: shop.id,
          unit_id: most,
          kind: "road_tax",
          expires_at: day(-10),
        });
      expect(error).toBeNull();
      as("staff");
      const names = ["a5days", "b15days", "a50km", "z900km", "over"];
      const named = (said: string) =>
        names.find((name) => said.includes(plate(name)));
      const inOrder = ["z900km", "over", "a50km", "b15days", "a5days"];
      expect(
        lines(await html(DuePage, {}, { state: "overdue" })).map(named),
      ).toEqual(inOrder);
      const page = await html(DashboardPage);
      expect(services(page, "late").map(named)).toEqual(inOrder);
      // Beside the renewal, which the card has too.
      expect(
        [...panel(page, "late").matchAll(/data-kind="(service|renewal)"/g)].map(
          ([, kind]) => kind,
        ),
      ).toEqual([
        "service",
        "service",
        "service",
        "service",
        "renewal",
        "service",
      ]);
    } finally {
      asOwner(
        made
          .map((id) => `delete from platform.units where id = '${id}';`)
          .join("\n"),
      );
    }
  });

  it("a driver has no services, no card for them, and the read is not asked for", async () => {
    as("driver");
    const page = await html(DashboardPage);
    expect(page).not.toContain('data-kind="service"');
    expect(page).not.toContain(en.Dashboard.sections.servicesDue);
    expect(page).not.toContain("340 km");
    expect(signedIn.asked).not.toContain("service_basis");
  });

  it("a failed read leaves the rest of the Dashboard, and its cards say so", async () => {
    as("staff");
    signedIn.fails = "service_basis";
    const page = await html(DashboardPage);
    for (const [view, section] of [
      ["today", en.Dashboard.sections.servicesDue],
      ["tomorrow", en.Dashboard.sections.servicesDue],
      ["upcoming", en.Dashboard.sections.servicesDue],
      ["late", en.Dashboard.sections.overdueMaintenance],
    ] as const) {
      const box = panel(page, view)
        .split(`aria-label="${section}"`)[1]!
        .split("</section>")[0]!;
      expect(box, view).toContain(FAILED);
      expect(box, view).not.toContain(en.Dashboard.noRenewals);
    }
    expect(panel(page, "today")).toContain(en.Dashboard.sections.pickups);
  });
});

describe("the Fleet list", () => {
  it("marks the vehicles with something due, for all but drivers", async () => {
    for (const role of roles) {
      as(role);
      const page = await html(FleetPage);
      const marks = parts(page, 'data-testid="service-mark"', "</a>");
      const marked = Object.fromEntries(
        Object.entries(units).flatMap(([name, { id }]) => {
          const row = page
            .split(`href="${vehiclePage(id)}"`)[1]!
            .split("</a>")[0]!;
          const mark = row.split('data-testid="service-mark"')[1];
          return mark ? [[name, text(`<i${mark.split("</p>")[0]}`)]] : [];
        }),
      );
      expect(marks, role).toHaveLength(role === "driver" ? 0 : 3);
      expect(page, role).not.toContain(FAILED);
      expect(marked, role).toEqual(
        role === "driver"
          ? {}
          : {
              over: "Service: Overdue",
              now: "Service: Due soon",
              soon: "Service: Due soon",
            },
      );
    }
  });

  it("says when the services could not be read", async () => {
    as("staff");
    signedIn.fails = "service_basis";
    const page = await html(FleetPage);
    expect(page).toContain(FAILED);
    expect(page).toContain(units.over.plate);
  });
});

/** The other shop, step by step: each test leaves it as the next one needs it. */
describe("a shop with little due, then a lot", () => {
  let product: string;
  const due = (page: Page, query: object = {}) =>
    html(page, { tenant: other.slug }, query);

  it("a schedule on a product with no vehicle in use: said as that, with the way there for those who may", async () => {
    await ok(
      saveSchedule(other.members.owner.db, other.id, {
        product_id: await addModel(other),
        tasks: [
          {
            task_id: (await builtInTasks(other)).oil,
            enabled: true,
            every_km: 3000,
            every_days: null,
            every_months: null,
            warn_km: null,
            warn_days: null,
          },
        ],
      }),
    );
    for (const role of readers) {
      signedIn.user = other.members[role];
      for (const page of [await due(DuePage), await due(MaintenancePage)]) {
        const said = text(page);
        expect(said, role).not.toContain("schedule is saved");
        expect(said, role).toContain(
          "No vehicle in use has a service task switched on",
        );
        expect(
          page.split("switched on")[1]!.includes(`"/${other.slug}/products"`),
          role,
        ).toBe(role === "owner" || role === "manager");
      }
    }
  });

  it("a filter in the address and nothing due at all: says that nothing is due", async () => {
    signedIn.user = other.members.staff;
    product = sqlValue(
      `select product_id from platform.units where id = '${theirs}';`,
    );
    await ok(
      saveSchedule(other.members.owner.db, other.id, {
        product_id: product,
        tasks: [
          {
            task_id: (await builtInTasks(other)).oil,
            enabled: true,
            every_km: 3000,
            every_days: 30,
            every_months: null,
            warn_km: null,
            warn_days: null,
          },
        ],
      }),
    );
    for (const page of [DuePage, MaintenancePage]) {
      const said = text(await due(page, { state: "overdue" }));
      expect(said).toContain(en.FleetDue.none);
      expect(said).not.toContain(en.FleetDue.noneMatch);
    }
  });

  it("51 overdue: the one 5,000 km over is first of the first 50, before 50 that are over by days", async () => {
    signedIn.user = other.members.staff;
    const { oil } = await builtInTasks(other);
    const last = (plates: string, on: string, km: number) => `
      with j as (
        insert into platform.maintenance_jobs (
          tenant_id, unit_id, status, is_history, done_on, closed_at, odometer_km)
        select tenant_id, id, 'done', true, (now() at time zone 'Asia/Bangkok')::date - ${on}, now(), ${km}
        from platform.units where tenant_id = '${other.id}' and plate like '${plates}'
        returning id, unit_id)
      insert into platform.maintenance_job_tasks (tenant_id, job_id, unit_id, task_id)
      select '${other.id}', j.id, j.unit_id, '${oil}' from j;`;
    asOwner(`
      insert into platform.units (tenant_id, product_id, location_id, plate, current_odometer_km)
      select '${other.id}', '${product}', '${other.locationId}',
        case when n = 0 then 'FAR' else 'DAYS ' || n end, 13000
      from generate_series(0, 50) n;
      ${last("FAR", "1", 5_000)}
      ${last("DAYS %", "31 - substr((select plate from platform.units u where u.id = units.id), 6)::int", 13_000)}`);
    const listed = lines(await due(MaintenancePage));
    expect(listed).toHaveLength(50);
    expect(listed[0]).toContain("FAR");
    expect(listed[0]).toContain("Oil change: overdue by 5,000 km");
    expect(listed[1]).toMatch(/DAYS 50 .*overdue by 51 days/);
    expect(lines(await due(DuePage))).toHaveLength(51);
  });

  it("another shop's place in the address is no filter", async () => {
    signedIn.user = other.members.staff;
    await addPlace(other, "Asia/Tokyo");
    const page = await due(DuePage, { location: shop.locationId });
    expect(lines(page)).toHaveLength(51);
    expect(text(page)).toContain("Filters (0)");
    expect(page).not.toContain(shop.locationId);
  });
});

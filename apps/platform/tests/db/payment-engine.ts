/**
 * Shared by the payment engine's tests: the app's own code (lib/payments)
 * between the pretend provider and the database, with every report kept.
 */
import { newPretendWorld } from "@mango/payments/pretend";
import type { Standing } from "@mango/payments/types";
import { doorsOf, type PaymentsDb } from "@/lib/payments/doors";
import type { Engine } from "@/lib/payments/engine";
import { openPaymentPage, type Opened, type PageWish } from "@/lib/payments/open";
import { anonClient, sqlValue, type TestTenant } from "./helpers";
import { SECRET } from "./payment-books";

process.env.PAYMENTS_ENVIRONMENT ??= "test";

export type TestEngine = Engine & { troubles: string[] };
export type World = ReturnType<typeof newPretendWorld>;

/** Its clock is the real one; a cut line is noticed after 300 ms. */
export const newWorld = () => newPretendWorld({ answerWithinMs: 300 });

export function engineOn(world: World, more: Partial<Engine> = {}): TestEngine {
  const troubles: string[] = [];
  return {
    config: { dbSecret: SECRET, live: false, siteUrl: "http://localhost:3200" },
    doors: doorsOf(anonClient().schema("public") as unknown as PaymentsDb, SECRET),
    paymentsFor: world.paymentsFor,
    report: ({ what, detail }) => void troubles.push([what, detail].filter(Boolean).join(":")),
    ...more,
    troubles,
  };
}

/** 10% of the order, as the booking page will ask. */
export const wish = (shop: TestTenant, orderId: string, more: Partial<PageWish> = {}): PageWish =>
  ({
    tenantId: shop.id,
    orderId,
    kind: "payment",
    part: "share",
    share_bp: 1000,
    methods: ["card", "promptpay"],
    title: "Booking K7Q4AB",
    returnPath: "/done",
    backPath: "/back",
    locale: "th",
    ...more,
  }) as PageWish;

/** Everything still open on the order. */
export const all = (shop: TestTenant, orderId: string): PageWish => {
  const rest: Partial<Record<string, unknown>> = { ...wish(shop, orderId), part: "open" };
  delete rest.share_bp;
  return rest as PageWish;
};
/** The deposit, as a hold on the card. */
export const deposit = (shop: TestTenant, orderId: string): PageWish =>
  ({ ...all(shop, orderId), kind: "hold", part: "deposit", methods: ["card"] }) as PageWish;

export type Page = Extract<Opened, { ok: true }>;
export async function opened(engine: Engine, what: PageWish): Promise<Page> {
  const answer = await openPaymentPage(engine, what, { waitsMs: [] });
  if (!answer.ok) throw new Error(`open: ${answer.reason}`);
  return answer;
}

export type Row = {
  id: string;
  kind: string;
  amount: number;
  state: string | null;
  provider_ref: string | null;
  closes_at: string;
  never_opened_at: string | null;
  asked_at: string | null;
  looked_at: string | null;
  moved_at: string | null;
};
export const pagesOf = (orderId: string): Row[] =>
  JSON.parse(
    sqlValue(`select coalesce(jsonb_agg(to_jsonb(g) order by g.created_at), '[]')
      from platform_private.payment_pages g where g.order_id = '${orderId}';`),
  ) as Row[];
export const refOf = (pageId: string) =>
  sqlValue(`select provider_ref from platform_private.payment_pages where id = '${pageId}';`);

/** The pages' rest is over, as if the last run was five minutes ago. */
export const rested = () => sqlValue(`update platform_private.payment_pages set tried_at = null;`);

export const standingOf = async (engine: Engine, account: string, ref: string): Promise<Standing> => {
  const answer = await engine.paymentsFor({ provider: "pretend", account }).standing(ref);
  if (!answer.ok) throw new Error(answer.code);
  return answer.standing;
};

import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { createClient } from "@mango/db/platform-server";
import { BackLink } from "@/components/back-link";
import { requireTab } from "@/lib/access";
import { readOrderHistory, readOrderView } from "@/lib/order-data";
import { withLateHours } from "@/lib/late-hours-data";
import { orderViewFrom } from "@/lib/order-view-read";
import { depositSourcesOf, type LedgerRow } from "@/lib/order-page";
import { OrderPageClient } from "./order-page-client";

export async function generateMetadata({
  params,
}: PageProps<"/[tenant]/orders/[id]">): Promise<Metadata> {
  const t = await getTranslations("OrderActions.page");
  await params;
  return { title: t("title") };
}

/**
 * The order page (Phase 3 stage 9; docs/phase-3-plan.md §9, §9.1, §9.2):
 * stage 7's order_view through orderViewFrom(), laid out by PR 91's
 * components, with every action through the order functions. Owners,
 * managers and staff; the database answers anyone else not_allowed, which
 * the page says in words.
 */
export default async function OrderPage({
  params,
}: PageProps<"/[tenant]/orders/[id]">) {
  const { tenant: slug, id } = await params;
  const { membership } = await requireTab(slug, "orders");
  const tenantId = membership.tenant.id;
  const t = await getTranslations("OrderActions");
  const viewed = /^[0-9a-f-]{36}$/i.test(id)
    ? await readOrderView(tenantId, id)
    : ({ ok: false, reason: "not_found" } as const);
  // A late line's hourly part-day, from its stored snapshot (CR4).
  const read = viewed.ok ? await withLateHours(tenantId, viewed) : viewed;
  if (!read.ok) {
    return (
      <>
        <BackLink href={`/${slug}/orders`} label={t("page.back")} />
        <p
          role="alert"
          data-testid="order-refused"
          className="mt-4 rounded-lg bg-destructive/10 px-3 py-2.5 text-sm text-destructive"
        >
          {read.reason === "not_allowed"
            ? t("page.notAllowed")
            : t("page.notFound")}
        </p>
      </>
    );
  }
  const now = new Date();
  const supabase = await createClient();
  const [history, ledger] = await Promise.all([
    readOrderHistory(tenantId, id),
    supabase
      .from("payments")
      .select("id, kind, amount, deposit_source_id, received_at")
      .eq("tenant_id", tenantId)
      .eq("order_id", id)
      .in("kind", ["payment", "deposit_in", "deposit_out", "deposit_capture"]),
  ]);
  if (ledger.error) throw ledger.error;
  const rows = ledger.data as LedgerRow[];
  return (
    <OrderPageClient
      slug={slug}
      read={read}
      order={orderViewFrom(read, now)}
      history={history}
      nowIso={now.toISOString()}
      depositSources={depositSourcesOf(rows)}
      payments={rows
        .filter((r) => r.kind === "payment")
        .map((r) => ({ id: r.id, amount: r.amount, receivedAt: r.received_at }))}
    />
  );
}

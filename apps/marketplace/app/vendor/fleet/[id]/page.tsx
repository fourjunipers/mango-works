import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { deleteModel, saveModelPage } from "@/app/vendor/actions/fleet";
import { requireVendorShop } from "@/lib/auth/session";
import { catalogLabel } from "@/lib/catalog";
import {
  INCLUSION_FIELDS,
  type InclusionOverrides,
  type Inclusions,
} from "@/lib/inclusions";
import type { Anchors, ManualDays } from "@mango/core/pricing";
import { createClient } from "@mango/db/server";
import { getVendorLocale } from "@/i18n/vendor";
import { DeleteModelForm, ModelForm } from "./model-form";
import { atMostOne, exactlyOne } from "@mango/db/rows";

export default async function ModelPage({
  params,
  searchParams,
}: PageProps<"/vendor/fleet/[id]">) {
  const shop = await requireVendorShop();
  if (!shop) return null;
  const { id } = await params;
  const { existing } = await searchParams;
  const t = await getTranslations({
    locale: await getVendorLocale(),
    namespace: "Model",
  });
  const supabase = await createClient();

  const [
    { data: model },
    { data: prices },
    { data: overrides },
    { data: shopDefaults },
    { data: extras },
    { data: shopRules },
  ] = await Promise.all([
    atMostOne(
      supabase
        .from("bike_models")
        .select(
          "id, shop_id, qty, instant_qty, request_qty, photos, deposit_amount, buffer_before_h, buffer_after_h, min_days_walkin, min_days_booking, notice_h, visible, catalog:bike_catalog (make, model, year_from, year_to, cc, type, transmission, status, abs, underseat_storage, usb_charger, key_type)",
        )
        .eq("id", id)
        .eq("shop_id", shop.id),
    ),
    supabase
      .from("price_days")
      .select("day, total, is_anchor, is_manual")
      .eq("bike_model_id", id),
    atMostOne(
      supabase
        .from("bike_model_policies")
        .select(INCLUSION_FIELDS.join(", "))
        .eq("bike_model_id", id)
        .overrideTypes<InclusionOverrides[], { merge: false }>(),
    ),
    exactlyOne(
      supabase
        .from("shop_policies")
        .select(`deposit_amount, ${INCLUSION_FIELDS.join(", ")}`)
        .eq("shop_id", shop.id)
        .overrideTypes<
          (Inclusions & { deposit_amount: number | null })[],
          { merge: false }
        >(),
    ),
    supabase
      .from("shop_extras")
      .select("id, name, active, all_models, shop_extra_models (bike_model_id)")
      .eq("shop_id", shop.id)
      .order("sort"),
    exactlyOne(
      supabase
        .from("shops")
        .select(
          "buffer_before_h, buffer_after_h, min_days_walkin, min_days_booking, notice_h",
        )
        .eq("id", shop.id),
    ),
  ]);
  if (!model || !model.catalog || !shopDefaults || !shopRules) notFound();

  const anchors: Anchors = {};
  const manual: ManualDays = {};
  for (const p of prices ?? []) {
    if (p.is_anchor) anchors[p.day as keyof Anchors] = p.total;
    else if (p.is_manual) manual[p.day] = p.total;
  }
  // From here the model's own id, as the row has it (issue #284 D): the
  // URL's may differ in case, which finds the row (a uuid's `=` ignores
  // case) but would name another photo folder.
  const modelId = model.id;
  const appliesHere = (extras ?? []).filter(
    (e) =>
      e.all_models ||
      e.shop_extra_models.some((m) => m.bike_model_id === modelId),
  );
  const c = model.catalog;

  return (
    <div className="space-y-8">
      <header className="space-y-2">
        <Link
          href="/vendor/fleet"
          className="text-sm underline underline-offset-4"
        >
          {t("back")}
        </Link>
        <h1 className="text-2xl font-semibold">{catalogLabel(c)}</h1>
        {existing && (
          <p role="status" className="rounded-md border p-3 text-sm">
            {t("alreadyInFleet")}
          </p>
        )}
        <p className="text-muted-foreground">
          {c.cc}cc · {t("specsFromCatalog")}
          {c.status === "requested" && ` · ${t("catalogPending")}`}
        </p>
      </header>

      <ModelForm
        action={saveModelPage.bind(null, modelId)}
        shopId={shop.id}
        modelId={modelId}
        model={model}
        shopDeposit={shopDefaults.deposit_amount}
        shopDefaults={shopRules}
        anchors={anchors}
        manual={manual}
        inclusions={shopDefaults}
        overrides={overrides ?? null}
      />

      <section className="space-y-3 rounded-xl border bg-card p-4 shadow-sm md:p-6">
        <h2 className="text-lg font-semibold">{t("extras")}</h2>
        {appliesHere.length > 0 ? (
          <ul className="list-disc space-y-1 pl-5">
            {appliesHere.map((e) => (
              <li key={e.id}>
                {e.name}
                {!e.active && ` (${t("paused")})`}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-muted-foreground">{t("noExtras")}</p>
        )}
        <Link
          href="/vendor/extras"
          className="text-sm underline underline-offset-4"
        >
          {t("manageExtras")}
        </Link>
      </section>

      <section className="space-y-3 rounded-xl border border-destructive/40 bg-card p-4 shadow-sm md:p-6">
        <h2 className="text-lg font-semibold">{t("deleteTitle")}</h2>
        <p className="text-sm text-muted-foreground">{t("deleteHint")}</p>
        <DeleteModelForm action={deleteModel.bind(null, modelId)} />
      </section>
    </div>
  );
}

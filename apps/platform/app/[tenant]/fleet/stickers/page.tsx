import type { Metadata } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { BackLink } from "@/components/back-link";
import { Field, inputClass } from "@/components/form";
import { PageHeader } from "@/components/page";
import { Button } from "@/components/ui/button";
import { requireArea } from "@/lib/access";
import { hasLeftFleet } from "@/lib/fleet";
import { getFleet } from "@/lib/fleet-data";
import { shopModelOptions } from "@/lib/model-options";
import { qrSvg, siteOrigin, stickerUrl } from "@/lib/qr";
import { StickerPicker } from "./sticker-picker";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Fleet.sticker");
  return { title: t("sheetTitle") };
}

/**
 * Print QR stickers (SPEC › Fleet; owner 11 Nov 2026): a list of bikes with a
 * checkbox each, select-all for what the filter shows, filters for make and
 * model, newest bikes first. Printing shows only the ticked stickers. Opened
 * from a bike's page (?unit=) that bike is already ticked.
 */
export default async function StickersPage({
  params,
  searchParams,
}: PageProps<"/[tenant]/fleet/stickers">) {
  const [{ tenant: slug }, query] = await Promise.all([params, searchParams]);
  const { membership } = await requireArea(slug, "fleet");
  const [t, tFleet, fleet, origin] = await Promise.all([
    getTranslations("Fleet.sticker"),
    getTranslations("Fleet"),
    getFleet(membership.tenant.id),
    siteOrigin(),
  ]);
  const text = (value: unknown) => (typeof value === "string" ? value : "");
  const only = text(query.unit);
  // "model" is the old name of "product" (links from before 13 Nov 2026).
  const product = text(query.product) || text(query.model);
  const sort = text(query.sort) === "plate" ? "plate" : "recent";

  const units = fleet
    .flatMap((m) =>
      m.units.map((unit) => ({
        ...unit,
        modelName: m.name,
      })),
    )
    .filter(
      (unit) =>
        // A bike opened by its own link is listed even when sold or retired.
        (unit.id === only || !hasLeftFleet(unit.status)) &&
        (!product || unit.product_id === product),
    )
    .sort((a, b) =>
      sort === "plate"
        ? (a.plate ?? "￿").localeCompare(b.plate ?? "￿", undefined, {
            numeric: true,
          })
        : b.created_at.localeCompare(a.created_at) ||
          (a.plate ?? "").localeCompare(b.plate ?? ""),
    );
  // No address to print (lib/qr.ts): the sheet says so and draws nothing.
  const items = await Promise.all(
    (origin ? units : []).map(async (unit) => ({
      id: unit.id,
      plate: unit.plate ?? tFleet("platePending"),
      detail: [unit.modelName, unit.model_year].filter(Boolean).join(" · "),
      svg: await qrSvg(stickerUrl(origin!, unit.qr_token)),
    })),
  );
  const base = `/${slug}/fleet`;
  // No vehicle in the fleet at all (and none opened by its own link): say
  // why the sheet is empty instead of offering filters over nothing.
  const nothingToPrint =
    !only && !fleet.some((m) => m.units.some((u) => !hasLeftFleet(u.status)));

  if (nothingToPrint)
    return (
      <>
        <BackLink href={base} label={tFleet("title")} />
        <PageHeader title={t("sheetTitle")} />
        <p className="rounded-lg border bg-card p-5 text-muted-foreground">
          {t("nothingToPrint")}
        </p>
      </>
    );

  if (!origin)
    return (
      <>
        <BackLink
          href={only ? `${base}/units/${only}` : base}
          label={tFleet("title")}
        />
        <PageHeader title={t("sheetTitle")} />
        <p
          role="status"
          className="rounded-lg border bg-card p-5 text-muted-foreground"
        >
          {t("noAddress")}
        </p>
      </>
    );

  return (
    <>
      <div className="print:hidden">
        <BackLink
          href={only ? `${base}/units/${only}` : base}
          label={tFleet("title")}
        />
        <PageHeader title={t("sheetTitle")} intro={t("sheetIntro")} />
        <form
          key={`${product}|${sort}`}
          action={`${base}/stickers`}
          className="mb-4 grid gap-3 rounded-lg border bg-card p-3 sm:grid-cols-2 sm:p-4 lg:grid-cols-4"
        >
          <Field id="product" label={tFleet("unit.model")}>
            <select
              id="product"
              name="product"
              defaultValue={product}
              className={inputClass}
            >
              <option value="">{tFleet("view.any")}</option>
              {shopModelOptions(fleet).map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </Field>
          <Field id="sort" label={tFleet("view.sortBy")}>
            <select
              id="sort"
              name="sort"
              defaultValue={sort}
              className={inputClass}
            >
              <option value="recent">{t("sortRecent")}</option>
              <option value="plate">{tFleet("view.sort.plate")}</option>
            </select>
          </Field>
          <div className="flex items-end gap-3">
            <Button type="submit" variant="outline" className="h-11 px-5">
              {tFleet("view.apply")}
            </Button>
            <Link
              href={`${base}/stickers`}
              className="inline-flex min-h-11 items-center text-sm font-medium underline"
            >
              {tFleet("view.reset")}
            </Link>
          </div>
        </form>
      </div>
      <StickerPicker
        // A new list (other filter or order) starts from its own selection.
        key={`${product}|${sort}|${only}`}
        items={items}
        preselected={only ? [only] : []}
      />
    </>
  );
}

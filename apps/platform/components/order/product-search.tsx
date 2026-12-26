"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Search } from "lucide-react";
import { freeCounts } from "@/app/[tenant]/new-order/actions";
import { useBikeLists } from "@/app/[tenant]/new-order/line-bike";
import { inputClass } from "@/components/form";
import { bikeRows, type Bike } from "@/lib/bike-list";
import { searchKeys } from "@/lib/list-keys";
import { answered } from "@/lib/no-answer";
import { cn } from "@/lib/utils";
import { FreeNumber } from "./line-count";

export type SearchProduct = {
  id: string;
  name: string;
  type: "vehicle" | "gear" | "service";
};

/** By a part of the name; nothing typed: all. Twelve at most. */
export function searchedProducts(products: readonly SearchProduct[], query: string): SearchProduct[] {
  const q = query.trim().toLocaleLowerCase();
  return products
    .filter((p) => (q ? p.name.toLocaleLowerCase().includes(q) : true))
    .slice(0, 12);
}

/**
 * The free plates to name beside a model: at most three, and how many more.
 * `count` is what the order's lines leave free. With fewer than there are
 * plates, a line that takes "any free one" will have one of them and nobody
 * knows which: then none is named.
 */
export function freePlates(
  bikes: readonly Bike[],
  onLines: ReadonlySet<string>,
  count: number | null | undefined,
): { names: string[]; more: number } {
  const free = bikeRows(bikes, { chosen: null, onOtherLines: onLines }).filter((r) => r.free);
  if (typeof count === "number" && count < free.length) return { names: [], more: 0 };
  const names = free.flatMap((r) => (r.name === null ? [] : [r.name]));
  return { names: names.slice(0, 3), more: Math.max(names.length - 3, 0) };
}

/** Enter takes the first product found; with 0 free it stays in the list, red, unless the shop overbooks. */
export const enterAdds = (count: number | null | undefined, overbooks: boolean): boolean =>
  overbooks || count !== 0;

/**
 * "Search to add products", the one search of an order: New order uses it,
 * and the order page's sheet will (one-order-page.md, J2). Each product with
 * how many are free for `dates`; picking one hands it to `onPick`.
 */
export function ProductSearch({
  slug,
  products,
  locationId,
  dates,
  left,
  onPick,
  chosen,
  overbooks = false,
}: {
  slug: string;
  products: SearchProduct[];
  locationId: string;
  dates: { pickupAt: string; returnAt: string };
  /** Of models already on this order: what its lines leave free. */
  left: Record<string, number | null>;
  onPick: (p: SearchProduct) => void;
  /**
   * Given on the sheet: the bikes its lines name already. Each model then says
   * its free plates too, and Enter adds the first product found.
   */
  chosen?: ReadonlySet<string>;
  /** The shop saves an order short: Enter adds what has 0 free too. */
  overbooks?: boolean;
}) {
  const [free, setFree] = useState<Record<string, number | null>>({});

  useEffect(() => {
    let live = true;
    void answered(() => freeCounts(slug, locationId, dates.pickupAt, dates.returnAt), {}).then(
      (counts) => live && setFree(counts),
    );
    return () => {
      live = false;
    };
  }, [slug, locationId, dates.pickupAt, dates.returnAt]);

  return (
    <ProductSearchField
      products={products}
      free={{ ...free, ...left }}
      onPick={onPick}
      plates={chosen && { slug, locationId, dates, chosen }}
      overbooks={overbooks}
    />
  );
}

/** The field and its list, for counts that are there already (`free`). */
export function ProductSearchField({
  products,
  free,
  onPick,
  plates: asked,
  overbooks = false,
}: {
  products: SearchProduct[];
  /** Null: nothing to count; missing: not counted yet. */
  free: Record<string, number | null>;
  onPick: (p: SearchProduct) => void;
  /** The sheet: free plates under each model, and Enter adds (`chosen` of ProductSearch). */
  plates?: {
    slug: string;
    locationId: string;
    dates: { pickupAt: string; returnAt: string };
    chosen: ReadonlySet<string>;
  };
  overbooks?: boolean;
}) {
  const t = useTranslations("NewOrderForm");
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const productKeys = searchKeys("product-results");
  const shown = searchedProducts(products, query);
  const wanted = (p: SearchProduct) => ({ productId: p.id, ...asked!.dates });
  const bikes = useBikeLists(
    asked?.slug ?? "",
    asked?.locationId ?? "",
    asked && open ? shown.filter((p) => p.type === "vehicle" && (free[p.id] ?? 0) > 0).map(wanted) : [],
    0,
  );
  const platesOf = (p: SearchProduct, count: number | null | undefined) => {
    const list = asked && p.type === "vehicle" && count ? bikes.of(wanted(p)) : undefined;
    return list?.ok ? freePlates(list.bikes, asked!.chosen, count) : null;
  };
  const pick = (p: SearchProduct) => {
    onPick(p);
    setQuery("");
    setOpen(false);
  };

  return (
    <div className="relative">
      <label htmlFor="product-search" className="sr-only">
        {t("searchProducts")}
      </label>
      <div className="relative">
        <Search
          aria-hidden
          className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
        />
        <input
          ref={input}
          id="product-search"
          type="search"
          autoComplete="off"
          className={cn(inputClass, "w-full pl-9")}
          placeholder={t("searchProducts")}
          value={query}
          onFocus={() => setOpen(true)}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
          }}
          onKeyDown={(e) => {
            // Only what somebody typed: Enter in the empty field adds nothing.
            if (asked && e.key === "Enter" && !e.nativeEvent.isComposing && open && query.trim() && shown[0]) {
              e.preventDefault();
              if (enterAdds(free[shown[0].id], overbooks)) pick(shown[0]);
            } else productKeys.onInputKeyDown(e);
          }}
        />
      </div>
      {open && shown.length > 0 && (
        <ul
          id="product-results"
          aria-label={t("results")}
          onKeyDown={(e) => productKeys.onListKeyDown(e, input.current)}
          className="mt-1 max-h-72 overflow-y-auto rounded-md border bg-card"
        >
          {shown.map((p) => {
            const count = free[p.id];
            const plates = platesOf(p, count);
            return (
              <li key={p.id}>
                <button
                  type="button"
                  className="flex min-h-11 w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-sm hover:bg-muted"
                  onClick={() => pick(p)}
                >
                  <span className="min-w-0 break-words">
                    {p.name}
                    {plates && plates.names.length > 0 && (
                      <span data-testid="free-plates" className="block font-mono text-xs text-muted-foreground">
                        {plates.names.join(" · ")}
                        {plates.more > 0 && ` · +${plates.more}`}
                      </span>
                    )}
                  </span>
                  <FreeNumber count={count} />
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

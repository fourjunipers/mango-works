"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Search } from "lucide-react";
import { freeCounts } from "@/app/[tenant]/new-order/actions";
import { inputClass } from "@/components/form";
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
}: {
  slug: string;
  products: SearchProduct[];
  locationId: string;
  dates: { pickupAt: string; returnAt: string };
  /** Of models already on this order: what its lines leave free. */
  left: Record<string, number | null>;
  onPick: (p: SearchProduct) => void;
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

  return <ProductSearchField products={products} free={{ ...free, ...left }} onPick={onPick} />;
}

/** The field and its list, for counts that are there already (`free`). */
export function ProductSearchField({
  products,
  free,
  onPick,
}: {
  products: SearchProduct[];
  /** Null: nothing to count; missing: not counted yet. */
  free: Record<string, number | null>;
  onPick: (p: SearchProduct) => void;
}) {
  const t = useTranslations("NewOrderForm");
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const productKeys = searchKeys("product-results");
  const shown = searchedProducts(products, query);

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
          onKeyDown={productKeys.onInputKeyDown}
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
            return (
              <li key={p.id}>
                <button
                  type="button"
                  className="flex min-h-11 w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-sm hover:bg-muted"
                  onClick={() => {
                    onPick(p);
                    setQuery("");
                    setOpen(false);
                  }}
                >
                  <span className="min-w-0 break-words">{p.name}</span>
                  <FreeNumber count={free[p.id]} />
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

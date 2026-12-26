"use client";

import { useRef, useState } from "react";
import type { AddOption } from "../change-actions";
import { addOptions } from "../change-actions";
import { ProductSearchField, type SearchProduct } from "@/components/order/product-search";
import { RefusalMessage } from "@/components/order/refusal";
import { answered, NO_ANSWER } from "@/lib/no-answer";
import type { RefusalAnswer } from "@/lib/order-refusals";
import type { OrderView } from "@/lib/order-view";

/**
 * "Search to add products" on a saved order: the shop's products with what is
 * free over the order's own dates, asked for when somebody goes to the field
 * (Add products' own read). Picking one opens today's window with it in.
 */
export function SheetSearch({
  slug,
  order,
  onPick,
}: {
  slug: string;
  order: OrderView;
  onPick: (product: SearchProduct) => void;
}) {
  const [options, setOptions] = useState<AddOption[]>([]);
  const [refusal, setRefusal] = useState<RefusalAnswer | null>(null);
  const asking = useRef(false);
  const first = order.rentals.find((r) => r.stage !== "canceled") ?? order.rentals[0];
  const ask = () => {
    if (asking.current || !first) return;
    asking.current = true;
    void answered(() => addOptions(slug, order.id, first.pickupAt, first.returnAt), NO_ANSWER).then(
      (answer) => {
        asking.current = false;
        setRefusal(answer.ok ? null : answer.refusal);
        if (answer.ok) setOptions(answer.products);
      },
    );
  };
  return (
    <div onFocus={(e) => e.target instanceof HTMLInputElement && ask()}>
      <ProductSearchField
        products={options.map((o) => ({ id: o.productId, name: o.name, type: o.type }))}
        free={Object.fromEntries(options.map((o) => [o.productId, o.free]))}
        onPick={onPick}
      />
      {refusal && (
        <RefusalMessage refusal={refusal} currency={order.currency} timeZone={order.timeZone} />
      )}
    </div>
  );
}

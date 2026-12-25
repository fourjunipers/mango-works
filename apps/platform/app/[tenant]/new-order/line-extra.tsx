"use client";

import { useTranslations } from "next-intl";
import type { NewOrder } from "./use-new-order";

/** Gear or a service on a line: how many, and the vehicle it goes with. */
export function LineExtra({
  index: i,
  order: { lines, byId, update },
}: {
  index: number;
  order: Pick<NewOrder, "lines" | "byId" | "update">;
}) {
  const t = useTranslations("NewOrderForm");
  const l = lines[i];
  const vehicle = (id: string) => byId.get(id)?.type === "vehicle";
  const firstVehicle = lines.findIndex((p) => vehicle(p.productId));
  return (
    <>
      <label className="flex items-center gap-1.5">
        {t("quantity")}
        <input
          type="number"
          min={1}
          max={1000}
          value={l.quantity}
          onChange={(e) =>
            update(i, {
              quantity: Math.max(1, Math.min(1000, Number(e.target.value) || 1)),
            })
          }
          className="h-11 w-20 rounded-md border border-input bg-card px-2 sm:h-9"
        />
      </label>
      {firstVehicle >= 0 && firstVehicle < i && (
        <label className="flex items-center gap-1.5">
          {t("with")}
          <select
            value={l.parent ?? ""}
            onChange={(e) =>
              update(i, { parent: e.target.value === "" ? null : Number(e.target.value) })
            }
            className="h-11 max-w-48 rounded-md border border-input bg-card px-2 sm:h-9"
          >
            <option value="">{t("alone")}</option>
            {lines.slice(0, i).map((p, j) =>
              vehicle(p.productId) ? (
                <option key={j} value={j}>
                  {byId.get(p.productId)?.name} ({j + 1})
                </option>
              ) : null,
            )}
          </select>
        </label>
      )}
    </>
  );
}

import { z } from "zod";
import { parseWholeInRange, parseWholeNumber } from "./number-input";

/**
 * General products (docs/products-redesign.md §5.7): rental gear, items for
 * sale, services and extras; and the one manual order Fleet and the Products
 * list share. Pure, so the rules can be tested.
 */

export const generalTypes = ["gear", "sale_item", "service"] as const;
export type GeneralType = (typeof generalTypes)[number];

export function isGeneralType(type: string): type is GeneralType {
  return (generalTypes as readonly string[]).includes(type);
}

/** Gear and items for sale are counted; a service has no stock. */
export function hasStock(type: string): boolean {
  return type === "gear" || type === "sale_item";
}

/** The Products list's tabs. */
export const productTabs = ["all", "vehicles", "general"] as const;
export type ProductsTab = (typeof productTabs)[number];

export function parseProductsTab(
  query: Record<string, string | string[] | undefined>,
): ProductsTab {
  const tab = typeof query.tab === "string" ? query.tab : "";
  return (productTabs as readonly string[]).includes(tab)
    ? (tab as ProductsTab)
    : "all";
}

// Stock -----------------------------------------------------------------------------

/** One row of platform.product_stock(): a product's stock at one location. */
export type StockLine = {
  product_id: string;
  location_id: string;
  in_stock: number;
  in_repair: number;
  lost: number;
  available: number;
};

export type Stock = {
  /** In use + in repair. */
  inStock: number;
  inRepair: number;
  lost: number;
  available: number;
};

export const noStock: Stock = {
  inStock: 0,
  inRepair: 0,
  lost: 0,
  available: 0,
};

/** A product's stock over all its locations, or at one of them. */
export function stockOf(
  lines: StockLine[],
  productId: string,
  locationId?: string,
): Stock {
  return lines
    .filter(
      (line) =>
        line.product_id === productId &&
        (locationId === undefined || line.location_id === locationId),
    )
    .reduce(
      (sum, line) => ({
        inStock: sum.inStock + line.in_stock,
        inRepair: sum.inRepair + line.in_repair,
        lost: sum.lost + line.lost,
        available: sum.available + line.available,
      }),
      noStock,
    );
}

/**
 * Which message says a general product's stock on the Products list:
 * "18 in stock", "18 in stock, 2 lost", or nothing for a service.
 */
export function stockWording(
  type: string,
  stock: Stock,
): { key: "inStock" | "inStockLost"; inStock: number; lost: number } | null {
  if (!hasStock(type)) return null;
  return {
    key: stock.lost > 0 ? "inStockLost" : "inStock",
    inStock: stock.inStock,
    lost: stock.lost,
  };
}

/** Where a unit of gear stands (docs/products-redesign.md §5.9). */
export type GearState = "inUse" | "repair" | "lost";

/**
 * A unit's state from its row: lost by its status; in repair while downtime
 * is running on it; otherwise in use.
 */
export function gearState(unit: {
  status: string;
  inRepair: boolean;
}): GearState {
  if (unit.status === "lost") return "lost";
  return unit.inRepair ? "repair" : "inUse";
}

/**
 * The names a product's units go by at one location: its label, or "Unit 3"
 * by its place in the list. Counted gear has no labels, so every unit is
 * numbered.
 */
export function unitNames<T extends { id: string; label: string | null }>(
  units: T[],
  numbered: (number: number) => string,
): Map<string, string> {
  return new Map(
    units.map((unit, index) => [unit.id, unit.label ?? numbered(index + 1)]),
  );
}

/** A calendar day as a date field sends it: "2026-11-14". Null when it isn't one. */
export function parseDay(text: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  const date = new Date(`${text}T00:00:00Z`);
  return Number.isNaN(date.getTime()) ||
    date.toISOString().slice(0, 10) !== text
    ? null
    : text;
}

/** A stored day ("2026-11-14") for a reader: "14 Nov 2026" in their locale. */
export function formatDay(day: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeZone: "UTC",
  }).format(new Date(`${day}T00:00:00Z`));
}

// The create form ----------------------------------------------------------------------

const blankToNull = (value: unknown) =>
  value === undefined || (typeof value === "string" && value.trim() === "")
    ? null
    : value;

/** A general product: its type, a name and a description. */
export const generalSchema = z
  .object({
    type: z.enum(generalTypes, "required"),
    name: z.string().trim().min(1, "required").max(120, "tooLong"),
    description: z.preprocess(
      blankToNull,
      z.string().trim().max(2000, "tooLong").nullable(),
    ),
    // Gear only: each unit on its own row, with a label if wanted.
    track_units: z.preprocess((v) => v === "on" || v === "true", z.boolean()),
    // A service only: "This is damage cover" (products_damage_cover_check).
    damage_cover: z.preprocess((v) => v === "on" || v === "true", z.boolean()),
    // A service only, and not cover: "Ask where to bring it"
    // (products_asks_where_to_check).
    asks_where_to: z.preprocess((v) => v === "on" || v === "true", z.boolean()),
  })
  .strict()
  .refine((p) => p.type === "service" || (!p.damage_cover && !p.asks_where_to), "saveFailed")
  .refine((p) => p.type !== "service" || !(p.damage_cover && p.asks_where_to), {
    path: ["asks_where_to"],
    error: "whereOrCover",
  });

/** The most of one gear product in one place (the database holds the same). */
export const maxGearQuantity = 1000;
export const maxSaleQuantity = 100_000;

/** A quantity as typed: blank is none; whole numbers only, up to `max`. */
export function parseQuantity(text: string, max: number): number | "invalid" {
  // The platform's one number rule (lib/number-input.ts).
  return parseWholeInRange(text, 0, max) ?? 0;
}

/**
 * Why a typed quantity that parseQuantity refused was refused: a whole number
 * outside 0 to the most gets the range message, anything else (words,
 * decimals, "1e3") "Enter a whole number.".
 */
export function quantityProblem(
  text: string,
): "invalidQuantity" | "quantity_out_of_range" {
  return typeof parseWholeNumber(text) === "bigint"
    ? "quantity_out_of_range"
    : "invalidQuantity";
}

/**
 * The quantities typed on the create form, one field per location named
 * "quantity:<location id>". A service has none, whatever was sent.
 */
export function readQuantities(
  type: GeneralType,
  fields: Record<string, unknown>,
  locationIds: string[],
):
  | { quantities: { location_id: string; quantity: number }[] }
  | { errors: Record<string, string> } {
  if (type === "service") return { quantities: [] };
  const max = type === "gear" ? maxGearQuantity : maxSaleQuantity;
  const errors: Record<string, string> = {};
  const quantities: { location_id: string; quantity: number }[] = [];
  for (const id of locationIds) {
    const name = `quantity:${id}`;
    const quantity = parseQuantity(String(fields[name] ?? ""), max);
    if (quantity === "invalid")
      errors[name] = quantityProblem(String(fields[name] ?? ""));
    else if (quantity > 0) quantities.push({ location_id: id, quantity });
  }
  return Object.keys(errors).length > 0 ? { errors } : { quantities };
}

// Manual order -------------------------------------------------------------------------

/** A to Z, the way both lists read it: "PCX 2" before "PCX 10", case ignored. */
const byName = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base",
});

type Orderable = { id: string; name: string; sort_position?: number | null };

/** A shop has its own order once any product has a saved position. */
export function hasCustomOrder(products: Orderable[]): boolean {
  return products.some((product) => product.sort_position != null);
}

/**
 * The shop's products in the order to show them: the saved order when there
 * is one (a product without a position goes last, by name), else A to Z.
 */
export function orderProducts<T extends Orderable>(products: T[]): T[] {
  const custom = hasCustomOrder(products);
  return [...products].sort((a, b) => {
    if (custom) {
      const left = a.sort_position ?? Number.MAX_SAFE_INTEGER;
      const right = b.sort_position ?? Number.MAX_SAFE_INTEGER;
      if (left !== right) return left - right;
    }
    return byName.compare(a.name, b.name) || a.id.localeCompare(b.id);
  });
}

/** Each product's place in the order, by id. */
export function orderIndex(products: Orderable[]): Map<string, number> {
  return new Map(
    orderProducts(products).map((product, index) => [product.id, index]),
  );
}

/**
 * "Move up" and "Move down" on a line: where the product goes, given the
 * lines on screen in order. Up is "just before the line above"; down is "just
 * after the line below". Null at the top or the bottom.
 */
export function moveTarget(
  shown: string[],
  id: string,
  direction: "up" | "down",
): { target: string; place: "before" | "after" } | null {
  const at = shown.indexOf(id);
  if (at < 0) return null;
  const neighbour = shown[direction === "up" ? at - 1 : at + 1];
  if (neighbour === undefined) return null;
  return { target: neighbour, place: direction === "up" ? "before" : "after" };
}

/**
 * A line dragged and dropped on another (design §5.8): where the product
 * goes, for the same move function the arrows use. Dropped on a line further
 * down, it goes just after that line; on a line further up, just before it.
 * So on Fleet, which shows vehicles only, a drop passes over any general
 * product that sits between the two lines, as the arrows do. Null when it is
 * dropped where it was, or on something that isn't a line.
 */
export function dropTarget(
  shown: readonly string[],
  id: string,
  over: string,
): { target: string; place: "before" | "after" } | null {
  const from = shown.indexOf(id);
  const to = shown.indexOf(over);
  if (from < 0 || to < 0 || from === to) return null;
  return { target: over, place: to > from ? "after" : "before" };
}

/**
 * The lines on screen after that drop: `id` takes the place of `over` and
 * the lines between them close up. What the list shows while the move is
 * being saved; the saved order then says the same.
 */
export function moveInList(
  shown: readonly string[],
  id: string,
  over: string,
): string[] {
  const from = shown.indexOf(id);
  const to = shown.indexOf(over);
  if (from < 0 || to < 0 || from === to) return [...shown];
  const next = [...shown];
  next.splice(from, 1);
  next.splice(to, 0, id);
  return next;
}

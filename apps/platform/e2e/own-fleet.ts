import { exactlyOne } from "@mango/db/rows";
import { demo } from "./helpers";
import { ownerClient } from "./shop-settings";

/**
 * Vehicles of a test's own (issue 114). A test that books "from now", or
 * drags on the timeline, makes its vehicle here instead of booking one of
 * the seed's bikes: no other test can meet it there, no lock file is
 * needed, and a retry inside the same half hour makes a new one rather than
 * finding the last attempt's return still on the bike.
 *
 * Made as BSR's owner through the API (what the screens can do too), priced
 * by the day, at the shop's default place. Named "Zz <label> <id>": rows go
 * by the product's sort_position (none comes last), then the name, so its
 * row on the timeline sorts after every seed model and never moves theirs.
 * Plates are "<PREFIX>-<id>-<n>", unique per run.
 *
 * Each vehicle made is kept in this worker's list; `retireOwned()` in the
 * spec's afterEach (after `releaseMade()`) takes them away again.
 */
export type OwnVehicle = {
  productId: string;
  /** The product's name, as New order's search finds it. */
  name: string;
  /** One per unit, in the order made. */
  plates: string[];
  unitIds: string[];
};

const owned: OwnVehicle[] = [];

const runId = () =>
  `${Date.now().toString(36).slice(-5)}${Math.floor(Math.random() * 1296)
    .toString(36)
    .padStart(2, "0")}`;

export async function ownVehicle(
  label: string,
  options: { units?: number; perDay?: number; prefix?: string } = {},
): Promise<OwnVehicle> {
  const { units = 1, perDay = 300, prefix = "OWN" } = options;
  const id = runId();
  const { db, tenantId } = await ownerClient(demo.bsrOwner, "bsr");
  const place = await exactlyOne(
    db.from("locations").select("id").eq("tenant_id", tenantId).eq("is_default", true),
  );
  if (place.error) throw place.error;
  const name = `Zz ${label} ${id}`;
  const product = await exactlyOne(
    db
      .from("products")
      .insert({ tenant_id: tenantId, name, vehicle_type: "motorbike" })
      .select("id"),
  );
  if (product.error) throw product.error;
  const plates = Array.from({ length: units }, (_, i) => `${prefix}-${id}-${i + 1}`.toUpperCase());
  const made = await db
    .from("units")
    .insert(
      plates.map((plate) => ({
        tenant_id: tenantId,
        product_id: product.data.id,
        location_id: place.data.id,
        plate,
      })),
    )
    .select("id, plate");
  if (made.error) throw made.error;
  const byPlate = new Map(made.data.map((u) => [u.plate as string, u.id as string]));
  const vehicle: OwnVehicle = {
    productId: product.data.id as string,
    name,
    plates,
    unitIds: plates.map((p) => byPlate.get(p)!),
  };
  owned.push(vehicle);
  const priced = await db.rpc("save_product_pricing", {
    p_product_id: vehicle.productId,
    p_settings: { pricing_method: "per_period", price_amount: perDay * 100, price_period: "day" },
  } as never);
  if (priced.error) throw priced.error;
  return vehicle;
}

/**
 * Takes away every vehicle this worker's test made, after its orders gave
 * the bikes back (`releaseMade()`). A unit never booked is deleted; one
 * that was keeps its blocks (a cancelled booking does too), so it is
 * retired instead, and the timeline and New order leave it out. The
 * product is retired. Throws, after trying them all, if any could not be.
 */
export async function retireOwned() {
  const vehicles = owned.splice(0);
  if (vehicles.length === 0) return;
  const { db } = await ownerClient(demo.bsrOwner, "bsr");
  const problems: string[] = [];
  for (const v of vehicles) {
    for (const unitId of v.unitIds) {
      const gone = await db.from("units").delete().eq("id", unitId);
      if (!gone.error) continue;
      const retired = await db.from("units").update({ status: "retired" }).eq("id", unitId);
      if (retired.error) problems.push(`${v.name}: retire a unit: ${retired.error.message}`);
    }
    const product = await db
      .from("products")
      .update({ retired_at: new Date().toISOString() })
      .eq("id", v.productId);
    if (product.error) problems.push(`${v.name}: retire: ${product.error.message}`);
  }
  if (problems.length > 0) throw new Error(`retireOwned(): ${problems.join("; ")}`);
}

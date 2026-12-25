"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { requireAdmin } from "@/lib/auth/session";
import { changed, recorded } from "@/lib/admin-record";
import { failed, invalid, savedState, type ActionState } from "@/lib/forms";
import { photoDeleteFailed } from "@/lib/photo-delete";
import { createAdminClient } from "@mango/db/admin";
import {
  deletePhotoFolder,
  deletePhotos,
  isPhotoInScope,
} from "@mango/db/storage";
import { now } from "@mango/core/time";
import {
  catalogEntrySchema,
  fieldErrors,
  formObject,
} from "@/lib/validation/vendor";
import { atMostOne, exactlyOne } from "@mango/db/rows";

// Admin uses the service role, on the server only, after requireAdmin()
// (CLAUDE.md security rules). Every action checks again, and makes its change
// inside recorded() (lib/admin-record.ts), which asks what the database
// answered; app/admin/record.test.ts holds every one to it.

const id = (formData: FormData, key = "id") => String(formData.get(key) ?? "");

/** After an action: the page read again, or the admin told that it failed. */
function answer(outcome: Awaited<ReturnType<typeof recorded>>): ActionState {
  // Not read again on a failure: the form that says so could go with it.
  if (outcome !== "done") return failed;
  refresh();
  return savedState;
}

export async function approveShop(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const admin = await requireAdmin();
  const shopId = id(formData);
  const db = createAdminClient();
  // Vendors may submit early (2026-11-06); only a complete shop goes live.
  const { data: missing } = await db.rpc("shop_readiness", {
    p_shop_id: shopId,
  });
  if (!missing) return failed;
  if (missing.length > 0) return { status: "error", notice: "notReady" };
  return answer(
    await recorded(
      db,
      admin,
      { action: "approveShop", subject: "shop", subjectId: shopId },
      async () => {
        const shop = await db
          .from("shops")
          .update({
            status: "live",
            approved_at: now().toISOString(),
            review_notes: null,
            flagged_for_review: false,
          })
          .eq("id", shopId)
          .eq("status", "pending")
          .select("id");
        // The shop's row decides: it may have no models.
        if (!changed(shop)) return { ok: false };
        return { ok: await clearModelFlags(db, shopId) };
      },
    ),
  );
}

export async function returnShop(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const admin = await requireAdmin();
  const notes = String(formData.get("notes") ?? "")
    .trim()
    .slice(0, 2000);
  if (!notes) return failed;
  const db = createAdminClient();
  const shopId = id(formData);
  return answer(
    await recorded(
      db,
      admin,
      { action: "returnShop", subject: "shop", subjectId: shopId, detail: notes },
      async () => ({
        ok: changed(
          await db
            .from("shops")
            .update({ status: "draft", review_notes: notes })
            .eq("id", shopId)
            .eq("status", "pending")
            .select("id"),
        ),
      }),
    ),
  );
}

export async function setShopSuspended(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const admin = await requireAdmin();
  const suspend = formData.get("suspend") === "true";
  const status = suspend ? "suspended" : "live";
  const db = createAdminClient();
  const shopId = id(formData);
  return answer(
    await recorded(
      db,
      admin,
      {
        action: "setShopSuspended",
        subject: "shop",
        subjectId: shopId,
        detail: status,
      },
      async () => ({
        ok: changed(
          await db
            .from("shops")
            .update({ status })
            .eq("id", shopId)
            .eq("status", suspend ? "live" : "suspended")
            .select("id"),
        ),
      }),
    ),
  );
}

export async function setBoost(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const admin = await requireAdmin();
  const boost = String(formData.get("boost_level") ?? "");
  if (boost !== "featured" && boost !== "preferred" && boost !== "normal")
    return failed;
  const db = createAdminClient();
  const shopId = id(formData);
  return answer(
    await recorded(
      db,
      admin,
      { action: "setBoost", subject: "shop", subjectId: shopId, detail: boost },
      async () => ({
        ok: changed(
          await db
            .from("shops")
            .update({ boost_level: boost })
            .eq("id", shopId)
            .select("id"),
        ),
      }),
    ),
  );
}

/** Every model of a shop marked as reviewed; a shop may have none. */
async function clearModelFlags(
  db: ReturnType<typeof createAdminClient>,
  shopId: string,
): Promise<boolean> {
  const { error } = await db
    .from("bike_models")
    .update({ flagged_for_review: false })
    .eq("shop_id", shopId);
  return !error;
}

/** Marks a live shop's flagged edits as reviewed (shop and all its models). */
export async function clearFlags(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const admin = await requireAdmin();
  const shopId = id(formData);
  const db = createAdminClient();
  return answer(
    await recorded(
      db,
      admin,
      { action: "clearFlags", subject: "shop", subjectId: shopId },
      async () => {
        const shop = await db
          .from("shops")
          .update({ flagged_for_review: false })
          .eq("id", shopId)
          .select("id");
        return { ok: changed(shop) && (await clearModelFlags(db, shopId)) };
      },
    ),
  );
}

/**
 * Creates (entryId null) or updates a catalog entry; new entries are approved.
 * The stock photo can be added once the entry exists.
 */
export async function saveCatalogEntry(
  entryId: string | null,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const admin = await requireAdmin();
  const parsed = catalogEntrySchema.safeParse(formObject(formData));
  if (!parsed.success) return invalid(fieldErrors(parsed.error));
  const v = parsed.data;
  const row = {
    make: v.make,
    model: v.model,
    year_from: v.year_from ?? null,
    year_to: v.year_to ?? null,
    cc: v.cc,
    type: v.type,
    transmission: v.transmission,
    abs: v.abs,
    underseat_storage: v.underseat_storage,
    usb_charger: v.usb_charger,
    key_type: v.key_type ?? null,
    description: v.description ?? null,
    ...(v.slug ? { slug: v.slug } : {}),
  };
  const db = createAdminClient();

  // Stock photo: uploaded by the browser to catalog-photos/<id>/…; at most
  // one. Every check runs before the first write (issue #284 C), so a
  // refused photo saves none of the entry's other fields.
  let photo: {
    scope: { bucket: "catalog-photos"; entryId: string };
    old: string | null;
    next: string | null;
  } | null = null;
  if (entryId) {
    const raw = String(formData.get("stock_photo") ?? "[]");
    let paths: unknown;
    try {
      paths = JSON.parse(raw);
    } catch {
      return invalid({ stock_photo: "invalid" });
    }
    if (!Array.isArray(paths) || paths.length > 1)
      return invalid({ stock_photo: "invalid" });
    const next = typeof paths[0] === "string" ? paths[0] : null;
    const { data: current, error: readError } = await exactlyOne(
      db.from("bike_catalog").select("id, stock_photo").eq("id", entryId),
    );
    if (readError || !current) return failed;
    // The row's own id (issue #280 point 5's reason): the stock photo's
    // folder is the entry's id as stored, lower case.
    const scope = { bucket: "catalog-photos", entryId: current.id } as const;
    if (next && !next.startsWith(`${current.id}/`))
      return invalid({ stock_photo: "invalid" });
    // A new stock photo must be one a later delete can reach: a file the
    // photo picker wrote in the entry's folder (issue #280 point 3).
    if (next && next !== current.stock_photo && !isPhotoInScope(scope, next))
      return invalid({ stock_photo: "invalid" });
    photo = { scope, old: current.stock_photo ?? null, next };
  }

  // What the form is told, when it isn't "saved".
  let refusal: ActionState = failed;
  let savedId = entryId;
  const outcome = await recorded(
    db,
    admin,
    {
      action: "saveCatalogEntry",
      subject: "catalog entry",
      subjectId: entryId,
      detail: { ...row, ...(photo ? { stock_photo: photo.next } : {}) },
    },
    async () => {
      const { data, error } = entryId
        ? await exactlyOne(
            db.from("bike_catalog").update(row).eq("id", entryId).select("id"),
          )
        : await exactlyOne(
            db
              .from("bike_catalog")
              .insert({
                ...row,
                status: "approved",
                reviewed_at: now().toISOString(),
              })
              .select("id"),
          );
      if (error || !data) {
        if (error?.code === "23505") refusal = invalid({ slug: "invalid" });
        return { ok: false };
      }
      savedId = data.id;

      // Then, as before (Mark, 17 Dec 2026): the fields, then the old
      // photo's delete, then the new photo. Issue #157 (D1, D3): the old
      // file goes first; while it stays, the row keeps it (the fields stay
      // saved).
      if (photo && photo.old !== photo.next) {
        if (photo.old) {
          const result = await deletePhotos(photo.scope, [photo.old]);
          if (!result.ok) {
            refusal = photoDeleteFailed;
            return { ok: false };
          }
        }
        const saved = await db
          .from("bike_catalog")
          .update({ stock_photo: photo.next })
          .eq("id", data.id)
          .select("id");
        if (!changed(saved)) return { ok: false };
      }
      return { ok: true, subjectId: data.id };
    },
  );
  if (outcome !== "done") return refusal;
  if (!entryId) redirect(`/admin/catalog/${savedId}`);
  return answer(outcome);
}

/** Approve or reject a vendor's catalog request. */
export async function reviewCatalogRequest(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const admin = await requireAdmin();
  const decision = formData.get("decision");
  if (decision !== "approved" && decision !== "rejected") return failed;
  const notes =
    String(formData.get("notes") ?? "")
      .trim()
      .slice(0, 1000) || null;
  const db = createAdminClient();
  const entryId = id(formData);
  return answer(
    await recorded(
      db,
      admin,
      {
        action: "reviewCatalogRequest",
        subject: "catalog entry",
        subjectId: entryId,
        detail: notes ? `${decision}: ${notes}` : decision,
      },
      async () => ({
        ok: changed(
          await db
            .from("bike_catalog")
            .update({
              status: decision,
              review_notes: notes,
              reviewed_at: now().toISOString(),
            })
            .eq("id", entryId)
            .eq("status", "requested")
            .select("id"),
        ),
      }),
    ),
  );
}

/**
 * Deletes a shop that isn't live (e.g. one the admin won't approve), with its
 * bikes, settings and photos. Live shops are suspended instead, so their
 * bookings and history stay.
 */
export async function deleteShop(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const admin = await requireAdmin();
  const shopId = id(formData);
  const db = createAdminClient();
  const { data: shop } = await atMostOne(
    db.from("shops").select("status").eq("id", shopId),
  );
  if (!shop || shop.status === "live") return failed;

  let refusal: ActionState = failed;
  const outcome = await recorded(
    db,
    admin,
    { action: "deleteShop", subject: "shop", subjectId: shopId },
    async () => {
      // Photos live in folders named after the shop, in both buckets (a
      // model's under the shop's). Each folder is emptied first, folder by
      // folder, a deleted model's included; the shop is not deleted while any
      // file remains (issue #157, D3).
      for (const bucket of ["shop-photos", "model-photos"] as const) {
        const result = await deletePhotoFolder({ bucket, shopId });
        if (!result.ok) {
          refusal = photoDeleteFailed;
          return { ok: false };
        }
      }
      return {
        ok: changed(
          await db.from("shops").delete().eq("id", shopId).select("id"),
        ),
      };
    },
  );
  if (outcome !== "done") return refusal;
  refresh();
  redirect("/admin/shops");
}

const weight = (formData: FormData, key: string) => {
  const n = Number(String(formData.get(key) ?? "").trim());
  return Number.isFinite(n) && n >= 0 && n <= 10 ? n : null;
};

/** Ranking weights (SPEC "Admin screens and ranking"). */
export async function saveRankingWeights(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const admin = await requireAdmin();
  const keys = [
    "boost",
    "rating",
    "response",
    "cancellation",
    "distance",
  ] as const;
  const values = Object.fromEntries(keys.map((k) => [k, weight(formData, k)]));
  const errors = Object.fromEntries(
    keys.filter((k) => values[k] === null).map((k) => [k, "range"]),
  );
  if (Object.keys(errors).length > 0) return invalid(errors);
  if (keys.every((k) => values[k] === 0)) return invalid({ boost: "range" });
  const db = createAdminClient();
  return answer(
    await recorded(
      db,
      admin,
      { action: "saveRankingWeights", subject: "ranking", detail: values },
      async () => ({
        ok: changed(
          await db
            .from("ranking_settings")
            .update({
              ...(values as Record<(typeof keys)[number], number>),
              updated_at: now().toISOString(),
            })
            .eq("id", true)
            .select("id"),
        ),
      }),
    ),
  );
}

const STATION_LINES = [
  "BTS_SUKHUMVIT",
  "BTS_SILOM",
  "BTS_GOLD",
  "MRT_BLUE",
  "MRT_PURPLE",
  "MRT_YELLOW",
  "MRT_PINK",
  "ARL",
  "SRT_DARK_RED",
  "SRT_LIGHT_RED",
];

/** Adds (stationId null) or edits a BTS/MRT station. */
export async function saveStation(
  stationId: string | null,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const admin = await requireAdmin();
  const nameEn = String(formData.get("name_en") ?? "").trim();
  const nameTh = String(formData.get("name_th") ?? "").trim();
  const lines = formData
    .getAll("lines")
    .map(String)
    .filter((l) => STATION_LINES.includes(l));
  const lat = Number(formData.get("lat"));
  const lng = Number(formData.get("lng"));
  const errors: Record<string, string> = {};
  if (nameEn.length < 1 || nameEn.length > 80) errors.name_en = "required";
  if (nameTh.length > 80) errors.name_th = "tooLong";
  if (lines.length === 0) errors.lines = "required";
  // Roughly Thailand, to catch swapped or mistyped coordinates.
  if (!(lat > 5 && lat < 21)) errors.lat = "range";
  if (!(lng > 97 && lng < 106)) errors.lng = "range";
  if (Object.keys(errors).length > 0) return invalid(errors);
  const row = {
    name_en: nameEn,
    name_th: nameTh || null,
    lines,
    location: `SRID=4326;POINT(${lng} ${lat})`,
  };
  const db = createAdminClient();
  return answer(
    await recorded(
      db,
      admin,
      {
        action: "saveStation",
        subject: "station",
        subjectId: stationId,
        detail: { ...row, location: [lat, lng] },
      },
      async () => {
        const saved = await (stationId
          ? db.from("stations").update(row).eq("id", stationId).select("id")
          : db.from("stations").insert(row).select("id"));
        return { ok: changed(saved), subjectId: saved.data?.[0]?.id };
      },
    ),
  );
}

export async function setStationActive(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const admin = await requireAdmin();
  const active = formData.get("active") === "true";
  const db = createAdminClient();
  const stationId = id(formData);
  return answer(
    await recorded(
      db,
      admin,
      {
        action: "setStationActive",
        subject: "station",
        subjectId: stationId,
        detail: { active },
      },
      async () => ({
        ok: changed(
          await db
            .from("stations")
            .update({ active })
            .eq("id", stationId)
            .select("id"),
        ),
      }),
    ),
  );
}

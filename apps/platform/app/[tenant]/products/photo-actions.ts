"use server";

import { revalidatePath } from "next/cache";
import { saveProductPhoto } from "@mango/db/product-photos";
import { checkPhoto, type PhotoSize } from "@/lib/files/product-photo";
import { canManageFleet } from "@/lib/roles";
import { requireMembership } from "@/lib/session";

/**
 * A product's one photo. The browser makes it small and draws it anew
 * (lib/files/product-photo.ts); here it is checked again, because anybody can
 * send anything, and the database checks it once more. Each answers null, or
 * the word of Products.photo.refused that says what is wrong.
 */
export type PhotoTrouble = "not_allowed" | "not_a_photo" | "too_big" | "failed";

const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** Who asks, and for which product. */
async function asked(form: FormData): Promise<{ slug: string; id: string } | PhotoTrouble> {
  const slug = String(form.get("slug") ?? "");
  const id = String(form.get("id") ?? "");
  const { membership } = await requireMembership(slug);
  if (!canManageFleet(membership.role)) return "not_allowed";
  return uuid.test(id) ? { slug, id } : "failed";
}

async function save(
  { slug, id }: { slug: string; id: string },
  photo: Record<PhotoSize, Uint8Array> | null,
): Promise<PhotoTrouble | null> {
  const { error } = await saveProductPhoto(id, photo);
  if (error) return error.code === "42501" ? "not_allowed" : "failed";
  revalidatePath(`/${slug}/products`, "layout");
  return null;
}

export async function saveProductPhotoAction(form: FormData): Promise<PhotoTrouble | null> {
  const who = await asked(form);
  if (typeof who === "string") return who;
  const photo: Partial<Record<PhotoSize, Uint8Array>> = {};
  for (const size of ["small", "large"] as const) {
    const sent = form.get(size);
    if (!(sent instanceof Blob)) return "not_a_photo";
    const bytes = new Uint8Array(await sent.arrayBuffer());
    const wrong = checkPhoto(bytes, size);
    // Our own page never sends one with camera data.
    if (wrong) return wrong === "camera_data" ? "failed" : wrong;
    photo[size] = bytes;
  }
  return save(who, photo as Record<PhotoSize, Uint8Array>);
}

export async function removeProductPhotoAction(form: FormData): Promise<PhotoTrouble | null> {
  const who = await asked(form);
  return typeof who === "string" ? who : save(who, null);
}

import "server-only";
import { createClient } from "./platform-server";
import { createPublicClient } from "./public";
import { atMostOne } from "./rows";

/**
 * The photos of a shop's models: the one place in the code that reads them,
 * writes them and makes their address (neon-move-plan.md: public pictures get
 * a store of their own; until then they lie in platform.product_photos,
 * migration 20270101003920). To move them, change this file.
 *
 * A photo is two JPEGs, one for a list and one for a screen of its own, and
 * is named by its content (`version`): another photo has another address, so
 * an address may be kept for long.
 */
export type PhotoSize = "small" | "large";
export const PHOTO_SIZES: readonly PhotoSize[] = ["small", "large"];

type DbError = { code?: string; message: string };

/** The photo's public address. It works only while its model is on a page that is on. */
export const photoAddress = (shop: string, version: string, size: PhotoSize) =>
  `/book/${shop}/photo/${version}/${size}.jpg`;

/** The photo of one model, for the shop's own people; null: none. As the caller (RLS). */
export async function productPhoto(productId: string, size: PhotoSize): Promise<Uint8Array | null> {
  const supabase = await createClient();
  const read =
    size === "small"
      ? await atMostOne(supabase.from("product_photos").select("bytes:small").eq("product_id", productId))
      : await atMostOne(supabase.from("product_photos").select("bytes:large").eq("product_id", productId));
  if (read.error) throw Object.assign(new Error("product_photos failed"), { code: read.error.code });
  if (!read.data) return null;
  // A bytea arrives as "\\x" and hex digits. In any other dress the picture
  // would be a broken one: an error instead, which says nothing of the answer.
  const { bytes } = read.data as { bytes: unknown };
  if (typeof bytes !== "string" || !bytes.startsWith("\\x")) {
    throw new Error("product_photos: not the bytes of a photo");
  }
  return new Uint8Array(Buffer.from(bytes.slice(2), "hex"));
}

/** Saves the photo, or takes it away (null). As the caller: owners and managers. */
export async function saveProductPhoto(
  productId: string,
  photo: Record<PhotoSize, Uint8Array> | null,
): Promise<{ error: DbError | null }> {
  const text = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
  const supabase = await createClient();
  const { error } = await supabase.rpc("save_product_photo", {
    p_product_id: productId,
    // The generated types know no argument that may be null.
    p_small: (photo && text(photo.small)) as string,
    p_large: (photo && text(photo.large)) as string,
  });
  return { error };
}

type Reply = PromiseLike<{ data: unknown; error: DbError | null }>;
type PhotoDoor = { rpc(fn: "booking_page_photo", args: Record<string, string>): Reply };

/**
 * A photo for anyone, by its address; null: one answer for no such shop, a
 * page that is off, a hidden model, another shop's photo and no photo.
 * `secret`: what the booking page's doors check.
 */
export async function publicPhoto(
  { shop, version, size }: { shop: string; version: string; size: PhotoSize },
  { secret, door = createPublicClient() as unknown as PhotoDoor }: { secret: string; door?: PhotoDoor },
): Promise<Uint8Array | null> {
  const { data, error } = await door.rpc("booking_page_photo", {
    p_secret: secret,
    p_shop: shop,
    p_version: version,
    p_size: size,
  });
  // The code alone: nothing of what was sent.
  if (error) throw Object.assign(new Error("booking_page_photo failed"), { code: error.code });
  return typeof data === "string" ? new Uint8Array(Buffer.from(data, "base64")) : null;
}

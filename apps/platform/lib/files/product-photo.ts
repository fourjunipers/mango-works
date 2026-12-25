import { redraw, type Picture } from "./shrink";
import { carriesCameraData, sniff } from "./sniff";

/**
 * The photo of a model (one for each, on the shop's own booking page). Made
 * in the browser as the customers' documents are (shrink.ts): drawn anew, so
 * nothing a camera wrote is left. Two pictures are made of it, one for the
 * list and one for the second screen. The server checks both again by
 * checkPhoto(), and the database once more (20270101003920).
 */
export const PHOTO_LIMITS = { small: 20 * 1024, large: 100 * 1024 } as const;
export type PhotoSize = keyof typeof PHOTO_LIMITS;
/** The most a photo may measure on a side, in pixels. */
export const PHOTO_SIDE = 1200;

/** Tried in this order until the picture fits: [longest edge, JPEG quality]. */
const STEPS: Record<PhotoSize, readonly (readonly [number, number])[]> = {
  small: [[320, 0.75], [320, 0.6], [320, 0.45], [240, 0.5], [160, 0.5]],
  large: [[PHOTO_SIDE, 0.8], [PHOTO_SIDE, 0.65], [PHOTO_SIDE, 0.5], [960, 0.5], [720, 0.5], [480, 0.5]],
};

export type ProductPhoto =
  | { ok: true; small: Uint8Array; large: Uint8Array }
  | { ok: false; reason: "not_a_photo" | "too_big" | "cant_redraw" };

export async function shrinkProductPhoto(
  original: Uint8Array,
  decode: (bytes: Uint8Array) => Promise<Picture>,
): Promise<ProductPhoto> {
  const mime = sniff(original);
  if (!mime || mime === "application/pdf") return { ok: false, reason: "not_a_photo" };
  const large = await redraw(original, decode, STEPS.large, PHOTO_LIMITS.large);
  if (!large.ok) return large;
  const small = await redraw(original, decode, STEPS.small, PHOTO_LIMITS.small);
  return small.ok ? { ok: true, small: small.bytes, large: large.bytes } : small;
}

/**
 * How large a JPEG says it is, from its frame (FF C0 to CF, but for C4, C8
 * and CC, which are tables). Null: it doesn't say, says 0, or says it twice.
 */
function jpegSides(bytes: Uint8Array): [width: number, height: number] | null {
  let sides: [number, number] | null = null;
  let at = 2;
  // Segments up to the picture's data (DA): FF, a marker, two bytes of length.
  while (at + 4 <= bytes.length && bytes[at] === 0xff && bytes[at + 1] !== 0xda) {
    const marker = bytes[at + 1];
    const length = (bytes[at + 2] << 8) | bytes[at + 3];
    if (length < 2 || at + 2 + length > bytes.length) return null;
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      if (sides || length < 8) return null;
      sides = [(bytes[at + 7] << 8) | bytes[at + 8], (bytes[at + 5] << 8) | bytes[at + 6]];
    }
    at += 2 + length;
  }
  return sides && sides[0] > 0 && sides[1] > 0 ? sides : null;
}

/** What is wrong with a picture that was sent to us, or null. */
export function checkPhoto(bytes: Uint8Array, size: PhotoSize): "not_a_photo" | "too_big" | "camera_data" | null {
  if (sniff(bytes) !== "image/jpeg") return "not_a_photo";
  if (bytes.length > PHOTO_LIMITS[size]) return "too_big";
  if (carriesCameraData(bytes, "image/jpeg")) return "camera_data";
  const sides = jpegSides(bytes);
  if (!sides) return "not_a_photo";
  return Math.max(...sides) > PHOTO_SIDE ? "too_big" : null;
}

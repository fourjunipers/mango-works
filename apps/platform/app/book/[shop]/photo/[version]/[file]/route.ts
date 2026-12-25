import { publicPhoto } from "@mango/db/product-photos";
import { bookingPageConfig } from "@/lib/booking-page-config";
import { isShop } from "@/lib/booking-page-form";

/**
 * The photo of a model on a shop's booking page. Its address is its content
 * (photoAddress() in @mango/db/product-photos): another photo has another
 * address, so a browser may keep this one for a year. Only the customer's own
 * browser ("private"), never a store in between: a photo whose model is hidden
 * or whose page is switched off is not given out from that moment on.
 *
 * A stranger learns nothing: no such shop, a page that is off, a hidden
 * model, another shop's photo and no photo are one and the same bare 404.
 */
const SIZES: Partial<Record<string, "small" | "large">> = Object.assign(Object.create(null), {
  "small.jpg": "small",
  "large.jpg": "large",
});

const nothing = () => new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ shop: string; version: string; file: string }> },
) {
  const { shop, version, file } = await params;
  const config = bookingPageConfig();
  const size = SIZES[file];
  if (!config || !size || !isShop(shop) || !/^[0-9a-f]{64}$/.test(version)) return nothing();
  const bytes = await publicPhoto({ shop, version, size }, config);
  if (!bytes) return nothing();
  return new Response(bytes as Uint8Array<ArrayBuffer>, {
    headers: {
      "Content-Type": "image/jpeg",
      "Content-Length": String(bytes.length),
      "Cache-Control": "private, max-age=31536000, immutable",
    },
  });
}

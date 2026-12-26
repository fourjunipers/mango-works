import { publicPhoto } from "@mango/db/product-photos";
import { bookingPageConfig } from "@/lib/booking-page-config";
import { isShop } from "@/lib/booking-page-form";

/**
 * The photo of a model on a shop's booking page. Its address is its content
 * (photoAddress() in @mango/db/product-photos): another photo has another
 * address, so the customer's own browser may keep this one for a year. The
 * host's shared store may keep it for one hour (Mark, 25 Dec 2026), told by the
 * host's own header, which nothing else reads: so a photo whose model is
 * hidden or whose page is switched off can still be given out for up to an
 * hour, to somebody who has its address. A "not found" is stored nowhere.
 *
 * A stranger learns nothing: no such shop, a page that is off, a hidden
 * model, another shop's photo and no photo are one and the same bare 404.
 * So is the address with anything after a "?": the shared store would keep each
 * made-up ending as a copy of its own, and each would be one more read here.
 */
const SIZES: Partial<Record<string, "small" | "large">> = Object.assign(Object.create(null), {
  "small.jpg": "small",
  "large.jpg": "large",
});

const nothing = () =>
  new Response(null, {
    status: 404,
    headers: { "Cache-Control": "no-store", "Netlify-CDN-Cache-Control": "no-store" },
  });

export async function GET(
  request: Request,
  { params }: { params: Promise<{ shop: string; version: string; file: string }> },
) {
  if (new URL(request.url).search) return nothing();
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
      // Not "durable": a second store behind the first could make it longer than the hour.
      "Netlify-CDN-Cache-Control": "public, max-age=3600",
    },
  });
}

import { isCustomerLocale } from "@/i18n/config";
import { getShopById } from "@/lib/data";
import { rateLimited } from "@/lib/places-server";
import { publicTry } from "@/lib/public-tries";
import { clientAddressKey } from "@mango/core/client-address";

/**
 * Google rating and reviews for a live shop that linked its Google Business
 * Profile (SPEC "Google rating and reviews"). Fetched live from Places API
 * (New) on every call: Google's terms allow storing only the place ID, so
 * nothing here is cached. Asking for `reviews` bills the Enterprise +
 * Atmosphere SKU, so the page calls this only when the block scrolls into
 * view. Needs GOOGLE_PLACES_SERVER_KEY (server-only, restricted to Places API).
 *
 * Each call is a billed request, so they are counted over all servers
 * (lib/public-tries.ts): per address, and for all visitors together. Over a
 * limit the page shows no block, as when Google says no. Place search keeps
 * its own count in memory (lib/places-server.ts).
 */

const MINUTE = 60;
const DAY = 86_400;
const PER_ADDRESS_A_MINUTE = 10;
const PER_ADDRESS_A_DAY = 40;
const ALL_A_DAY = 300;

/** An address the page may link to or load: https and nothing else. */
const https = (uri: string | undefined) =>
  uri?.startsWith("https://") ? uri : null;

const FIELDS = "rating,userRatingCount,reviews,googleMapsUri";

type PlaceReview = {
  rating?: number;
  relativePublishTimeDescription?: string;
  text?: { text?: string; languageCode?: string };
  originalText?: { text?: string; languageCode?: string };
  authorAttribution?: { displayName?: string; uri?: string; photoUri?: string };
  googleMapsUri?: string;
};

export async function GET(
  request: Request,
  { params }: RouteContext<"/api/google-reviews/[shopId]">,
) {
  const key = process.env.GOOGLE_PLACES_SERVER_KEY;
  if (!key) return new Response(null, { status: 404 });
  const { shopId } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(shopId))
    return new Response(null, { status: 404 });

  const address = `google reviews ${clientAddressKey(request.headers)}`;
  if (
    !(await publicTry(`${address} minute`, PER_ADDRESS_A_MINUTE, MINUTE)) ||
    !(await publicTry(`${address} day`, PER_ADDRESS_A_DAY, DAY))
  )
    return rateLimited();

  const shop = await getShopById(shopId);
  if (!shop?.googlePlaceId) return new Response(null, { status: 404 });
  // The day's own number last: only a call that Google is asked for takes one.
  if (!(await publicTry("google reviews all day", ALL_A_DAY, DAY)))
    return rateLimited();

  const lang = new URL(request.url).searchParams.get("lang");
  const languageCode = isCustomerLocale(lang) ? lang : "en";
  const res = await fetch(
    `https://places.googleapis.com/v1/places/${encodeURIComponent(shop.googlePlaceId)}?languageCode=${languageCode}`,
    {
      headers: { "X-Goog-Api-Key": key, "X-Goog-FieldMask": FIELDS },
      cache: "no-store",
    },
  );
  if (!res.ok) return new Response(null, { status: 502 });
  const place = (await res.json()) as {
    rating?: number;
    userRatingCount?: number;
    googleMapsUri?: string;
    reviews?: PlaceReview[];
  };

  return Response.json(
    {
      rating: place.rating ?? null,
      count: place.userRatingCount ?? 0,
      mapsUri: https(place.googleMapsUri),
      reviews: (place.reviews ?? []).slice(0, 5).map((r) => ({
        rating: r.rating ?? null,
        when: r.relativePublishTimeDescription ?? "",
        text: r.text?.text ?? "",
        translated:
          !!r.originalText?.languageCode &&
          r.originalText.languageCode !== r.text?.languageCode,
        author: r.authorAttribution?.displayName ?? "",
        authorUri: https(r.authorAttribution?.uri),
        photo: https(r.authorAttribution?.photoUri),
        uri: https(r.googleMapsUri),
      })),
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}

import "server-only";
import { requireTab } from "./access";
import { getPlaces } from "./order-list-data";

/** A cash page's door: who may come in, and which location it is about. */
export async function cashPage(slug: string, place: unknown) {
  const { user, membership } = await requireTab(slug, "cash");
  const places = await getPlaces(membership.tenant.id);
  return {
    user,
    membership,
    places,
    // The shop's default location comes first.
    place: places.find((p) => p.id === place) ?? places[0],
  };
}

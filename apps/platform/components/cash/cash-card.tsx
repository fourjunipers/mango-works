import { createClient } from "@mango/db/platform-server";
import { getPeople } from "@/lib/cash-data";
import { loadCard } from "@/lib/cash-requests";
import { asCashDb } from "@/lib/cash-save";
import type { Role } from "@/lib/roles";
import { CashCardView } from "./cash-card-view";

/**
 * The Dashboard's cash card, for owners, managers and staff: the shop's
 * default location (`places` has it first), named when there are several.
 * Nothing at all for the other roles, and before the migrations.
 */
export async function CashCard({
  tenant,
  role,
  places,
}: {
  tenant: { id: string; slug: string };
  role: Role;
  places: { id: string; name: string }[];
}) {
  const place = places[0];
  const card = await loadCard(
    asCashDb(await createClient()),
    role,
    tenant.id,
    place,
  );
  if (!card) return null;
  const named = card.kind === "ready" && card.preview.closed_today;
  return (
    <CashCardView
      slug={tenant.slug}
      placeId={place.id}
      placeName={places.length > 1 ? place.name : null}
      card={card}
      people={named ? await getPeople(tenant.id).catch(() => []) : []}
    />
  );
}

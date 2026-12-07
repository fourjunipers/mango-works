import "server-only";
import { cache } from "react";
import { notFound, redirect } from "next/navigation";
import { getSessionUser } from "@mango/db/auth/server";
import { createClient } from "@mango/db/platform-server";
import type { Role } from "./roles";

export type TenantSummary = {
  id: string;
  name: string;
  slug: string;
  country: string;
  currency: string;
  locale: string;
  distanceUnit: "km" | "mi";
  /** The default location's time zone (time zones belong to locations). */
  timezone: string;
};

export type Membership = {
  id: string;
  role: Role;
  tenant: TenantSummary;
};

export type SessionUser = { id: string; email: string | undefined };

/**
 * The signed-in user, from the session's access token: a local check, with
 * no call to the sign-in provider on every page (@mango/db/auth/server).
 * RLS checks the same token on every query.
 */
export const getUser = cache(async (): Promise<SessionUser | null> => {
  const user = await getSessionUser();
  if (!user) return null;
  return { id: user.id, email: user.email ?? undefined };
});

/** The user's memberships with their tenants, by shop name. RLS limits rows to the user's tenants. */
export const getMemberships = cache(async (): Promise<Membership[]> => {
  const user = await getUser();
  if (!user) return [];
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("memberships")
    .select(
      "id, role, tenant:tenants!inner(id, name, slug, country, currency, locale, distance_unit, locations(timezone, is_default))",
    )
    .eq("user_id", user.id);
  if (error) throw error;
  return (data ?? [])
    .map((m) => {
      const { locations, distance_unit, ...tenant } = m.tenant;
      return {
        id: m.id,
        role: m.role,
        tenant: {
          ...tenant,
          distanceUnit:
            distance_unit === "mi" ? ("mi" as const) : ("km" as const),
          // Every tenant has a default location (the database enforces it).
          timezone:
            locations.find((l) => l.is_default)?.timezone ??
            locations[0]?.timezone ??
            "UTC",
        },
      };
    })
    .sort((a, b) => a.tenant.name.localeCompare(b.tenant.name));
});

/**
 * The signed-in user's membership in the tenant at `/[slug]`. Signed-out users
 * go to sign in; a tenant the user isn't in is a 404, so a slug doesn't reveal
 * whether a shop exists.
 */
export const requireMembership = cache(async (slug: string) => {
  const user = await getUser();
  if (!user) redirect(`/login?next=${encodeURIComponent(`/${slug}`)}`);
  const memberships = await getMemberships();
  const membership = memberships.find((m) => m.tenant.slug === slug);
  if (!membership) notFound();
  return { user, membership, memberships };
});

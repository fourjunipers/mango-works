import type { Role } from "@/lib/roles";

type Shop = { id: string; slug: string; timezone: string };

/** The Dashboard's sales. Not built yet. */
export function SalesCard({ tenant, role }: { tenant: Shop; role: Role }) {
  void [tenant, role];
  return null;
}

export async function SalesCardFigures({ tenant }: { tenant: Shop }) {
  void tenant;
  return null;
}

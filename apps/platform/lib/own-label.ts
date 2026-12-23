import "server-only";
import { getTranslations } from "next-intl/server";
import { memberName } from "./member-name";
import type { SessionUser } from "./session";
import { teamIfQuick } from "./team-if-quick";

/**
 * What the shop's own screens call the signed-in member: their email, and
 * for someone with none (a LINE sign-in can have none) what the Team page
 * calls them. Only then is the team read, and when that fails or is slow
 * they are "No name yet": every page of the shop shows this.
 */
export async function ownLabel(
  user: SessionUser,
  tenantId: string,
): Promise<string> {
  const email = user.email?.trim();
  if (email) return email;
  const own = (await teamIfQuick(tenantId))?.find((m) => m.user_id === user.id);
  return (own && memberName(own)) || (await getTranslations("Team"))("noName");
}

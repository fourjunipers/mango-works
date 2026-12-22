import "server-only";
import { getMemberNames } from "./fleet-data";
import type { SessionUser } from "./session";

/**
 * What the shop's own screens call the signed-in member: their email, and
 * for someone with none (a LINE sign-in can have none) what the Team page
 * calls them. Only then is the team read.
 */
export async function ownLabel(
  user: SessionUser,
  tenantId: string,
): Promise<string> {
  return (
    user.email?.trim() || ((await getMemberNames(tenantId)).get(user.id) ?? "")
  );
}

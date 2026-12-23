import "server-only";
import { createClient } from "@mango/db/platform-server";
import type { Role } from "./roles";
import {
  makeErrorProblem,
  readList,
  readMade,
  readWithdrawn,
  type InvitationList,
  type InviteProblem,
  type MadeLink,
  type WithdrawAnswer,
} from "./team-invitations";

/**
 * The Team page's three database calls for invitation links. Whether the
 * caller may, the database decides. A failure is logged by nobody here: an
 * error's text or an answer must never be written down, it could hold a token.
 */

/** The shop's links, or null when they can't be read: the team itself still shows. */
export async function listInvitations(
  tenantId: string,
  locale: string,
): Promise<InvitationList | null> {
  const db = await createClient();
  const { data, error } = await db.rpc("list_team_invitations", {
    p_tenant_id: tenantId,
  });
  return error ? null : readList(data, locale);
}

export async function createInvitation(
  tenantId: string,
  { role, note, replaces }: { role: Role; note?: string; replaces?: string },
  origin: string,
  locale: string,
): Promise<{ made: MadeLink } | { problem: InviteProblem }> {
  const db = await createClient();
  const { data, error } = await db.rpc("create_team_invitation", {
    p_tenant_id: tenantId,
    p_role: role,
    p_note: note,
    p_replaces: replaces,
  });
  if (error) return { problem: makeErrorProblem(error) };
  return readMade(data, origin, locale);
}

export async function withdrawInvitation(
  invitationId: string,
): Promise<WithdrawAnswer> {
  const db = await createClient();
  const { data, error } = await db.rpc("withdraw_team_invitation", {
    p_invitation_id: invitationId,
  });
  if (error)
    return {
      problem: error.code === "42501" ? "errorNotAllowed" : "errorGeneric",
    };
  return readWithdrawn(data);
}

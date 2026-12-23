/**
 * Shared by the team invitation tests (platform.team_invitations).
 *
 * A link's token is a secret, in a test's output too. So: no token in an
 * expect() or in a statement's text (a failure would print it); tell()
 * drops it from an answer, holds() answers yes or no, and withToken() hands
 * it to a psql session through a setting.
 */
import type { Role } from "@/lib/roles";
import { serviceClient, sqlValue, type Db, type TestTenant, type TestUser } from "./helpers";

type Json = Record<string, unknown>;

/** The rpc client by name: the answers are JSON. */
async function call(db: Db, name: string, args: Json): Promise<Json> {
  const { data, error } = await db.rpc(name as never, args as never);
  if (error) throw Object.assign(new Error(`${name}: ${error.code} ${error.message}`), { code: error.code });
  return data as unknown as Json;
}

export type Link = { id: string; token: string; lastDay: string };

/** create_team_invitation()'s answer without the token; `token` is apart. */
export async function invite(
  by: { db: Db },
  shopId: string,
  role: string | null,
  more: { note?: string; replaces?: string } = {},
): Promise<{ answer: Json; link: Link }> {
  const { token, ...answer } = await call(by.db, "create_team_invitation", {
    p_tenant_id: shopId,
    p_role: role,
    ...(more.note === undefined ? {} : { p_note: more.note }),
    ...(more.replaces === undefined ? {} : { p_replaces: more.replaces }),
  });
  return {
    answer,
    link: {
      id: String(answer.invitation_id),
      token: String(token),
      lastDay: String(answer.last_day),
    },
  };
}

/** A link that must be made. */
export async function linkFrom(
  by: { db: Db },
  shopId: string,
  role = "staff",
  more: { note?: string; replaces?: string } = {},
): Promise<Link> {
  const { answer, link } = await invite(by, shopId, role, more);
  if (answer.ok !== true) throw new Error(`No link: ${JSON.stringify(answer)}`);
  return link;
}

export const withdraw = (by: { db: Db }, id: string) =>
  call(by.db, "withdraw_team_invitation", { p_invitation_id: id });

export type Listed = {
  ok: boolean;
  reason?: string;
  open: (Json & { id: string })[];
  used: (Json & { id: string })[];
};
export const list = async (by: { db: Db }, shopId: string) =>
  (await call(by.db, "list_team_invitations", { p_tenant_id: shopId })) as unknown as Listed;

export const check = (who: { db: Db }, token: string | null) =>
  call(who.db, "check_team_invitation", { p_token: token });

export const accept = (
  who: TestUser,
  link: { id: string | null; token: string | null },
  userId: string | null = who.id,
) =>
  call(who.db, "accept_team_invitation", {
    p_token: link.token,
    p_invitation_id: link.id,
    p_user_id: userId,
  });

/** Whether `text` holds the secret, or its hash in hex: never print either. */
export const holds = (text: string, link: Link): boolean =>
  text.includes(link.token) ||
  text.toLowerCase().includes(
    sqlValue(
      `select encode(token_hash, 'hex') from platform.team_invitations where id = '${link.id}';`,
    ),
  );

/** `role|accepted|withdrawn|note` of a link's row. */
export const rowOf = (id: string) =>
  sqlValue(
    `select role || '|' || (accepted_at is not null) || '|' || (withdrawn_at is not null) || '|' || coalesce(note, '-')
     from platform.team_invitations where id = '${id}';`,
  );

/** team_invitation_state() of a link: for anyone, or for one person; now, or at an instant. */
export const stateOf = (id: string, userId?: string, at?: string) =>
  sqlValue(
    `select platform_private.team_invitation_state(i, ${userId ? `'${userId}'` : "null"}, ${at ? `timestamptz '${at}'` : "clock_timestamp()"})
     from platform.team_invitations i where id = '${id}';`,
  );

/** Moves a link's whole life back, as if it had been made that much earlier. */
export const age = (id: string, by: string) =>
  sqlValue(
    `update platform.team_invitations
     set created_at = created_at - interval '${by}', expires_at = expires_at - interval '${by}',
       accepted_at = accepted_at - interval '${by}'
     where id = '${id}';`,
  );

export const roleIn = (shopId: string, userId: string) =>
  sqlValue(
    `select coalesce(string_agg(role::text, ','), 'none') from platform.memberships
     where tenant_id = '${shopId}' and user_id = '${userId}';`,
  );

/** Puts someone on the team, as the server, and answers the membership's id. */
export async function join(shop: TestTenant, user: TestUser, role: Role): Promise<string> {
  const { error } = await serviceClient()
    .from("memberships")
    .insert({ tenant_id: shop.id, user_id: user.id, role });
  if (error) throw error;
  return membershipOf(shop.id, user.id);
}

export const membershipOf = (shopId: string, userId: string) =>
  sqlValue(
    `select id from platform.memberships where tenant_id = '${shopId}' and user_id = '${userId}';`,
  );

/** The two team changes, through their functions, as `by`. */
export async function setRole(by: { db: Db }, membershipId: string, role: Role) {
  const { error } = await by.db.rpc("set_member_role", {
    p_membership_id: membershipId,
    p_role: role,
  });
  if (error) throw new Error(`${error.code} ${error.message}`);
}
export async function remove(by: { db: Db }, membershipId: string) {
  const { error } = await by.db.rpc("remove_member", { p_membership_id: membershipId });
  if (error) throw new Error(`${error.code} ${error.message}`);
}

// ------------------------------------------------------------ in psql, for races

export const actingAs = (userId: string) =>
  `do $$ begin perform set_config('request.jwt.claims', '${JSON.stringify({ sub: userId, role: "authenticated" })}', true); end $$; set local role authenticated;`;

/** Accepting in a psql session: the statement that waits carries only the marker. */
export const acceptSql = (link: Link, userId: string, marker: string) =>
  [
    `do $$ begin perform set_config('mw.link', '${link.token}', true); end $$;`,
    `select platform.accept_team_invitation(current_setting('mw.link'), '${link.id}', '${userId}') /* ${marker} */;`,
  ].join("\n");

/** The JSON answers a session printed. */
export const answers = (out: string) =>
  out
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line) as Json);

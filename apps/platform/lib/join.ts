import { z } from "zod";
import { raisedReason, type DbError } from "./db-errors";
import { roles, type Role } from "./roles";

/**
 * The rules of the invitation page (/join). The link's token is a secret: it
 * goes from the address (lib/join-address.ts) into a cookie only the server
 * reads, and from there into the body of a database call. Never into a path,
 * a query, a log line or an answer.
 */

export const JOIN_PATH = "/join";
export const joinCookie = "mw-join-token";

/** 32 random bytes in hex, as create_team_invitation() gives them. */
export const isJoinToken = (value: unknown): value is string =>
  typeof value === "string" && value.length === 64 && /^[0-9a-f]+$/.test(value);

/**
 * `proto` is x-forwarded-proto. Secure unless the page came over plain http
 * (a build on this machine), where a browser may drop a Secure cookie.
 */
export function joinCookieOptions(proto: string | null) {
  return {
    path: JOIN_PATH,
    maxAge: 60 * 60,
    httpOnly: true,
    sameSite: "lax",
    secure: proto?.split(",", 1)[0].trim() !== "http",
  } as const;
}

/** What check_team_invitation() and accept_team_invitation() answer, as the page uses it. */
export type JoinAnswer = {
  /** The person's own name or email, or null. */
  you: string | null;
} & (
  | {
      state: "open";
      userId: string;
      invitationId: string;
      shop: string;
      role: Role;
    }
  | { state: "already_member" | "joined"; shop: string; slug: string }
  /** no_longer: withdrawn, dead or unknown. The page doesn't say which. */
  | { state: "expired" | "used" | "no_longer" | "changed" | "not_allowed" }
);

const you = z
  .string()
  .nullish()
  .transform((name) => name || null);

const answers = z.discriminatedUnion("state", [
  z
    .object({
      state: z.literal("open"),
      you,
      user_id: z.uuid(),
      invitation_id: z.uuid(),
      shop: z.string(),
      role: z.enum(roles),
    })
    .transform(({ user_id, invitation_id, ...rest }) => ({
      ...rest,
      userId: user_id,
      invitationId: invitation_id,
    })),
  z.object({
    state: z.enum(["already_member", "joined"]),
    you,
    shop: z.string(),
    slug: z.string().min(1),
  }),
  z.object({
    state: z.enum(["expired", "used", "changed", "not_allowed"]),
    you,
  }),
  z
    .object({ state: z.enum(["withdrawn", "dead", "not_found"]), you })
    .transform((answer) => ({ ...answer, state: "no_longer" as const })),
]);

/** The answer, or null for one that can't be read: never taken as good. */
export function readAnswer(data: unknown): JoinAnswer | null {
  return answers.safeParse(data).data ?? null;
}

/** Why the page can't go on, and the words for it (whole message keys). */
export const problemWords = {
  signInAgain: "Team.errorSignInAgain",
  notAllowed: "Team.errorNotAllowed",
  generic: "Team.errorGeneric",
  cannotJoin: "Join.cannotJoin",
  changed: "Join.changed",
  openAgain: "Join.openAgain",
} as const;
export type JoinProblem = keyof typeof problemWords;

/** A disabled person, refused by the membership's own guard. */
export const JOIN_REASONS = { user_disabled: ["42501"] } as const;

/** A database error as the page's problem; a lock's wait that ran out is "try again" too. */
export function joinErrorProblem(error: DbError): JoinProblem {
  if (raisedReason(error, JOIN_REASONS)) return "cannotJoin";
  return error?.code === "42501" ? "notAllowed" : "generic";
}

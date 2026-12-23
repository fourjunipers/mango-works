import { z } from "zod";
import type { DbError } from "./db-errors";
import { roles, type Role } from "./roles";
import { JOIN_PATH } from "./join";
import { formatCalendarDate } from "./shop-time";

/**
 * The rules of the Team page's invitation links. The database decides who may
 * invite whom (platform.create_team_invitation() and its siblings); this reads
 * its answers and picks the words. A link's token is a secret: it stands after
 * the # of the link and nowhere else, and is shown once, when it is made.
 */

/** Words for a refusal, as keys of the Team texts. */
export type InviteProblem =
  | "errorNotAllowed"
  | "errorSignInAgain"
  | "errorGeneric"
  | "invite.noteTooLong"
  | "invite.limitReached"
  | "invite.notOpen"
  | "invite.noAddress"
  | "invite.noMainLocation"
  /** No answer came, so nobody knows whether a link was made. */
  | "invite.maybeMade";

/** A link still open, as the list shows it. Never its token: nobody has it any more. */
export type OpenLink = {
  id: string;
  role: Role;
  note: string | null;
  until: string;
  canWithdraw: boolean;
};
/** A link used in the last 7 days. `name` is null for somebody with none to show. */
export type UsedLink = { id: string; name: string | null; note: string | null };
export type InvitationList = { open: OpenLink[]; used: UsedLink[] };

export type MadeLink = { id: string; link: string; until: string };

const text = z
  .string()
  .nullish()
  .transform((value) => value?.trim() || null);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const listAnswer = z.object({
  ok: z.literal(true),
  open: z.array(
    z.object({
      id: z.uuid(),
      role: z.enum(roles),
      note: text,
      last_day: day,
      can_withdraw: z.boolean(),
    }),
  ),
  used: z.array(z.object({ id: z.uuid(), note: text, used_by: text })),
});

const madeAnswer = z.object({
  ok: z.literal(true),
  invitation_id: z.uuid(),
  last_day: day,
  token: z.string().regex(/^[0-9a-f]{64}$/),
});

/** "Monday 28 December", "วันจันทร์ที่ 28 ธันวาคม": the link's last day, already in the shop's zone. */
export function lastDayLabel(lastDay: string, locale: string): string {
  const [year, month, date] = lastDay.split("-").map(Number);
  return formatCalendarDate(
    { year, month, day: date },
    locale === "en" ? "en-GB" : locale,
  );
}

/** The link as it is sent. LINE opens it in the phone's own browser; the token is after the #. */
export const joinLink = (origin: string, token: string) =>
  `${origin}${JOIN_PATH}?openExternalBrowser=1#${token}`;

/** list_team_invitations()'s answer, or null for one that can't be read. */
export function readList(data: unknown, locale: string): InvitationList | null {
  const read = listAnswer.safeParse(data).data;
  if (!read) return null;
  return {
    open: read.open.map((link) => ({
      id: link.id,
      role: link.role,
      note: link.note,
      until: lastDayLabel(link.last_day, locale),
      canWithdraw: link.can_withdraw,
    })),
    used: read.used.map((link) => ({
      id: link.id,
      name: link.used_by,
      note: link.note,
    })),
  };
}

const makeRefusals: Record<string, InviteProblem> = {
  not_allowed: "errorNotAllowed",
  role_not_allowed: "errorNotAllowed",
  replaced_role_not_allowed: "errorNotAllowed",
  note_too_long: "invite.noteTooLong",
  limit_reached: "invite.limitReached",
  replaced_not_found: "invite.notOpen",
  replaced_not_open: "invite.notOpen",
  no_default_location: "invite.noMainLocation",
};

const reasonOf = (data: unknown) =>
  z.object({ ok: z.literal(false), reason: z.string() }).safeParse(data).data
    ?.reason;

/** create_team_invitation()'s answer. One that can't be read may still have made a link. */
export function readMade(
  data: unknown,
  origin: string,
  locale: string,
): { made: MadeLink } | { problem: InviteProblem } {
  const made = madeAnswer.safeParse(data).data;
  if (made)
    return {
      made: {
        id: made.invitation_id,
        link: joinLink(origin, made.token),
        until: lastDayLabel(made.last_day, locale),
      },
    };
  const reason = reasonOf(data);
  if (reason === undefined) return { problem: "invite.maybeMade" };
  return {
    problem: Object.hasOwn(makeRefusals, reason)
      ? makeRefusals[reason]
      : "errorGeneric",
  };
}

/**
 * Codes with which Postgres has undone the whole call: not allowed, a lock or
 * a statement that ran too long, a deadlock, bad data or a broken rule. After
 * anything else (no code, a dropped connection) the link may be there.
 */
const UNDONE = /^(42501|55P03|57014|40P01|40001|2[23].{3}|P0.{3})$/;

export function makeErrorProblem(error: DbError): InviteProblem {
  if (error?.code === "42501") return "errorNotAllowed";
  return UNDONE.test(error?.code ?? "") ? "errorGeneric" : "invite.maybeMade";
}

export type WithdrawAnswer =
  { ok: true } | { problem: InviteProblem } | { usedBy: string | null };

/** withdraw_team_invitation()'s answer. Withdrawing twice does no harm, so an unread one is "try again". */
export function readWithdrawn(data: unknown): WithdrawAnswer {
  if (z.object({ ok: z.literal(true) }).safeParse(data).success)
    return { ok: true };
  const reason = reasonOf(data);
  if (reason === "used")
    return { usedBy: z.object({ used_by: text }).parse(data).used_by };
  if (reason === "not_found" || reason === "role_not_allowed")
    return { problem: "errorNotAllowed" };
  return { problem: "errorGeneric" };
}

/**
 * Whether `to` is a higher role than `from`, in the order the Team page lists
 * them; null takes them off the team. `from` is the role on the page, which
 * may be old: only a clearly higher role is no reason for the reminder.
 */
export const isHigherRole = (from: Role, to: Role | null) =>
  to !== null && roles.indexOf(to) < roles.indexOf(from);

/**
 * Whether a link still shown is used, withdrawn or replaced by now. `before`
 * is the list there was when the link was made: it can't have it yet. A list
 * that couldn't be read says nothing.
 */
export const linkIsGone = (
  id: string,
  list: InvitationList | null,
  before: InvitationList | null,
) =>
  list !== null && list !== before && !list.open.some((link) => link.id === id);

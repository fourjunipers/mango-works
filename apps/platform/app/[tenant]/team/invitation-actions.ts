"use server";

import { revalidatePath } from "next/cache";
import { getLocale } from "next-intl/server";
import { z } from "zod";
import { mustSignInAgain } from "@/lib/fresh-session";
import { siteOrigin } from "@/lib/qr";
import { roles } from "@/lib/roles";
import { requireMembership } from "@/lib/session";
import type {
  InviteProblem,
  MadeLink,
  WithdrawAnswer,
} from "@/lib/team-invitations";
import {
  createInvitation,
  withdrawInvitation,
} from "@/lib/team-invitations-data";

export type MakeResult = { made: MadeLink } | { problem: InviteProblem };

// Every role parses, owner too: who may give which, the database says.
const wanted = z.object({
  slug: z.string().min(1),
  role: z.enum(roles),
  note: z.string().optional(),
  replaces: z.uuid().optional(),
});

/**
 * Makes an invitation link, or a new one in place of `replaces`. It decides
 * who gets access, so the sign-in provider is asked for a fresh session
 * first, before any database call (neon-move-plan.md §8b.5). The link is in
 * this one answer and nowhere else. Call it with a FormData and never through
 * useActionState, which would send the last answer, link included, back with
 * the next press.
 */
export async function makeLink(formData: FormData): Promise<MakeResult> {
  const parsed = wanted.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { problem: "errorGeneric" };
  const { slug, ...link } = parsed.data;

  const signIn = await mustSignInAgain();
  if (signIn)
    return {
      problem: signIn === "unavailable" ? "errorGeneric" : "errorSignInAgain",
    };

  const { membership } = await requireMembership(slug);
  // Before the link is made: one that can't be shown would be lost.
  const origin = await siteOrigin();
  if (!origin) return { problem: "invite.noAddress" };
  const result = await createInvitation(
    membership.tenant.id,
    link,
    origin,
    await getLocale(),
  );
  // After a refusal too: the list on screen may be why.
  revalidatePath(`/${slug}/team`);
  return result;
}

const taken = z.object({ slug: z.string().min(1), invitation: z.uuid() });

/** Withdraws a link that is still open. It asks for a fresh session first, as above. */
export async function withdrawLink(
  formData: FormData,
): Promise<WithdrawAnswer> {
  const parsed = taken.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { problem: "errorGeneric" };
  const { slug, invitation } = parsed.data;

  const signIn = await mustSignInAgain();
  if (signIn)
    return {
      problem: signIn === "unavailable" ? "errorGeneric" : "errorSignInAgain",
    };

  await requireMembership(slug);
  const answer = await withdrawInvitation(invitation);
  revalidatePath(`/${slug}/team`);
  return answer;
}

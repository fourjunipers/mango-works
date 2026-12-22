"use server";

import { revalidatePath } from "next/cache";
import { memberChangeErrorKey } from "@/lib/team-errors";
import { z } from "zod";
import { roles } from "@/lib/roles";
import { requireMembership } from "@/lib/session";
import {
  FreshSessionRequired,
  requireFreshSession,
} from "@mango/db/auth/server";
import { createClient } from "@mango/db/platform-server";

export type TeamActionState = {
  error?:
    "errorLastOwner" | "errorNotAllowed" | "errorSignInAgain" | "errorGeneric";
  ok?: boolean;
};

const input = z.object({
  slug: z.string().min(1),
  membershipId: z.uuid(),
  intent: z.enum(["role", "remove"]),
  role: z.enum(roles).optional(),
});

/**
 * Changes a member's role or removes them. The database functions decide who
 * may do what (platform_private.assert_can_change); this maps their answer to
 * a message. It changes who has access, so the sign-in provider is asked for
 * a fresh session first, before any database call (neon-move-plan.md §8b.5).
 */
export async function changeMember(
  _prev: TeamActionState,
  formData: FormData,
): Promise<TeamActionState> {
  const parsed = input.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: "errorGeneric" };
  const { slug, membershipId, intent, role } = parsed.data;

  try {
    await requireFreshSession();
  } catch (error) {
    if (error instanceof FreshSessionRequired)
      return { error: "errorSignInAgain" };
    throw error;
  }

  await requireMembership(slug);
  const supabase = await createClient();
  const { error } =
    intent === "remove"
      ? await supabase.rpc("remove_member", { p_membership_id: membershipId })
      : role
        ? await supabase.rpc("set_member_role", {
            p_membership_id: membershipId,
            p_role: role,
          })
        : { error: { code: "invalid", message: "" } };

  if (error) return { error: memberChangeErrorKey(error) };
  revalidatePath(`/${slug}`, "layout");
  return { ok: true };
}

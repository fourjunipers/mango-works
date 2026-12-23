"use server";

import { revalidatePath } from "next/cache";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { mustSignInAgain } from "@/lib/fresh-session";
import {
  isJoinToken,
  JOIN_PATH,
  joinCookie,
  joinCookieOptions,
  type JoinAnswer,
  type JoinProblem,
} from "@/lib/join";
import { acceptInvitation } from "@/lib/join-data";

/**
 * Keeps the token the browser read from the address in its cookie. Not ok:
 * it is no token (a link cut short), and an earlier invitation's cookie goes
 * too, so that one is never shown in its place. It comes in a FormData, never
 * as a plain argument: `next dev` prints those in its log.
 */
export async function keepLink(formData: FormData): Promise<{ ok: boolean }> {
  const token = formData.get("token");
  const jar = await cookies();
  if (!isJoinToken(token)) {
    jar.delete({ name: joinCookie, path: JOIN_PATH });
    return { ok: false };
  }
  const proto = (await headers()).get("x-forwarded-proto");
  jar.set(joinCookie, token, joinCookieOptions(proto));
  return { ok: true };
}

export type JoinResult = { problem: JoinProblem } | { answer: JoinAnswer };

const shown = z.object({ invitation: z.uuid(), user: z.uuid() });

/**
 * Joins the shop with the invitation the person was shown, then opens it. It
 * changes who has access, so the sign-in provider is asked for a fresh
 * session first, before any database call (neon-move-plan.md §8b.5).
 */
export async function joinShop(formData: FormData): Promise<JoinResult> {
  const jar = await cookies();
  const token = jar.get(joinCookie)?.value;
  if (!isJoinToken(token)) return { problem: "openAgain" };
  const parsed = shown.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { problem: "generic" };

  const signIn = await mustSignInAgain();
  if (signIn)
    return { problem: signIn === "unavailable" ? "generic" : "signInAgain" };

  const { invitation, user } = parsed.data;
  const asked = await acceptInvitation(token, invitation, user);
  if ("problem" in asked) return asked;

  const { answer } = asked;
  if (answer.state === "not_allowed") return { problem: "signInAgain" };
  if (answer.state === "changed") {
    // Another account, or a link opened in another tab: show that one.
    revalidatePath(JOIN_PATH);
    return { problem: "changed" };
  }
  if (answer.state === "joined") {
    jar.delete({ name: joinCookie, path: JOIN_PATH });
    redirect(`/${answer.slug}`);
  }
  return { answer };
}

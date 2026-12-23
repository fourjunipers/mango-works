/**
 * What both providers' sign-out share when it could not be confirmed: this
 * app's own session cookies are cleared all the same, and one line is
 * logged, holding a code and nothing else.
 */
import { cookies } from "next/headers";
import type { SignOutResult } from "./types";

type CookieOptions = {
  path: string;
  sameSite: "lax";
  httpOnly: boolean;
  secure?: boolean;
};

/** The session cookies of one provider: which names, and how each was set. */
export type OwnCookies = {
  isOwn: (name: string) => boolean;
  options: (name: string) => CookieOptions;
};

/** An error's code: Supabase's `code`, or Better Auth's in the body. */
export function errorCode(error: unknown): string | null {
  const e = error as { code?: unknown; body?: { code?: unknown } } | null;
  const code = e?.body?.code ?? e?.code;
  return typeof code === "string" ? code : null;
}

/** Only a plain identifier is logged; anything else could hold more. */
const PLAIN = /^[A-Za-z0-9_]{1,40}$/;

export async function signOutNotConfirmed(
  code: string | null,
  own: OwnCookies | null,
): Promise<SignOutResult> {
  console.error(
    `auth: sign-out not confirmed (${code && PLAIN.test(code) ? code : "unknown"})`,
  );
  if (own) {
    const jar = await cookies();
    // Next.js's store shows what this request has set already, so a token the
    // provider renewed on the way is cleared too.
    for (const { name } of jar.getAll())
      if (own.isOwn(name))
        jar.set(name, "", { ...own.options(name), maxAge: 0 });
  }
  return { ok: false };
}

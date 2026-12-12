/**
 * The placeholder address of a LINE user with no email (neon-move-plan.md
 * §8b.9 row 4.5; T5). Better Auth's user table needs an email, and its LINE
 * provider refuses a user without one (email_not_found), so such a user gets
 * an address built from LINE's sub under the reserved .invalid domain
 * (RFC 2606): it can never receive mail and never belongs to anyone.
 *
 * Ours stores null for it (platform_private.link_user, migration
 * 20261221000100, which treats an address ending in ".invalid" or "@invalid"
 * the same way); the helper's user has none (server-paths.ts). Such an
 * address is refused at every route that takes one from a visitor, and no
 * mail is ever sent to one (instance.ts, mail.ts).
 */

/** The placeholder for a LINE sub (lower case, as Better Auth stores emails). */
export function linePlaceholderEmail(sub: string): string {
  return `${sub.toLowerCase()}@line.invalid`;
}

/**
 * True for an address under the reserved .invalid domain (the domain itself
 * or any name below it), in any case, a trailing dot allowed: the same rule
 * as link_user's.
 */
export function isPlaceholderEmail(email: string | null | undefined): boolean {
  if (typeof email !== "string") return false;
  const domain = email.trim().toLowerCase().replace(/\.$/, "").split("@").at(-1) ?? "";
  return email.includes("@") && (domain === "invalid" || domain.endsWith(".invalid"));
}

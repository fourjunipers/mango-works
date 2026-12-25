/**
 * The demo's platform admin, who approves catalog requests. The account has a
 * password of its own, DEMO_ADMIN_PASSWORD, because the other demo users'
 * password is shared with everybody who tries the demo.
 */
export const ADMIN_EMAIL = "admin@mangoworks.demo.test";

/** The password to use; null: none is set, so the demo has no admin. */
export function adminPassword(
  value: string | undefined,
  shared: string,
): { password: string | null } | { problem: string } {
  if (!value) return { password: null };
  if (value.length < 16)
    return { problem: "DEMO_ADMIN_PASSWORD needs 16 characters or more" };
  if (value === shared)
    return { problem: "DEMO_ADMIN_PASSWORD must not be DEMO_PASSWORD" };
  return { password: value };
}

/**
 * Makes the admin, or sets the password on the account there is. With no
 * password it makes none, and an account from before is an admin no longer.
 * Answers whether the demo has an admin.
 */
export async function seedPlatformAdmin(
  password: string | null,
  using: {
    existing: string | undefined;
    putUser(password: string, existing: string | undefined): Promise<string>;
    allow(id: string): Promise<void>;
    remove(id: string): Promise<void>;
  },
): Promise<boolean> {
  if (password === null) {
    if (using.existing) await using.remove(using.existing);
    return false;
  }
  await using.allow(await using.putUser(password, using.existing));
  return true;
}

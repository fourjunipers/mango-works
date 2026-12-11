import "server-only";
import { cache } from "react";
import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";
import { getSessionUser } from "@mango/db/auth/server";
import { onBetterAuth } from "@mango/db/auth/switch";
import { createClient } from "@mango/db/server";
import { isAdminEmail, parseAdminEmails } from "./admin-emails";
import { removeAdminRole } from "./sync-role";
import { exactlyOne } from "@mango/db/rows";

/**
 * Data access layer for the signed-in user. Every read here touches cookies,
 * so callers must render inside a <Suspense> boundary (Cache Components).
 */

export type CurrentUser = { id: string; email: string | null };

export const getCurrentUser = cache(async (): Promise<CurrentUser | null> => {
  // Session checks compare token expiry with the clock, so they must run per
  // request, never in a prerender (Next.js rejects Date.now() there).
  await connection();
  return getSessionUser();
});

/** The signed-in user, or a redirect to /login that comes back to `next`. */
export async function requireUser(next: string): Promise<CurrentUser> {
  const user = await getCurrentUser();
  if (!user) redirect(`/login?next=${encodeURIComponent(next)}`);
  return user;
}

export const getMyProfile = cache(async () => {
  const user = await getCurrentUser();
  if (!user) return null;
  const supabase = await createClient();
  const { data } = await exactlyOne(
    supabase
      .from("profiles")
      .select("id, role, name, email, whatsapp, language, notify_channels")
      .eq("id", user.id),
  );
  return data;
});

/**
 * Admin pages: anyone without the admin role gets a 404, not a hint.
 * Call this in every admin page and action, not only the layout: Next.js
 * renders a page in parallel with its layout, so a layout check alone does not
 * stop the page's code (and its service-role queries) from running.
 *
 * The role on the profile is written at sign-in (sync-role.ts), so by itself
 * it would keep someone an admin for as long as their session lasts. Every
 * call here therefore reads ADMIN_EMAILS again: an admin whose email is no
 * longer listed gets the 404 and loses the role on the spot.
 *
 * With Better Auth (the switch on, Neon step 4.4) the role is set by the
 * session hook, which never fails a sign-in, so a removal there may not have
 * happened: the 404 here does not depend on the removal. A removal that
 * fails is logged with its code and the answer is still the 404. With the
 * switch off, exactly as before.
 */
export async function requireAdmin() {
  const user = await requireUser("/admin");
  const profile = await getMyProfile();
  if (profile?.role !== "admin") notFound();
  if (!isAdminEmail(user.email, parseAdminEmails(process.env.ADMIN_EMAILS))) {
    if (onBetterAuth()) {
      try {
        await removeAdminRole(user.id);
      } catch (error) {
        const code = (error as { code?: unknown } | null)?.code;
        console.error(
          `requireAdmin: admin role removal failed (${typeof code === "string" && /^[A-Za-z0-9_]{1,40}$/.test(code) ? code : "unknown"})`,
        );
      }
    } else {
      await removeAdminRole(user.id);
    }
    notFound();
  }
  return profile;
}

/** Shops the signed-in user belongs to, owner memberships first. */
export const getMyShops = cache(async () => {
  const user = await getCurrentUser();
  if (!user) return [];
  const supabase = await createClient();
  const { data } = await supabase
    .from("shop_members")
    .select("role, shop:shops (id, name, slug, status)")
    .eq("user_id", user.id)
    .order("role");
  return (data ?? []).flatMap((m) =>
    m.shop ? [{ role: m.role, ...m.shop }] : [],
  );
});

/**
 * The shop a vendor page works on, or null for someone in no shop (the layout
 * then shows "create your shop"). Like requireAdmin, call it in every vendor
 * page: the layout's check does not stop a page from running.
 * TODO(phase-2): shop switcher for people in more than one shop.
 */
export async function requireVendorShop() {
  await requireUser("/vendor");
  const [shop] = await getMyShops();
  return shop ?? null;
}

/**
 * Like requireVendorShop, for owner-only pages and actions (shop settings,
 * extras, team): staff and non-members get a 404.
 */
export async function requireShopOwner() {
  const shop = await requireVendorShop();
  if (!shop || shop.role !== "owner") notFound();
  return shop;
}

/** For vendor Server Actions: the caller's shop, or null if not a member. */
export async function vendorShopForAction() {
  const user = await getCurrentUser();
  if (!user) return null;
  const [shop] = await getMyShops();
  return shop ?? null;
}

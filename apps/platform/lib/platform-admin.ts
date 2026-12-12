import "server-only";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@mango/db/platform-server";
import { isPlatformAdmin } from "./platform-admin-query";
import { getUser, type SessionUser } from "./session";

/**
 * The platform-admin gate: signed out goes to /login (back to `path`
 * after); anyone who is not a platform admin (a shop's staff, a Moto Mangos
 * admin) gets "not found", not a hint. Call it in the page AND in every
 * server action the page posts to: an action is a POST anyone can send.
 */
export async function requirePlatformAdmin(path: string): Promise<SessionUser> {
  const user = await getUser();
  if (!user) redirect(`/login?next=${encodeURIComponent(path)}`);
  if (!(await isPlatformAdmin(await createClient()))) notFound();
  return user;
}

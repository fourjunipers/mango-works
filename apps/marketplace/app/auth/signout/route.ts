import { NextResponse, type NextRequest } from "next/server";
import { signOut } from "@mango/db/auth/server";
import {
  defaultLocale,
  isCustomerLocale,
  localeCookie,
  localePath,
  type CustomerLocale,
} from "@/i18n/config";

export async function POST(request: NextRequest) {
  const { ok } = await signOut();
  // Not confirmed: the login page says so (?error=signout).
  const to = ok
    ? "/"
    : `${localePath(await personsLocale(request), "/login")}?error=signout`;
  // 303 so the browser follows with GET.
  return NextResponse.redirect(new URL(to, request.nextUrl.origin), 303);
}

/**
 * The language to answer in: the customer page's, which its form says
 * (components/sign-out-button.tsx), else the shop side's language cookie,
 * else English. Only a language on the list is used.
 */
async function personsLocale(request: NextRequest): Promise<CustomerLocale> {
  const form = await request.formData().catch(() => null);
  const said = form?.get("locale");
  if (isCustomerLocale(said)) return said;
  const cookie = request.cookies.get(localeCookie)?.value;
  return isCustomerLocale(cookie) ? cookie : defaultLocale;
}

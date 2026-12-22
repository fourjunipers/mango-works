import { NextResponse, type NextRequest } from "next/server";
import { signOut } from "@mango/db/auth/server";

export async function POST(request: NextRequest) {
  // Not confirmed: the login page says so (?error=signout).
  const { ok } = await signOut();
  const to = ok ? "/login" : "/login?error=signout";
  // 303 so the browser follows with GET.
  return NextResponse.redirect(new URL(to, request.nextUrl.origin), 303);
}

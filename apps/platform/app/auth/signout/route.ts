import { NextResponse, type NextRequest } from "next/server";
import { JOIN_PATH } from "@/lib/join";
import { signOut } from "@mango/db/auth/server";

/**
 * Signs out. The form may send `then=join` ("Use another account" on an
 * invitation): a fixed choice, never an address. Then only this device is
 * signed out, and the person goes back to the invitation. Anything else in
 * it is ignored.
 */
export async function POST(request: NextRequest) {
  const form = await request.formData().catch(() => null);
  const toJoin = form?.get("then") === "join";

  // Not confirmed: the page they land on says so (?error=signout).
  const { ok } = await (toJoin ? signOut({ thisDeviceOnly: true }) : signOut());
  const to = toJoin
    ? `${JOIN_PATH}?${ok ? "switch=1" : "error=signout"}`
    : ok
      ? "/login"
      : "/login?error=signout";
  // 303 so the browser follows with GET.
  return NextResponse.redirect(new URL(to, request.nextUrl.origin), 303);
}

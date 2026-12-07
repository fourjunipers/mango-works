import { NextResponse, type NextRequest } from "next/server";
import { signOut } from "@mango/db/auth/server";

export async function POST(request: NextRequest) {
  await signOut();
  // 303 so the browser follows with GET.
  return NextResponse.redirect(new URL("/login", request.nextUrl.origin), 303);
}

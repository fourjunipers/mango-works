"use server";

import { redirect } from "next/navigation";
import { emailLinkParams, textField } from "@mango/db/auth/email-link";
import { completeEmailLink } from "@mango/db/auth/server";
import { safeNextPath } from "@/lib/auth/redirect";

/**
 * The button on an emailed sign-in link's page. The helper verifies the link
 * (and refuses any link type neither app sends); see completeEmailLink in
 * @mango/db/auth/server for the shapes a link may take. Next.js refuses the
 * request when it comes from another site.
 */
export async function finishEmailLink(form: FormData) {
  const next = safeNextPath(textField(form, "next"));
  const { ok } = await completeEmailLink(emailLinkParams(form));
  if (ok) redirect(next);

  const query = new URLSearchParams({ error: "link", next });
  if (textField(form, "again") === "1") query.set("again", "1");
  redirect(`/login?${query}`);
}

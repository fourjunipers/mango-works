import "server-only";
import { createHmac } from "node:crypto";
import { cookies, headers } from "next/headers";
import { cache } from "react";
import { clientAddressKey } from "@mango/core/client-address";
import { createPublicClient } from "@mango/db/public";
import { siteAddress } from "@mango/db/site-address";
import { isLinkSecret, linkCookie, linkStateOf, type LinkState } from "./link";
import type { DbAnswer, SignedPage } from "./sign";

/**
 * The agreement by link, on our server: its setting and its two calls. The
 * customer has no sign-in, so the database believes only our server, by a
 * secret of its own (platform_private.require_agreement_secret()).
 *
 * Without the setting, or without the site's own address, there is no link:
 * no button, and every address under /agreement answers "not found". The
 * value is never logged and never sent to a browser; this is its only reader.
 */
type Config = { dbSecret: string; siteUrl: string };
type Env = Record<string, string | undefined>;

export function agreementLinkConfig(env: Env = process.env): Config | null {
  const dbSecret = env.AGREEMENT_DB_SECRET?.trim() ?? "";
  if (!/^[0-9a-f]{64}$/.test(dbSecret)) return null;
  try {
    return { dbSecret, siteUrl: siteAddress({ MW_SITE_URL: env.MW_SITE_URL } as unknown as NodeJS.ProcessEnv) };
  } catch {
    return null;
  }
}

function keyed(what: string, value: string): string {
  const config = agreementLinkConfig();
  if (!config) throw new Error("the agreement's link is off");
  return createHmac("sha256", Buffer.from(config.dbSecret, "hex")).update(`${what}\n${value}`).digest("hex");
}

/** Which link a page was opened with, without saying the link. */
export const linkMark = (secret: string) => keyed("agreement page", secret);

/** The secret this browser was given, or null. */
export async function keptLink(): Promise<string | null> {
  const value = (await cookies()).get(linkCookie)?.value;
  return isLinkSecret(value) ? value : null;
}

type Doors = {
  rpc(fn: "show_agreement_link" | "sign_agreement_link", args: Record<string, unknown>): PromiseLike<DbAnswer>;
};
/** What both doors ask for: our secret, the link's, and who calls, as a keyed hash. */
async function call(
  fn: Parameters<Doors["rpc"]>[0],
  secret: string,
  more: Record<string, unknown> = {},
  from?: string,
) {
  const db = createPublicClient().schema("public") as unknown as Doors;
  return db.rpc(fn, {
    p_secret: agreementLinkConfig()!.dbSecret,
    p_link: secret,
    p_address: keyed("agreement address", from ?? clientAddressKey(await headers())),
    ...more,
  });
}

/**
 * Whether the database knows this server's secret, asked with no link at all:
 * null, or the error. With another secret there, a link could be made but
 * nobody could open it. Counted apart from every customer's address.
 */
export async function secretProblem(): Promise<{ code?: string } | null> {
  const { error } = await call("show_agreement_link", "", {}, "our own question");
  return error;
}

/** What stands behind the link; read once for a page and its title. Never throws. */
export const showLink = cache(async (secret: string): Promise<LinkState> => {
  try {
    const answer = await call("show_agreement_link", secret);
    if (answer.error) console.error("agreement link: not read", answer.error.code ?? "no code");
    return linkStateOf(answer);
  } catch {
    console.error("agreement link: no answer");
    return { state: "failed" };
  }
});

export const signByLink = (secret: string, request: SignedPage) =>
  call("sign_agreement_link", secret, { p_request: request });

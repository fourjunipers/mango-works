import "server-only";
import { createHmac } from "node:crypto";
import { siteAddress } from "@mango/db/site-address";
import { parseKeys, type FilesKey } from "./crypto";

/**
 * The settings of file storage, all five or none (the building plan,
 * revision 2, section 12): "With a FILES_ setting missing, nothing of file
 * storage shows anywhere." Everything of file storage asks filesConfig()
 * first and does nothing on null: no page, no field, no route, no timer.
 *
 * The values are secrets (all but the site's address): never logged, never
 * in an error, never sent to the browser. This module is the only reader.
 */
export type FilesConfig = {
  clientId: string;
  clientSecret: string;
  /** Newest first. */
  keys: FilesKey[];
  /** What the database's functions check: 64 hex characters. */
  dbSecret: string;
  siteUrl: string;
  /** From our own setting, never from a request. */
  redirectUri: string;
};

/** The return address Mark registered with Google, on the site's own address. */
export const CALLBACK_PATH = "/api/storage/google/callback";

type Env = Record<string, string | undefined>;

export function filesConfig(env: Env = process.env): FilesConfig | null {
  const clientId = env.FILES_GOOGLE_CLIENT_ID?.trim();
  const clientSecret = env.FILES_GOOGLE_CLIENT_SECRET?.trim();
  const keys = parseKeys(env.FILES_KEYS);
  const dbSecret = env.FILES_DB_SECRET?.trim();
  if (!clientId || !clientSecret || !keys || !dbSecret) return null;
  if (!/^[0-9a-f]{64}$/.test(dbSecret)) return null;
  let siteUrl: string;
  try {
    siteUrl = siteAddress({ MW_SITE_URL: env.MW_SITE_URL } as unknown as NodeJS.ProcessEnv);
  } catch {
    return null;
  }
  return { clientId, clientSecret, keys, dbSecret, siteUrl, redirectUri: siteUrl + CALLBACK_PATH };
}

/**
 * The hourly timer's password, derived from the database secret so that
 * there is one value less to copy: what netlify/functions/storage-work.mts
 * sends and /api/storage/work checks. It can't be turned back into the
 * secret.
 */
export function timerPassword(config: Pick<FilesConfig, "dbSecret">): string {
  return createHmac("sha256", Buffer.from(config.dbSecret, "hex"))
    .update("mango-works files timer v1")
    .digest("hex");
}

/**
 * For the tests of lib/files: made-up settings and a pretend Drive. Test code
 * only (it imports @mango/db/testing).
 */
import { createHash, randomBytes } from "node:crypto";
import { createPretendDrive, pretendCode } from "@mango/db/testing/pretend-drive";
import { filesConfig, type FilesConfig } from "@/lib/files/config";

export const testConfig = (more: Record<string, string> = {}): FilesConfig =>
  filesConfig({
    FILES_GOOGLE_CLIENT_ID: "client-id.apps.example.test",
    FILES_GOOGLE_CLIENT_SECRET: "made-up-client-secret",
    FILES_KEYS: `k1:${randomBytes(32).toString("base64")}`,
    FILES_DB_SECRET: randomBytes(32).toString("hex"),
    MW_SITE_URL: "http://localhost:3200",
    ...more,
  })!;

export type Person = { sub: string; email: string };
export const person = (label: string): Person => ({
  sub: `1${randomBytes(8).readBigUInt64BE().toString().padStart(20, "0")}`,
  email: `${label}-${randomBytes(3).toString("hex")}@drive.test`,
});

export const newVerifier = () => randomBytes(32).toString("hex");
export const challengeOf = (verifier: string) =>
  createHash("sha256").update(verifier).digest("base64url");

/** The code "Google" sends the browser back with, for `who` and the app's verifier. */
export const codeFor = (who: Person, verifier: string, scope?: string) =>
  pretendCode({ ...who, challenge: challengeOf(verifier), ...(scope ? { scope } : {}) });

export { createPretendDrive };

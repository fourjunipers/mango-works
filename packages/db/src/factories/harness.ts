/**
 * Test harness for the factory tests (src/factories/*.test.ts): a fake
 * global fetch that records what each factory's client sends.
 */
import { vi } from "vitest";

export type Sent = { url: string; headers: Headers };

export function recordFetch(): Sent[] {
  const sent: Sent[] = [];
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      sent.push({ url: String(input), headers: new Headers(init?.headers) });
      return new Response("[]", {
        headers: { "content-type": "application/json" },
      });
    },
  );
  return sent;
}

export const SUPABASE_URL = "http://127.0.0.1:59999";
export const ANON_KEY = "supabase-anon-key";
export const SERVICE_KEY = "supabase-service-key";
export const DATA_API = "https://ep-test.apirest.example.test/app/rest/v1";

export function claimsOf(header: string | null): Record<string, unknown> {
  const token = (header ?? "").replace(/^Bearer /, "");
  return JSON.parse(
    Buffer.from(token.split(".")[1] ?? "", "base64url").toString(),
  );
}

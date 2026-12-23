/**
 * The token goes to the database in a request's body, never in an address:
 * the invitation's two calls on the real data client, only the network
 * faked. check_team_invitation() also refuses a GET itself
 * (tests/db/team-invites.test.ts).
 */
import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const web = vi.hoisted(() => ({ jar: new Map<string, string>() }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({
    get: (name: string) => (web.jar.has(name) ? { name, value: web.jar.get(name) } : undefined),
    getAll: () => [...web.jar].map(([name, value]) => ({ name, value })),
    set: () => {},
    delete: () => {},
  }),
}));

const { acceptInvitation, checkInvitation } = await import("../lib/join-data");

const fetchMock = vi.fn<typeof fetch>();
const token = randomBytes(32).toString("hex");
const id = "a0000000-0000-4000-8000-000000000001";

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_MW_SIGN_IN", "");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://projectref.supabase.example");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon-key");
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset().mockImplementation(
    async () =>
      new Response(JSON.stringify({ state: "used" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
  );
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it.each([
  ["check_team_invitation", () => checkInvitation(token)],
  ["accept_team_invitation", () => acceptInvitation(token, id, id)],
])("%s: one POST, the token in its body alone", async (name, call) => {
  await call();
  expect(fetchMock).toHaveBeenCalledOnce();
  const [url, init] = fetchMock.mock.calls[0];
  expect(init!.method).toBe("POST");
  expect(String(url).includes(token), "the token is in the address").toBe(false);
  expect(new URL(String(url)).pathname).toBe(`/rest/v1/rpc/${name}`);
  const headers = JSON.stringify([...new Headers(init!.headers)]);
  expect(headers.includes(token), "the token is in a header").toBe(false);
  expect(JSON.parse(String(init!.body)).p_token === token).toBe(true);
});

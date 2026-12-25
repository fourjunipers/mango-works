/**
 * The browser side of the sign-in helper (root CLAUDE.md, the Neon rules:
 * sign-in goes through one helper). These hold the exact arguments each
 * sign-in method hands to Supabase Auth today, so the move to another
 * provider (Neon move, stage 4) can be checked against them, and so Google,
 * LINE and Apple, which no Playwright spec can drive, are pinned somewhere.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({
  signInWithPassword: vi.fn(),
  signInWithOtp: vi.fn(),
  signInWithOAuth: vi.fn(),
}));
const created = vi.hoisted(() => ({ args: [] as unknown[][] }));

vi.mock("@supabase/ssr", () => ({
  createBrowserClient: (...args: unknown[]) => {
    created.args.push(args);
    return { auth };
  },
}));

const { signInWithPassword, sendSignInLink, signInWithProvider } =
  await import("./browser");

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54321");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon-key");
  created.args = [];
  auth.signInWithPassword.mockReset().mockResolvedValue({ error: null });
  auth.signInWithOtp.mockReset().mockResolvedValue({ error: null });
  auth.signInWithOAuth.mockReset().mockResolvedValue({ error: null });
});

describe("signInWithPassword", () => {
  it("passes the email and password, and answers ok", async () => {
    await expect(
      signInWithPassword({ email: "a@b.test", password: "pw" }),
    ).resolves.toEqual({ ok: true });
    expect(auth.signInWithPassword).toHaveBeenCalledExactlyOnceWith({
      email: "a@b.test",
      password: "pw",
    });
  });

  it("answers not ok when Auth refuses", async () => {
    auth.signInWithPassword.mockResolvedValue({
      error: { message: "Invalid login credentials" },
    });
    await expect(
      signInWithPassword({ email: "a@b.test", password: "wrong" }),
    ).resolves.toEqual({ ok: false });
  });

  it("too many tries is told apart from a wrong password", async () => {
    auth.signInWithPassword.mockResolvedValue({ error: { status: 429 } });
    await expect(
      signInWithPassword({ email: "a@b.test", password: "pw" }),
    ).resolves.toEqual({ ok: false, reason: "too_many" });
  });

  it("uses the browser client with the public address and anon key", async () => {
    await signInWithPassword({ email: "a@b.test", password: "pw" });
    expect(created.args).toEqual([
      ["http://127.0.0.1:54321", "anon-key", { cookieOptions: { secure: true } }],
    ]);
  });
});

describe("sendSignInLink", () => {
  it("asks for an email link that comes back to the given address", async () => {
    await expect(
      sendSignInLink({
        email: "a@b.test",
        redirectTo: "https://x.test/auth/confirm?next=%2Fbsr",
      }),
    ).resolves.toEqual({ ok: true });
    expect(auth.signInWithOtp).toHaveBeenCalledExactlyOnceWith({
      email: "a@b.test",
      options: { emailRedirectTo: "https://x.test/auth/confirm?next=%2Fbsr" },
    });
  });

  it("answers not ok when the link can't be sent", async () => {
    auth.signInWithOtp.mockResolvedValue({ error: { status: 429 } });
    await expect(
      sendSignInLink({ email: "a@b.test", redirectTo: "https://x.test/" }),
    ).resolves.toEqual({ ok: false, reason: "too_many" });
  });
});

describe("signInWithProvider", () => {
  const redirectTo = "https://x.test/auth/callback?next=%2Faccount";

  it("sends Google as google", async () => {
    await signInWithProvider("google", { redirectTo });
    expect(auth.signInWithOAuth).toHaveBeenCalledExactlyOnceWith({
      provider: "google",
      options: { redirectTo },
    });
  });

  it("sends LINE as the custom provider custom:line", async () => {
    await signInWithProvider("line", { redirectTo });
    expect(auth.signInWithOAuth).toHaveBeenCalledExactlyOnceWith({
      provider: "custom:line",
      options: { redirectTo },
    });
  });

  it("passes LINE's extra query parameters through (Moto Mangos' bot_prompt)", async () => {
    await signInWithProvider("line", {
      redirectTo,
      queryParams: { bot_prompt: "aggressive" },
    });
    expect(auth.signInWithOAuth).toHaveBeenCalledExactlyOnceWith({
      provider: "custom:line",
      options: { redirectTo, queryParams: { bot_prompt: "aggressive" } },
    });
  });

  it("sends Apple as apple", async () => {
    await signInWithProvider("apple", { redirectTo });
    expect(auth.signInWithOAuth).toHaveBeenCalledExactlyOnceWith({
      provider: "apple",
      options: { redirectTo },
    });
  });
});

// Step 4.5: with the switch on, a provider sign-in posts to Better Auth's own
// route; a refusal (an account it will not join, a LINE token that fails our
// check) comes back to the same /auth/callback with ?error=, which the
// helper's completeProviderSignIn() reads as a failed sign-in, never to
// Better Auth's own error page.
describe("signInWithProvider with the switch on (step 4.5)", () => {
  const redirectTo = "https://x.test/auth/callback?next=%2Faccount";
  let posted: { url: string; body: Record<string, unknown> }[];
  let assigned: string[];

  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_MW_SIGN_IN", "better-auth");
    posted = [];
    assigned = [];
    vi.stubGlobal("window", {
      location: { assign: (url: string) => assigned.push(url) },
    });
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      posted.push({ url, body: JSON.parse(String(init.body)) });
      return new Response(JSON.stringify({ url: "https://provider.test/authorize?x=1" }), {
        status: 200,
      });
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it.each(["google", "line"] as const)(
    "%s: posts to /auth/api/sign-in/social with the callback, the new-user callback and the error callback all the app's /auth/callback",
    async (provider) => {
      await signInWithProvider(provider, { redirectTo });
      expect(posted).toEqual([
        {
          url: "/auth/api/sign-in/social",
          body: {
            provider,
            callbackURL: redirectTo,
            newUserCallbackURL: redirectTo,
            errorCallbackURL: redirectTo,
            disableRedirect: true,
          },
        },
      ]);
      expect(assigned).toEqual(["https://provider.test/authorize?x=1"]);
      expect(auth.signInWithOAuth).not.toHaveBeenCalled();
    },
  );

  it("LINE's bot_prompt goes as additionalParams (Moto Mangos)", async () => {
    await signInWithProvider("line", {
      redirectTo,
      queryParams: { bot_prompt: "aggressive" },
    });
    expect(posted[0].body.additionalParams).toEqual({ bot_prompt: "aggressive" });
  });
});

describe("with Better Auth: a refusal's status", () => {
  beforeEach(() => vi.stubEnv("NEXT_PUBLIC_MW_SIGN_IN", "better-auth"));
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    [429, { ok: false, reason: "too_many" }],
    [401, { ok: false }],
    [503, { ok: false }],
    [200, { ok: true }],
  ])("%i", async (status, answer) => {
    vi.stubGlobal("fetch", async () => new Response("{}", { status }));
    expect(await signInWithPassword({ email: "a@b.test", password: "pw" })).toEqual(answer);
    expect(await sendSignInLink({ email: "a@b.test", redirectTo: "https://x.test/" })).toEqual(answer);
  });
});

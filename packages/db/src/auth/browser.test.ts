/**
 * The browser side of the sign-in helper (root CLAUDE.md, the Neon rules:
 * sign-in goes through one helper). These hold the exact arguments each
 * sign-in method hands to Supabase Auth today, so the move to another
 * provider (Neon move, stage 4) can be checked against them, and so Google,
 * LINE and Apple, which no Playwright spec can drive, are pinned somewhere.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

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

  it("uses the browser client with the public address and anon key", async () => {
    await signInWithPassword({ email: "a@b.test", password: "pw" });
    expect(created.args).toEqual([["http://127.0.0.1:54321", "anon-key"]]);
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
    ).resolves.toEqual({ ok: false });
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

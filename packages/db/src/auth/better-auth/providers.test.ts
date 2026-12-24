/**
 * Google and LINE (neon-move-plan.md §8b.9 row 4.5): their secrets from the
 * server's variables, and what each provider tells Better Auth about the
 * user. The joining rule rests on emailVerified: Google's word when it says
 * true; LINE's never (always false), so a LINE sign-in is never joined to
 * another account by email. Every LINE user gets a placeholder from LINE's
 * sub, under the reserved .invalid domain, also when LINE names an email.
 */
import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { isPlaceholderEmail, linePlaceholderEmail } from "./placeholder";
import { providerSecrets, socialProviders } from "./providers";

const b64url = (value: string) => Buffer.from(value).toString("base64url");
const NOW = Math.floor(Date.now() / 1000);

function lineToken(claims: Record<string, unknown>, secret = "line-secret") {
  const header = b64url(JSON.stringify({ typ: "JWT", alg: "HS256" }));
  const payload = b64url(
    JSON.stringify({
      iss: "https://access.line.me",
      sub: "Uabc123",
      aud: "1234",
      exp: NOW + 600,
      iat: NOW,
      ...claims,
    }),
  );
  const sig = createHmac("sha256", secret).update(`${header}.${payload}`).digest("base64url");
  return `${header}.${payload}.${sig}`;
}

const both = {
  MW_GOOGLE_CLIENT_ID: "google-id",
  MW_GOOGLE_CLIENT_SECRET: "google-secret",
  MW_LINE_CHANNEL_ID: "1234",
  MW_LINE_CHANNEL_SECRET: "line-secret",
} as NodeJS.ProcessEnv;

describe("providerSecrets: the server's variables", () => {
  it("both providers when both pairs are set", () => {
    expect(providerSecrets(both)).toEqual({
      google: { clientId: "google-id", clientSecret: "google-secret" },
      line: { channelId: "1234", channelSecret: "line-secret" },
    });
  });

  it("neither when none is set (the provider is simply not offered)", () => {
    expect(providerSecrets({} as NodeJS.ProcessEnv)).toEqual({});
  });

  it.each([
    "MW_GOOGLE_CLIENT_ID",
    "MW_GOOGLE_CLIENT_SECRET",
    "MW_LINE_CHANNEL_ID",
    "MW_LINE_CHANNEL_SECRET",
  ])("refuses a pair with %s missing, naming the variable and never a value", (name) => {
    const env = { ...both, [name]: "" };
    let message = "";
    try {
      providerSecrets(env);
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toContain(name);
    for (const value of Object.values(both)) expect(message).not.toContain(value);
  });
});

describe("socialProviders", () => {
  const providers = socialProviders(providerSecrets(both));

  it("offers Google and LINE, each with ID-token sign-in off and no profile overwrite on sign-in", () => {
    expect(Object.keys(providers).sort()).toEqual(["google", "line"]);
    for (const p of [providers.google!, providers.line!]) {
      expect(p.disableIdTokenSignIn).toBe(true);
      expect(p.overrideUserInfoOnSignIn).toBe(false);
    }
    expect(providers.google!.clientId).toBe("google-id");
    expect(providers.line!.clientId).toBe("1234");
  });

  it("offers none when no secrets are set", () => {
    expect(socialProviders({})).toEqual({});
  });

  describe("Google's user info", () => {
    const part = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
    const token = (claims: object) =>
      ({ idToken: `${part({ alg: "RS256" })}.${part({ sub: "g1", name: "G", picture: "https://p.test/1", ...claims })}.c2ln` }) as never;

    it("a verified address: the user as Google names them, and the address announced first", async () => {
      const proven = vi.fn(async () => undefined);
      const info = socialProviders(providerSecrets(both), proven).google!.getUserInfo!;
      const found = await info(token({ email: "a@b.test", email_verified: true }));
      expect(found?.user).toEqual({ name: "G", email: "a@b.test", image: "https://p.test/1", emailVerified: true });
      expect(found?.data).toMatchObject({ sub: "g1" });
      expect(proven).toHaveBeenCalledExactlyOnceWith("a@b.test");
      proven.mockRejectedValueOnce(new Error("no database"));
      await expect(info(token({ email: "a@b.test", email_verified: true }))).rejects.toThrow("no database");
    });

    it("refused (null), and nothing announced, unless email_verified is exactly true and there is an address", async () => {
      const proven = vi.fn(async () => undefined);
      const info = socialProviders(providerSecrets(both), proven).google!.getUserInfo!;
      for (const said of [false, "true", undefined, 1, null])
        expect(await info(token({ email: "a@b.test", email_verified: said }))).toBeNull();
      expect(await info(token({ email_verified: true }))).toBeNull();
      expect(await info({} as never)).toBeNull();
      expect(proven).not.toHaveBeenCalled();
    });
  });

  describe("LINE's user info", () => {
    const info = (idToken: string | undefined) =>
      providers.line!.getUserInfo!({ idToken, accessToken: "at" } as never);

    it("a LINE user with an email: the placeholder all the same, never verified (even if the token says so)", async () => {
      const result = await info(
        lineToken({ email: "Somchai@Example.test", email_verified: true, name: "S" }),
      );
      expect(result?.user).toMatchObject({
        email: linePlaceholderEmail("Uabc123"),
        emailVerified: false,
        name: "S",
      });
      expect(result?.data).toMatchObject({ sub: "Uabc123" });
    });

    it("a LINE user with no email: the placeholder from the sub, under .invalid, never verified", async () => {
      const result = await info(lineToken({}));
      expect(result?.user.email).toBe(linePlaceholderEmail("Uabc123"));
      expect(result?.user.email).toMatch(/\.invalid$/);
      expect(result?.user.emailVerified).toBe(false);
    });

    it("whatever stands in LINE's email changes nothing", async () => {
      for (const email of ["", "  ", "x@y.invalid"])
        expect((await info(lineToken({ email })))?.user.email).toBe(
          linePlaceholderEmail("Uabc123"),
        );
    });

    it("refused (null) with a wrong signature", async () => {
      expect(await info(lineToken({ email: "a@b.test" }, "wrong-secret"))).toBeNull();
    });

    it("refused (null) with no ID token: no fallback to LINE's profile endpoint", async () => {
      expect(await info(undefined)).toBeNull();
    });
  });
});

describe("placeholders", () => {
  it("one per LINE sub, lower case, under the reserved .invalid domain", () => {
    expect(linePlaceholderEmail("U4AF49")).toBe("u4af49@line.invalid");
  });

  it.each([
    ["x@line.invalid", true],
    ["X@LINE.INVALID", true],
    ["x@invalid", true],
    [" x@line.invalid ", true],
    ["x@line.invalid.", true],
    ["x@example.test", false],
    ["invalid@example.test", false],
    ["x@invalid.example.test", false],
    ["", false],
  ])("%s is a placeholder: %s", (email, is) => {
    expect(isPlaceholderEmail(email)).toBe(is);
  });
});

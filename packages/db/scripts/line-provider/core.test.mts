/**
 * The LINE provider script (neon-move-plan.md row 5.5): one script for
 * both brands' Supabase projects, in place of the two apps' copies. These
 * tests prove its target choice and its arguments without any project: it
 * is never run against staging or live from a build chat. The live target
 * is never a default, and the Channel secret is never printed.
 */
import { describe, expect, it, vi } from "vitest";
import {
  cleanChannelId,
  cleanSecret,
  parseArgs,
  resolveTarget,
  run,
  type RunDeps,
} from "./core.mts";

// The two hosted projects (as apps/platform/lib/seed-target.test.ts).
const STAGING_REF = "qafhmdxsodeqkeznafaq";
const STAGING = `https://${STAGING_REF}.supabase.co`;
const LIVE_REF = "mfaqydyoweerlqsgwnay";
const LIVE = `https://${LIVE_REF}.supabase.co`;
const SECRET = "0123456789abcdef0123456789abcdef";

describe("parseArgs: one explicit target, never a default", () => {
  it.each([
    [[], /--target/],
    [["--target"], /--target/],
    [["--target", "live"], /local, platform-staging or marketplace-live/],
    [["--target", "staging"], /local, platform-staging or marketplace-live/],
    [["--local"], /--target local/],
    [["--target", "local", "--target", "platform-staging"], /once/],
    [["--target=local", "--target=local"], /once/],
    [["--target", "local", "--force"], /--force/],
    [["local"], /local/],
    [["--target", "marketplace-live"], /--yes-live/],
    [["--yes-live", "--target", "local"], /--yes-live/],
    [["--yes-live", "--target", "platform-staging"], /--yes-live/],
    [["--yes-live"], /--target/],
  ])("%j is refused", (argv, message) => {
    const parsed = parseArgs(argv);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.error).toMatch(message);
  });

  it.each([
    [["--target", "local"], "local"],
    [["--target=local"], "local"],
    [["--target", "platform-staging"], "platform-staging"],
    [["--target=platform-staging"], "platform-staging"],
    [["--target", "marketplace-live", "--yes-live"], "marketplace-live"],
    [["--yes-live", "--target=marketplace-live"], "marketplace-live"],
  ])("%j picks %s", (argv, target) => {
    expect(parseArgs(argv)).toEqual({ ok: true, target });
  });
});

describe("resolveTarget", () => {
  const env = {
    NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321",
    SUPABASE_SERVICE_ROLE_KEY: "local-key",
    STAGING_SUPABASE_URL: STAGING,
    STAGING_SUPABASE_SECRET_KEY: "staging-key",
  };

  it("local: the local stack's address and key", () => {
    expect(resolveTarget("local", env, LIVE_REF)).toEqual({
      ok: true,
      label: "local",
      url: "http://127.0.0.1:54321",
      key: "local-key",
    });
  });

  it("local: a hosted address is refused", () => {
    for (const url of [STAGING, `https://${LIVE_REF}.supabase.co`, "http://example.com"]) {
      const r = resolveTarget("local", { ...env, NEXT_PUBLIC_SUPABASE_URL: url }, LIVE_REF);
      expect(r.ok, url).toBe(false);
    }
  });

  it("local and staging: a missing variable is refused", () => {
    expect(resolveTarget("local", { ...env, SUPABASE_SERVICE_ROLE_KEY: "" }, null).ok).toBe(false);
    expect(resolveTarget("platform-staging", { ...env, STAGING_SUPABASE_URL: undefined }, null).ok).toBe(false);
    expect(resolveTarget("platform-staging", { ...env, STAGING_SUPABASE_SECRET_KEY: undefined }, null).ok).toBe(false);
  });

  it("platform-staging: the staging variables, never the local ones", () => {
    expect(resolveTarget("platform-staging", env, LIVE_REF)).toEqual({
      ok: true,
      label: "staging",
      url: STAGING,
      key: "staging-key",
    });
  });

  it("platform-staging: a loopback address, plain http or the linked (live) project is refused", () => {
    for (const url of [
      "http://127.0.0.1:54321",
      "http://localhost:54321",
      `http://${STAGING_REF}.supabase.co`,
      `https://${LIVE_REF}.supabase.co`,
      `https://${LIVE_REF}.supabase.co/`,
    ]) {
      const r = resolveTarget("platform-staging", { ...env, STAGING_SUPABASE_URL: url }, LIVE_REF);
      expect(r.ok, url).toBe(false);
    }
  });

  // Coordinator's read of PR 190, fault 1: each hosted target accepts its
  // own project only, whatever is linked (or not) on this machine.
  it("platform-staging: live's address is refused with nothing linked, and with staging linked", () => {
    for (const linked of [null, STAGING_REF])
      for (const url of [LIVE, `${LIVE}/`]) {
        const r = resolveTarget("platform-staging", { ...env, STAGING_SUPABASE_URL: url }, linked);
        expect(r.ok, `${url}, linked ${linked}`).toBe(false);
      }
  });

  it("platform-staging: only staging's own address; any other supabase.co host is refused", () => {
    for (const url of [
      "https://abcdefghijklmnopqrst.supabase.co",
      `https://x.${STAGING_REF}.supabase.co`,
      `https://${STAGING_REF}.supabase.co.example.com`,
      `https://example.com/${STAGING_REF}.supabase.co`,
      `https://${STAGING_REF}.supabase.com`,
    ]) {
      const r = resolveTarget("platform-staging", { ...env, STAGING_SUPABASE_URL: url }, null);
      expect(r.ok, url).toBe(false);
    }
    expect(resolveTarget("platform-staging", env, null).ok).toBe(true);
    expect(resolveTarget("platform-staging", { ...env, STAGING_SUPABASE_URL: `${STAGING}/` }, null).ok).toBe(true);
  });

  it("marketplace-live: refused unless the linked project is live's own", () => {
    for (const linked of [STAGING_REF, "abcdefghijklmnopqrst"])
      expect(resolveTarget("marketplace-live", env, linked).ok, linked).toBe(false);
  });

  it("marketplace-live: the linked project, its key from the CLI; none linked is refused", () => {
    expect(resolveTarget("marketplace-live", env, LIVE_REF)).toEqual({
      ok: true,
      label: "live",
      url: `https://${LIVE_REF}.supabase.co`,
      key: null,
      ref: LIVE_REF,
    });
    expect(resolveTarget("marketplace-live", env, null).ok).toBe(false);
    expect(resolveTarget("marketplace-live", env, "not a ref!").ok).toBe(false);
  });
});

describe("the typed values", () => {
  it("cleanChannelId keeps digits; 10 are needed", () => {
    expect(cleanChannelId(" 2012-189 656 ")).toBe("2012189656");
    expect(cleanChannelId("123")).toBeNull();
    expect(cleanChannelId("12345678901")).toBeNull();
    expect(cleanChannelId("")).toBeNull();
  });

  it("cleanSecret strips bracketed paste and other characters; 32 hex are needed", () => {
    expect(cleanSecret(`\x1b[200~${SECRET.toUpperCase()}\x1b[201~`)).toBe(SECRET);
    expect(cleanSecret(` ${SECRET}\n`)).toBe(SECRET);
    expect(cleanSecret(SECRET.slice(1))).toBeNull();
    expect(cleanSecret(`${SECRET}aa`)).toBeNull();
  });
});

function fakes(over: Partial<RunDeps> = {}) {
  const out: string[] = [];
  const answers: Record<string, string> = {
    "LINE Login channel ID: ": "2012189656",
    "LINE Channel secret: ": `\x1b[200~${SECRET}\x1b[201~`,
    "Type the live project's ref to go on: ": LIVE_REF,
  };
  const asked: { question: string; hidden: boolean }[] = [];
  const created: Record<string, unknown>[] = [];
  const providers = vi.fn((url: string, key: string) => {
    void url;
    void key;
    return {
      getProvider: async () => ({ data: { provider_type: "oidc" }, error: null }),
      deleteProvider: async () => ({ error: null }),
      createProvider: async (spec: Record<string, unknown>) => {
        created.push(spec);
        return {
          data: { identifier: "custom:line", provider_type: "oauth2", enabled: true },
          error: null,
        };
      },
    };
  });
  const liveKey = vi.fn(() => "live-key");
  const deps: RunDeps = {
    argv: ["--target", "platform-staging"],
    env: {
      STAGING_SUPABASE_URL: STAGING,
      STAGING_SUPABASE_SECRET_KEY: "staging-key",
    },
    linkedRef: () => LIVE_REF,
    liveKey,
    ask: async (question, hidden) => {
      asked.push({ question, hidden });
      return answers[question] ?? "";
    },
    providers,
    print: (line) => out.push(line),
    ...over,
  };
  return { deps, out, asked, created, providers, liveKey };
}

describe("run", () => {
  it("staging: asks the ID and the secret (hidden), replaces the provider, prints no secret", async () => {
    const f = fakes();
    expect(await run(f.deps)).toBe(0);
    expect(f.asked).toEqual([
      { question: "LINE Login channel ID: ", hidden: false },
      { question: "LINE Channel secret: ", hidden: true },
    ]);
    expect(f.providers).toHaveBeenCalledWith(STAGING, "staging-key");
    expect(f.created).toHaveLength(1);
    expect(f.created[0]).toMatchObject({
      provider_type: "oauth2",
      identifier: "custom:line",
      client_id: "2012189656",
      client_secret: SECRET,
      pkce_enabled: true,
    });
    expect(f.liveKey).not.toHaveBeenCalled();
    expect(f.out.join("\n")).not.toContain(SECRET);
    expect(f.out.join("\n")).toMatch(/staging/);
  });

  it("an argument refused: nothing is asked and no client is made", async () => {
    for (const argv of [[], ["--local"], ["--target", "marketplace-live"]]) {
      const f = fakes({ argv });
      expect(await run(f.deps)).toBe(1);
      expect(f.asked).toEqual([]);
      expect(f.providers).not.toHaveBeenCalled();
      expect(f.liveKey).not.toHaveBeenCalled();
    }
  });

  it("live: the ref must be typed back before anything else, and only then is the key read", async () => {
    const wrong = fakes({
      argv: ["--target", "marketplace-live", "--yes-live"],
      ask: async (question) => (question.startsWith("Type") ? "someotherref" : SECRET),
    });
    expect(await run(wrong.deps)).toBe(1);
    expect(wrong.liveKey).not.toHaveBeenCalled();
    expect(wrong.providers).not.toHaveBeenCalled();

    const f = fakes({ argv: ["--target", "marketplace-live", "--yes-live"] });
    expect(await run(f.deps)).toBe(0);
    expect(f.asked[0].question).toBe("Type the live project's ref to go on: ");
    expect(f.liveKey).toHaveBeenCalledWith(LIVE_REF);
    expect(f.providers).toHaveBeenCalledWith(`https://${LIVE_REF}.supabase.co`, "live-key");
  });

  it("a bad channel ID or secret: nothing is written", async () => {
    const badId = fakes({ ask: async (q) => (q.includes("ID") ? "123" : SECRET) });
    expect(await run(badId.deps)).toBe(1);
    expect(badId.providers).not.toHaveBeenCalled();
    const badSecret = fakes({ ask: async (q) => (q.includes("ID") ? "2012189656" : "nothex") });
    expect(await run(badSecret.deps)).toBe(1);
    expect(badSecret.providers).not.toHaveBeenCalled();
  });

  it("the secret is never printed, even in a provider's error or a failing key read", async () => {
    const leaky = fakes({
      providers: () => ({
        getProvider: async () => ({ data: null, error: null }),
        deleteProvider: async () => ({ error: null }),
        createProvider: async () => ({
          data: null,
          error: { message: `bad client_secret ${SECRET} (${SECRET.toUpperCase()})` },
        }),
      }),
    });
    expect(await run(leaky.deps)).toBe(1);
    expect(leaky.out.join("\n").toLowerCase()).not.toContain(SECRET);

    const thrower = fakes({
      argv: ["--target", "marketplace-live", "--yes-live"],
      liveKey: () => {
        throw new SyntaxError(`Unexpected token in JSON at position 3: "${SECRET}"`);
      },
    });
    expect(await run(thrower.deps)).toBe(1);
    expect(thrower.out.join("\n")).not.toContain(SECRET);
    expect(thrower.out.join("\n")).not.toContain("Unexpected token");
  });

  // The Opus review of 755e395: a provider call that throws, rather than
  // answering an error, must not reach the top-level await unhidden.
  it.each(["providers", "getProvider", "deleteProvider", "createProvider"])(
    "%s throwing: exit 1, and no part of the secret is printed",
    async (which) => {
      const boom = () => {
        throw new Error(`fetch failed: client_secret=${SECRET}`);
      };
      const calls = {
        getProvider: async () => ({ data: { provider_type: "oidc" }, error: null }),
        deleteProvider: async () => ({ error: null }),
        createProvider: async () => ({ data: null, error: null }),
      };
      const f = fakes({
        providers: () =>
          which === "providers"
            ? boom()
            : ({ ...calls, [which]: async () => boom() } as never),
      });
      expect(await run(f.deps)).toBe(1);
      const printed = f.out.join("\n").toLowerCase();
      for (let i = 0; i + 6 <= SECRET.length; i++)
        expect(printed).not.toContain(SECRET.slice(i, i + 6));
    },
  );
});

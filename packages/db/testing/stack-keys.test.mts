/**
 * The local stack and CI move from PostgREST's HS256 secret to an ES256 key
 * set made new at each start (neon-move-plan.md §8b.7, §8b.9 row 4.1):
 *
 * - stack/make-keys.mts writes a git-ignored file with a set of two keys
 *   (the public set for PostgREST, both private halves for the tests) and
 *   prints only their kids; every run makes new keys;
 * - compose.yaml has no default key and no HS256 secret: the stack does not
 *   start without the file;
 * - CI makes the keys in the run, before each job starts the stack; no key,
 *   no secret value, no GitHub secret;
 * - testing/stack.mts signs every token through the signer, with key A;
 * - its proxy re-signs a token it can verify with the stack's keys, fresh
 *   for each request (as stage 5's factories will), and passes anything it
 *   cannot verify unchanged, for PostgREST to refuse.
 *
 * Assertions on key material compare booleans or public members only.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, rmSync, existsSync, mkdtempSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { forgeToken, forgeUnsigned } from "./forge.mts";
import {
  memberToken,
  newStack,
  newStackEnv,
  platformServerToken,
  readStackKeys,
  startRestProxy,
} from "./stack.mts";

const DB = join(import.meta.dirname, "..");
const REPO = join(DB, "../..");
const MAKE_KEYS = join(DB, "stack", "make-keys.mts");

const dir = mkdtempSync(join(tmpdir(), "mw-stack-keys-"));
const keysFile = join(dir, ".env");
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function makeKeys(file = keysFile) {
  return spawnSync(
    process.execPath,
    ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", MAKE_KEYS, file],
    { encoding: "utf8" },
  );
}

const decode = (token: string) => {
  const [h, c] = token.split(".");
  return {
    header: JSON.parse(Buffer.from(h, "base64url").toString()),
    claims: JSON.parse(Buffer.from(c, "base64url").toString()),
  };
};

/** The file's lines as name → value (the values single-quoted). */
function readFile(file = keysFile): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = /^([A-Z0-9_]+)='(.*)'$/.exec(line);
    if (m) out[m[1]] = m[2];
  }
  return out;
}

const USER = "7579f090-d377-45d0-9ccf-a5a30d15980b";

describe("stack/make-keys.mts", () => {
  it("writes a set of two public keys and both private halves, and prints only kids", () => {
    const r = makeKeys();
    expect(r.status).toBe(0);
    const v = readFile();
    expect(Object.keys(v).sort()).toEqual(
      [
        "MW_STACK_JWKS",
        "MW_STACK_JWT_PRIVATE_KEY",
        "MW_STACK_JWT_PRIVATE_KEY_B",
      ].sort(),
    );
    const set = JSON.parse(v.MW_STACK_JWKS) as {
      keys: Record<string, string>[];
    };
    expect(Object.keys(set)).toEqual(["keys"]);
    expect(set.keys).toHaveLength(2);
    expect(set.keys.some((k) => "d" in k)).toBe(false);
    const a = JSON.parse(v.MW_STACK_JWT_PRIVATE_KEY);
    const b = JSON.parse(v.MW_STACK_JWT_PRIVATE_KEY_B);
    expect(typeof a.d === "string" && typeof b.d === "string").toBe(true);
    expect(
      set.keys[0].kid === a.kid &&
        set.keys[0].x === a.x &&
        set.keys[0].y === a.y,
    ).toBe(true);
    expect(
      set.keys[1].kid === b.kid &&
        set.keys[1].x === b.x &&
        set.keys[1].y === b.y,
    ).toBe(true);
    expect(a.kid === b.kid).toBe(false);
    for (const secret of [a.d, b.d])
      expect((r.stdout + r.stderr).includes(secret)).toBe(false);
    for (const x of [a.x, b.x])
      expect((r.stdout + r.stderr).includes(x)).toBe(false);
    expect(r.stdout).toContain(a.kid);
  });

  it("makes new keys at each start", () => {
    makeKeys();
    const first = readFile().MW_STACK_JWKS;
    makeKeys();
    expect(readFile().MW_STACK_JWKS === first).toBe(false);
  });

  it("the default file is git-ignored and not committed", () => {
    const tracked = execFileSync(
      "git",
      ["ls-files", "packages/db/stack/.env"],
      {
        cwd: REPO,
        encoding: "utf8",
      },
    );
    expect(tracked).toBe("");
    const ignored = spawnSync(
      "git",
      ["check-ignore", "-q", "packages/db/stack/.env"],
      {
        cwd: REPO,
      },
    );
    expect(ignored.status).toBe(0);
  });
});

describe("compose.yaml", () => {
  const compose = readFileSync(join(DB, "stack", "compose.yaml"), "utf8");

  it("hands PostgREST the key set, with no default: no start without the file", () => {
    expect(compose).toMatch(/PGRST_JWT_SECRET: \$\{MW_STACK_JWKS:\?[^}]+\}/);
  });

  it("holds no HS256 secret and no key", () => {
    expect(compose).not.toMatch(/MW_STACK_JWT_SECRET/);
    expect(compose).not.toMatch(/not-for-any-real-use/);
    expect(compose).not.toMatch(/"d"\s*:/);
  });
});

describe("CI", () => {
  const ci = readFileSync(join(REPO, ".github", "workflows", "ci.yml"), "utf8");
  const jobs = ci.split(/\n(?= {2}[a-z][a-z0-9-]*:\n)/);

  it("sets no HS256 secret and commits no key", () => {
    expect(ci).not.toMatch(/MW_STACK_JWT_SECRET/);
    expect(ci).not.toMatch(/"d"\s*:/);
    expect(ci).not.toMatch(/secrets\.[A-Z_]*(JWT|JWKS|KEY)/);
  });

  it("every job that starts the stack makes its key set first, in the run", () => {
    const starting = jobs.filter((j) => j.includes("docker compose up"));
    expect(starting.length).toBe(5); // migration runner, both apps' suites, built apps (5.2), their Playwright (4.7)
    for (const job of starting) {
      const make = job.indexOf("stack/make-keys.mts");
      expect(make, job.split("\n")[0]).toBeGreaterThan(-1);
      expect(make).toBeLessThan(job.indexOf("docker compose up"));
    }
  });
});

// Issue 226: Linux hands 32768-60999 to outgoing connections, so a port the
// proxy listens on in that range can already be a connection's own.
describe("the proxy's port", () => {
  const LINUX_EPHEMERAL_FROM = 32768;

  it("is below Linux's range for outgoing connections by default", () => {
    expect(newStack({}).proxyPort).toBeLessThan(LINUX_EPHEMERAL_FROM);
  });

  it("is below it wherever CI sets it", () => {
    const ci = readFileSync(
      join(REPO, ".github", "workflows", "ci.yml"),
      "utf8",
    );
    const set = [...ci.matchAll(/MW_STACK_PROXY_PORT\s*[:=]\s*(\S+)/g)].map(
      (m) => Number(m[1].replace(/["']/g, "")),
    );
    expect(set.length).toBeGreaterThan(0);
    for (const port of set) expect(port).toBeLessThan(LINUX_EPHEMERAL_FROM);
  });
});

describe("testing/stack.mts signs through the signer", () => {
  const env = () => ({ MW_STACK_KEYS_FILE: keysFile });

  beforeAll(() => {
    makeKeys();
  });

  it("reads the stack's keys from the file", () => {
    const keys = readStackKeys(env());
    const v = readFile();
    expect(keys.signing.kid).toBe(JSON.parse(v.MW_STACK_JWT_PRIVATE_KEY).kid);
    expect(keys.second.kid).toBe(JSON.parse(v.MW_STACK_JWT_PRIVATE_KEY_B).kid);
    expect(keys.jwks.keys).toHaveLength(2);
  });

  it("refuses with the start command when the file is missing", () => {
    expect(() =>
      readStackKeys({ MW_STACK_KEYS_FILE: join(dir, "none.env") }),
    ).toThrow(/stack:up/);
  });

  it("a member's token: ES256 under key A, role authenticated, the user's sub, 60 s", () => {
    const { header, claims } = decode(memberToken(USER, env()));
    expect(header).toEqual({
      alg: "ES256",
      kid: readStackKeys(env()).signing.kid,
    });
    expect(Object.keys(claims).sort()).toEqual(["exp", "iat", "role", "sub"]);
    expect(claims.role).toBe("authenticated");
    expect(claims.sub).toBe(USER);
    expect(claims.exp - claims.iat).toBe(60);
  });

  it("a platform_server token carries the user's sub", () => {
    const { claims } = decode(platformServerToken(USER, env()));
    expect(claims.role).toBe("platform_server");
    expect(claims.sub).toBe(USER);
    expect(claims.exp - claims.iat).toBe(60);
  });

  it("the apps' anon and service tokens are the signer's", () => {
    const e = newStackEnv(env());
    const anon = decode(e.NEXT_PUBLIC_SUPABASE_ANON_KEY);
    const service = decode(e.SUPABASE_SERVICE_ROLE_KEY);
    expect(anon.header.alg).toBe("ES256");
    expect(anon.claims.role).toBe("anon");
    expect(anon.claims.exp - anon.claims.iat).toBe(600);
    expect(service.claims.role).toBe("service_role");
    expect(service.claims.exp - service.claims.iat).toBe(60);
  });
});

describe("the proxy re-signs what it can verify, and nothing else", () => {
  let upstream: http.Server;
  let proxy: http.Server;
  const seen: (string | undefined)[] = [];
  let env: Record<string, string>;

  beforeAll(async () => {
    makeKeys();
    upstream = http.createServer((req, res) => {
      seen.push(req.headers.authorization);
      res.writeHead(200, { "content-type": "application/json" });
      res.end("[]");
    });
    await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", r));
    const free = http.createServer();
    await new Promise<void>((r) => free.listen(0, "127.0.0.1", r));
    const proxyPort = (free.address() as AddressInfo).port;
    await new Promise<void>((r) => free.close(() => r()));
    env = {
      MW_STACK_KEYS_FILE: keysFile,
      MW_STACK_REST_URL: `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`,
      MW_STACK_PROXY_PORT: String(proxyPort),
    };
    proxy = await startRestProxy(env);
  });
  afterAll(async () => {
    proxy.closeAllConnections();
    await new Promise<void>((r) => proxy.close(() => r()));
    await new Promise<void>((r) => upstream.close(() => r()));
  });

  async function through(token: string | null) {
    const headers: Record<string, string> = {};
    if (token) headers.authorization = `Bearer ${token}`;
    await fetch(
      `http://127.0.0.1:${env.MW_STACK_PROXY_PORT}/rest/v1/stations`,
      { headers },
    );
    return seen.at(-1);
  }

  it("a member's token that has run out goes up fresh: same role and sub, iat now", async () => {
    const keys = readStackKeys(env);
    const now = Math.floor(Date.now() / 1000);
    const stale = forgeToken(
      { role: "authenticated", sub: USER, iat: now - 3600, exp: now - 3540 },
      {
        key: keys.signing.privateKey,
        header: { alg: "ES256", kid: keys.signing.kid },
      },
    );
    const sent = (await through(stale))!.replace(/^Bearer /, "");
    expect(sent).not.toBe(stale);
    const { header, claims } = decode(sent);
    expect(header.kid).toBe(keys.signing.kid);
    expect(claims.role).toBe("authenticated");
    expect(claims.sub).toBe(USER);
    expect(Math.abs(claims.iat - now)).toBeLessThanOrEqual(2);
  });

  it("each of the four roles is re-signed as that role", async () => {
    const e = newStackEnv(env);
    for (const [token, role] of [
      [e.NEXT_PUBLIC_SUPABASE_ANON_KEY, "anon"],
      [e.SUPABASE_SERVICE_ROLE_KEY, "service_role"],
      [memberToken(USER, env), "authenticated"],
      [platformServerToken(USER, env), "platform_server"],
    ] as const) {
      const sent = (await through(token))!.replace(/^Bearer /, "");
      expect(decode(sent).claims.role).toBe(role);
    }
  });

  it.each([
    ["a stranger's key", () => forgeToken({ role: "service_role" })],
    ["alg none", () => forgeUnsigned({ role: "service_role" })],
    [
      "a changed payload",
      () => {
        const [h, , s] = memberToken(USER, env).split(".");
        const body = Buffer.from(
          JSON.stringify({ role: "service_role", iat: 1, exp: 9e9 }),
        ).toString("base64url");
        return `${h}.${body}.${s}`;
      },
    ],
  ])("%s goes up unchanged, for PostgREST to refuse", async (_, make) => {
    const token = make();
    expect(await through(token)).toBe(`Bearer ${token}`);
  });

  it("no token goes up as none", async () => {
    expect(await through(null)).toBeUndefined();
  });
});

describe("the default key file", () => {
  it("is stack/.env beside compose.yaml (Compose reads it for MW_STACK_JWKS)", () => {
    const file = join(DB, "stack", ".env");
    if (existsSync(file)) expect(readStackKeys({}).jwks.keys.length).toBe(2);
    else expect(() => readStackKeys({})).toThrow(/stack:up/);
  });
});

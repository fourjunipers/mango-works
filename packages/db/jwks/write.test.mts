/**
 * The build step that writes each app's public key set (neon-move-plan.md
 * §8b.7, §8b.9 row 4.1; Mark, 11 Dec 2026). It runs before `next build` in
 * both apps and writes public/.well-known/jwks/<version>.json from MW_JWKS:
 *
 * - each file holds exactly the keys of its set in the variable: the same
 *   count, the same kids, the same key material, no private part, and
 *   nothing else is written to the folder;
 * - with a previous version named, both files are written, each its own set;
 * - a variable that does not parse refuses the build (never an empty or
 *   partial set);
 * - a private key in MW_JWT_PRIVATE_KEY whose public half is not served
 *   under the same kid (current or previous file) refuses the build;
 * - MW_JWKS absent entirely (Mark, 11 Dec 2026, while the Neon switch is
 *   off): the build passes, writes no key file and logs one warning line.
 *
 * Nothing here may print a private part: the keys are made in the test and
 * every assertion on them compares booleans or public members.
 */
import { generateKeyPairSync } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { writeJwks } from "./write.mts";

type Pair = {
  kid: string;
  privateText: string;
  publicJwk: Record<string, string>;
  d: string;
};

function pair(kid: string): Pair {
  const { privateKey, publicKey } = generateKeyPairSync("ec", {
    namedCurve: "P-256",
  });
  const priv = privateKey.export({ format: "jwk" }) as Record<string, string>;
  const pub = publicKey.export({ format: "jwk" }) as Record<string, string>;
  return {
    kid,
    d: priv.d,
    privateText: JSON.stringify({ ...priv, kid }),
    publicJwk: {
      kty: pub.kty,
      crv: pub.crv,
      x: pub.x,
      y: pub.y,
      kid,
      alg: "ES256",
      use: "sig",
    },
  };
}

const A = pair("local-2026-12-a");
const B = pair("local-2026-12-b");
const C = pair("local-2026-12-c");

const dirs: string[] = [];
function publicDir() {
  const dir = mkdtempSync(join(tmpdir(), "mw-jwks-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const jwksDir = (pub: string) => join(pub, ".well-known", "jwks");
const served = (pub: string, version: string) =>
  JSON.parse(readFileSync(join(jwksDir(pub), `${version}.json`), "utf8")) as {
    keys: Record<string, unknown>[];
  };

function run(env: Record<string, string | undefined>) {
  const pub = publicDir();
  const lines: string[] = [];
  const result = writeJwks({
    env,
    publicDir: pub,
    log: (line) => lines.push(line),
  });
  return { pub, lines, result, text: lines.join("\n") };
}

const set = (version: string, ...keys: Pair[]) => ({
  version,
  keys: keys.map((k) => k.publicJwk),
});

const variable = (
  current: ReturnType<typeof set>,
  previous?: ReturnType<typeof set>,
) => JSON.stringify(previous ? { ...current, previous } : current);

/** No line logged or reason given repeats a private part or the variable. */
function expectNoSecret(text: string, ...pairs: Pair[]) {
  for (const p of pairs) {
    expect(text.includes(p.d)).toBe(false);
    expect(text.includes(p.privateText)).toBe(false);
  }
}

describe("each file serves exactly the keys in its variable", () => {
  it("the same count, kids and key material, no private part, nothing else", () => {
    const { pub, result } = run({ MW_JWKS: variable(set("v1", A, B)) });
    expect(result.ok).toBe(true);
    expect(readdirSync(jwksDir(pub))).toEqual(["v1.json"]);
    const file = served(pub, "v1");
    expect(Object.keys(file)).toEqual(["keys"]);
    expect(file.keys).toHaveLength(2);
    expect(file.keys.map((k) => k.kid)).toEqual([A.kid, B.kid]);
    for (const [i, p] of [A, B].entries()) {
      expect(file.keys[i].x).toBe(p.publicJwk.x);
      expect(file.keys[i].y).toBe(p.publicJwk.y);
      expect(file.keys[i].kty).toBe("EC");
      expect(file.keys[i].crv).toBe("P-256");
      expect("d" in file.keys[i]).toBe(false);
      expect(Object.keys(file.keys[i]).sort()).toEqual(
        ["alg", "crv", "kid", "kty", "use", "x", "y"].sort(),
      );
    }
  });

  it("writes only under .well-known/jwks, and removes a file a former build left there", () => {
    const pub = publicDir();
    mkdirSync(jwksDir(pub), { recursive: true });
    writeFileSync(join(jwksDir(pub), "old.json"), '{"keys":[]}');
    writeFileSync(join(pub, "keep.txt"), "not ours");
    const result = writeJwks({
      env: { MW_JWKS: variable(set("v2", A)) },
      publicDir: pub,
      log: () => {},
    });
    expect(result.ok).toBe(true);
    expect(readdirSync(jwksDir(pub))).toEqual(["v2.json"]);
    expect(readFileSync(join(pub, "keep.txt"), "utf8")).toBe("not ours");
  });

  it("serves alg ES256 and use sig even when the variable leaves them out", () => {
    const bare = { ...A.publicJwk } as Record<string, string>;
    delete bare.alg;
    delete bare.use;
    const { pub, result } = run({
      MW_JWKS: JSON.stringify({ version: "v1", keys: [bare] }),
    });
    expect(result.ok).toBe(true);
    expect(served(pub, "v1").keys[0]).toMatchObject({
      alg: "ES256",
      use: "sig",
    });
  });
});

describe("a previous version is served beside the current one", () => {
  it("both files, each with its own set", () => {
    const { pub, result } = run({
      MW_JWKS: variable(set("v2", B), set("v1", A, B)),
    });
    expect(result.ok).toBe(true);
    expect(readdirSync(jwksDir(pub)).sort()).toEqual(["v1.json", "v2.json"]);
    expect(served(pub, "v2").keys.map((k) => k.kid)).toEqual([B.kid]);
    expect(served(pub, "v1").keys.map((k) => k.kid)).toEqual([A.kid, B.kid]);
    expect(served(pub, "v1").keys[0].x).toBe(A.publicJwk.x);
  });

  it("refuses a previous version with the current version's name", () => {
    const { pub, result } = run({
      MW_JWKS: variable(set("v1", B), set("v1", A)),
    });
    expect(result.ok).toBe(false);
    expect(existsSync(join(jwksDir(pub), "v1.json"))).toBe(false);
  });

  it("refuses one kid with two different keys across the two sets", () => {
    const clash = { ...B.publicJwk, kid: A.kid };
    const { result } = run({
      MW_JWKS: JSON.stringify({
        version: "v2",
        keys: [clash],
        previous: { version: "v1", keys: [A.publicJwk] },
      }),
    });
    expect(result.ok).toBe(false);
  });
});

describe("the build is refused if the variable does not parse", () => {
  const bad: [string, string][] = [
    ["empty", ""],
    ["not JSON", "{not json"],
    ["an array", JSON.stringify([A.publicJwk])],
    ["no version", JSON.stringify({ keys: [A.publicJwk] })],
    ["a version that is not a safe file name", variable(set("../v1", A))],
    ["a version with a capital or dot", variable(set("V1.x", A))],
    ["no keys member", JSON.stringify({ version: "v1" })],
    ["an empty set", JSON.stringify({ version: "v1", keys: [] })],
    [
      "an unknown top-level member",
      JSON.stringify({ ...set("v1", A), extra: 1 }),
    ],
    [
      "a key with a private part",
      JSON.stringify({ version: "v1", keys: [{ ...A.publicJwk, d: A.d }] }),
    ],
    [
      "a previous set with a private part",
      JSON.stringify({
        ...set("v2", B),
        previous: { version: "v1", keys: [{ ...A.publicJwk, d: A.d }] },
      }),
    ],
    [
      "a key with no kid",
      JSON.stringify({
        version: "v1",
        keys: [{ ...A.publicJwk, kid: undefined }],
      }),
    ],
    [
      "two keys under one kid",
      JSON.stringify({
        version: "v1",
        keys: [A.publicJwk, { ...B.publicJwk, kid: A.kid }],
      }),
    ],
    [
      "an RSA key",
      JSON.stringify({
        version: "v1",
        keys: [{ kty: "RSA", kid: "r", n: "x", e: "AQAB" }],
      }),
    ],
    [
      "another curve",
      JSON.stringify({
        version: "v1",
        keys: [{ ...A.publicJwk, crv: "P-384" }],
      }),
    ],
    [
      "another alg",
      JSON.stringify({
        version: "v1",
        keys: [{ ...A.publicJwk, alg: "HS256" }],
      }),
    ],
    [
      "use enc",
      JSON.stringify({ version: "v1", keys: [{ ...A.publicJwk, use: "enc" }] }),
    ],
    [
      "a point not on the curve",
      JSON.stringify({
        version: "v1",
        keys: [{ ...A.publicJwk, y: A.publicJwk.x }],
      }),
    ],
    [
      "an unknown key member",
      JSON.stringify({
        version: "v1",
        keys: [{ ...A.publicJwk, x5u: "https://x" }],
      }),
    ],
    [
      "a previous set with no version",
      JSON.stringify({ ...set("v2", B), previous: { keys: [A.publicJwk] } }),
    ],
    [
      "an unknown member in previous",
      JSON.stringify({
        ...set("v2", B),
        previous: { ...set("v1", A), more: [] },
      }),
    ],
  ];

  it.each(bad)("%s: refused, no key file written", (_, value) => {
    const { pub, result, text } = run({ MW_JWKS: value });
    expect(result.ok).toBe(false);
    expect(existsSync(jwksDir(pub)) ? readdirSync(jwksDir(pub)) : []).toEqual(
      [],
    );
    if (!result.ok) expectNoSecret(result.reason + text, A, B);
  });

  it("the reason never repeats the variable's text", () => {
    const value = JSON.stringify({
      version: "v1",
      keys: [{ ...A.publicJwk, d: A.d }],
    });
    const { result, text } = run({ MW_JWKS: value });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason.includes(value)).toBe(false);
      expectNoSecret(result.reason + text, A);
    }
  });
});

describe("the private key's public half must be in a file this build serves", () => {
  it("in the current set, under the same kid: built", () => {
    const { result, text } = run({
      MW_JWKS: variable(set("v1", A)),
      MW_JWT_PRIVATE_KEY: A.privateText,
    });
    expect(result.ok).toBe(true);
    expectNoSecret(text, A);
  });

  it("in the previous set only, under the same kid: built", () => {
    const { result } = run({
      MW_JWKS: variable(set("v2", B), set("v1", A)),
      MW_JWT_PRIVATE_KEY: A.privateText,
    });
    expect(result.ok).toBe(true);
  });

  it("in neither set: refused, and no key file is left", () => {
    const { pub, result, text } = run({
      MW_JWKS: variable(set("v2", B), set("v1", A)),
      MW_JWT_PRIVATE_KEY: C.privateText,
    });
    expect(result.ok).toBe(false);
    expect(existsSync(jwksDir(pub)) ? readdirSync(jwksDir(pub)) : []).toEqual(
      [],
    );
    if (!result.ok) expectNoSecret(result.reason + text, A, B, C);
  });

  it("its kid served but with other key material: refused", () => {
    const relabelled = JSON.stringify({
      ...JSON.parse(C.privateText),
      kid: A.kid,
    });
    const { result, text } = run({
      MW_JWKS: variable(set("v1", A)),
      MW_JWT_PRIVATE_KEY: relabelled,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expectNoSecret(result.reason + text, A, C);
  });

  it("its key material served but under another kid: refused", () => {
    const relabelled = JSON.stringify({
      ...JSON.parse(A.privateText),
      kid: "local-2026-12-z",
    });
    const { result } = run({
      MW_JWKS: variable(set("v1", A)),
      MW_JWT_PRIVATE_KEY: relabelled,
    });
    expect(result.ok).toBe(false);
  });

  it.each([
    ["not JSON", "SECRET{"],
    [
      "no kid",
      JSON.stringify({ ...JSON.parse(A.privateText), kid: undefined }),
    ],
    ["no private part", JSON.stringify(A.publicJwk)],
  ])(
    "a private key that does not parse (%s): refused, never repeated",
    (_, value) => {
      const { result, text } = run({
        MW_JWKS: variable(set("v1", A)),
        MW_JWT_PRIVATE_KEY: value,
      });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect((result.reason + text).includes(value)).toBe(false);
        expectNoSecret(result.reason + text, A);
      }
    },
  );

  it("no private key at all with a set served: built (a rotation's first deploy)", () => {
    const { result } = run({ MW_JWKS: variable(set("v1", A, B)) });
    expect(result.ok).toBe(true);
  });
});

describe("MW_JWKS absent entirely (Mark, 11 Dec 2026, Neon switch off)", () => {
  it("the build passes, writes no key file and logs one warning line", () => {
    const { pub, result, lines } = run({});
    expect(result.ok).toBe(true);
    expect(existsSync(jwksDir(pub)) ? readdirSync(jwksDir(pub)) : []).toEqual(
      [],
    );
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/warning/i);
    expect(lines[0]).toMatch(/MW_JWKS/);
  });

  it("removes a key file a former build left, so nothing stale is served", () => {
    const pub = publicDir();
    mkdirSync(jwksDir(pub), { recursive: true });
    writeFileSync(join(jwksDir(pub), "v0.json"), '{"keys":[]}');
    const result = writeJwks({ env: {}, publicDir: pub, log: () => {} });
    expect(result.ok).toBe(true);
    expect(existsSync(jwksDir(pub)) ? readdirSync(jwksDir(pub)) : []).toEqual(
      [],
    );
  });

  it("but with a private key present: refused (its public half is in no served file)", () => {
    const { result, text } = run({ MW_JWT_PRIVATE_KEY: A.privateText });
    expect(result.ok).toBe(false);
    if (!result.ok) expectNoSecret(result.reason + text, A);
  });
});

describe("MW_JWKS absent with the Neon switch on (row 4.7): the build is refused", () => {
  it("switch on (better-auth), no MW_JWKS and no private key: refused, no key file, the reason names both", () => {
    const { pub, result } = run({ NEXT_PUBLIC_MW_SIGN_IN: "better-auth" });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toMatch(/MW_JWKS/);
      expect(result.reason).toMatch(/NEXT_PUBLIC_MW_SIGN_IN/);
    }
    expect(existsSync(jwksDir(pub)) ? readdirSync(jwksDir(pub)) : []).toEqual([]);
  });

  it("switch on, a key file a former build left: refused and the file removed", () => {
    const pub = publicDir();
    mkdirSync(jwksDir(pub), { recursive: true });
    writeFileSync(join(jwksDir(pub), "v0.json"), '{"keys":[]}');
    const result = writeJwks({
      env: { NEXT_PUBLIC_MW_SIGN_IN: "better-auth" },
      publicDir: pub,
      log: () => {},
    });
    expect(result.ok).toBe(false);
    expect(existsSync(jwksDir(pub)) ? readdirSync(jwksDir(pub)) : []).toEqual([]);
  });

  it.each([
    ["unset", {}],
    ["empty", { NEXT_PUBLIC_MW_SIGN_IN: "" }],
    ["supabase", { NEXT_PUBLIC_MW_SIGN_IN: "supabase" }],
  ])("switch off (%s): still only the warning", (_, env) => {
    const { result, lines } = run(env);
    expect(result.ok).toBe(true);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/warning/i);
  });

  it("a switch value that is neither: refused, the value never repeated", () => {
    const { result, text } = run({ NEXT_PUBLIC_MW_SIGN_IN: "better-auth-typo-zq" });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toMatch(/NEXT_PUBLIC_MW_SIGN_IN/);
      expect((result.reason + text).includes("typo-zq")).toBe(false);
    }
  });

  it("switch on with a set served: built as before", () => {
    const { result } = run({
      NEXT_PUBLIC_MW_SIGN_IN: "better-auth",
      MW_JWKS: JSON.stringify({ version: "v1", keys: [A.publicJwk] }),
      MW_JWT_PRIVATE_KEY: A.privateText,
    });
    expect(result.ok).toBe(true);
  });
});

describe("the log line of a build that wrote files", () => {
  it("names each file and its kids, and no key material", () => {
    const { result, text } = run({
      MW_JWKS: variable(set("v2", B), set("v1", A, B)),
      MW_JWT_PRIVATE_KEY: B.privateText,
    });
    expect(result.ok).toBe(true);
    expect(text).toContain("v2.json");
    expect(text).toContain("v1.json");
    expect(text).toContain(B.kid);
    for (const p of [A, B]) {
      expect(text.includes(p.publicJwk.x)).toBe(false);
      expect(text.includes(p.publicJwk.y)).toBe(false);
    }
    expectNoSecret(text, A, B);
  });
});

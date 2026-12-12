/**
 * The three small scripts of §8b.9 row 4.1, run as Node runs them:
 *
 * - new-key-pair.mts: prints a new P-256 pair (the private JWK with its kid,
 *   and the public JWK for MW_JWKS) to the screen and writes nothing;
 * - write-cli.mts: the build step each app runs before `next build`
 *   (`prebuild`); exit 1 refuses the build;
 * - check-addresses.mts: the runbook's read-only check of the two registered
 *   addresses: status, redirect yes or no, kids, and whether both files hold
 *   the same keys. It prints no key material.
 *
 * Assertions on key material compare booleans or public members only, so a
 * failure prints no private part.
 */
import { spawn, spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { checkAddresses } from "./check-addresses.mts";

const HERE = import.meta.dirname;
const NODE_FLAGS = ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON"];

const dirs: string[] = [];
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), "mw-jwks-script-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function runScript(
  script: string,
  args: string[],
  env: NodeJS.ProcessEnv = {},
  cwd = tempDir(),
) {
  const r = spawnSync(
    process.execPath,
    [...NODE_FLAGS, join(HERE, script), ...args],
    {
      cwd,
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        ...env,
      },
    },
  );
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, cwd };
}

const jsonLines = (text: string) =>
  text
    .split(/\r?\n/)
    .filter((l) => l.trim().startsWith("{"))
    .map((l) => JSON.parse(l) as Record<string, unknown>);

describe("new-key-pair.mts", () => {
  it("prints a private JWK with its kid and the matching public JWK", () => {
    const { status, stdout } = runScript("new-key-pair.mts", [
      "staging-2026-12",
    ]);
    expect(status).toBe(0);
    const [priv, pub] = jsonLines(stdout);
    expect(typeof priv.d === "string" && (priv.d as string).length > 0).toBe(
      true,
    );
    expect(priv.kid).toBe("staging-2026-12");
    expect(priv.kty).toBe("EC");
    expect(priv.crv).toBe("P-256");
    expect("d" in pub).toBe(false);
    expect(pub.kid).toBe("staging-2026-12");
    expect(pub.alg).toBe("ES256");
    expect(pub.use).toBe("sig");
    expect(pub.x === priv.x && pub.y === priv.y).toBe(true);
  });

  it("makes a new pair each run", () => {
    const one = jsonLines(runScript("new-key-pair.mts", ["k-1"]).stdout)[1];
    const two = jsonLines(runScript("new-key-pair.mts", ["k-1"]).stdout)[1];
    expect(one.x === two.x).toBe(false);
  });

  it("writes nothing: its working folder and its own folder are unchanged", () => {
    const before = readdirSync(HERE).sort();
    const { cwd, status } = runScript("new-key-pair.mts", ["k-2"]);
    expect(status).toBe(0);
    expect(readdirSync(cwd)).toEqual([]);
    expect(readdirSync(HERE).sort()).toEqual(before);
  });

  it.each([[[]], [["Bad Kid"]], [["../x"]], [["a", "b"]]])(
    "refuses a missing or unsafe kid (%j), printing no key",
    (args) => {
      const { status, stdout } = runScript("new-key-pair.mts", args);
      expect(status).not.toBe(0);
      expect(jsonLines(stdout)).toEqual([]);
    },
  );
});

describe("write-cli.mts, the apps' prebuild", () => {
  const key = () => {
    const { publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const p = publicKey.export({ format: "jwk" });
    return {
      kty: p.kty,
      crv: p.crv,
      x: p.x,
      y: p.y,
      kid: "local-k",
      alg: "ES256",
      use: "sig",
    };
  };

  it("writes the files and exits 0", () => {
    const pub = tempDir();
    const r = runScript("write-cli.mts", [pub], {
      MW_JWKS: JSON.stringify({ version: "v1", keys: [key()] }),
    });
    expect(r.status).toBe(0);
    expect(readdirSync(join(pub, ".well-known", "jwks"))).toEqual(["v1.json"]);
  });

  it("refuses the build (exit 1) when the variable does not parse", () => {
    const pub = tempDir();
    const r = runScript("write-cli.mts", [pub], { MW_JWKS: "{oops" });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/MW_JWKS/);
    expect(r.stderr.includes("{oops")).toBe(false);
  });

  it("with the variable absent, exits 0 and prints one warning line", () => {
    const pub = tempDir();
    const r = runScript("write-cli.mts", [pub], {});
    expect(r.status).toBe(0);
    const lines = (r.stdout + r.stderr).split(/\r?\n/).filter(Boolean);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/warning/i);
  });

  it("with the variable absent and the Neon switch on: refuses the build (exit 1)", () => {
    const pub = tempDir();
    const r = runScript("write-cli.mts", [pub], { NEXT_PUBLIC_MW_SIGN_IN: "better-auth" });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/MW_JWKS/);
  });

  it("refuses to run without a public folder", () => {
    const r = runScript("write-cli.mts", [], {});
    expect(r.status).not.toBe(0);
  });
});

describe("check-addresses.mts", () => {
  const { publicKey, privateKey } = generateKeyPairSync("ec", {
    namedCurve: "P-256",
  });
  const pub = publicKey.export({ format: "jwk" });
  const priv = privateKey.export({ format: "jwk" });
  const A = {
    kty: "EC",
    crv: "P-256",
    x: pub.x,
    y: pub.y,
    kid: "local-a",
    alg: "ES256",
    use: "sig",
  };
  const other = (() => {
    const p = generateKeyPairSync("ec", {
      namedCurve: "P-256",
    }).publicKey.export({ format: "jwk" });
    return { ...A, x: p.x, y: p.y };
  })();

  let server: http.Server;
  let base = "";
  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const json = (body: unknown) => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
      };
      if (req.url === "/a.json" || req.url === "/a2.json")
        return json({ keys: [A] });
      if (req.url === "/other.json") return json({ keys: [other] });
      if (req.url === "/private.json")
        return json({ keys: [{ ...A, d: priv.d }] });
      if (req.url === "/html") {
        res.writeHead(200, { "content-type": "text/html" });
        return res.end("<html>sign in</html>");
      }
      if (req.url === "/moved.json") {
        res.writeHead(302, { location: "/a.json" });
        return res.end();
      }
      if (req.url === "/perm.json") {
        res.writeHead(308, { location: "/a.json" });
        return res.end();
      }
      res.writeHead(404);
      res.end("not found");
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  const noMaterial = (text: string) => {
    for (const v of [pub.x, pub.y, priv.d, other.x, other.y])
      expect(text.includes(v!)).toBe(false);
  };

  it("two addresses answering 200, no redirect, the same keys: ok", async () => {
    const r = await checkAddresses([`${base}/a.json`, `${base}/a2.json`]);
    expect(r.ok).toBe(true);
    const text = r.lines.join("\n");
    expect(text).toMatch(/200/);
    expect(text).toMatch(/redirect: no/);
    expect(text).toContain("local-a");
    expect(text).toMatch(/same keys: yes/);
    noMaterial(text);
  });

  it.each([
    ["/moved.json", /redirect: yes/],
    ["/perm.json", /redirect: yes/],
    ["/missing.json", /404/],
    ["/html", /not a key set/],
    ["/private.json", /private part: YES/],
  ])("%s: not ok, and says why without key material", async (path, why) => {
    const r = await checkAddresses([`${base}${path}`, `${base}/a.json`]);
    expect(r.ok).toBe(false);
    const text = r.lines.join("\n");
    expect(text).toMatch(why);
    noMaterial(text);
  });

  it("the same kid with other key material at the two addresses: not ok", async () => {
    const r = await checkAddresses([`${base}/a.json`, `${base}/other.json`]);
    expect(r.ok).toBe(false);
    expect(r.lines.join("\n")).toMatch(/same keys: no/);
    noMaterial(r.lines.join("\n"));
  });

  it("an address that does not answer: not ok", async () => {
    const r = await checkAddresses([
      `http://127.0.0.1:1/x.json`,
      `${base}/a.json`,
    ]);
    expect(r.ok).toBe(false);
  });

  it("refuses anything but exactly two https or loopback addresses", async () => {
    await expect(checkAddresses([`${base}/a.json`])).rejects.toThrow(
      /two addresses/,
    );
    await expect(
      checkAddresses(["http://example.com/a.json", `${base}/a.json`]),
    ).rejects.toThrow(/https/);
  });

  // The server above runs in this process, so the child runs asynchronously
  // (a synchronous one would block the server it is asking).
  const runCheck = (...urls: string[]) =>
    new Promise<{ status: number | null; out: string }>((resolve) => {
      const child = spawn(process.execPath, [
        ...NODE_FLAGS,
        join(HERE, "check-addresses.mts"),
        ...urls,
      ]);
      let out = "";
      child.stdout.on("data", (b) => (out += b));
      child.stderr.on("data", (b) => (out += b));
      child.on("close", (status) => resolve({ status, out }));
    });

  it("as a script: exit 0 when ok, 1 when not", async () => {
    const ok = await runCheck(`${base}/a.json`, `${base}/a2.json`);
    expect(ok.status).toBe(0);
    const bad = await runCheck(`${base}/moved.json`, `${base}/a.json`);
    expect(bad.status).toBe(1);
    noMaterial(ok.out + bad.out);
  }, 30_000);
});

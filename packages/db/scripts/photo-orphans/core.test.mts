/**
 * The read-only orphan listing (issue #157): files in the three photo
 * buckets that no row names. Local stack only, by name; it deletes nothing
 * and prints no key. Staging and live are a separate step, on Mark's word.
 */
import { describe, expect, it } from "vitest";
import { findOrphans, parseArgs, run, type RunDeps } from "./core.mts";

describe("parseArgs: --target local, and nothing else", () => {
  it("takes --target local", () => {
    expect(parseArgs(["--target", "local"])).toEqual({ ok: true });
    expect(parseArgs(["--target=local"])).toEqual({ ok: true });
  });

  it.each([
    [[]],
    [["--target"]],
    [["--target", "staging"]],
    [["--target", "live"]],
    [["--target", "local", "--target", "local"]],
    [["--target", "local", "--delete"]],
    [["local"]],
  ])("%j is refused", (argv) => {
    expect(parseArgs(argv).ok).toBe(false);
  });
});

describe("findOrphans", () => {
  it("is every stored file no row names, by bucket, oldest first", () => {
    expect(
      findOrphans(
        [
          { bucket: "shop-photos", path: "s/a.webp", createdAt: "2026-12-02" },
          { bucket: "shop-photos", path: "s/b.webp", createdAt: "2026-12-01" },
          { bucket: "model-photos", path: "s/m/c.webp", createdAt: null },
          {
            bucket: "catalog-photos",
            path: "e/d.webp",
            createdAt: "2026-11-01",
          },
        ],
        {
          "shop-photos": new Set(["s/a.webp"]),
          "model-photos": new Set(),
          "catalog-photos": new Set(["e/d.webp"]),
        },
      ),
    ).toEqual([
      { bucket: "model-photos", path: "s/m/c.webp", createdAt: null },
      { bucket: "shop-photos", path: "s/b.webp", createdAt: "2026-12-01" },
    ]);
  });

  it("a path in another bucket's rows does not count", () => {
    expect(
      findOrphans(
        [{ bucket: "model-photos", path: "s/a.webp", createdAt: null }],
        {
          "shop-photos": new Set(["s/a.webp"]),
          "model-photos": new Set(),
          "catalog-photos": new Set(),
        },
      ),
    ).toHaveLength(1);
  });
});

function deps(
  over: Partial<RunDeps> = {},
): RunDeps & { out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    argv: ["--target", "local"],
    env: {
      NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:56431",
      SUPABASE_SERVICE_ROLE_KEY: "a-secret-key",
    },
    listBucket: async (bucket) =>
      bucket === "shop-photos"
        ? [{ path: "s/a.webp", createdAt: "2026-12-01" }]
        : [],
    referenced: async () => ({
      "shop-photos": new Set<string>(),
      "model-photos": new Set<string>(),
      "catalog-photos": new Set<string>(),
    }),
    print: (line) => out.push(line),
    printError: (line) => err.push(line),
    out,
    err,
    ...over,
  };
}

describe("run", () => {
  it("lists the orphans and exits 0", async () => {
    const d = deps();
    expect(await run(d)).toBe(0);
    expect(d.out.join("\n")).toContain("shop-photos\ts/a.webp\t2026-12-01");
    expect(d.out.join("\n")).toContain("1 file");
  });

  it.each([
    ["staging", "https://qafhmdxsodeqkeznafaq.supabase.co"],
    ["live", "https://mfaqydyoweerlqsgwnay.supabase.co"],
    ["another host", "http://example.test:54321"],
    ["a look-alike", "http://127.0.0.1.example.test:54321"],
  ])("refuses %s, with nothing read", async (_, url) => {
    let read = false;
    const d = deps({
      env: { NEXT_PUBLIC_SUPABASE_URL: url, SUPABASE_SERVICE_ROLE_KEY: "k" },
      listBucket: async () => {
        read = true;
        return [];
      },
      referenced: async () => {
        read = true;
        return {
          "shop-photos": new Set<string>(),
          "model-photos": new Set<string>(),
          "catalog-photos": new Set<string>(),
        };
      },
    });
    expect(await run(d)).toBe(1);
    expect(read).toBe(false);
  });

  it("a bucket that can't be listed in full is an error, not an empty list", async () => {
    const d = deps({ listBucket: async () => null });
    expect(await run(d)).toBe(1);
    expect(d.out).toEqual([]);
  });

  it("prints no key, not even in an error", async () => {
    const d = deps({
      referenced: async () => {
        throw new Error("boom a-secret-key");
      },
    });
    expect(await run(d)).toBe(1);
    expect([...d.out, ...d.err].join("\n")).not.toContain("a-secret-key");
  });
});

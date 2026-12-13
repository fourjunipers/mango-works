/**
 * Neon step 5.8: nothing reachable from either app's proxy.ts may touch the
 * database. Netlify runs proxy.ts as an Edge Function (Deno), where nobody
 * has proved pg works; with the switch on, the proxy reads cookies only.
 *
 * Followed file by file from apps/<app>/proxy.ts, as src/smoke's
 * import-graph test does (relative paths, the app's own @/, @mango/db/*,
 * @mango/core and @mango/booking), static and dynamic imports alike (a
 * dynamic import is bundled too). Every package it reaches outside the repo
 * is listed, and Better Auth's own files are followed as well, so a helper
 * of theirs that pulled in an adapter would show. Refused: pg, any other
 * Postgres driver or database adapter, @mango/db/direct, the Better Auth
 * instance and its registry, and better-auth's main entry (which builds an
 * instance). The other half, that neither built proxy bundle contains pg,
 * is checked after each real build (packages/db/built/*.built.test.mts).
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const DB = resolve(import.meta.dirname, "../..");
const REPO = resolve(DB, "../..");
const APPS = ["platform", "marketplace"] as const;

// A type-only import or export ("import type …", "export type … from") is
// erased by the compiler and bundles nothing, so it is not followed (brand.ts
// names role-sync.ts's IsListed type that way).
const IMPORTS =
  /(?:import|export)\s(?!type\s)[^;]*?from\s*["']([^"']+)["']|import\s*\(\s*["']([^"']+)["']\s*\)|import\s+["']([^"']+)["']|require\s*\(\s*["']([^"']+)["']\s*\)/g;

const asPath = (p: string) => p.replace(/\\/g, "/").toLowerCase();

const exportsOf = (pkg: string): Record<string, string | Record<string, string>> =>
  JSON.parse(readFileSync(join(REPO, "packages", pkg, "package.json"), "utf8")).exports ?? {};

function asFile(base: string): string | null {
  for (const ext of ["", ".ts", ".tsx", ".mts", ".js", ".mjs", ".cjs", "/index.ts", "/index.tsx"])
    if (existsSync(base + ext) && statSync(base + ext).isFile()) return base + ext;
  return null;
}

/** The repo file a module source names, an outside package's name, or null (JSON and the like). */
function resolveSource(from: string, source: string): { file: string } | { pkg: string } | null {
  if (source.startsWith(".")) {
    const file = asFile(resolve(dirname(from), source));
    return file ? { file } : null;
  }
  if (source.startsWith("@/")) {
    const app = APPS.find((a) => asPath(from).startsWith(asPath(join(REPO, "apps", a)) + "/"));
    if (!app) throw new Error(`${source} outside an app (${from})`);
    const file = asFile(join(REPO, "apps", app, source.slice(2)));
    return file ? { file } : null;
  }
  const mango = /^@mango\/(db|core|booking|config)(\/.*)?$/.exec(source);
  if (mango) {
    const target = exportsOf(mango[1])[`.${mango[2] ?? ""}`];
    const path = typeof target === "string" ? target : target?.default ?? target?.import;
    if (!path) throw new Error(`${source} is not one of @mango/${mango[1]}'s exports`);
    return { file: join(REPO, "packages", mango[1], path) };
  }
  return { pkg: source };
}

/** Every repo file and outside package reachable from `root`. */
function reachable(root: string) {
  const files = new Set<string>();
  const packages = new Set<string>();
  const stack = [root];
  while (stack.length) {
    const file = stack.pop()!;
    if (files.has(asPath(file))) continue;
    files.add(asPath(file));
    if (!/\.(m|c)?[jt]sx?$/.test(file)) continue;
    for (const m of readFileSync(file, "utf8").matchAll(IMPORTS)) {
      const next = resolveSource(file, m[1] ?? m[2] ?? m[3] ?? m[4]);
      if (!next) continue;
      if ("file" in next) stack.push(next.file);
      else packages.add(next.pkg);
    }
  }
  return { files, packages };
}

/** Better Auth's own files reachable from its entry `spec`, and the packages they import. */
function betterAuthReach(spec: string) {
  const packages = new Set<string>();
  const seen = new Set<string>();
  const stack: string[] = [createRequire(join(DB, "package.json")).resolve(spec)];
  while (stack.length) {
    const file = stack.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    for (const m of readFileSync(file, "utf8").matchAll(IMPORTS)) {
      const source = m[1] ?? m[2] ?? m[3] ?? m[4];
      if (source.startsWith(".")) {
        const next = asFile(resolve(dirname(file), source));
        if (next) stack.push(next);
        continue;
      }
      packages.add(source);
      if (/^(better-auth|@better-auth\/)/.test(source))
        stack.push(createRequire(file).resolve(source));
    }
  }
  return { files: seen, packages };
}

/** A package or file the proxy must never reach. */
const REFUSED_PACKAGE =
  /^(pg|pg-.*|pg\/.*|postgres|@neondatabase\/.*|kysely|kysely\/.*|drizzle-orm.*|@prisma\/.*|mongodb|mysql2?|better-sqlite3|@better-auth\/.*adapter.*|better-auth\/adapters.*|better-auth\/db.*|@mango\/db\/direct)$/;
const isRefusedPackage = (pkg: string) => REFUSED_PACKAGE.test(pkg) || pkg === "better-auth";
const REFUSED_FILES = [
  "packages/db/src/auth/better-auth/registry.ts",
  "packages/db/src/auth/better-auth/instance.ts",
  "packages/db/src/direct/index.ts",
].map((p) => asPath(join(REPO, p)));

describe("nothing reachable from either app's proxy.ts touches the database", () => {
  for (const app of APPS) {
    it(`${app}: no pg, adapter, @mango/db/direct, instance or registry`, () => {
      const { files, packages } = reachable(join(REPO, "apps", app, "proxy.ts"));
      // It does reach the sign-in helper's proxy side and its cookie check
      // (or this test would pass for nothing).
      expect(files.has(asPath(join(DB, "src/auth/proxy.ts")))).toBe(true);
      expect(files.has(asPath(join(DB, "src/auth/better-auth/proxy-path.ts")))).toBe(true);
      expect(packages.has("better-auth/cookies")).toBe(true);

      expect([...packages].filter(isRefusedPackage)).toEqual([]);
      expect(REFUSED_FILES.filter((f) => files.has(f))).toEqual([]);

      // Every Better Auth entry the proxy uses, followed through their own files.
      const betterAuth = [...packages].filter((p) => /^(better-auth|@better-auth\/)/.test(p));
      for (const entry of betterAuth) {
        const reach = betterAuthReach(entry);
        expect([...reach.packages].filter(isRefusedPackage), entry).toEqual([]);
        const adapters = [...reach.files].filter((f) => /[\\/](adapters?|db[\\/]adapter)[\\/]/.test(f));
        expect(adapters, entry).toEqual([]);
      }
    });
  }

  it("the check finds pg, the registry and an adapter (fixtures, through the real resolver)", () => {
    expect(isRefusedPackage("pg")).toBe(true);
    expect(isRefusedPackage("pg-pool")).toBe(true);
    expect(isRefusedPackage("kysely")).toBe(true);
    expect(isRefusedPackage("better-auth")).toBe(true);
    expect(isRefusedPackage("better-auth/adapters/kysely")).toBe(true);
    expect(isRefusedPackage("@better-auth/kysely-adapter")).toBe(true);
    expect(isRefusedPackage("@mango/db/direct")).toBe(true);
    expect(isRefusedPackage("better-auth/cookies")).toBe(false);
    expect(isRefusedPackage("next/server")).toBe(false);
    // The route reaches the registry (and so pg): the walk sees it.
    const route = reachable(join(DB, "src/auth/route.ts"));
    expect(route.files.has(REFUSED_FILES[0])).toBe(true);
    expect(route.packages.has("pg")).toBe(true);
    // A type-only import is not followed (it is erased), a value import is.
    const brand = reachable(join(DB, "src/auth/better-auth/brand.ts"));
    expect(brand.files.has(asPath(join(DB, "src/auth/better-auth/role-sync.ts")))).toBe(false);
    // role-sync.ts's own pg import is a type too; the registry's is a value.
    expect(reachable(join(DB, "src/auth/better-auth/role-sync.ts")).packages.has("pg")).toBe(false);
    expect(reachable(join(DB, "src/auth/better-auth/registry.ts")).packages.has("pg")).toBe(true);
    // better-auth's main entry reaches adapters: the walk of its files sees it.
    const main = betterAuthReach("better-auth");
    expect([...main.packages].some(isRefusedPackage) || [...main.files].some((f) => /[\\/]adapters?[\\/]/.test(f))).toBe(true);
  });
});

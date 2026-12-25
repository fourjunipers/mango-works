// Guarantees: checksums over the bytes as git stores them (a CRLF checkout
// gives the same checksum); Neon-only files merged with supabase/migrations by
// timestamp; the baseline's list of what it supersedes.
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  asCommitted,
  checksum,
  mergeFolders,
  readBaseline,
  readFolder,
} from "./files.mts";

const REPO = join(import.meta.dirname, "../../..");

function folder(files: Record<string, string | Buffer>): string {
  const dir = mkdtempSync(join(tmpdir(), "mw-migrate-"));
  for (const [name, body] of Object.entries(files))
    writeFileSync(join(dir, name), body);
  return dir;
}

describe("checksums", () => {
  it("are sha-256 in hex", () => {
    expect(checksum("select 1;\n")).toMatch(/^[0-9a-f]{64}$/);
  });

  it("a CRLF checkout gives the same text and checksum as the LF one git stores", () => {
    const lf = Buffer.from("create table t (\n  id int\n);\n");
    const crlf = Buffer.from("create table t (\r\n  id int\r\n);\r\n");
    expect(asCommitted(crlf)).toBe(asCommitted(lf));
    expect(checksum(asCommitted(crlf))).toBe(checksum(asCommitted(lf)));
  });

  it("one changed byte changes the checksum", () => {
    expect(checksum(asCommitted(Buffer.from("select 1;\n")))).not.toBe(
      checksum(asCommitted(Buffer.from("select 2;\n"))),
    );
  });

  it("a lone CR is a byte like any other (git keeps it too)", () => {
    expect(asCommitted(Buffer.from("a\rb"))).toBe("a\rb");
  });

  it("drops no byte-order mark silently: a BOM is a change", () => {
    expect(checksum(asCommitted(Buffer.from("﻿select 1;")))).not.toBe(
      checksum("select 1;"),
    );
  });

  it("every migration git holds is stored with LF endings, so normalising CRLF gives git's bytes", () => {
    const out = execFileSync(
      "git",
      ["ls-files", "--eol", "supabase/migrations", "supabase/neon-only"],
      {
        cwd: REPO,
        encoding: "utf8",
      },
    );
    const rows = out.trim().split("\n").filter(Boolean);
    expect(rows.length).toBeGreaterThanOrEqual(87);
    for (const row of rows) expect(row, row).toMatch(/^i\/(lf|none)\s/);
  });
});

describe("reading a folder", () => {
  it("reads version, name, folder and checksum, in version order", () => {
    const dir = folder({
      "20260101000200_second.sql": "select 2;\r\n",
      "20260101000100_first.sql": "select 1;\n",
      "README.md": "not a migration",
    });
    const files = readFolder(dir, "migrations");
    expect(files.map((f) => [f.version, f.name, f.folder])).toEqual([
      ["20260101000100", "first", "migrations"],
      ["20260101000200", "second", "migrations"],
    ]);
    expect(files[1].sql).toBe("select 2;\n");
    expect(files[1].checksum).toBe(checksum("select 2;\n"));
  });

  it("a missing folder is empty", () => {
    expect(
      readFolder(join(tmpdir(), "mw-migrate-no-such-folder"), "neon-only"),
    ).toEqual([]);
  });

  it.each([
    "2026010100010_short.sql",
    "20260101000100-dash.sql",
    "20260101000100_Upper.sql",
    "20260101000100_.sql",
    "x.sql",
  ])("refuses a .sql file named %s", (name) => {
    const dir = folder({ [name]: "select 1;" });
    expect(() => readFolder(dir, "migrations")).toThrow(/name/);
  });

  // Its own limit: it reads every migration.
  it("reads every file in supabase/migrations", () => {
    expect(
      readFolder(join(REPO, "supabase/migrations"), "migrations").length,
    ).toBeGreaterThanOrEqual(87);
  }, 30_000);
});

describe("merging the two folders", () => {
  it("one sequence by timestamp", () => {
    const a = readFolder(
      folder({ "20260101000100_a.sql": "1", "20260101000300_c.sql": "3" }),
      "migrations",
    );
    const b = readFolder(folder({ "20260101000200_b.sql": "2" }), "neon-only");
    expect(mergeFolders(a, b).map((f) => `${f.version}:${f.folder}`)).toEqual([
      "20260101000100:migrations",
      "20260101000200:neon-only",
      "20260101000300:migrations",
    ]);
  });

  it("refuses one timestamp in both folders", () => {
    const a = readFolder(folder({ "20260101000100_a.sql": "1" }), "migrations");
    const b = readFolder(folder({ "20260101000100_b.sql": "2" }), "neon-only");
    expect(() => mergeFolders(a, b)).toThrow(/20260101000100/);
  });
});

describe("the baseline", () => {
  it("is absent when its folder is", () => {
    expect(readBaseline(join(tmpdir(), "mw-migrate-no-baseline"))).toBeNull();
  });

  it("reads its files in order and the list it supersedes", () => {
    const dir = folder({
      "schema.sql": "create table a (id int);\n",
      "rows.sql": "insert into a values (1);\n",
      "baseline.json": JSON.stringify({
        files: ["schema.sql", "rows.sql"],
        superseded: [
          { version: "20260101000100", name: "a", checksum: "0".repeat(64) },
        ],
      }),
    });
    const b = readBaseline(dir)!;
    expect(b.files.map((f) => f.sql)).toEqual([
      "create table a (id int);\n",
      "insert into a values (1);\n",
    ]);
    expect(b.superseded).toEqual([
      { version: "20260101000100", name: "a", checksum: "0".repeat(64) },
    ]);
    expect(b.checksum).toMatch(/^[0-9a-f]{64}$/);
  });

  it.each([
    ["no files", { files: [], superseded: [] }],
    [
      "a bad version",
      {
        files: ["schema.sql"],
        superseded: [{ version: "1", name: "a", checksum: "0".repeat(64) }],
      },
    ],
    [
      "a bad checksum",
      {
        files: ["schema.sql"],
        superseded: [{ version: "20260101000100", name: "a", checksum: "x" }],
      },
    ],
    ["a missing file", { files: ["nope.sql"], superseded: [] }],
    ["a path outside", { files: ["../schema.sql"], superseded: [] }],
  ])("refuses a manifest with %s", (_label, manifest) => {
    const dir = folder({
      "schema.sql": "select 1;",
      "baseline.json": JSON.stringify(manifest),
    });
    expect(() => readBaseline(dir)).toThrow(/baseline.json/);
  });

  // Fable's review of PR 158, G: the baseline's files are plain SQL that pg's
  // query() can run, so no psql line and no COPY … FROM stdin.
  it.each([
    ["a \\restrict line", "\\restrict abc123\ncreate table a (id int);\n"],
    ["a \\unrestrict line", "create table a (id int);\n\\unrestrict abc123\n"],
    ["a \\connect line", "\\connect other\ncreate table a (id int);\n"],
    ["COPY from stdin", "COPY public.a (id) FROM stdin;\n1\n\\.\n"],
  ])("G. refuses a baseline file with %s", (_label, sql) => {
    const dir = folder({
      "schema.sql": sql,
      "baseline.json": JSON.stringify({
        files: ["schema.sql"],
        superseded: [
          { version: "20260101000100", name: "a", checksum: "0".repeat(64) },
        ],
      }),
    });
    expect(() => readBaseline(dir)).toThrow(/schema\.sql/);
  });

  it("C. refuses a baseline whose superseded list is empty", () => {
    const dir = folder({
      "schema.sql": "select 1;\n",
      "baseline.json": JSON.stringify({
        files: ["schema.sql"],
        superseded: [],
      }),
    });
    expect(() => readBaseline(dir)).toThrow(/superseded/);
  });

  // Its own limit: it reads every migration.
  it("the repository's baseline: plain SQL, LF only, superseding every migration it was made from", () => {
    const b = readBaseline(join(REPO, "supabase/baseline"))!;
    expect(
      b.files.map((f) => f.path.replace(/\\/g, "/").split("/").at(-1)),
    ).toEqual(["schema.sql", "reference-rows.sql"]);
    const files = readFolder(join(REPO, "supabase/migrations"), "migrations");
    expect(b.superseded.length).toBe(91);
    for (const s of b.superseded) {
      const f = files.find((x) => x.version === s.version);
      expect(f, s.version).toBeDefined();
      expect([f!.name, f!.checksum]).toEqual([s.name, s.checksum]);
    }
    // Every migration up to the newest superseded one is on the list.
    const newest = b.superseded.at(-1)!.version;
    expect(
      files.filter((f) => f.version <= newest).map((f) => f.version),
    ).toEqual(b.superseded.map((s) => s.version));
    for (const f of b.files) {
      expect(f.sql).not.toMatch(/\r/);
      expect(f.sql).not.toMatch(/^\\/m);
      expect(f.sql).not.toMatch(/^COPY /m);
    }
  }, 30_000);

  it("the fixture baseline's list matches its fixture migrations", () => {
    const fixture = join(import.meta.dirname, "fixtures");
    const files = readFolder(join(fixture, "migrations"), "migrations");
    const b = readBaseline(join(fixture, "baseline"))!;
    for (const s of b.superseded) {
      const f = files.find((x) => x.version === s.version)!;
      expect(f, s.version).toBeDefined();
      expect([f.name, f.checksum]).toEqual([s.name, s.checksum]);
    }
  });
});

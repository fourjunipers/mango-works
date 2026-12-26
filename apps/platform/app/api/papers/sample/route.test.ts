/** /api/papers/sample: off unless asked for, invented papers only. */
import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "./route";

const ask = (query = "") =>
  GET(new Request(`http://localhost/api/papers/sample${query}`));

describe("/api/papers/sample", () => {
  beforeEach(() => {
    vi.stubEnv("PAPERS_SAMPLE_ROUTE", "on");
    vi.stubEnv("PAPERS_ENVIRONMENT", "test");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("is not there unless it is switched on where the environment says it is not live", async () => {
    vi.stubEnv("PAPERS_SAMPLE_ROUTE", "");
    expect((await ask()).status).toBe(404);
    vi.stubEnv("PAPERS_SAMPLE_ROUTE", "on");
    for (const name of ["live", "", "production"]) {
      vi.stubEnv("PAPERS_ENVIRONMENT", name);
      expect((await ask()).status, name).toBe(404);
    }
  });

  it("no file that sets up a deployed site or its build switches it on", () => {
    const repo = join(import.meta.dirname, "../../../../../..");
    const files = globSync(
      [
        "apps/*/netlify.toml",
        "apps/*/next.config.ts",
        "apps/*/package.json",
        "apps/*/.env*",
        "package.json",
        ".github/workflows/*.yml",
      ],
      { cwd: repo },
    ).filter((f) => !f.endsWith(".local"));
    expect(files.length).toBeGreaterThanOrEqual(8);
    for (const file of files)
      expect(readFileSync(join(repo, file), "utf8"), file).not.toMatch(
        /^(?!\s*#).*PAPERS_SAMPLE_ROUTE\s*[=:]\s*["']?on/m,
      );
  });

  it("sends one sample as a PDF nobody stores", async () => {
    const answer = await ask();
    expect(answer.status).toBe(200);
    expect(answer.headers.get("content-type")).toBe("application/pdf");
    expect(answer.headers.get("cache-control")).toBe("private, no-store");
    expect(answer.headers.get("server-timing")).toMatch(/^draw;dur=\d+/);
    const bytes = Buffer.from(await answer.arrayBuffer());
    expect(bytes.subarray(0, 5).toString()).toBe("%PDF-");
  });

  it("knows its samples' names and no other", async () => {
    expect((await ask("?name=12-agreement")).status).toBe(200);
    // The rental agreement's, signed and to sign by hand.
    for (const name of ["21-agreement-long-thai", "23-agreement-to-sign"]) {
      const answer = await ask(`?name=${name}`);
      expect(answer.headers.get("content-disposition")).toContain(`${name}.pdf`);
    }
    expect((await ask("?name=../../etc/passwd")).status).toBe(404);
  });
});

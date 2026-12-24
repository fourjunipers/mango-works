/** /api/papers/sample: off unless asked for, invented papers only. */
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
    expect((await ask("?name=../../etc/passwd")).status).toBe(404);
  });
});

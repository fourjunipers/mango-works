// Guarantee: the refresh on a Neon target is Neon's documented PATCH of the
// branch's Data API, and the run fails if it fails. Tested against a fake
// server on loopback: no Neon account, key or branch.
import { afterEach, describe, expect, it } from "vitest";
import { neonCheckEndpoint, neonRefresh } from "./refresh.mts";
import type { NeonApi } from "./targets.mts";
import { fakeNeon } from "./test-helpers.mts";

const api = (apiBase: string): NeonApi => ({
  apiBase,
  apiKey: "napi_secret_key",
  projectId: "proj-1",
  branchId: "br-1",
  database: "neondb",
  endpointId: "ep-a1",
});

let close: (() => Promise<unknown>) | undefined;
afterEach(async () => {
  await close?.();
  close = undefined;
});

describe("neonRefresh", () => {
  it("sends the documented PATCH with the key, and succeeds on 200", async () => {
    const f = await fakeNeon(() => ({
      status: 200,
      body: { settings: { db_schemas: ["public", "platform"] } },
    }));
    close = f.close;
    await neonRefresh(api(f.apiBase));
    expect(f.seen).toHaveLength(1);
    expect(f.seen[0]).toMatchObject({
      method: "PATCH",
      url: "/api/v2/projects/proj-1/branches/br-1/data-api/neondb",
      body: "{}",
    });
    expect(f.seen[0].headers.authorization).toBe("Bearer napi_secret_key");
    expect(f.seen[0].headers["content-type"]).toBe("application/json");
  });

  it("encodes the path's parts", async () => {
    const f = await fakeNeon(() => ({ status: 200, body: {} }));
    close = f.close;
    await neonRefresh({ ...api(f.apiBase), database: "my db/x" });
    expect(f.seen[0].url).toBe(
      "/api/v2/projects/proj-1/branches/br-1/data-api/my%20db%2Fx",
    );
  });

  it.each([400, 401, 404, 423, 500, 503])(
    "fails on HTTP %i, and never prints the key",
    async (status) => {
      const f = await fakeNeon((s) => ({
        status,
        body: { message: `echo ${s.headers.authorization}` },
      }));
      close = f.close;
      const err = await neonRefresh(api(f.apiBase)).then(
        () => null,
        (e: Error) => e,
      );
      expect(err).toBeInstanceOf(Error);
      expect(err!.message).toContain(String(status));
      expect(err!.message).not.toContain("napi_secret_key");
    },
  );

  it("fails when Neon cannot be reached", async () => {
    const f = await fakeNeon(() => ({ status: 200 }));
    await f.close();
    await expect(neonRefresh(api(f.apiBase))).rejects.toThrow(/refresh/i);
  });
});

describe("neonCheckEndpoint: the branch named is the one the connection reaches", () => {
  it("passes when the branch has the connection's endpoint", async () => {
    const f = await fakeNeon(() => ({
      status: 200,
      body: { endpoints: [{ id: "ep-other" }, { id: "ep-a1" }] },
    }));
    close = f.close;
    await neonCheckEndpoint(api(f.apiBase));
    expect(f.seen[0]).toMatchObject({
      method: "GET",
      url: "/api/v2/projects/proj-1/branches/br-1/endpoints",
    });
  });

  it("refuses a branch without it", async () => {
    const f = await fakeNeon(() => ({
      status: 200,
      body: { endpoints: [{ id: "ep-other" }] },
    }));
    close = f.close;
    await expect(neonCheckEndpoint(api(f.apiBase))).rejects.toThrow(/ep-a1/);
  });

  it("refuses when the API answers an error", async () => {
    const f = await fakeNeon(() => ({
      status: 404,
      body: { message: "not found" },
    }));
    close = f.close;
    await expect(neonCheckEndpoint(api(f.apiBase))).rejects.toThrow(/404/);
  });
});

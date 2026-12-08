// Fable's review of PR 158, F: the runner's connections ask for TCP keepalive,
// so a long file on a connection that looks idle to the network is not
// dropped by it.
import { describe, expect, it } from "vitest";
import { clientConfig } from "./runner.mts";
import { parseTarget } from "./targets.mts";

describe("F. keepAlive", () => {
  it("every connection the runner makes asks for TCP keepalive", () => {
    const local = parseTarget("local", {
      MIGRATE_LOCAL_DATABASE_URL: "postgresql://u:p@127.0.0.1:5432/db",
    });
    expect(clientConfig(local)).toMatchObject({ keepAlive: true });
    const neon = parseTarget("staging", {
      NEON_STAGING_DATABASE_URL:
        "postgresql://u:p@ep-cool-darkness-a1b2c3d4.ap-southeast-1.aws.neon.tech/db?sslmode=require",
      NEON_STAGING_API_KEY: "k",
      NEON_STAGING_PROJECT_ID: "p",
      NEON_STAGING_BRANCH_ID: "b",
    });
    expect(clientConfig(neon)).toMatchObject({
      keepAlive: true,
      ssl: { rejectUnauthorized: true },
    });
  });
});

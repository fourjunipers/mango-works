/**
 * Disables or wipes one user on a LOCAL database (remove.mts says what
 * each does and what it refuses):
 *
 *   MW_REMOVE_USER_DATABASE_URL=<the local stack's postgres address> \
 *     npm run users:remove -w @mango/db -- --disable <user id>
 *   ... -- --wipe <user id>
 *
 * The address goes in the worktree's root env file (never committed), and
 * is never printed. Exit 75 means "try again": nothing was changed.
 */
import pg from "pg";
import { runCli } from "./remove.mts";

if (import.meta.main) {
  const code = await runCli(process.argv.slice(2), process.env, console, async (config) => {
    const client = new pg.Client({ ...config, connectionTimeoutMillis: 10_000 });
    // An error on an idle client is logged by code only, never its text.
    client.on("error", () => undefined);
    await client.connect();
    return client;
  });
  process.exitCode = code;
}

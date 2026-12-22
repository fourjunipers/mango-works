import "server-only";
import { cache } from "react";
import { getTeam } from "./fleet-data";

/** How long a page waits for a name it can do without. */
const WAIT_MS = 1000;

const CODE = /^[A-Za-z0-9_]{1,40}$/;

/**
 * The team for a page that only words something by it: null when the read
 * fails or takes longer than a second, so it never breaks or holds up the
 * page. Once per request, the wait included. The log has the error's code
 * only, never its text.
 */
export const teamIfQuick = cache(async (tenantId: string) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      getTeam(tenantId),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject({ code: "too_slow" }), WAIT_MS);
      }),
    ]);
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    console.error(
      `team names not read (${typeof code === "string" && CODE.test(code) ? code : "unknown"})`,
    );
    return null;
  } finally {
    clearTimeout(timer);
  }
});

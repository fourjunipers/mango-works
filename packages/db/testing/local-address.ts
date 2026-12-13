// The loopback rule for the test stack's addresses (moved out of
// ./stack.mts at Neon step 5.7, unchanged): a plain .ts file with no
// import.meta, so Playwright's loader can read it too (./stack-db.ts).

const LOCAL = /^(127\.0\.0\.1|localhost|\[::1\])$/;

/**
 * Refuses anything but a loopback address: the database tests create and
 * delete users and shops, so they never run against a hosted database.
 */
export function assertLocal(address: string | undefined, what: string): URL {
  let url: URL;
  try {
    url = new URL(address ?? "");
  } catch {
    throw new Error(
      `${what} is not set or not an address: DB tests only run against a local stack (127.0.0.1)`,
    );
  }
  if (!LOCAL.test(url.hostname))
    throw new Error(
      `${what} is ${url.hostname}: DB tests only run against a local stack (127.0.0.1)`,
    );
  return url;
}

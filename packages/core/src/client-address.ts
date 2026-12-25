/**
 * Who is calling, for a limit: the address Netlify's edge saw the connection
 * come from. Netlify sets this header on every request and replaces whatever
 * the caller sent under its name. No other header is read: a caller writes
 * those (`x-forwarded-for`), and a new value on each request would be a new
 * budget each time.
 */
export const CLIENT_ADDRESS_HEADER = "x-nf-client-connection-ip";

/** What every caller without a readable address shares (another host, local development). */
export const NO_ADDRESS = "unknown";

/**
 * The key to count a caller by: an IPv4 address as it is; an IPv6 one by its
 * first 64 bits, which is what one connection is given as a whole. Missing
 * or unreadable: one shared key, so a limit fails closed rather than open.
 */
export function clientAddressKey(headers: {
  get(name: string): string | null;
}): string {
  const address = headers.get(CLIENT_ADDRESS_HEADER)?.trim().toLowerCase() ?? "";
  if (isIPv4(address)) return address;
  const mapped = /^::ffff:([0-9.]+)$/.exec(address);
  if (mapped && isIPv4(mapped[1])) return mapped[1];
  return ipv6Network(address) ?? NO_ADDRESS;
}

function isIPv4(address: string): boolean {
  const parts = address.split(".");
  return (
    parts.length === 4 &&
    parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) <= 255)
  );
}

/** The first four groups of an IPv6 address, written one way, or null. */
function ipv6Network(address: string): string | null {
  if (!/^[0-9a-f:]+$/.test(address)) return null;
  const halves = address.split("::");
  if (halves.length > 2) return null;
  const groups = halves.map((half) => (half === "" ? [] : half.split(":")));
  if (groups.flat().some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  const given = groups.flat().length;
  if (halves.length === 1 ? given !== 8 : given > 7) return null;
  const all =
    halves.length === 1
      ? groups[0]
      : [...groups[0], ...Array<string>(8 - given).fill("0"), ...groups[1]];
  return `${all
    .slice(0, 4)
    .map((g) => parseInt(g, 16).toString(16))
    .join(":")}::/64`;
}

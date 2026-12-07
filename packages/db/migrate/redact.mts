// Nothing the runner prints may hold a connection string, a password or a key.
export function redact(text: string, secrets: string[]): string {
  let out = text;
  // Longest first, so an address goes whole before its password inside it.
  for (const s of [...secrets]
    .filter((x) => x && x.length >= 3)
    .sort((a, b) => b.length - a.length))
    out = out.split(s).join("[redacted]");
  // Any other address that slipped in: keep the scheme, drop the rest.
  return out.replace(
    /postgres(?:ql)?:\/\/[^\s'"]+/gi,
    "postgresql://[redacted]",
  );
}

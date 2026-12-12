// Loaded into a built app's `next start` by testing/built-app.mts (Node's
// --import, through NODE_OPTIONS), and only when a test asks for fake
// providers. Never imported by any source file and never part of a build
// (packages/db/built/*.built.test.mts checks both: a fake token endpoint in
// a deployed app would be a sign-in bypass). Test code only.
//
// Neon step 4.7: Google and LINE faked the way step 4.5's tests fake them
// (packages/db/stack/social.stack.test.mts): Better Auth's server-side call
// to each provider's token endpoint is answered here with an ID token, and
// nothing else reaches Google or LINE. The browser's own trip to the
// provider is the test's: it sends the browser straight back to the app's
// callback with a code of the form
//
//   mwfake.<base64url of JSON claims>
//
// and this answers that code with an ID token carrying those claims: LINE's
// signed HS256 with the site's own (made-up) channel secret, as LINE signs
// one, or with another secret when the claims hold "wrongSignature": true;
// Google's unsigned, as 4.5's (Better Auth decodes the token it gets from
// Google's endpoint over TLS and does not check its signature).
//
// It does nothing unless MW_BUILT_APP_FAKE_PROVIDERS is "1" and the site's
// address (MW_SITE_URL) is http://localhost: two refusals, so it can't come
// alive by one variable on a real host.
import { createHmac, randomUUID } from "node:crypto";

const GOOGLE_TOKEN = "https://oauth2.googleapis.com/token";
const LINE_TOKEN = "https://api.line.me/oauth2/v2.1/token";
const PREFIX = "mwfake.";

const site = (() => {
  try {
    return new URL(process.env.MW_SITE_URL ?? "");
  } catch {
    return null;
  }
})();

if (
  process.env.MW_BUILT_APP_FAKE_PROVIDERS === "1" &&
  site?.protocol === "http:" &&
  site.hostname === "localhost"
) {
  const realFetch = globalThis.fetch;
  const b64url = (s) => Buffer.from(s).toString("base64url");
  const now = () => Math.floor(Date.now() / 1000);

  const claimsOf = async (init) => {
    const body = init?.body;
    const text =
      typeof body === "string"
        ? body
        : body instanceof URLSearchParams
          ? body.toString()
          : body
            ? await new Response(body).text()
            : "";
    const code = new URLSearchParams(text).get("code") ?? "";
    if (!code.startsWith(PREFIX)) return null;
    try {
      return JSON.parse(Buffer.from(code.slice(PREFIX.length), "base64url").toString("utf8"));
    } catch {
      return null;
    }
  };

  const googleIdToken = (claims) =>
    [
      b64url(JSON.stringify({ alg: "RS256", kid: "fake", typ: "JWT" })),
      b64url(
        JSON.stringify({
          iss: "https://accounts.google.com",
          aud: process.env.MW_GOOGLE_CLIENT_ID,
          exp: now() + 3600,
          iat: now(),
          name: "Google Person",
          ...claims,
        }),
      ),
      "c2lnbmF0dXJl",
    ].join(".");

  const lineIdToken = ({ wrongSignature, ...claims }) => {
    const header = b64url(JSON.stringify({ typ: "JWT", alg: "HS256" }));
    const payload = b64url(
      JSON.stringify({
        iss: "https://access.line.me",
        aud: process.env.MW_LINE_CHANNEL_ID,
        exp: now() + 3600,
        iat: now(),
        amr: ["linesso"],
        name: "LINE Person",
        ...claims,
      }),
    );
    const secret = wrongSignature
      ? "not-the-channel-secret"
      : process.env.MW_LINE_CHANNEL_SECRET;
    const sig = createHmac("sha256", secret).update(`${header}.${payload}`).digest("base64url");
    return `${header}.${payload}.${sig}`;
  };

  const answer = (idToken) =>
    new Response(
      JSON.stringify({
        access_token: `at-${randomUUID()}`,
        token_type: "Bearer",
        expires_in: 3600,
        scope: "openid profile email",
        id_token: idToken,
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  const refused = () =>
    new Response(JSON.stringify({ error: "invalid_grant" }), {
      status: 400,
      headers: { "content-type": "application/json" },
    });

  globalThis.fetch = async (input, init) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url === GOOGLE_TOKEN || url === LINE_TOKEN) {
      const claims = await claimsOf(init);
      if (!claims) return refused();
      return answer(url === GOOGLE_TOKEN ? googleIdToken(claims) : lineIdToken(claims));
    }
    if (/^https:\/\/([a-z0-9-]+\.)*(google|googleapis|line|line-apps)\.(com|me)\//.test(url))
      return new Response("refused by the test's fake providers", { status: 599 });
    return realFetch(input, init);
  };
}

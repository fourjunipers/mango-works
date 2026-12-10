// Trial T5's first half (neon-move-plan.md §8b.10): Better Auth 1.7.28 puts
// LINE's bot_prompt on the authorization address when it is given as
// additionalParams. No LINE channel needed: a placeholder client id. The
// second half (LINE's consent screen shows the add-friend option) needs
// Mark's LINE test channel.
import { betterAuth } from "better-auth";
import { pool } from "./ba.mts";

const p = pool();
const auth = betterAuth({
  baseURL: "http://localhost:56611",
  secret: "t5-local-placeholder-secret-not-for-any-use-0123456789",
  database: p,
  socialProviders: { line: { clientId: "1234567890", clientSecret: "placeholder" } },
  advanced: { database: { generateId: "uuid" } },
  logger: { disabled: true },
  telemetry: { enabled: false },
});
const ask = async (body: Record<string, unknown>) => {
  const r = await auth.handler(new Request("http://localhost:56611/api/auth/sign-in/social", {
    method: "POST", headers: { origin: "http://localhost:56611", "content-type": "application/json" }, body: JSON.stringify(body),
  }));
  const j: any = await r.json().catch(() => null);
  return { status: r.status, url: j?.url ? new URL(j.url) : null, code: j?.code ?? null };
};
const withParam = await ask({ provider: "line", callbackURL: "/", additionalParams: { bot_prompt: "aggressive" } });
const without = await ask({ provider: "line", callbackURL: "/" });
const reserved = await ask({ provider: "line", callbackURL: "/", additionalParams: { redirect_uri: "https://evil.invalid/" } });
// The server-side call (as Moto Mangos would make it, not the browser).
const server: any = await auth.api.signInSocial({ body: { provider: "line", callbackURL: "/", additionalParams: { bot_prompt: "normal" } } });
const r = {
  withParam: { status: withParam.status, host: withParam.url?.host, bot_prompt: withParam.url?.searchParams.get("bot_prompt"), scope: withParam.url?.searchParams.get("scope") },
  without: { status: without.status, bot_prompt: without.url?.searchParams.get("bot_prompt") },
  reservedParamRefused: { status: reserved.status, code: reserved.code },
  serverSideCall: { bot_prompt: server?.url ? new URL(server.url).searchParams.get("bot_prompt") : null },
};
console.log(JSON.stringify(r, null, 1));
await p.end();

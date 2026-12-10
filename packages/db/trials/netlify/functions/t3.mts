// Trial T3 (neon-move-plan.md §8b.10): 60-second tokens signed here, on a
// Netlify function, with no nbf, sent to Neon's Data API one after another.
// Returns each call's status and the clocks: this function's and the
// database's (clock_timestamp() inside the call). Guarded by a shared secret
// so nobody else spends the site's credits.
import { createPrivateKey, createSign, timingSafeEqual } from "node:crypto";

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");

function token(role: string, iat: number, life: number): string {
  const key = createPrivateKey({ key: JSON.parse(Buffer.from(process.env.TRIALS_FN_KEY_B64!, "base64url").toString()), format: "jwk" });
  const head = b64({ alg: "ES256", typ: "JWT", kid: process.env.TRIALS_FN_KID });
  const body = b64({ role, iat, exp: iat + life });
  const sig = createSign("SHA256").update(`${head}.${body}`).sign({ key, dsaEncoding: "ieee-p1363" }).toString("base64url");
  return `${head}.${body}.${sig}`;
}

export default async (req: Request) => {
  const given = Buffer.from(req.headers.get("x-trials-secret") ?? "");
  const want = Buffer.from(process.env.TRIALS_FN_SECRET ?? "-");
  if (given.length !== want.length || !timingSafeEqual(given, want)) return new Response("no", { status: 403 });
  const { n = 50, life = 60, role = "anon" } = (await req.json().catch(() => ({}))) as { n?: number; life?: number; role?: string };
  const rest = process.env.TRIALS_REST_URL!;
  const calls = [];
  for (let i = 0; i < Math.min(n, 200); i++) {
    const before = Date.now();
    const iat = Math.floor(before / 1000);
    const r = await fetch(`${rest}/rpc/trial_whoami`, {
      method: "POST",
      headers: { authorization: `Bearer ${token(role, iat, life)}`, "content-type": "application/json" },
      body: "{}",
    });
    const after = Date.now();
    const text = await r.text();
    let j: any = null;
    try { j = JSON.parse(text); } catch { /* text */ }
    calls.push({
      status: r.status,
      code: j && typeof j === "object" && "code" in j ? j.code : null,
      role: j?.role ?? null,
      before, after, iat,
      dbMs: typeof j?.epoch === "number" ? Math.round(j.epoch * 1000) : null,
    });
  }
  return Response.json({ region: process.env.AWS_REGION ?? null, calls });
};

export const config = { path: "/t3" };

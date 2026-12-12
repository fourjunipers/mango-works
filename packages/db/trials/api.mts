// Calls to the trial Data API, with tokens from the trial key, and the
// counter that shows whether anything ran. Nothing here prints a secret.
import { generateKeyPairSync, randomUUID } from "node:crypto";
import pg from "pg";
import { forgeToken } from "../testing/forge.mts";
import { env, need, safe } from "./env.mts";
import { ownerClient } from "./db.mts";

export const REST = () => need("NEON_TRIALS_DATA_API_URL").replace(/\/+$/, "");
const KEY = () => JSON.parse(need("MW_JWT_PRIVATE_KEY"));
export const KID = () => need("TRIALS_KID");
export const SUB = randomUUID();

export function token(role: string | null = "authenticated", o: { life?: number; kid?: string | null; key?: any; at?: number; extra?: Record<string, unknown> } = {}) {
  const now = o.at ?? Math.floor(Date.now() / 1000);
  const claims: Record<string, unknown> = { sub: SUB, iat: now, exp: now + (o.life ?? 60), ...(o.extra ?? {}) };
  if (role !== null) claims.role = role;
  const header: Record<string, unknown> = { alg: "ES256", typ: "JWT" };
  if (o.kid !== null) header.kid = o.kid ?? KID();
  return forgeToken(claims, { key: o.key ?? KEY(), header });
}
export const strangerKey = () => generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey;

export type Answer = { status: number; code: string | null; message: string | null; details?: string | null; hint?: string | null; bodyKind: string; headers?: Record<string, string>; ms: number };

export async function call(method: string, path: string, opts: { token?: string | null; headers?: Record<string, string>; body?: string; rawAuth?: string } = {}): Promise<Answer> {
  const headers: Record<string, string> = { accept: "application/json", ...(opts.headers ?? {}) };
  if (opts.rawAuth !== undefined) headers.authorization = opts.rawAuth;
  else if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  if (opts.body !== undefined && !Object.keys(headers).some((k) => k.toLowerCase() === "content-type")) headers["content-type"] = "application/json";
  const t = performance.now();
  let r: Response;
  try {
    r = await fetch(REST() + path, { method, headers, body: opts.body, signal: AbortSignal.timeout(30_000) });
  } catch (e: any) {
    return { status: 0, code: "network", message: safe(e?.cause?.code ?? e?.name), bodyKind: "none", ms: Math.round(performance.now() - t) };
  }
  const text = await r.text();
  const ms = Math.round(performance.now() - t);
  let code: string | null = null, message: string | null = null, details: string | null = null, hint: string | null = null, bodyKind = text ? "text" : "empty";
  try {
    const j = JSON.parse(text);
    bodyKind = "json";
    if (j && typeof j === "object" && !Array.isArray(j)) {
      if ("code" in j && j.code !== null && j.code !== undefined && j.code !== "") code = String(j.code);
      if ("message" in j) message = safe(j.message).slice(0, 200);
      if ("details" in j) details = j.details === null ? null : safe(j.details).slice(0, 200);
      if ("hint" in j) hint = j.hint === null ? null : safe(j.hint).slice(0, 200);
    }
  } catch {
    if (text) message = safe(text).slice(0, 200);
  }
  const hs: Record<string, string> = {};
  r.headers.forEach((v, k) => { if (!/^(date|cf-ray|set-cookie|x-neon|server-timing|alt-svc|report-to|nel)$/.test(k)) hs[k] = safe(v).slice(0, 300); });
  return { status: r.status, code, message, details, hint, bodyKind, headers: hs, ms };
}

// The counter: the sequence (moves even if undone) and notifications (at commit).
export class Counter {
  c: pg.Client = ownerClient();
  writes = 0;
  reads = 0;
  async open() {
    await this.c.connect();
    this.c.on("notification", (n) => { if (n.channel === "trial_hits") this.writes++; if (n.channel === "trial_reads") this.reads++; });
    await this.c.query("listen trial_hits; listen trial_reads");
  }
  async seq(): Promise<number> {
    const r = await this.c.query("select case when is_called then last_value else 0 end::int as v from public.trial_ran_seq");
    return r.rows[0].v;
  }
  async measure<T>(f: () => Promise<T>): Promise<{ r: T; ran: number; committedWrites: number; reads: number }> {
    const s0 = await this.seq(); const w0 = this.writes, r0 = this.reads;
    const r = await f();
    await new Promise((res) => setTimeout(res, 400));
    await this.c.query("select 1"); // let pending notifications in
    return { r, ran: (await this.seq()) - s0, committedWrites: this.writes - w0, reads: this.reads - r0 };
  }
  async close() { await this.c.end(); }
}
export { env };

// The schema-cache refresh that ends every run.
//
// Neon: the Data API's cache is refreshed by its documented update call,
// PATCH /projects/{project_id}/branches/{branch_id}/data-api/{database_name}
// with an empty body (neon-move-plan.md §8a point 1, read 7 Dec 2026). NOTIFY
// pgrst did nothing on Neon in the spike. Locally: NOTIFY pgrst, 'reload
// schema' to the local stack's PostgREST (runner.mts sends it).
import { redact } from "./redact.mts";
import type { NeonApi } from "./targets.mts";

const TIMEOUT_MS = 30_000;

async function call(
  api: NeonApi,
  method: string,
  path: string,
  body?: unknown,
) {
  const url = `${api.apiBase}${path}`;
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers: {
        accept: "application/json",
        authorization: `Bearer ${api.apiKey}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (e) {
    throw new Error(
      `Neon's API could not be reached (${redact((e as Error).message, [api.apiKey])})`,
    );
  }
  const text = redact(await res.text(), [api.apiKey]);
  return { status: res.status, ok: res.ok, text, short: text.slice(0, 300) };
}

const seg = encodeURIComponent;

/** Refreshes the branch's Data API schema cache. Throws unless Neon answers 2xx. */
export async function neonRefresh(api: NeonApi): Promise<void> {
  let r;
  try {
    r = await call(
      api,
      "PATCH",
      `/projects/${seg(api.projectId)}/branches/${seg(api.branchId)}/data-api/${seg(api.database)}`,
      {},
    );
  } catch (e) {
    throw new Error(`schema-cache refresh failed: ${(e as Error).message}`);
  }
  if (!r.ok)
    throw new Error(
      `schema-cache refresh failed: Neon answered HTTP ${r.status} ${r.short}`,
    );
}

/** The branch named must hold the endpoint the connection reaches, so the
 * refresh goes to the branch that was migrated. */
export async function neonCheckEndpoint(api: NeonApi): Promise<void> {
  const r = await call(
    api,
    "GET",
    `/projects/${seg(api.projectId)}/branches/${seg(api.branchId)}/endpoints`,
  );
  if (!r.ok)
    throw new Error(
      `could not list the branch's endpoints: Neon answered HTTP ${r.status} ${r.short}`,
    );
  let ids: string[] = [];
  try {
    ids = (
      (JSON.parse(r.text) as { endpoints?: { id?: string }[] }).endpoints ?? []
    ).map((e) => String(e.id));
  } catch {
    throw new Error("could not read the branch's endpoints from Neon's answer");
  }
  if (!ids.includes(api.endpointId))
    throw new Error(
      `refused: the database address reaches endpoint ${api.endpointId}, which is not on branch ${api.branchId}`,
    );
}

export type TargetName = "local" | "staging" | "live";
export type NeonApi = { apiBase: string; apiKey: string; projectId: string; branchId: string; database: string; endpointId: string };
export type Target = { name: TargetName; kind: "local" | "neon"; host: string; port: number; database: string; connectionString: string; ssl: boolean; neon?: NeonApi; secrets: string[] };
const notBuilt = (): never => {
  throw new Error("not built");
};
export function refuseSupabaseHost(_host: string): void {
  notBuilt();
}
export function parseTarget(_name: string | undefined, _env: Record<string, string | undefined>): Target {
  return notBuilt();
}
export function assertLiveOnMain(_target: TargetName, _repoRoot: string): void {
  notBuilt();
}

import type { NeonApi } from "./targets.mts";
const notBuilt = (): never => {
  throw new Error("not built");
};
export async function neonRefresh(_api: NeonApi): Promise<void> {
  notBuilt();
}
export async function neonCheckEndpoint(_api: NeonApi): Promise<void> {
  notBuilt();
}

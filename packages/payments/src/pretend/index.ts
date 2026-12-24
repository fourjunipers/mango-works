import "server-only";
import { refusePretendOnRealSite } from "../site";
import { newPretendWorld, type PretendWorld } from "./world";

export { newPretendWorld };
export type { Delivery, Fault, PretendWorld, SentMessage } from "./world";

let shared: PretendWorld | undefined;

/**
 * The world behind `paymentsFor()` for a pretend account. In this process's
 * memory only: a second server process has another one.
 */
export function pretendWorld(): PretendWorld {
  refusePretendOnRealSite();
  return (shared ??= newPretendWorld());
}

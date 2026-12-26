import "server-only";
import { after } from "next/server";
import { runAgreementCopies } from "./agreement-copy";
import { filesConfig } from "./config";
import { serverDb } from "./requests";

/**
 * The copy of an agreement that was signed just now, once the customer has
 * their answer. A signature never waits for Drive and never fails with it:
 * whatever goes wrong here is the hourly work's to make good.
 */
export function copyAgreementSoon(tenantId: string, agreementId: string): void {
  try {
    const config = filesConfig();
    if (!config) return;
    after(async () => {
      try {
        await runAgreementCopies(config, fetch, serverDb(), { tenantId, agreementId });
      } catch {
        console.error("agreement copy: not made now");
      }
    });
  } catch {
    console.error("agreement copy: not begun");
  }
}

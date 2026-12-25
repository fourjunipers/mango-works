// File storage's schedule (docs/platform/file-storage-design.md; the
// building plan, revision 2, section 4). Every hour it asks the app's route
// /api/storage/work to do what is due: the daily check of each shop's Drive
// connection (part 1), later the files' work list (part 2).
//
// While FILES_DB_SECRET is not set (file storage is off) it returns at once
// and calls nothing. The password it sends is derived from that secret, the
// way lib/files/config.ts timerPassword() derives it; the secret itself is
// never sent and never logged.
import { createHmac } from "node:crypto";

export default async function storageWork() {
  const secret = process.env.FILES_DB_SECRET?.trim();
  if (!secret || !/^[0-9a-f]{64}$/.test(secret)) {
    console.log("File storage is off: nothing done");
    return;
  }
  const site = process.env.URL;
  if (!site) throw new Error("URL not set");
  const password = createHmac("sha256", Buffer.from(secret, "hex"))
    .update("mango-works files timer v1")
    .digest("hex");

  const response = await fetch(`${site}/api/storage/work`, {
    method: "POST",
    headers: { Authorization: `Bearer ${password}` },
  });
  // 404: the site itself has file storage off (a FILES_ setting missing).
  if (response.status === 404) {
    console.log("File storage is off on the site: nothing done");
    return;
  }
  if (!response.ok) throw new Error(`File storage's work answered HTTP ${response.status}`);
  console.log(`File storage: ${await response.text()}`);
}

export const config = { schedule: "7 * * * *" };

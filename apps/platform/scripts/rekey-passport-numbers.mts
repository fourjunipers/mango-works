/**
 * Changing the key of the stored passport numbers (the building plan,
 * revision 2, section 5: "A command on Mark's laptop starts it and says how
 * many are left. At 0 the old key may go.").
 *
 * WHEN. After a new key was put FIRST in FILES_KEYS (the old one still
 * behind it) and the app runs with that setting.
 *
 * HOW TO START IT (Mark):
 * 1. Make the file apps/platform/.env.rekey (git ignores it) from your
 *    password manager, with the lines of the site you mean:
 *      FILES_KEYS=<new id>:<new key>,<old id>:<old key>
 *      FILES_DB_SECRET=...
 *    and that site's database address lines, as in its .env.local (the ones
 *    @mango/db reads for the public client).
 * 2. In apps/platform:  npm run rekey-passport-numbers
 * 3. It prints one line of counts. "Still locked with an older key: 0" means
 *    no passport number needs the old key any more. Run it again any time:
 *    a second run finds nothing to do.
 *    BEFORE THE OLD KEY IS TAKEN OUT of FILES_KEYS: each shop's Drive token is
 *    locked with these keys too. The daily check locks it again with the
 *    newest key (lib/files/drive-check.ts), so wait until every connected
 *    shop has had its check after the new key went in. A token the old key
 *    locked can't be read without it, and that shop must connect again.
 * 4. Delete the file of step 1.
 *
 * WHAT IT NEVER DOES. It prints no number, locked or not, no key, no secret
 * and no customer: counts and our own words only. It writes no history and
 * leaves every customer's "last changed" as it is; a number somebody
 * changed meanwhile is not written over. One that can't be read with any
 * key in FILES_KEYS is left as it is and counted.
 */
import { createPublicClient } from "@mango/db/public";
import type { FilesDb } from "../lib/files/connect.ts";
import { parseKeys } from "../lib/files/crypto.ts";
import { rekeyPassportNumbers, rekeyReport } from "../lib/files/rekey.ts";

const keys = parseKeys(process.env.FILES_KEYS);
const dbSecret = process.env.FILES_DB_SECRET?.trim() ?? "";
if (!keys || !/^[0-9a-f]{64}$/.test(dbSecret)) {
  console.error("FILES_KEYS and FILES_DB_SECRET are needed, in apps/platform/.env.rekey. Nothing was done.");
  process.exit(1);
}

try {
  const db = createPublicClient().schema("public") as unknown as FilesDb;
  const done = await rekeyPassportNumbers({ keys, dbSecret }, db);
  console.log(rekeyReport(done));
  process.exit(done.ok ? 0 : 1);
} catch {
  // Never the error itself: it could carry an address or a value.
  console.error("Stopped: the database could not be reached with the settings in apps/platform/.env.rekey. Nothing more was written.");
  process.exit(1);
}

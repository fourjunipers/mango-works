import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ownerClient, q } from "./db.mts";
import { refresh } from "./neon-api.mts";
await q(readFileSync(join(import.meta.dirname, "setup.sql"), "utf8"));
console.log("setup: ok");
// pg_notify inside a read-only transaction?
const c = ownerClient();
await c.connect();
let ro = "no";
try { await c.query("begin read only"); await c.query("select pg_notify('trial_probe','x')"); await c.query("commit"); ro = "yes"; } catch (e: any) { ro = `no (${e.code})`; await c.query("rollback").catch(() => {}); }
await c.end();
console.log(`pg_notify works in a read-only transaction: ${ro}`);
console.log("refresh", JSON.stringify(await refresh()));

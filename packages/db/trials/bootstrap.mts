// Runs packages/db/stack/bootstrap.sql as the owner on the trial database.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { q } from "./db.mts";
await q(readFileSync(join(import.meta.dirname, "../stack/bootstrap.sql"), "utf8"));
console.log("bootstrap: ok");
console.log(JSON.stringify(await q(`select rolname, rolcanlogin, rolinherit, rolbypassrls from pg_roles where rolname in ('anon','service_role','platform_server','better_auth_login') order by 1`)));
console.log(JSON.stringify(await q(`select r.rolname as role, m.inherit_option, m.set_option from pg_auth_members m join pg_roles r on r.oid=m.roleid join pg_roles u on u.oid=m.member where u.rolname='authenticator' order by 1`)));
console.log(JSON.stringify(await q(`select extname, extversion, n.nspname from pg_extension e join pg_namespace n on n.oid=e.extnamespace order by 1`)));

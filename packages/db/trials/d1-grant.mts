// D1, tried in the throwaway database only (Mark, 12 Dec 2026): the owner
// grants itself service_role with SET, then item (4)'s role half runs again.
import { q } from "./db.mts";
const who = (await q("select current_user u, current_database() d"))[0];
if (who.d !== "mango_trials" || who.u !== "neondb_owner") throw new Error("refused: not the trial database's owner");
await q("grant service_role to neondb_owner with inherit false, set true");
console.log(JSON.stringify(await q(`select r.rolname role, m.admin_option, m.inherit_option, m.set_option, g.rolname grantor from pg_auth_members m join pg_roles r on r.oid=m.roleid join pg_roles u on u.oid=m.member join pg_roles g on g.oid=m.grantor where u.rolname='neondb_owner' and r.rolname='service_role'`)));

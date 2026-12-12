import { q } from "./db.mts";
console.log(JSON.stringify(await q(`select r.rolname as role, u.rolname as member, m.admin_option, m.inherit_option, m.set_option, g.rolname as grantor from pg_auth_members m join pg_roles r on r.oid=m.roleid join pg_roles u on u.oid=m.member join pg_roles g on g.oid=m.grantor where u.rolname = 'neondb_owner' order by 1`)));
console.log(JSON.stringify(await q(`select current_setting('createrole_self_grant') as createrole_self_grant`)));

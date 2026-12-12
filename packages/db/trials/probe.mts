import { q } from "./db.mts";
console.log(JSON.stringify(await q(`select r as role, has_schema_privilege(r,'public','usage') pub, has_schema_privilege(r,'platform','usage') plat, has_schema_privilege(r,'platform_private','usage') priv, has_function_privilege(r,'platform_private.app_role()','execute') app_role from unnest(array['anon','authenticated','service_role','platform_server','anonymous']) r`), null, 0));
console.log(JSON.stringify(await q(`select pg_get_functiondef('platform_private.app_role()'::regprocedure) d`)));

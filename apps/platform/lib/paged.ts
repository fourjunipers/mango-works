/**
 * allPages() lives in @mango/db/paged since issue 229 (both apps use it).
 * This re-export stays only for lib/order-changes.ts, which is held by
 * another branch until it merges; import @mango/db/paged everywhere else.
 */
export { allPages, PAGE, type Page } from "@mango/db/paged";

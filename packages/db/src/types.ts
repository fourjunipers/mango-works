/**
 * `@mango/db/types`: the database client's types, for code that takes a
 * client as an argument (neon-move-plan.md row 5.5). No file outside
 * packages/db imports @supabase/*, type-only imports included, so a
 * function that is handed a client names its type from here. Types only:
 * nothing here makes a client or reads a variable.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "./database.types";

/** A client on the public schema, as each factory makes one. */
export type Db = SupabaseClient<Database>;

/** A client on the platform schema. */
export type PlatformDb = SupabaseClient<Database, "platform">;

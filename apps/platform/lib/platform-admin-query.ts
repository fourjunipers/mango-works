import { atMostOne } from "@mango/db/rows";

/** What the query needs of the user's own client on the platform schema. */
type PlatformAdminsReader = {
  from(table: "platform_admins"): {
    select(columns: "user_id"): PromiseLike<{
      data: { user_id: string }[] | null;
      error: { code?: string } | null;
    }>;
  };
};

/**
 * Whether the user is a platform admin (Mango Works staff): a row of
 * platform.platform_admins, the one place that role is defined, read through
 * the user's OWN client, where RLS shows a user only their own row, so any
 * row means "admin". The catalog page asks the same.
 */
export async function isPlatformAdmin(db: PlatformAdminsReader): Promise<boolean> {
  const { data } = await atMostOne(
    db.from("platform_admins").select("user_id") as never,
  );
  return !!data;
}

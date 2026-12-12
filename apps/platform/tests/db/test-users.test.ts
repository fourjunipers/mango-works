// Step 4.6 (neon-move-plan.md §8b.9 row 4.6): who makes the tests' users.
//
// On Supabase, as before: GoTrue (auth.admin.createUser), whose feeder
// trigger makes platform.users and the profile.
//
// On the new stack, createUser() makes a real Better Auth user through our
// instance (packages/db's configuration): an email-link sign-up, followed,
// so the session insert's trigger (platform_private.link_session(), D3)
// links the user to platform.users and the profile, as in production. The
// stand-in (test_auth.users, PR 2e) is only for the tests of Supabase's
// feeder triggers, asked for by name: createUser(label, { via: "feeder" }).
import { afterAll, describe, expect, it } from "vitest";
import {
  AUTH_USERS,
  NEW_STACK,
  createUser,
  deleteAccount,
  deleteUser,
  sqlValue,
  type TestUser,
} from "./helpers";

const made: TestUser[] = [];
afterAll(async () => {
  for (const user of made) await deleteUser(user);
});

const count = (from: string, id: string) =>
  sqlValue(`select count(*) from ${from} where id = '${id}';`);

describe("createUser()", () => {
  it("makes a signed-up user whose row in platform.users and profile carry the email and the name", async () => {
    const user = await createUser("users46-made");
    made.push(user);
    expect(
      sqlValue(
        `select email || '|' || (disabled_at is null) from platform.users where id = '${user.id}';`,
      ),
    ).toBe(`${user.email}|true`);
    expect(
      sqlValue(`select name || '|' || email from public.profiles where id = '${user.id}';`),
    ).toBe(`Test users46-made|${user.email}`);
    // Its client is that user: RLS shows them their own profile.
    const { data, error } = await user.db
      .schema("public")
      .from("profiles")
      .select("id")
      .eq("id", user.id);
    expect(error).toBeNull();
    expect(data).toEqual([{ id: user.id }]);
  });

  it(
    NEW_STACK
      ? "new stack: a Better Auth user, verified, with a session, linked by the session insert; no stand-in row"
      : "Supabase: a GoTrue user",
    async () => {
      const user = await createUser("users46-where");
      made.push(user);
      if (NEW_STACK) {
        expect(
          sqlValue(
            `select email || '|' || "emailVerified" || '|' || name from better_auth."user" where id = '${user.id}';`,
          ),
        ).toBe(`${user.email}|true|Test users46-where`);
        expect(
          Number(sqlValue(`select count(*) from better_auth."session" where "userId" = '${user.id}';`)),
        ).toBeGreaterThan(0);
        expect(count("test_auth.users", user.id)).toBe("0");
      } else {
        expect(count("auth.users", user.id)).toBe("1");
      }
    },
  );

  it("{ via: \"feeder\" }: a user of the sign-in server's own table, whose feeders run (the stand-in on the new stack)", async () => {
    const user = await createUser("users46-feeder", { via: "feeder" });
    made.push(user);
    expect(count(AUTH_USERS, user.id)).toBe("1");
    expect(count("platform.users", user.id)).toBe("1");
    if (NEW_STACK)
      expect(sqlValue(`select count(*) from better_auth."user" where id = '${user.id}';`)).toBe("0");
  });
});

describe("deleteAccount() of a user with no history, to clean up", () => {
  it("removes them from the sign-in server, platform.users and the profile", async () => {
    const user = await createUser("users46-gone");
    const { error } = await deleteAccount(user.id);
    expect(error).toBeNull();
    expect(count("platform.users", user.id)).toBe("0");
    expect(count("public.profiles", user.id)).toBe("0");
    if (NEW_STACK) {
      expect(sqlValue(`select count(*) from better_auth."user" where id = '${user.id}';`)).toBe("0");
      expect(count("test_auth.users", user.id)).toBe("0");
    } else {
      expect(count("auth.users", user.id)).toBe("0");
    }
  });
});

/**
 * A test fixture, never a real account: a bcrypt hash made by Supabase's
 * GoTrue (the Supabase CLI's local stack, 11 Dec 2026), from a sign-up of a
 * throwaway user on a throwaway local stack that was stopped straight away.
 * Never from staging or live. It stands for a password copied from Supabase
 * (`auth.users.encrypted_password`) into Better Auth's account table (step
 * 4.3; Mark's answer A: bcryptjs checks it).
 */
export const GOTRUE_PASSWORD = "throwaway GoTrue fixture password 4.3";
export const GOTRUE_HASH = "$2a$10$kTJ4MOcOPu5rAXrEr3u7N.lOU9etZYjXDbdTRFsuyywmTYuLj0lxG";

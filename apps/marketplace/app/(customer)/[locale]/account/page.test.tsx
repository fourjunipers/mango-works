/**
 * The account page's sign-out form says the page's language, so a sign-out
 * that could not be confirmed ends on the login page in that language.
 */
import type { ReactElement, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
}));
vi.mock("@/lib/auth/session", () => ({
  requireUser: async () => ({ id: "u1", email: "a@b.test" }),
  getMyProfile: async () => null,
}));
vi.mock("./profile-form", () => ({ ProfileForm: () => null }));

const { default: AccountPage } = await import("./page");

type Parent = ReactElement<{ children: ReactNode }>;

it.each(["en", "ja"])("in %s", async (locale) => {
  const page = (await AccountPage({
    params: Promise.resolve({ locale }),
  } as never)) as Parent;
  // The signed-in part streams in: section > [heading, Suspense > Account].
  const [, suspense] = page.props.children as Parent[];
  const account = suspense.props.children as ReactElement<object>;
  const Account = account.type as (props: object) => Promise<ReactNode>;
  const html = renderToStaticMarkup(await Account(account.props));
  expect(html).toContain('action="/auth/signout"');
  expect(html).toContain(
    `<input type="hidden" name="locale" value="${locale}"/>`,
  );
});

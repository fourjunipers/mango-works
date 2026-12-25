import Link from "next/link";
import { cookies } from "next/headers";
import { NextIntlClientProvider } from "next-intl";
import { getTranslations } from "next-intl/server";
import { ArrowLeftRight, UserCircle } from "lucide-react";
import { SidebarLink, TabLink } from "@/components/shell/nav-link";
import type { NavItem } from "@/components/shell/nav";
import { SignOutButton } from "@/components/sign-out-button";
import { canCash } from "@/lib/cash-permissions";
import { canSeeCustomers } from "@/lib/customers";
import { canPapers } from "@/lib/papers-permissions";
import { ownLabel } from "@/lib/own-label";
import { parseTabBar, tabBarCookie } from "@/lib/preferences";
import { tabsFor } from "@/lib/roles";
import { canReport } from "@/lib/report-permissions";
import { menuAreasFor } from "@/lib/settings-access";
import { requireMembership } from "@/lib/session";
import { cn } from "@/lib/utils";

/**
 * The app shell for one shop.
 * - Wide screens (lg, 1024 px+): a sidebar with the four staff tabs, the shop
 *   admin areas the role may open, and the account link.
 * - Phones and tablets: a header and the tab bar, at the top or the bottom
 *   per this device's setting (SPEC › Staff app: try both before choosing).
 * Both show the same pages; nothing is phone-only or desktop-only.
 */
export default async function TenantLayout({
  children,
  params,
}: LayoutProps<"/[tenant]">) {
  const { tenant: slug } = await params;
  const [{ user, membership, memberships }, cookieStore, t, tReports, tPapers] =
    await Promise.all([
      requireMembership(slug),
      cookies(),
      getTranslations("Nav"),
      getTranslations("Reports"),
      getTranslations("Papers"),
    ]);
  const { tenant, role } = membership;
  const own = await ownLabel(user, tenant.id);
  const tabBar = parseTabBar(cookieStore.get(tabBarCookie)?.value);

  const base = `/${tenant.slug}`;
  const tabs: NavItem[] = tabsFor(role).map((tab) => ({
    key: tab,
    href: `${base}/${tab}`,
    label: t(tab),
  }));
  const areas: NavItem[] = menuAreasFor(role).map(({ area, path }) => ({
    key: area,
    href: `${base}/${path}`,
    label: t(area),
  }));
  const me: NavItem = { key: "me", href: `${base}/me`, label: t("me") };
  // The calendar is for everyone and is no tab (the staff app keeps four):
  // in the sidebar after them, and a link from the Dashboard on a phone.
  const calendar: NavItem = {
    key: "calendar",
    href: `${base}/calendar`,
    label: t("calendar"),
  };

  // Customers (customer profiles PR 2), for the roles that see them: beside
  // the calendar in the sidebar, and on Me on a phone.
  const customers: NavItem | null = canSeeCustomers(role)
    ? { key: "customers", href: `${base}/customers`, label: t("customers") }
    : null;

  // The daily close (lib/cash-permissions.ts): a card on the Dashboard too.
  const cash: NavItem | null = canCash(role, "read")
    ? { key: "cash", href: `${base}/cash`, label: t("cash") }
    : null;

  // Reports (lib/report-permissions.ts): on Me on a phone.
  const reports: NavItem | null = canReport(role)
    ? { key: "reports", href: `${base}/reports`, label: tReports("menu") }
    : null;

  // Papers (lib/papers-permissions.ts): on Me on a phone.
  const papers: NavItem | null = canPapers(role, "list")
    ? { key: "papers", href: `${base}/papers`, label: tPapers("title") }
    : null;

  const tabBarNav = (
    <nav
      aria-label={t("tabs")}
      className={cn(
        "z-20 flex border-border bg-card/95 backdrop-blur lg:hidden print:hidden",
        tabBar === "top"
          ? "sticky top-14 border-b"
          : "fixed inset-x-0 bottom-0 border-t pb-safe",
      )}
    >
      {tabs.map((item) => (
        <TabLink key={item.key} item={item} />
      ))}
    </nav>
  );

  return (
    <NextIntlClientProvider timeZone={tenant.timezone}>
      <div className="min-h-svh lg:grid lg:grid-cols-[16rem_minmax(0,1fr)] print:block">
        <aside className="sticky top-0 hidden h-svh flex-col gap-6 border-r bg-card px-3 py-5 lg:flex print:hidden">
          <div className="px-3">
            <p className="truncate text-lg font-semibold">{tenant.name}</p>
            {memberships.length > 1 && (
              <Link
                href="/"
                className="mt-1 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
              >
                <ArrowLeftRight aria-hidden className="size-3.5" />
                {t("switchShop")}
              </Link>
            )}
          </div>
          <nav
            aria-label={t("mainMenu")}
            className="flex flex-1 flex-col gap-6"
          >
            <div className="flex flex-col gap-1">
              <p className="px-3 text-xs font-medium tracking-wide text-muted-foreground uppercase">
                {t("tabs")}
              </p>
              {tabs.map((item) => (
                <SidebarLink key={item.key} item={item} />
              ))}
              <SidebarLink item={calendar} />
              {customers && <SidebarLink item={customers} />}
              {cash && <SidebarLink item={cash} />}
              {reports && <SidebarLink item={reports} />}
              {papers && <SidebarLink item={papers} />}
            </div>
            {areas.length > 0 && (
              <div className="flex flex-col gap-1">
                <p className="px-3 text-xs font-medium tracking-wide text-muted-foreground uppercase">
                  {t("admin")}
                </p>
                {areas.map((item) => (
                  <SidebarLink key={item.key} item={item} />
                ))}
              </div>
            )}
          </nav>
          <div className="flex flex-col gap-2">
            <SidebarLink item={me} />
            <p className="truncate px-3 text-xs text-muted-foreground">{own}</p>
            <SignOutButton label={t("signOut")} className="px-3" />
          </div>
        </aside>

        <div className="flex min-h-svh flex-col">
          <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-3 border-b bg-card/95 px-4 backdrop-blur lg:hidden print:hidden">
            <div className="min-w-0">
              <p className="truncate font-semibold">{tenant.name}</p>
            </div>
            <div className="flex items-center gap-1">
              {memberships.length > 1 && (
                <Link
                  href="/"
                  aria-label={t("switchShop")}
                  className="flex size-11 items-center justify-center rounded-md hover:bg-muted"
                >
                  <ArrowLeftRight aria-hidden className="size-5" />
                </Link>
              )}
              <Link
                href={me.href}
                aria-label={me.label}
                className="flex size-11 items-center justify-center rounded-md hover:bg-muted"
              >
                <UserCircle aria-hidden className="size-6" />
              </Link>
            </div>
          </header>
          {tabBar === "top" && tabBarNav}
          <main
            className={cn(
              "mx-auto w-full max-w-6xl flex-1 px-4 py-6 lg:px-8 lg:py-8",
              tabBar === "bottom" && "pb-28 lg:pb-8",
            )}
          >
            {children}
          </main>
          {tabBar === "bottom" && tabBarNav}
        </div>
      </div>
    </NextIntlClientProvider>
  );
}

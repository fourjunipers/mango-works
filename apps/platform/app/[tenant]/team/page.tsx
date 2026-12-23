import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import { PageHeader } from "@/components/page";
import { buttonVariants } from "@/components/ui/button";
import { requireArea } from "@/lib/access";
import { enabledProviders } from "@/lib/auth/providers";
import { getTeam } from "@/lib/fleet-data";
import { compareMembers, memberName } from "@/lib/member-name";
import { siteOrigin } from "@/lib/qr";
import { assignableRoles, canChangeMember, roles } from "@/lib/roles";
import { listInvitations } from "@/lib/team-invitations-data";
import { cn } from "@/lib/utils";
import { Invitations } from "./invitations";
import { MemberRow, type MemberView } from "./member-row";
import { Reminder, ReminderProvider } from "./reminder";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Nav");
  return { title: t("team") };
}

/**
 * Team (SPEC › Team, settings and platform): who works here and their role,
 * and the invitation links that bring new people in.
 */
export default async function TeamPage({
  params,
}: PageProps<"/[tenant]/team">) {
  const { tenant: slug } = await params;
  const { user, membership } = await requireArea(slug, "team");
  const [team, invitations, origin, t, tRoles] = await Promise.all([
    getTeam(membership.tenant.id),
    listInvitations(membership.tenant.id, await getLocale()),
    siteOrigin(),
    getTranslations("Team"),
    getTranslations("Roles"),
  ]);

  const actor = membership.role;
  const members: MemberView[] = [...team]
    .sort(
      (a, b) =>
        roles.indexOf(a.role) - roles.indexOf(b.role) || compareMembers(a, b),
    )
    .map((m) => ({
      membershipId: m.membership_id,
      name: memberName(m) ?? t("noName"),
      unnamed: memberName(m) === null,
      email: m.email,
      role: m.role,
      isYou: m.user_id === user.id,
      roleOptions: canChangeMember(actor, m.role, m.role)
        ? assignableRoles(actor)
            .filter((r) => canChangeMember(actor, m.role, r))
            .map((r) => ({ value: r, label: tRoles(r) }))
        : [],
      canRemove: canChangeMember(actor, m.role, null),
    }));

  return (
    <ReminderProvider>
      <PageHeader
        title={t("title")}
        intro={t("intro", { shop: membership.tenant.name })}
        actions={
          <a
            href="#invite"
            className={cn(buttonVariants({ variant: "outline" }), "h-10")}
          >
            {t("invite.title")}
          </a>
        }
      />
      <Reminder
        links={
          invitations &&
          invitations.open
            .filter((link) => link.canWithdraw)
            .map((link) => link.id)
        }
      />
      <div className="overflow-hidden rounded-lg border bg-card">
        <div
          aria-hidden
          className="hidden grid-cols-[minmax(0,1.2fr)_minmax(0,1.4fr)_minmax(0,1.6fr)] gap-4 border-b bg-muted/50 px-4 py-2 text-xs font-medium tracking-wide text-muted-foreground uppercase md:grid"
        >
          <span>{t("name")}</span>
          <span>{t("email")}</span>
          <span>{t("role")}</span>
        </div>
        <ul className="divide-y">
          {members.map((member) => (
            <MemberRow
              key={member.membershipId}
              slug={slug}
              member={member}
              roleLabel={tRoles(member.role)}
            />
          ))}
        </ul>
      </div>
      <Invitations
        slug={slug}
        shop={membership.tenant.name}
        roleOptions={assignableRoles(actor)
          .filter((r) => r !== "owner")
          .map((r) => ({ value: r, label: tRoles(r) }))}
        list={invitations}
        hasAddress={origin !== null}
        providers={enabledProviders()}
      />
    </ReminderProvider>
  );
}

/** A row of tenant_members(): someone who signs in with LINE can have neither a name nor an email. */
export type NamedMember = {
  membership_id: string;
  name: string | null;
  email: string | null;
};

/** The member's name, else their email, else null. An empty or blank one counts as none. */
export function memberName(
  member: Pick<NamedMember, "name" | "email">,
): string | null {
  return member.name?.trim() || member.email?.trim() || null;
}

/**
 * Members by what they are called, people with neither a name nor an email
 * last. Ties go by membership id, so the order never depends on how the rows
 * arrived.
 */
export function compareMembers(a: NamedMember, b: NamedMember): number {
  const nameA = memberName(a);
  const nameB = memberName(b);
  const byName =
    nameA !== null && nameB !== null
      ? nameA.localeCompare(nameB)
      : Number(nameA === null) - Number(nameB === null);
  return byName || a.membership_id.localeCompare(b.membership_id);
}

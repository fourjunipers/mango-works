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

/**
 * What the order reads call today's team (they give a profile's name, never
 * the email or an id): the names, and whether anyone in the team has none.
 */
export type TeamNames = { names: string[]; nameless: boolean };

export function teamNames(
  members: readonly Pick<NamedMember, "name">[],
): TeamNames {
  const names = members.flatMap((m) => m.name?.trim() || []);
  return { names, nameless: names.length < members.length };
}

/**
 * A person as a database read names them, where it gives a name and no
 * email: the name, "" for a person with none (shown as "No name yet", see
 * components/person-name.ts), or null when no person did it.
 */
export function personIn(
  name: string | null,
  isPerson: boolean,
): string | null {
  return name?.trim() || (isPerson ? "" : null);
}

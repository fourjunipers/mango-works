"use client";

import { useTranslations } from "next-intl";
import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** The list's place on the page, for "See open links". */
export const OPEN_LINKS_ID = "open-links";

type Person = { name: string; unnamed: boolean };

const Reminding = createContext<{
  person: Person | null;
  /** Links made here since: the person can't have those. */
  madeSince: string[];
  remind: (person: Person) => void;
  linkMade: (id: string) => void;
}>({ person: null, madeSince: [], remind: () => {}, linkMade: () => {} });

export const useReminder = () => useContext(Reminding);

/**
 * Remembers who was just taken off the team or given a lower role. Around the
 * whole page, because a removed person's row is gone at once.
 */
export function ReminderProvider({ children }: { children: ReactNode }) {
  const [person, setPerson] = useState<Person | null>(null);
  const [madeSince, setMadeSince] = useState<string[]>([]);
  const remind = useCallback((next: Person) => {
    setPerson(next);
    setMadeSince([]);
  }, []);
  const linkMade = useCallback(
    (id: string) => setMadeSince((ids) => [...ids, id]),
    [],
  );
  const value = useMemo(
    () => ({ person, madeSince, remind, linkMade }),
    [person, madeSince, remind, linkMade],
  );
  return <Reminding value={value}>{children}</Reminding>;
}

/** `links`: the open ones this viewer may withdraw, as the server last read them. */
export function Reminder({ links }: { links: string[] }) {
  const { person, madeSince } = useReminder();
  return (
    <ReminderLine
      person={person}
      count={links.filter((id) => !madeSince.includes(id)).length}
    />
  );
}

export function ReminderLine({
  person,
  count,
}: {
  person: Person | null;
  count: number;
}) {
  const t = useTranslations("Team");
  if (!person || count === 0) return null;
  return (
    <div role="status" className="mb-4 rounded-md border bg-card p-3 text-sm">
      <p className="break-words">
        {t("invite.reminder", {
          count,
          name: person.unnamed ? t("invite.thisPerson") : person.name,
        })}
      </p>
      <a
        href={`#${OPEN_LINKS_ID}`}
        className={cn(buttonVariants({ variant: "outline" }), "mt-2 h-10")}
      >
        {t("invite.seeOpen")}
      </a>
    </div>
  );
}

"use client";

import { useTranslations } from "next-intl";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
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

/**
 * `links`: the open ones this viewer may withdraw, as the server last read
 * them; null when they couldn't be read.
 */
export function Reminder({ links }: { links: string[] | null }) {
  const { person, madeSince } = useReminder();
  return (
    <ReminderLine
      person={person}
      count={links && links.filter((id) => !madeSince.includes(id)).length}
    />
  );
}

/**
 * It takes the focus when it appears, as FocusedAlert does, so that a phone
 * scrolls up to it from the person's row; once for each time somebody goes or
 * gets another role, and not again when only the number changes.
 */
export function ReminderLine({
  person,
  count,
}: {
  person: Person | null;
  /** Null when the links couldn't be read: there may be some. */
  count: number | null;
}) {
  const t = useTranslations("Team");
  const box = useRef<HTMLDivElement>(null);
  const focusedFor = useRef<Person | null>(null);
  const shown = person !== null && count !== 0;
  useEffect(() => {
    if (!shown || focusedFor.current === person) return;
    focusedFor.current = person;
    box.current?.focus();
  }, [shown, person]);
  if (!person || count === 0) return null;
  const name = person.unnamed ? t("invite.thisPerson") : person.name;
  return (
    <div
      ref={box}
      role="status"
      tabIndex={-1}
      // The bar at the top of the page must not cover it.
      className="mb-4 scroll-mt-20 rounded-md border bg-card p-3 text-sm"
    >
      <p className="break-words">
        {count === null
          ? t("invite.reminderUnread", { name })
          : t("invite.reminder", { count, name })}
      </p>
      {count !== null && (
        <a
          href={`#${OPEN_LINKS_ID}`}
          className={cn(buttonVariants({ variant: "outline" }), "mt-2 h-10")}
        >
          {t("invite.seeOpen")}
        </a>
      )}
    </div>
  );
}

"use client";

import { useTranslations } from "next-intl";
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

/** Where on the card a form was opened: its four buttons, or its open jobs. */
export type SavedPlace = "actions" | "jobs";

type Saved = {
  place: SavedPlace | null;
  /** A form opens: an earlier "Saved" is not about it. */
  opened: () => void;
  /** It saved. `opener` is the button that had opened it, if that can go. */
  saved: (place: SavedPlace, opener?: HTMLElement | null) => void;
  /**
   * It was closed after its answer was lost: nothing is confirmed, but the
   * page is read again, and its button may go.
   */
  left: (opener: HTMLElement | null) => void;
};
const Context = createContext<Saved | null>(null);

/** The bike card's one "Saved"; null on a page that doesn't have it. */
export const useCardSaved = () => useContext(Context);

/**
 * The bike card's "Saved", one for all its forms: said beside the button
 * that was pressed, and gone when the next form opens. When that button goes
 * with what it did (a job that was closed), the focus would be lost: it goes
 * to the heading of the part with the id `headingOf`.
 */
export function CardSaved({
  headingOf,
  children,
}: {
  headingOf: string;
  children: ReactNode;
}) {
  const [place, setPlace] = useState<SavedPlace | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  // At every drawing: the button can go with the save or a moment after it,
  // when the new page arrives. Nobody who is somewhere else is moved.
  useEffect(() => {
    if (!opener.current || opener.current.isConnected) return;
    opener.current = null;
    const { activeElement } = document;
    if (activeElement && activeElement !== document.body) return;
    const heading = document.getElementById(headingOf)?.querySelector("h2");
    if (!heading) return;
    heading.tabIndex = -1;
    heading.focus();
  });
  return (
    <Context.Provider
      value={{
        place,
        opened: () => {
          opener.current = null;
          setPlace(null);
        },
        saved: (at, button) => {
          opener.current = button ?? null;
          setPlace(at);
        },
        left: (button) => {
          opener.current = button;
        },
      }}
    >
      {children}
    </Context.Provider>
  );
}

/** "Saved", in the place whose form saved last. */
export function SavedNote({ place }: { place: SavedPlace }) {
  const t = useTranslations("Common");
  return (
    <p role="status" className="text-sm text-muted-foreground">
      {useCardSaved()?.place === place && t("saved")}
    </p>
  );
}

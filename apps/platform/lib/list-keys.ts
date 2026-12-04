import type { KeyboardEvent } from "react";

/**
 * Arrow keys through a search's results (review of PR 106): from the search
 * box, Down goes to the first result; in the list, Down and Up move between
 * results and Up from the first goes back to the box; Escape goes back too.
 * The results are the buttons inside the element with `listId`.
 */
export function searchKeys(listId: string) {
  const buttons = () =>
    Array.from(
      document.getElementById(listId)?.querySelectorAll<HTMLButtonElement>("button") ?? [],
    );
  return {
    /** On the search box. */
    onInputKeyDown(event: KeyboardEvent<HTMLInputElement>) {
      if (event.key !== "ArrowDown") return;
      const first = buttons()[0];
      if (first) {
        event.preventDefault();
        first.focus();
      }
    },
    /** On the list. */
    onListKeyDown(event: KeyboardEvent<HTMLElement>, input: HTMLInputElement | null) {
      const all = buttons();
      const at = all.indexOf(document.activeElement as HTMLButtonElement);
      if (event.key === "ArrowDown" && at >= 0 && at < all.length - 1) {
        event.preventDefault();
        all[at + 1].focus();
      } else if (event.key === "ArrowUp" && at > 0) {
        event.preventDefault();
        all[at - 1].focus();
      } else if ((event.key === "ArrowUp" && at === 0) || event.key === "Escape") {
        event.preventDefault();
        input?.focus();
      }
    },
  };
}

/**
 * One call at a time (check-out PR 2, "double tap"): take() is true for the
 * first and false until release(). A button that is disabled while a call
 * runs is drawn a moment after the tap; this holds from the tap itself.
 */
export function oneAtATime() {
  let taken = false;
  return {
    take(): boolean {
      if (taken) return false;
      taken = true;
      return true;
    },
    release(): void {
      taken = false;
    },
  };
}

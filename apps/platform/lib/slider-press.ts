/**
 * What a press on the fuel slider means (check-out PR 2, after its check).
 *
 * A browser that moves the handle to the finger says so itself (a change
 * event). Safari on an iPhone may leave the handle where it is on a tap: the
 * stop under the finger is taken then, never the untouched handle's Empty.
 * When the browser takes the gesture over to scroll the page, the level from
 * before comes back, and what is left of that gesture sets nothing.
 */
export function sliderPress() {
  let from: number | null = null;
  let pressed = false;
  let moved = false;
  let scrolling = false;
  return {
    /** A pointer comes down on the slider, at `value`; `main`: finger or left button. */
    down(value: number | null, main: boolean) {
      from = value;
      pressed = main;
      moved = false;
      scrolling = false;
    },
    /** The browser moved the handle: does it count? */
    change(): boolean {
      moved = true;
      return !scrolling;
    },
    /** Let go over the slider, at `stop`: the level to take, or null for none. */
    up(stop: number): number | null {
      const take = pressed && !moved ? stop : null;
      pressed = false;
      return take;
    },
    /** The gesture became a scroll: the level to put back. */
    cancel(): number | null {
      scrolling = true;
      pressed = false;
      return from;
    },
    key() {
      scrolling = false;
    },
    /** The next pointer event anywhere; `up`: the pointer was let go. */
    elsewhere(up: boolean) {
      scrolling = false;
      if (up) pressed = false;
    },
  };
}

/** Half the handle: its middle stops this far from each end of the track. */
const HALF_HANDLE = 8;

/** The stop (0 to `last`) nearest to a pointer at `x`. */
export function stopAt(x: number, box: { left: number; width: number }, last: number): number {
  const along = (x - box.left - HALF_HANDLE) / (box.width - 2 * HALF_HANDLE);
  return Math.min(last, Math.max(0, Math.round(along * last)));
}

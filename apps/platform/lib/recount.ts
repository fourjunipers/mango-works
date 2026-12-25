/** How often New order counts again while a line is short. */
export const RECOUNT_MS = 30_000;
/** A window clicked again is seen and focused at once: one count, not two. */
const TOGETHER_MS = 1_000;

/**
 * While a line of New order is short, Reserve is off; a bike can come free
 * without anybody touching the page. So it counts again every 30 seconds
 * while the page can be seen, and at once when staff come back to it.
 * Answers how to stop.
 */
export function recountWhileShort(count: () => void, page: Document, win: Window): () => void {
  let timer: ReturnType<typeof setInterval> | undefined;
  let last = -Infinity;
  const seen = () => page.visibilityState === "visible";
  const again = () => {
    clearInterval(timer);
    timer = setInterval(() => seen() && count(), RECOUNT_MS);
  };
  const back = () => {
    if (!seen() || Date.now() - last < TOGETHER_MS) return;
    last = Date.now();
    count();
    again();
  };
  again();
  win.addEventListener("focus", back);
  page.addEventListener("visibilitychange", back);
  return () => {
    clearInterval(timer);
    win.removeEventListener("focus", back);
    page.removeEventListener("visibilitychange", back);
  };
}

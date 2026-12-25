import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { recountWhileShort, RECOUNT_MS } from "./recount";

/** New order counts again while a line is short (lib/recount.ts), with a page of its own. */
class Page extends EventTarget {
  visibilityState = "visible";
}
let page: Page;
let win: EventTarget;
let count: ReturnType<typeof vi.fn<() => void>>;
let stop: () => void;
const show = (state: "visible" | "hidden") => {
  page.visibilityState = state;
  page.dispatchEvent(new Event("visibilitychange"));
};

beforeEach(() => {
  vi.useFakeTimers();
  page = new Page();
  win = new EventTarget();
  count = vi.fn<() => void>();
  stop = recountWhileShort(count, page as unknown as Document, win as unknown as Window);
});
afterEach(() => {
  stop();
  vi.useRealTimers();
});

describe("recountWhileShort()", () => {
  it("every 30 seconds", () => {
    expect(RECOUNT_MS).toBe(30_000);
    vi.advanceTimersByTime(29_999);
    expect(count).toHaveBeenCalledTimes(0);
    vi.advanceTimersByTime(60_001);
    expect(count).toHaveBeenCalledTimes(3);
  });
  it("not while the page is hidden, and at once when it is seen again", () => {
    show("hidden");
    vi.advanceTimersByTime(120_000);
    expect(count).toHaveBeenCalledTimes(0);
    show("visible");
    expect(count).toHaveBeenCalledTimes(1);
  });
  it("at once when the window is clicked again; seen and clicked together count once", () => {
    win.dispatchEvent(new Event("focus"));
    expect(count).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(5_000);
    show("visible");
    win.dispatchEvent(new Event("focus"));
    expect(count).toHaveBeenCalledTimes(2);
  });
  it("stopped: nothing any more", () => {
    stop();
    vi.advanceTimersByTime(60_000);
    win.dispatchEvent(new Event("focus"));
    expect(count).toHaveBeenCalledTimes(0);
  });
});

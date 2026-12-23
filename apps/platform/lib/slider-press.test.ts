/**
 * Check-out PR 2, after its check: a press on the fuel slider in a browser
 * that moves the handle on a tap (Chrome) and in one that may not (Safari on
 * an iPhone), and a finger that scrolls the page.
 */
import { describe, expect, it } from "vitest";
import { sliderPress, stopAt } from "./slider-press";

// 316 px wide: the handle's middle goes from 8 to 308, a stop every 37.5 px.
const box = { left: 100, width: 316 };

describe("stopAt()", () => {
  it("the stop nearest to the finger: Empty only at the Empty end", () => {
    expect(stopAt(100, box, 8)).toBe(0);
    expect(stopAt(108 + 15, box, 8)).toBe(0);
    expect(stopAt(108 + 37.5, box, 8)).toBe(1);
    expect(stopAt(258, box, 8)).toBe(4);
    expect(stopAt(416, box, 8)).toBe(8);
  });

  it("beside the track: its nearest end", () => {
    expect(stopAt(20, box, 8)).toBe(0);
    expect(stopAt(900, box, 8)).toBe(8);
  });
});

describe("sliderPress()", () => {
  it("a tap that did not move the handle takes the stop under the finger", () => {
    const press = sliderPress();
    press.down(null, true);
    expect(press.up(4)).toBe(4);
  });

  it("a tap that moved the handle has said its level already", () => {
    const press = sliderPress();
    press.down(null, true);
    expect(press.change()).toBe(true);
    expect(press.up(4)).toBeNull();
  });

  it("only a press that began on it counts, and it ends wherever the pointer is let go", () => {
    const press = sliderPress();
    expect(press.up(4)).toBeNull();
    press.down(null, false);
    expect(press.up(4)).toBeNull();
    press.down(null, true);
    press.elsewhere(true);
    expect(press.up(4)).toBeNull();
  });

  it("a finger that scrolls: the level from before comes back, and what follows of it sets nothing", () => {
    const press = sliderPress();
    press.down(3, true);
    expect(press.change()).toBe(true);
    expect(press.cancel()).toBe(3);
    expect(press.change()).toBe(false);
    expect(press.up(4)).toBeNull();
  });

  it("after a scroll, a key press or the next pointer event anywhere: the slider counts again", () => {
    const press = sliderPress();
    press.down(null, true);
    press.cancel();
    press.key();
    expect(press.change()).toBe(true);
    press.down(null, true);
    press.cancel();
    press.elsewhere(false);
    expect(press.change()).toBe(true);
  });
});

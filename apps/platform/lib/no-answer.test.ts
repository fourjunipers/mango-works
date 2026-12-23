import { afterEach, expect, it, vi } from "vitest";
import { answered } from "./no-answer";

afterEach(() => vi.useRealTimers());

it("the answer, or what stands for none when the call fails", async () => {
  expect(await answered(async () => "yes", "lost")).toBe("yes");
  expect(await answered(() => Promise.reject(new Error("x")), "lost")).toBe("lost");
});

it("with a limit, a call that takes longer counts as lost, and one in time does not", async () => {
  vi.useFakeTimers();
  const after = (ms: number) => () => new Promise<string>((done) => setTimeout(() => done("yes"), ms));
  const slow = answered(after(11_000), "lost", 10_000);
  const quick = answered(after(9_000), "lost", 10_000);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(await slow).toBe("lost");
  expect(await quick).toBe("yes");
});

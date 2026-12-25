import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
const { pageAnswers } = await import("./use-read-again");

const url = "https://app.test/shop/orders/1";
const says = (answer: Partial<Response>) => (async () => answer) as unknown as typeof fetch;

describe("is the page read again?", () => {
  it("only when the server answers with the page itself", async () => {
    expect(await pageAnswers(says({ ok: true, redirected: false }), url)).toBe(true);
    // The server is down behind its front door, or the session has ended.
    expect(await pageAnswers(says({ ok: false, redirected: false }), url)).toBe(false);
    expect(await pageAnswers(says({ ok: true, redirected: true }), url)).toBe(false);
  });
  it("not without a connection", async () => {
    const gone = (async () => {
      throw new TypeError("Failed to fetch");
    }) as unknown as typeof fetch;
    expect(await pageAnswers(gone, url)).toBe(false);
  });
  it("asks for this page, past the browser's store, and for no more than its head", async () => {
    const ask = vi.fn(says({ ok: true, redirected: false }));
    await pageAnswers(ask, url);
    expect(ask).toHaveBeenCalledWith(url, expect.objectContaining({ method: "HEAD", cache: "no-store" }));
  });
});

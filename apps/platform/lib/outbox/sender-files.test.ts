import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { sendDueMessages, type AttachmentMaker } from "./sender";
import { FakeTransport } from "./transport";
import type { Outcome, OutboxStore, SentWords, StartedMessage } from "./types";

/** The file that goes along with a paper or an agreement. */
const NOW = new Date("2035-03-25T10:00:00Z");
const pdf = new TextEncoder().encode("%PDF-1.7 the paper");
const sha = createHash("sha256").update(pdf).digest("hex");
const paper = (over: Partial<StartedMessage> = {}): StartedMessage => ({
  id: 7,
  tenant_id: "t",
  kind: "paper",
  channel: "email",
  recipient: "customer",
  attempt: 1,
  try: 1,
  due_at: "2035-03-25T09:59:00Z",
  payload: {
    order_id: "o", document_id: "d", order_number: 1042, paper: "RC",
    code: "RC-2035-00007", date: "2035-03-24", total: "150000", currency: "THB",
  },
  shop_name: "Riverside Rentals",
  language: "en",
  to: ["renter@example.test"],
  reply_to: "shop@example.test",
  words: null,
  ...over,
});

let kept: SentWords[];
let ended: Outcome[];
const run = (message: StartedMessage, attach?: AttachmentMaker, transport = new FakeTransport()) => {
  const store: OutboxStore = {
    claim: async () => ({ expired: 0, cancelled: 0, failed: 0, messages: [message] }),
    start: async () => ({ ok: true, message }),
    keep: async (_id, _attempt, words) => !!kept.push(words),
    finish: async (_id, _attempt, outcome) => !!ended.push(outcome),
  };
  return sendDueMessages({
    config: { enabled: true, from: "Mango Works <sender@example.test>", environment: "test" },
    store, transport, attach, now: () => NOW,
  }).then((report) => ({ report, transport }));
};
const file: AttachmentMaker = async () => ({ name: "RC-2035-00007.pdf", pdf });
beforeEach(() => {
  kept = [];
  ended = [];
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("the file of a paper", () => {
  it("goes with the email, from the shop's name, and only its name and fingerprint are kept", async () => {
    const { report, transport } = await run(paper(), file);
    expect(report.sent).toBe(1);
    expect(transport.sent[0]).toMatchObject({
      from: '"Riverside Rentals" <sender@example.test>',
      to: ["renter@example.test"],
      attachment: { name: "RC-2035-00007.pdf", content: Buffer.from(pdf).toString("base64") },
    });
    expect(kept[0]!.attachment).toEqual({ name: "RC-2035-00007.pdf", sha256: sha });
    expect(JSON.stringify(kept)).not.toContain(Buffer.from(pdf).toString("base64"));
  });
  it("can't be made: no email goes, nothing is kept, and it is tried again later", async () => {
    const { report, transport } = await run(paper(), async () => {
      throw new Error("could not draw");
    });
    expect(transport.attempts).toBe(0);
    expect(kept).toEqual([]);
    expect(report.retried).toBe(1);
    expect(ended[0]).toMatchObject({ outcome: "retry", error: "could not draw" });
  });
  it("nobody there to make it: no email without its file", async () => {
    const { transport } = await run(paper());
    expect(transport.attempts).toBe(0);
  });
  const words: SentWords = {
    from: "f@example.test", reply_to: null, subject: "s", text: "t", html: "h",
    attachment: { name: "RC-2035-00007.pdf", sha256: sha },
  };
  it("a retry sends the very same file", async () => {
    const { transport } = await run(paper({ words, try: 2 }), file);
    expect(transport.sent[0]!.attachment!.content).toBe(Buffer.from(pdf).toString("base64"));
    expect(kept).toEqual([]);
  });
  it("a retry whose file came out otherwise sends nothing, ever", async () => {
    const { transport, report } = await run(paper({ words, try: 2 }), async () => ({
      name: "RC-2035-00007.pdf",
      pdf: new TextEncoder().encode("another"),
    }));
    expect(transport.attempts).toBe(0);
    expect(report.failed).toBe(1);
    expect(ended[0]).toEqual({ outcome: "failed", error: "file_changed" });
  });
  it("a message without a file asks for none", async () => {
    const attach = vi.fn();
    await run(paper({ words: { ...words, attachment: undefined }, kind: "end_of_rental" }), attach);
    expect(attach).not.toHaveBeenCalled();
  });
});

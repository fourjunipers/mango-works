import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("@mango/db/admin", () => ({ createAdminClient: () => ({ schema: () => ({ rpc }) }) }));
import { POST } from "@/app/api/webhooks/resend/route";
import { genuine, reportOf } from "./came-back";

/** The provider's report of a returned email or a complaint. A made-up secret. */
const key = Buffer.from("a made-up key for tests only 1234");
const secret = `whsec_${key.toString("base64")}`;
const NOW = new Date("2035-03-25T10:00:00Z");
const at = String(NOW.getTime() / 1000);
const sign = (body: string, time = at, id = "msg_1", by = key) =>
  `v1,${createHmac("sha256", by).update(`${id}.${time}.${body}`).digest("base64")}`;
const event = (over: Record<string, unknown> = {}, data: Record<string, unknown> = {}) =>
  JSON.stringify({
    type: "email.bounced",
    created_at: "2035-03-25T09:59:00Z",
    data: { to: ["renter@example.test"], tags: { message: "outbox-test-7" }, bounce: { type: "Permanent", subType: "General", message: "gone" }, ...data },
    ...over,
  });
const headers = (body: string, over: Record<string, string> = {}) =>
  new Headers({ "svix-id": "msg_1", "svix-timestamp": at, "svix-signature": sign(body), ...over });
const post = (body: string, h = headers(body)) =>
  POST(new Request("http://localhost/api/webhooks/resend", { method: "POST", body, headers: h }));

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  vi.stubEnv("EMAIL_SENDING", "on");
  vi.stubEnv("OUTBOX_ENVIRONMENT", "test");
  vi.stubEnv("RESEND_WEBHOOK_SECRET", secret);
  vi.spyOn(console, "error").mockImplementation(() => {});
  rpc.mockReset().mockResolvedValue({ data: { ok: true, known: true }, error: null });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("the signature", () => {
  const body = event();
  it("takes the right one, also among several", () => {
    expect(genuine(secret, body, headers(body), NOW)).toBe(true);
    expect(genuine(secret, body, headers(body, { "svix-signature": `v1,AAAA v2,x ${sign(body)}` }), NOW)).toBe(true);
  });
  it("refuses another body, id, key or time, none at all, and one five minutes old or ahead", () => {
    const old = String(NOW.getTime() / 1000 - 301);
    const ahead = String(NOW.getTime() / 1000 + 301);
    for (const h of [
      headers(`${body} `),
      headers(body, { "svix-id": "msg_2" }),
      headers(body, { "svix-signature": sign(body, at, "msg_1", Buffer.from("another")) }),
      headers(body, { "svix-timestamp": old, "svix-signature": sign(body, old) }),
      headers(body, { "svix-timestamp": ahead, "svix-signature": sign(body, ahead) }),
      headers(body, { "svix-timestamp": "x", "svix-signature": sign(body, "x") }),
      headers(body, { "svix-signature": "" }),
      new Headers(),
    ])
      expect(genuine(secret, body, h, NOW)).toBe(false);
  });
  it("without a usable secret nothing is genuine", () => {
    for (const none of ["", "whsec_", "whsec_!!"]) expect(genuine(none, body, headers(body), NOW)).toBe(false);
  });
});

describe("what a report is about", () => {
  it("a returned email and a complaint of this environment", () => {
    expect(reportOf(event(), "test")).toEqual({ id: 7, to: ["renter@example.test"], why: "returned", lasting: true });
    expect(reportOf(event({ type: "email.complained" }), "test")).toMatchObject({ why: "complained", lasting: true });
    expect(reportOf(event({}, { tags: [{ name: "message", value: "outbox-test-7" }] }), "test")).toMatchObject({ id: 7 });
  });
  it("only a lasting bounce counts for the address; the provider's own refusal is one", () => {
    const bounce = (type: unknown) => reportOf(event({}, { bounce: { type } }), "test");
    expect(bounce("Permanent")).toMatchObject({ lasting: true });
    for (const passing of ["Transient", "Temporary", "Undetermined"]) expect(bounce(passing)).toEqual({ id: 7, to: ["renter@example.test"], why: "returned", lasting: false });
    const suppressed = (type: unknown) => reportOf(event({ type: "email.suppressed" }, { bounce: undefined, suppressed: { type } }), "test");
    expect(suppressed("OnAccountSuppressionList")).toMatchObject({ why: "returned", lasting: true });
    expect(suppressed("Later")).toMatchObject({ why: "returned", lasting: false, unknown: "Later" });
  });
  it("a kind of bounce it doesn't know is passing, and is named without anything else in it", () => {
    expect(reportOf(event({}, { bounce: { type: "Sideways" } }), "test")).toMatchObject({ lasting: false, unknown: "Sideways" });
    for (const type of [undefined, null, 7, "a renter@example.test b", "x".repeat(60)])
      expect(reportOf(event({}, { bounce: { type } }), "test")).toMatchObject({ lasting: false, unknown: "unreadable" });
    expect(reportOf(event({}, { bounce: undefined }), "test")).toMatchObject({ lasting: false, unknown: "unreadable" });
  });
  it("one that arrived", () => {
    expect(reportOf(event({ type: "email.delivered" }), "test")).toEqual({ id: 7, arrived: true });
  });
  it("anything else is nothing to us", () => {
    for (const body of [
      event({ type: "email.delivery_delayed" }),
      event({}, { tags: { message: "outbox-live-7" } }),
      event({}, { tags: { message: "outbox-test-7x" } }),
      event({}, { tags: {} }),
      event({}, { tags: undefined }),
      "[]", "null", "not json",
    ])
      expect(reportOf(body, "test")).toBeNull();
  });
});

describe("the address it is sent to", () => {
  it("hands a genuine report to the database", async () => {
    expect((await post(event())).status).toBe(200);
    expect(rpc).toHaveBeenCalledWith("mail_came_back", { p_id: 7, p_to: ["renter@example.test"], p_why: "returned", p_lasting: true });
    expect(console.error).not.toHaveBeenCalled();
  });
  it("a kind it doesn't know stands in the log, without the address", async () => {
    expect((await post(event({}, { bounce: { type: "Sideways" } }))).status).toBe(200);
    expect(rpc).toHaveBeenCalledWith("mail_came_back", expect.objectContaining({ p_lasting: false }));
    const log = JSON.stringify(vi.mocked(console.error).mock.calls);
    expect(log).toContain("Sideways");
    expect(log).not.toContain("renter@");
  });
  it("one that arrived is told to the database too", async () => {
    expect((await post(event({ type: "email.delivered" }))).status).toBe(200);
    expect(rpc).toHaveBeenCalledWith("mail_arrived", { p_id: 7 });
  });
  it("a wrong signature is refused and asks the database nothing", async () => {
    const body = event();
    expect((await post(body, headers(body, { "svix-signature": "v1,AAAA" }))).status).toBe(401);
    expect(rpc).not.toHaveBeenCalled();
  });
  it("isn't there while sending is off or no secret is set", async () => {
    vi.stubEnv("RESEND_WEBHOOK_SECRET", "");
    expect((await post(event())).status).toBe(404);
    vi.stubEnv("RESEND_WEBHOOK_SECRET", secret);
    vi.stubEnv("EMAIL_SENDING", "");
    expect((await post(event())).status).toBe(404);
    expect(rpc).not.toHaveBeenCalled();
  });
  it("one that is nothing to us is answered and forgotten", async () => {
    expect((await post(event({ type: "email.opened" }))).status).toBe(200);
    expect(rpc).not.toHaveBeenCalled();
  });
  it("a database that fails: asked to send it again, and no address in the log", async () => {
    rpc.mockResolvedValue({ data: null, error: { code: "55P03", message: "renter@example.test" } });
    expect((await post(event())).status).toBe(503);
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain("renter@");
  });
});

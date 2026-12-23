/**
 * What Sentry may be sent from the server (lib/sentry-options.ts): the real
 * SDK, started by instrumentation.ts as in production, with a made-up
 * address and a transport that keeps what would be sent. Nothing leaves
 * this machine. Every test first checks that an event was captured, so none
 * passes with Sentry off.
 */
import { randomBytes } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import * as Sentry from "@sentry/nextjs";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const sent = vi.hoisted(() => [] as string[]);

vi.mock("@sentry/nextjs", async (importOriginal) => {
  const real = await importOriginal<typeof import("@sentry/nextjs")>();
  type Init = NonNullable<Parameters<typeof real.init>[0]>;
  return {
    ...real,
    init: (options: Init) =>
      real.init({
        ...options,
        transport: () =>
          real.createTransport({ recordDroppedEvent: () => {} }, async ({ body }) => {
            sent.push(typeof body === "string" ? body : new TextDecoder().decode(body));
            return { statusCode: 200 };
          }),
      } as Init),
  };
});

const instrumentation = await import("../instrumentation");

/** A value no other part of an event can hold; letters, so no 64-hex rule hides it. */
const made = (what: string) => `${what}${randomBytes(9).toString("hex")}`;

type Item = { type: string; payload: Record<string, unknown> };
type Crumb = { category?: string; message?: string; data?: Record<string, unknown> };

/** An address of the ranges kept for documentation. */
const madeIp = (range: string) => `${range}.${20 + Math.floor(Math.random() * 200)}`;

/** Sentry drops an error that repeats the one before it: each is its own. */
const failure = (what: string) => new Error(`${what} ${made("")}`);

/** Every item of every envelope kept so far. */
function items(): Item[] {
  return sent.flatMap((envelope) => {
    const [, ...lines] = envelope.split("\n").filter(Boolean);
    const found: Item[] = [];
    for (let i = 0; i + 1 < lines.length; i += 2)
      found.push({ type: JSON.parse(lines[i]).type, payload: JSON.parse(lines[i + 1]) });
    return found;
  });
}

/** The one event captured, or a failure: asserted first in every test. */
async function theEvent() {
  await Sentry.flush(5_000);
  const events = items().filter((i) => i.type === "event");
  expect(events, "an event was captured").toHaveLength(1);
  return events[0].payload as {
    exception: { values: { value: string }[] };
    request?: { url?: string; headers?: Record<string, string> };
    breadcrumbs?: Crumb[];
  };
}
const everything = () => sent.join("\n");

let server: http.Server;
let origin = "";

beforeAll(async () => {
  vi.stubEnv("NEXT_RUNTIME", "");
  vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", `http://${"0".repeat(32)}@127.0.0.1:9/1`);
  await instrumentation.register();
  server = http.createServer(async (req, res) => {
    // Awaited, so the error below is captured in the request's own scope,
    // as Next.js does.
    await new Promise((read) => req.on("data", () => {}).on("end", read));
    if (req.url?.startsWith("/fails")) Sentry.captureException(failure("a request failed"));
    res.end("ok");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 30_000);

afterAll(async () => {
  vi.unstubAllEnvs();
  await Sentry.close(1_000);
  await new Promise((r) => server.close(r));
});

beforeEach(async () => {
  await Sentry.flush(5_000);
  sent.length = 0;
});

describe("an error through onRequestError", () => {
  const values = {
    cookie: made("cookie"),
    netlifyIp: madeIp("203.0.113"),
    forwardedFor: madeIp("198.51.100"),
    refererCode: made("referer"),
    pathCode: made("path"),
  };
  const agent = made("Agent/");

  const fail = () =>
    instrumentation.onRequestError(
      failure("a page failed"),
      {
        path: `/a-shop/orders?code=${values.pathCode}`,
        method: "GET",
        headers: {
          cookie: `mw_note=${values.cookie}`,
          "x-nf-client-connection-ip": values.netlifyIp,
          "x-forwarded-for": values.forwardedFor,
          referer: `https://site.test/auth/callback?code=${values.refererCode}`,
          "user-agent": agent,
        },
      },
      {
        routerKind: "App Router",
        routePath: "/[tenant]/orders",
        routeType: "render",
        renderSource: "react-server-components",
        revalidateReason: undefined,
      } as Parameters<typeof instrumentation.onRequestError>[2],
    );

  it.each([
    ["the cookie", values.cookie],
    ["x-nf-client-connection-ip", values.netlifyIp],
    ["x-forwarded-for", values.forwardedFor],
    ["the Referer's ?code=", values.refererCode],
    ["the path's ?code=", values.pathCode],
  ])("does not send %s", async (_what, value) => {
    fail();
    await theEvent();
    expect(everything()).not.toContain(value);
  });

  it("sends the user agent", async () => {
    fail();
    const event = await theEvent();
    expect(event.request?.headers?.["user-agent"]).toBe(agent);
  });
});

it("does not send the body of a request, or the query of its address", async () => {
  const body = made("body");
  const code = made("query");
  await new Promise<void>((resolve, reject) => {
    const req = http.request(
      `${origin}/fails?code=${code}`,
      { method: "POST", headers: { "content-type": "text/plain" } },
      (res) => res.resume().on("end", resolve),
    );
    req.on("error", reject);
    req.end(body);
  });
  const event = await theEvent();
  expect(event.request?.url, "the request is on the event").toBe(`${origin}/fails`);
  expect(everything()).not.toContain(body);
  expect(everything()).not.toContain(code);
});

describe("a breadcrumb of the server's own request", () => {
  it.each([
    ["fetch", (url: string) => fetch(url).then((r) => r.text())],
    [
      "http.get",
      (url: string) =>
        new Promise((resolve, reject) =>
          http.get(url, (res) => res.resume().on("end", () => resolve(null))).on("error", reject),
        ),
    ],
  ])("%s: the query is gone", async (_name, ask) => {
    const code = made("query");
    await Sentry.withIsolationScope(async () => {
      await ask(`${origin}/asked?code=${code}`);
      Sentry.captureException(failure("after a request"));
    });
    const event = await theEvent();
    const asked = event.breadcrumbs?.filter((b) => String(b.data?.url).startsWith(`${origin}/asked`));
    expect(asked, "the request's breadcrumb").toHaveLength(1);
    expect(everything()).not.toContain(code);
  });
});

it("a console line that quotes an address: nothing after ? or #", async () => {
  const code = made("query");
  const part = made("part");
  await Sentry.withIsolationScope(async () => {
    Sentry.addBreadcrumb({
      category: "console",
      message: `not found: https://site.test/me?code=${code}#${part}`,
      data: { logger: "console", arguments: ["not found:", { at: `https://site.test/me?code=${code}#${part}` }] },
    });
    Sentry.captureException(failure("after a console line"));
  });
  const event = await theEvent();
  expect(event.breadcrumbs?.find((b) => b.category === "console")?.message).toContain("https://site.test/me");
  expect(everything()).not.toContain(code);
  expect(everything()).not.toContain(part);
});

it("a request whose sentry-trace header asks for sampling: no trace is sent", async () => {
  const traceId = randomBytes(16).toString("hex");
  const spanId = randomBytes(8).toString("hex");
  await Sentry.withServerActionInstrumentation(
    "an action",
    { headers: new Headers({ "sentry-trace": `${traceId}-${spanId}-1` }) },
    async () => {
      Sentry.captureException(failure("in an action"));
    },
  );
  await theEvent();
  expect(items().map((i) => i.type).filter((type) => type !== "event" && type !== "client_report")).toEqual([]);
});

it("every setting reaches the SDK", async () => {
  Sentry.captureException(failure("any"));
  await theEvent();
  expect(Sentry.getClient()?.getDataCollectionOptions()).toMatchObject({
    userInfo: false,
    cookies: false,
    httpHeaders: { request: { allow: ["user-agent"] }, response: false },
    httpBodies: [],
    urlQueryParams: false,
    stackFrameVariables: false,
    databaseQueryData: false,
    graphQL: { document: false, variables: false },
    genAI: { inputs: false, outputs: false },
    mcp: { inputs: false, outputs: false },
    queues: false,
  });
});

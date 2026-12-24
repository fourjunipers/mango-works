/**
 * The cleaner every Sentry event and breadcrumb passes through
 * (lib/sentry-options.ts): each field an address can appear in, each rule,
 * and what must stay as it is. tests/sentry-server.test.ts and
 * e2e-built/sentry.spec.ts check what the real SDK then sends.
 */
import { randomBytes } from "node:crypto";
import type { ErrorEvent } from "@sentry/nextjs";
import { describe, expect, it } from "vitest";
import { cleanAddress, cleanBreadcrumb, cleanEvent, cleanText, sentryOptions } from "./sentry-options";

const hex = randomBytes(32).toString("hex");
const page = "https://site.test/a-shop/me";
const dirty = `${page}?code=abc#part`;
const event = (fields: Partial<ErrorEvent>): ErrorEvent => ({ type: undefined, ...fields });

describe("an address", () => {
  it.each([
    [`${page}#part`, page],
    [`${page}?code=abc`, page],
    [dirty, page],
    ["/a-shop/me#part", "/a-shop/me"],
    ["#part", ""],
    ["?code=abc#part", ""],
    [page, page],
    [`${page}/${hex}`, `${page}/[Filtered]`],
  ])("%s becomes %s", (from, to) => expect(cleanAddress(from)).toBe(to));
});

describe("other text", () => {
  it.each([
    ["https://", `at '${page}#part' now`, `at '${page} now`],
    ["app://", "in app:///a-shop/me#part now", "in app:///a-shop/me now"],
    ["/path", "went to /a-shop/me#part now", "went to /a-shop/me now"],
    ["a query", `at ${dirty} now`, `at ${page} now`],
    ["in JSON", `{"url":"${dirty}","n":1}`, `{"url":"${page}","n":1}`],
    ["two addresses", `${page}#one to ${page}#two`, `${page} to ${page}`],
  ])("%s: the part after the address goes", (_what, from, to) => expect(cleanText(from)).toBe(to));

  it.each([
    ["?code=abc", ""],
    ["?code=abc&next=/me", ""],
    ["me?code=abc", "me"],
    ["https%3A%2F%2Fs.test%2Fme%3Fcode%3Dabc", "https%3A%2F%2Fs.test%2Fme"],
    // A quote ends a word: what stands between two may stay.
    [`/me?x="a"&code=abc`, `/me"a"`],
  ])("a query with no slash before it: %s becomes %s", (from, to) => expect(cleanText(from)).toBe(to));

  it.each(["Order #12 stays", "a ? b : c", "x === undefined", "Order #12", "Order #12 at /a-shop/orders", "What now? #1", "Minified React error #418; ok"])(
    "%s stays as it is",
    (text) => expect(cleanText(text)).toBe(text),
  );

  it("a run of 64 hex characters goes anywhere: in words, in a path, as %23…, in capitals", () => {
    expect(cleanText(`token ${hex} end`)).toBe("token [Filtered] end");
    expect(cleanText(`/join/${hex}`)).toBe("/join/[Filtered]");
    // "23" joins the run: every character of it must go.
    expect(cleanText(`next=%23${hex}`)).toBe("next=%[Filtered]");
    expect(cleanText(hex.toUpperCase())).toBe("[Filtered]");
  });

  it("a shorter run stays (an event id, a trace id)", () => {
    expect(cleanText(hex.slice(0, 63))).toBe(hex.slice(0, 63));
  });
});

describe("a breadcrumb", () => {
  it("page changes and requests: data.from, data.to and data.url", () => {
    const crumb = cleanBreadcrumb({ data: { from: "/me?a=1#part", to: "#part", url: dirty, method: "POST", status_code: 200 } });
    expect(crumb.data).toEqual({ from: "/me", to: "", url: page, method: "POST", status_code: 200 });
  });

  it("the server's separate query and fragment fields go", () => {
    const data = { url: page, "url.query": "code=abc", "url.fragment": "part", "http.query": "code=abc", "http.fragment": "part" };
    expect(cleanBreadcrumb({ data }).data).toEqual({ url: page });
  });

  it("console: the message and each text argument; the app's own objects are left for the event", () => {
    const own = { at: dirty };
    const failure = new Error("kept");
    const given = ["went to", dirty, own, failure, 12, null];
    const crumb = cleanBreadcrumb({ message: `went to ${dirty}`, data: { arguments: given } });
    expect(crumb.message).toBe(`went to ${page}`);
    expect(crumb.data?.arguments).toEqual(["went to", page, own, failure, 12, null]);
    expect(crumb.data?.arguments[2]).toBe(own);
    expect(own.at).toBe(dirty);
    expect(given[1]).toBe(dirty);
  });

  it("with nothing in it", () => expect(cleanBreadcrumb({})).toEqual({}));
});

describe("an event", () => {
  const frames = () => [{ filename: `app:///a-shop/me?code=abc#part`, abs_path: dirty, function: "f", lineno: 3 }];
  const cleanFrames = [{ filename: "app:///a-shop/me", abs_path: page, function: "f", lineno: 3 }];

  it.each<[string, Partial<ErrorEvent>, Partial<ErrorEvent>]>([
    ["request.url", { request: { url: dirty, method: "GET" } }, { request: { url: page, method: "GET" } }],
    [
      "request.headers.Referer",
      { request: { headers: { Referer: dirty, "User-Agent": "A/1" } } },
      { request: { headers: { Referer: page, "User-Agent": "A/1" } } },
    ],
    ["message", { message: `at ${dirty}` }, { message: `at ${page}` }],
    ["logentry", { logentry: { message: `at ${dirty}`, params: [dirty] } }, { logentry: { message: `at ${page}`, params: [page] } }],
    ["exception value", { exception: { values: [{ type: "E", value: `at ${dirty}` }] } }, { exception: { values: [{ type: "E", value: `at ${page}` }] } }],
    ["exception frames", { exception: { values: [{ stacktrace: { frames: frames() } }] } }, { exception: { values: [{ stacktrace: { frames: cleanFrames } }] } }],
    ["threads frames", { threads: { values: [{ stacktrace: { frames: frames() } }] } }, { threads: { values: [{ stacktrace: { frames: cleanFrames } }] } }],
    ["transaction", { transaction: "/a-shop/me#part" }, { transaction: "/a-shop/me" }],
    ["contexts", { contexts: { nextjs: { request_path: "/me?code=abc#part" } } }, { contexts: { nextjs: { request_path: "/me" } } }],
    ["extra", { extra: { deep: [{ at: dirty }] } }, { extra: { deep: [{ at: page }] } }],
    ["tags", { tags: { at: dirty, n: 1 } }, { tags: { at: page, n: 1 } }],
    [
      "debug_meta",
      { debug_meta: { images: [{ type: "sourcemap", code_file: dirty, debug_id: "d" }] } },
      { debug_meta: { images: [{ type: "sourcemap", code_file: page, debug_id: "d" }] } },
    ],
    ["breadcrumbs", { breadcrumbs: [{ message: dirty, data: { arguments: [{ at: dirty }] } }] }, { breadcrumbs: [{ message: page, data: { arguments: [{ at: page }] } }] }],
  ])("%s", (_field, from, to) => expect(cleanEvent(event(from))).toEqual(event(to)));

  it.each([
    ["query_string", "code=abc"],
    ["cookies", { a: "b" }],
    ["data", "a body"],
    ["env", { REMOTE_ADDR: "203.0.113.9" }],
  ])("request.%s never passes", (field, value) => {
    const request = { method: "GET", url: page, headers: { "User-Agent": "A/1" } };
    expect(cleanEvent(event({ request: { ...request, [field]: value } })).request).toStrictEqual(request);
  });

  it("the headers that hold a session never pass, in any case, whatever the settings let through", () => {
    const secret = { Cookie: "a=b", cookie: "a=b", "Set-Cookie": "a=b", "set-cookie": "a=b", Authorization: "Bearer x", authorization: "x" };
    const from = event({ request: { headers: { ...secret, "User-Agent": "A/1" } } });
    expect(cleanEvent(from).request).toStrictEqual({ headers: { "User-Agent": "A/1" } });
  });

  it("the user never passes", () => {
    const from = event({ message: "m", user: { id: "1", ip_address: "203.0.113.9" } });
    expect(cleanEvent(from)).toStrictEqual(event({ message: "m" }));
  });

  it("with parts missing: nothing is added and nothing fails", () => {
    expect(cleanEvent(event({}))).toStrictEqual(event({}));
    const bare = { request: {}, exception: {}, threads: { values: [{}] }, breadcrumbs: [], extra: { none: null, un: undefined } };
    expect(cleanEvent(event(bare as Partial<ErrorEvent>))).toEqual(event(bare as Partial<ErrorEvent>));
  });

  it("sdkProcessingMetadata (live request objects) is passed on, never read", () => {
    const live = new Proxy({}, { ownKeys: () => { throw new Error("read"); }, get: () => { throw new Error("read"); } });
    const from = event({ message: "m" });
    from.sdkProcessingMetadata = live;
    expect(cleanEvent(from).sdkProcessingMetadata === live).toBe(true);
  });

  it("the event given is not changed", () => {
    const from = event({ request: { url: dirty }, exception: { values: [{ stacktrace: { frames: frames() } }] } });
    const before = structuredClone(from);
    cleanEvent(from);
    expect(from).toEqual(before);
  });
});

it("both callbacks are the cleaner, and every trace is refused", () => {
  expect(sentryOptions.beforeSend(event({ message: dirty })).message).toBe(page);
  expect(sentryOptions.beforeBreadcrumb({ message: dirty }).message).toBe(page);
  expect(sentryOptions.tracesSampler()).toBe(0);
  expect(sentryOptions).not.toHaveProperty("tracesSampleRate");
  expect(sentryOptions).not.toHaveProperty("includeLocalVariables");
});

/**
 * File storage (the building plan, revision 2, section 4): "Google's answers
 * never go into an error. The Sentry filter also learns the look of Google's
 * tokens." Made-up values of each look.
 */
describe("a file's id in the shop's Google Drive (the review of files-11, 24 Dec 2026, point 11)", () => {
  const id = `1${randomBytes(24).toString("base64url")}`;
  const call = `https://www.googleapis.com/drive/v3/files/${id}`;

  it("goes from the path of a call to Google, wherever that address stands", () => {
    const cut = "https://www.googleapis.com/drive/v3/files/[Filtered]";
    expect(cleanAddress(`${call}?fields=id`)).toBe(cut);
    expect(cleanText(`GET ${call}?alt=media failed`)).toBe(`GET ${cut} failed`);
    const sent = cleanEvent(
      event({
        message: `fetch failed: ${call}`,
        exception: { values: [{ type: "TypeError", value: `DELETE ${encodeURIComponent(call)}` }] },
        contexts: { trace: { data: { "url.path": `/drive/v3/files/${id}` } } } as never,
        breadcrumbs: [{ category: "http", data: { url: call, "http.method": "GET", status_code: 404 } }],
      }),
    );
    expect(JSON.stringify(sent)).not.toContain(id);
    expect(JSON.stringify(cleanBreadcrumb({ data: { url: call } }))).not.toContain(id);
  });

  it("our own addresses stay readable", () => {
    expect(cleanAddress("https://site.test/api/files/0b0e8f0e-5a57-4b62-9d2e-0a8a3f0c1d11?shop=x")).toBe(
      "https://site.test/api/files/0b0e8f0e-5a57-4b62-9d2e-0a8a3f0c1d11",
    );
    expect(cleanAddress("https://www.googleapis.com/drive/v3/files?fields=id")).toBe("https://www.googleapis.com/drive/v3/files");
  });
});

describe("Google's tokens", () => {
  const tail = randomBytes(40).toString("base64url");
  const looks = {
    "an access token": `ya29.a0${tail}`,
    "a refresh token": `1//04${tail}`,
    "an authorisation code": `4/0A${tail}`,
    "a client secret": `GOCSPX-${tail.slice(0, 28)}`,
    "an ID token": `eyJ${tail.slice(0, 20)}.eyJ${tail}.${tail.slice(0, 30)}`,
  };

  it.each(Object.entries(looks))("%s goes from any text", (_what, token) => {
    for (const text of [`Google said: invalid token ${token}.`, `{"refresh_token":"${token}"}`, `token=${token}`, token]) {
      const cleaned = cleanText(text);
      expect(cleaned).not.toContain(token);
      expect(cleaned).not.toContain(tail.slice(0, 16));
    }
  });

  it("an error that quotes a Google token reaches Sentry without it", () => {
    const token = looks["a refresh token"];
    const sent = cleanEvent(
      event({
        message: `refresh failed for ${token}`,
        exception: { values: [{ type: "Error", value: `invalid_grant: ${token}` }] },
        extra: { body: `{"refresh_token":"${token}","access_token":"${looks["an access token"]}"}` },
        breadcrumbs: [{ message: `POST https://oauth2.googleapis.com/token ${token}` }],
      }),
    );
    const text = JSON.stringify(sent);
    expect(text).not.toContain(token);
    expect(text).not.toContain(looks["an access token"]);
    expect(text).toContain("[Filtered]");
  });

  it.each(["version 1//2 of the page", "4/0 done", "eyJ is three letters", "ya29 alone", "Order 4/5 picked up"])(
    "%s stays as it is",
    (text) => expect(cleanText(text)).toBe(text),
  );
});


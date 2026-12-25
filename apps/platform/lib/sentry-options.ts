import type { Breadcrumb, ErrorEvent } from "@sentry/nextjs";

/**
 * What Sentry may be sent, for both Sentry.init calls (instrumentation.ts,
 * instrumentation-client.ts): never cookies, request bodies, IP addresses,
 * the query of an address, or anything after its #. Sentry's own defaults
 * send all of these (@sentry/nextjs 11.11.0).
 *
 * `dataCollection` stops what Sentry collects itself. It does not reach what
 * follows # in an address, nor an address quoted in other text or used as a
 * stack frame's file name, so every event and breadcrumb is also cleaned
 * here. The cleaner is a second lock too: of the request it passes only the
 * method, the address and the headers (without the ones that hold a session),
 * and it drops the user, whatever the
 * settings do. If the cleaner throws, Sentry drops the event.
 */

const FILTERED = "[Filtered]";

/**
 * What goes from every text by its look:
 * - any run of 64 or more hex characters (a one-time token, file storage's
 *   database secret). "Or more", so a token written as %23<token>, whose
 *   "23" joins the run, goes whole;
 * - Google's tokens (file storage): an access token (ya29.), a refresh token
 *   (1//), an authorisation code (4/), a client secret (GOCSPX-), an ID
 *   token (three base64url parts, the first starting eyJ);
 * - a value our own encryption helper sealed (v1.<key id>.<text>).
 * Each needs a long tail, so "version 1//2" and "4/0 done" stay.
 */
const TOKEN_LOOKS = [
  /[0-9a-f]{64,}/gi,
  /ya29\.[A-Za-z0-9._-]{10,}/g,
  /1\/\/[A-Za-z0-9_-]{10,}/g,
  /4\/[A-Za-z0-9_-]{20,}/g,
  /GOCSPX-[A-Za-z0-9_-]{10,}/g,
  /eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}(?:\.[A-Za-z0-9_-]*)?/g,
  /v1\.[A-Za-z0-9_-]{1,32}\.[A-Za-z0-9_-]{30,}/g,
];
/**
 * The id of a file in a shop's Google Drive, in the path of our server's call
 * to Google (plain or encoded): Sentry notes the address of every call. The
 * path before it stays.
 */
const DRIVE_FILE = /((?:\/|%2F)drive(?:\/|%2F)v3(?:\/|%2F)files(?:\/|%2F))[\w-]+/gi;
const hideTokens = (text: string) =>
  TOKEN_LOOKS.reduce((cleaned, look) => cleaned.replace(look, FILTERED), text).replace(DRIVE_FILE, `$1${FILTERED}`);

/** A string that is an address: cut at the first ? or #. */
export const cleanAddress = (address: string) =>
  hideTokens(address.split(/[?#]/, 1)[0]);

/** The start of a query or fragment by its look: ?name=, &name=, #name=, plain or encoded. */
const QUERY = /(?:[?&#]|%3F|%26|%23)[\w.-]+(?:=|%3D)/i;

/**
 * Any other text: in each word that holds an address (https://…, app://…,
 * /path), the query and what follows # go; in any word, so does what follows
 * the start of a query (?code=…), slash or none. "Order #12" stays. A word
 * ends at a character an address never holds as it is: a space, a quote ("),
 * <, > or a backtick.
 */
export function cleanText(text: string): string {
  return hideTokens(
    text.replace(/[^\s"<>`]+/g, (word) => {
      const slash = word.indexOf("/");
      const afterSlash = slash === -1 ? -1 : word.slice(slash).search(/[?#]./);
      const ends = [afterSlash === -1 ? -1 : slash + afterSlash, word.search(QUERY)];
      return word.slice(0, Math.min(word.length, ...ends.filter((end) => end !== -1)));
    }),
  );
}

/** Every string inside plain data (what Sentry has made ready to send), as a copy. */
function cleanAll(value: unknown): unknown {
  if (typeof value === "string") return cleanText(value);
  if (Array.isArray(value)) return value.map(cleanAll);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [cleanText(key), cleanAll(item)]),
  );
}

/**
 * A string, or the strings of a list. Anything else is left alone: a fresh
 * console breadcrumb holds the app's own live objects. Sentry turns those
 * into plain data before an event is sent, and cleanEvent() cleans that.
 */
function cleanStrings(value: unknown): unknown {
  const clean = (item: unknown) => (typeof item === "string" ? cleanText(item) : item);
  return Array.isArray(value) ? value.map(clean) : clean(value);
}

const ADDRESS_DATA = new Set(["url", "from", "to"]);
/** Sentry's names for the parts it splits off the address of a request. */
const SPLIT_OFF = new Set(["url.query", "url.fragment", "http.query", "http.fragment"]);

export function cleanBreadcrumb(
  breadcrumb: Breadcrumb,
  clean: (value: unknown) => unknown = cleanStrings,
): Breadcrumb {
  const { message, data } = breadcrumb;
  return {
    ...breadcrumb,
    ...(message && { message: cleanText(message) }),
    ...(data && {
      data: Object.fromEntries(
        Object.entries(data)
          .filter(([key]) => !SPLIT_OFF.has(key))
          .map(([key, value]) => [
            key,
            ADDRESS_DATA.has(key) && typeof value === "string" ? cleanAddress(value) : clean(value),
          ]),
      ),
    }),
  };
}

type WithFrames = NonNullable<NonNullable<ErrorEvent["threads"]>["values"]>[number];

/** The addresses of a stack's frames: with no script address, the page's own. */
function cleanFrames<T extends Pick<WithFrames, "stacktrace">>(from: T): T {
  if (!from.stacktrace?.frames) return from;
  const frames = from.stacktrace.frames.map((frame) => ({
    ...frame,
    ...(frame.filename && { filename: cleanAddress(frame.filename) }),
    ...(frame.abs_path && { abs_path: cleanAddress(frame.abs_path) }),
  }));
  return { ...from, stacktrace: { ...from.stacktrace, frames } };
}

/** The headers that hold a session: never passed on, not even their names. */
const SECRET_HEADERS = new Set(["cookie", "set-cookie", "authorization"]);

/** Only these three: never query_string, cookies, data or env. */
function cleanRequest(request: NonNullable<ErrorEvent["request"]>): ErrorEvent["request"] {
  return {
    ...(request.method && { method: request.method }),
    ...(request.url && { url: cleanAddress(request.url) }),
    ...(request.headers && {
      headers: Object.fromEntries(
        Object.entries(request.headers)
          .filter(([name]) => !SECRET_HEADERS.has(name.toLowerCase()))
          .map(([name, value]) => [
            name,
            name.toLowerCase() === "referer" ? cleanAddress(value) : value,
          ]),
      ),
    }),
  };
}

/** The fields whose every string is cleaned. */
const TEXT_FIELDS = ["message", "logentry", "transaction", "contexts", "extra", "tags", "debug_meta"] as const;

/**
 * A cleaned copy of an event, with no user (the app never sets one). Named
 * fields only: sdkProcessingMetadata holds
 * live request objects, and Sentry deletes it before it sends the event.
 */
export function cleanEvent(event: ErrorEvent): ErrorEvent {
  const { request, exception, threads, breadcrumbs } = event;
  const cleaned: ErrorEvent = {
    ...event,
    ...Object.fromEntries(
      TEXT_FIELDS.filter((field) => event[field]).map((field) => [field, cleanAll(event[field])]),
    ),
    ...(request && { request: cleanRequest(request) }),
    ...(exception?.values && {
      exception: {
        ...exception,
        values: exception.values.map((e) => ({
          ...cleanFrames(e),
          ...(e.value && { value: cleanText(e.value) }),
        })),
      },
    }),
    ...(threads?.values && { threads: { ...threads, values: threads.values.map(cleanFrames) } }),
    ...(breadcrumbs && { breadcrumbs: breadcrumbs.map((b) => cleanBreadcrumb(b, cleanAll)) }),
  };
  delete cleaned.user;
  return cleaned;
}

export const sentryOptions = {
  dataCollection: {
    // In the browser this also tells Sentry not to work out the IP address.
    userInfo: false,
    cookies: false,
    // Every other request header keeps its name; its value is "[Filtered]".
    httpHeaders: { request: { allow: ["user-agent"] }, response: false },
    httpBodies: [],
    urlQueryParams: false,
    stackFrameVariables: false,
    databaseQueryData: false,
    // Not used today; off in case they are added.
    graphQL: { document: false, variables: false },
    genAI: { inputs: false, outputs: false },
    mcp: { inputs: false, outputs: false },
    queues: false,
  },
  // Not tracesSampleRate: 0. With only a rate, a visitor's own sentry-trace
  // header can switch a trace on, and beforeSend never sees a trace.
  tracesSampler: () => 0,
  beforeBreadcrumb: (breadcrumb: Breadcrumb) => cleanBreadcrumb(breadcrumb),
  beforeSend: (event: ErrorEvent) => cleanEvent(event),
};

/**
 * Sign-in steps against a built app (Neon step 4.7), shared by
 * packages/db/built/platform.built.test.mts and marketplace.built.test.mts: a cookie jar, the
 * app's own Better Auth routes over HTTP, its kept mail, and a Google or LINE
 * sign-in whose provider is faked inside `next start`
 * (testing/built-app-providers.mjs): the test plays the provider's part in
 * the browser's trip, coming back to the app's callback with a code that
 * carries the ID token's claims. Test code only.
 */
import { join } from "node:path";
import type { RunningApp } from "./built-app.mts";
import { REPO } from "./built-app.mts";
import { buildOutputNaming } from "./fake-providers-names.mts";

/** A browser's cookies for one app: set-cookie applied in order. */
export class Jar {
  private cookies = new Map<string, string>();
  /**
   * This browser's client address, in the header Netlify sets
   * (x-nf-client-connection-ip): Better Auth's rate limit (3 sign-ins per
   * path in 10 s per client, in a production build) and our own (tries.ts)
   * count by it, and these tests sign in faster than that from one machine.
   */
  readonly address = clientAddress();
  take(answer: Response): Response {
    for (const line of answer.headers.getSetCookie()) {
      const [pair, ...attrs] = line.split(";");
      const at = pair.indexOf("=");
      const name = pair.slice(0, at).trim();
      const value = pair.slice(at + 1);
      if (value === "" || attrs.some((a) => /^\s*max-age=0\s*$/i.test(a))) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    return answer;
  }
  header(): string {
    return [...this.cookies].map(([n, v]) => `${n}=${v}`).join("; ");
  }
  names(): string[] {
    return [...this.cookies.keys()];
  }
  clear(): void {
    this.cookies.clear();
  }
}

function clientAddress() {
  const n = () => 1 + Math.floor(Math.random() * 250);
  return `10.${n()}.${n()}.${n()}`;
}

export function steps(app: () => RunningApp) {
  const origin = () => app().origin;

  async function post(path: string, body: unknown, jar?: Jar) {
    const answer = await fetch(`${origin()}${path}`, {
      method: "POST",
      redirect: "manual",
      headers: {
        "content-type": "application/json",
        origin: origin(),
        "x-nf-client-connection-ip": jar ? jar.address : clientAddress(),
        ...(jar ? { cookie: jar.header() } : {}),
      },
      body: JSON.stringify(body),
    });
    return jar ? jar.take(answer) : answer;
  }

  async function get(pathOrUrl: string, jar?: Jar) {
    const url = pathOrUrl.startsWith("http") ? pathOrUrl : `${origin()}${pathOrUrl}`;
    const answer = await fetch(url, {
      redirect: "manual",
      headers: {
        "x-nf-client-connection-ip": jar ? jar.address : clientAddress(),
        ...(jar ? { cookie: jar.header() } : {}),
      },
    });
    if (jar) jar.take(answer);
    return {
      status: answer.status,
      location: answer.headers.get("location"),
      setCookies: answer.headers.getSetCookie(),
      headers: answer.headers,
      html: await answer.text(),
    };
  }

  /**
   * An emailed sign-in link as a browser with scripts off uses it: the page
   * (which signs nobody in), then its form, sent as it stands.
   */
  async function pressButton(url: string, jar: Jar) {
    const before = jar.header();
    const page = await get(url, jar);
    if (page.status !== 200) throw new Error(`the link's page: ${page.status} ${page.location}`);
    if (jar.header() !== before) throw new Error("opening the link set a cookie");
    const text = (s: string) => s.replaceAll("&quot;", '"').replaceAll("&#x27;", "'").replaceAll("&amp;", "&");
    const action = /<form[^>]* action="([^"]+)"[^>]* method="post"/.exec(page.html)?.[1];
    if (!action) throw new Error("the link's page has no ordinary form");
    const form = new URLSearchParams();
    for (const [input] of page.html.matchAll(/<input[^>]*type="hidden"[^>]*>/g)) {
      const attribute = (name: string) => text(new RegExp(` ${name}="([^"]*)"`).exec(input)?.[1] ?? "");
      form.append(attribute("name"), attribute("value"));
    }
    const answer = await fetch(new URL(action, url), {
      method: "POST",
      redirect: "manual",
      headers: { origin: origin(), "x-nf-client-connection-ip": jar.address, cookie: jar.header() },
      body: form,
    });
    jar.take(answer);
    return { status: answer.status, location: answer.headers.get("location"), page };
  }

  /** The last mail the app kept for `to`. */
  function lastMail(to: string) {
    const mail = app()
      .readMail()
      .filter((m) => m.to === to)
      .at(-1);
    if (!mail) throw new Error(`no mail to ${to}`);
    return mail;
  }

  /**
   * A Google or LINE sign-in as the browser makes it, the provider played by
   * the test: the app's sign-in route gives the provider's address (its
   * state and nonce); the provider sends the browser back to the app's
   * callback with a code carrying `claims`; the fake token endpoint in the
   * app answers that code with an ID token of those claims.
   */
  async function providerSignIn(
    provider: "google" | "line",
    claims: Record<string, unknown>,
    jar: Jar,
  ) {
    const start = await post(
      "/auth/api/sign-in/social",
      {
        provider,
        callbackURL: "/auth/callback",
        newUserCallbackURL: "/auth/callback",
        errorCallbackURL: "/auth/callback",
      },
      jar,
    );
    if (start.status !== 200) throw new Error(`sign-in/social: ${start.status} ${await start.text()}`);
    const authorize = new URL(((await start.json()) as { url: string }).url);
    const nonce = authorize.searchParams.get("nonce");
    const code = fakeCode({ ...claims, ...(nonce ? { nonce } : {}) });
    const back = new URL(authorize.searchParams.get("redirect_uri")!);
    back.searchParams.set("code", code);
    back.searchParams.set("state", authorize.searchParams.get("state") ?? "");
    const callback = await get(back.toString(), jar);
    return { authorize, ...callback, to: new URL(callback.location ?? "/", origin()) };
  }

  return { post, get, pressButton, lastMail, providerSignIn };
}

/** The code the fake token endpoint reads its claims from. */
export const fakeCode = (claims: Record<string, unknown>) =>
  `${["mw", "fake."].join("")}${Buffer.from(JSON.stringify(claims)).toString("base64url")}`;

/** The files of the app's build output (.next) that name the fake providers. */
export const fakeProvidersInBuild = (app: "platform" | "marketplace") =>
  buildOutputNaming(join(REPO, "apps", app, ".next"));

import { enabledProviders, type OAuthProvider } from "./providers";

/**
 * Whether a page was asked for by the browser inside the LINE app, by its
 * user agent ("… Line/14.2.0"). On Android a link tapped in a chat opens
 * there, openExternalBrowser=1 or not (a real phone, 23 Dec 2026).
 */
export const insideLine = (userAgent: string | null) =>
  /(^|\s)Line\//.test(userAgent ?? "");

/**
 * The sign-in buttons for this browser. Google refuses to sign anyone in
 * inside another app's browser, so there its button would be a dead end;
 * `googleLeftOut` tells the page to say so.
 */
export function signInChoices(userAgent: string | null): {
  providers: OAuthProvider[];
  googleLeftOut: boolean;
} {
  const providers = enabledProviders();
  const googleLeftOut = insideLine(userAgent) && providers.includes("google");
  return {
    providers: googleLeftOut
      ? providers.filter((provider) => provider !== "google")
      : providers,
    googleLeftOut,
  };
}

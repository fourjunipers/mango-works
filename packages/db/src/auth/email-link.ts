/**
 * An emailed sign-in link between its page and the button on it: the page
 * (GET) puts what the link carries into a form and uses none of it; the
 * button (POST, a server action) hands it to completeEmailLink(). So opening
 * a link, as mail scanners and previews do, uses nothing up.
 */

/** Everything completeEmailLink() reads from a link, in all its shapes. */
const LINK_PARAMS = ["token", "token_hash", "type", "code"] as const;

type Query = Record<string, string | string[] | undefined>;

/** The form's hidden fields: what the link carries, and `keep` of the app's own. */
export function emailLinkFields(
  query: Query,
  keep: readonly string[],
): [name: string, value: string][] {
  return [...LINK_PARAMS, ...keep].flatMap((name) => {
    const value = query[name];
    return typeof value === "string" ? [[name, value] as [string, string]] : [];
  });
}

/** What completeEmailLink() is asked with, from the form. */
export function emailLinkParams(form: FormData): URLSearchParams {
  const params = new URLSearchParams();
  for (const name of LINK_PARAMS) {
    const value = textField(form, name);
    if (value !== null) params.set(name, value);
  }
  return params;
}

/** A form's text field; null when it is missing or a file. */
export function textField(form: FormData, name: string): string | null {
  const value = form.get(name);
  return typeof value === "string" ? value : null;
}

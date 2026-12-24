# Runbook: the sign-in mail

An emailed sign-in link opens `/auth/confirm` in either app. The page shows one button and does nothing by itself; pressing the button uses the link. So a mail scanner or a preview that opens the link uses nothing up.

**This holds only for links of our own template** (`supabase/templates/magic-link.html`), which bring a token to our page. Supabase's own standard mail points at Supabase first: the link is used up there, before our page opens, and the button then only finishes it. As long as the hosted project sends the standard mail, the button does not help.

The settings below live in the Supabase dashboard and in no file.

## The day a mail service is connected (staging first, then live)

1. Authentication › Emails: our template for **both** mails, the sign-in link ("Magic link") and the confirmation ("Confirm sign up"). Its text is `supabase/templates/magic-link.html`.
2. Authentication › URL configuration: the redirect addresses exact, without wildcards.
3. On staging, on a phone and a computer:
   - open a link three times, then press the button: signed in;
   - press it once more: "expired or already used";
   - open a link in LINE and in a mail app's own browser, and press the button there;
   - press the button late (within the hour), and in another browser than the one that asked.
4. **Stop** and don't connect live if the button's press is refused, if the link has run out before the press, or if it fails in LINE's or a mail app's browser.

With Better Auth (`NEXT_PUBLIC_MW_SIGN_IN=better-auth`) the app sends the mail itself and nothing here is set in a dashboard. The page and its button are the same.

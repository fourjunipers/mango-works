// Loaded into a built app's `next start` by testing/built-app.mts (Node's
// --import, through NODE_OPTIONS), never into a site. Test code only.
//
// The sign-in helper's capturing transport (src/auth/better-auth/mail.ts,
// MW_SIGN_IN_EMAIL=capture) keeps each email in memory, on
// globalThis.__mwSignInMail, in the server's own process, where a test in
// another process cannot read it. This puts a store there first whose push()
// appends each kept email, as one line of JSON, to the file named by
// MW_BUILT_APP_MAIL_FILE, so the test reads what the built app kept. Nothing
// is sent anywhere, and nothing is printed. With the variable unset it does
// nothing.
import { appendFileSync } from "node:fs";

const file = process.env.MW_BUILT_APP_MAIL_FILE;
if (file) {
  globalThis.__mwSignInMail = {
    push(...mails) {
      for (const mail of mails) appendFileSync(file, `${JSON.stringify(mail)}\n`);
      return 0;
    },
  };
}

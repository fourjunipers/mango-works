// `mango/service-role-key-only` (issue #277): the service-role key reaches
// Supabase with every right, so it is named only where a service-role
// client is made or a test or script needs one.
//
// - key: SUPABASE_SERVICE_ROLE_KEY, as an identifier, a property, a
//   destructured name or a string (quoted, or a template with no ${}), is
//   refused unless the file's config turns this part off: packages/db's
//   src/admin.ts and src/storage.ts (its two server-only service-role
//   modules), scripts/, stack/, testing/ and tests (packages/db's
//   eslint.config.mjs), and each app's short named list of test helpers,
//   e2e helpers and scripts (nextApp()'s `serviceKeyAllowed`, next.mjs).
//   packages/booking and packages/core have no exception.
// - storageClient: createAdminStorageClient, the storage module's own
//   service-role client, is named only in packages/db/src/storage.ts,
//   which no longer exports it (issue #280 point 1).
//
// Lint catches the ordinary spellings and mistakes; it cannot stop
// deliberate evasion (a name built at run time), which review must. A
// custom rule, as signer.mjs's are, so an app's own block for another rule
// can't switch it off; it is registered in signer.mjs's plugin (one plugin
// may be named `mango`).

const SERVICE_KEY = "SUPABASE_SERVICE_ROLE_KEY";
const STORAGE_CLIENT = "createAdminStorageClient";

/** The text of a string: a quoted literal, or a template literal with no ${}. */
const stringOf = (node) =>
  node?.type === "Literal" && typeof node.value === "string"
    ? node.value
    : node?.type === "TemplateLiteral" && node.expressions.length === 0
      ? node.quasis[0].value.cooked
      : null;

export const serviceRoleKeyOnly = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Name the service-role key only in packages/db's service-role modules, scripts and tests, and the apps' named helpers",
    },
    messages: {
      serviceKey:
        "SUPABASE_SERVICE_ROLE_KEY is named only in packages/db's src/admin.ts and src/storage.ts, its scripts, stack, testing and tests, and an app's named test helpers and scripts (issue #277). Get a client from @mango/db instead.",
      storageClient:
        "createAdminStorageClient is packages/db/src/storage.ts's own: use deletePhotos() or deletePhotoFolder() from @mango/db/storage (issue #280).",
    },
    schema: [
      {
        type: "object",
        properties: {
          key: { type: "boolean" },
          storageClient: { type: "boolean" },
        },
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const { key = true, storageClient = true } = context.options[0] ?? {};
    const check = (node, name) => {
      if (key && name === SERVICE_KEY)
        context.report({ node, messageId: "serviceKey" });
      if (storageClient && name === STORAGE_CLIENT)
        context.report({ node, messageId: "storageClient" });
    };
    return {
      Identifier: (node) => check(node, node.name),
      Literal: (node) => check(node, stringOf(node)),
      TemplateLiteral: (node) => check(node, stringOf(node)),
    };
  },
};

/** Where an app keeps its test helpers, e2e helpers and scripts. */
const HELPER = /^(tests|e2e|scripts)\//;
const TEST_FILE = /\.test\.(m|c)?[jt]sx?$/;

/**
 * One segment of an allowed path: plain letters, digits, ".", "_" and "-"
 * only (issue #284 E). An allow-list, not a list of glob characters to
 * refuse: so no glob of any kind (extglobs such as `@(a|b)` included), and
 * never a Next.js `[id]` or `(group)` folder, whose brackets and
 * parentheses ESLint's matcher would read as a pattern.
 */
const SEGMENT = /^[A-Za-z0-9._-]+$/;

/**
 * Checks an app's `serviceKeyAllowed` list (next.mjs): every entry is one
 * file, by its path from the app's root (no glob, no folder, no climb, each
 * segment SEGMENT), and either a test file or a file under tests/, e2e/ or
 * scripts/; never a runtime file. Throws, so a bad list fails the lint run.
 */
export function checkServiceKeyAllowed(list) {
  for (const entry of list) {
    // A folder ("tests/db/") has an empty last segment and no extension; a
    // leading "/" an empty first one.
    const bad =
      typeof entry !== "string" ||
      !entry.split("/").every((s) => SEGMENT.test(s)) ||
      entry.split("/").some((s) => s === "." || s === "..") ||
      !/\.(m|c)?[jt]sx?$/.test(entry) ||
      !(HELPER.test(entry) || TEST_FILE.test(entry));
    if (bad)
      throw new Error(
        `serviceKeyAllowed: ${JSON.stringify(entry)} is not one test file, test helper or script (issue #277: never a folder, a glob or a runtime file).`,
      );
  }
}

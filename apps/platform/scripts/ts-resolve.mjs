// Lets `node scripts/seed.mts` import the app's own TypeScript modules, which
// (like all Next.js code) import each other without a file extension.
//
// The seed is a server script, so the `server-only` marker package (which
// throws outside a Server Component build) resolves to the same empty stub
// the tests use: the seed books its demo orders through the app's own
// booking code (lib/staff-booking.ts, @mango/booking), which carries it.
import { registerHooks } from "node:module";

const serverOnlyStub = new URL("../tests/server-only-stub.ts", import.meta.url).href;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "server-only")
      return { url: serverOnlyStub, shortCircuit: true };
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (specifier.startsWith("."))
        return nextResolve(`${specifier}.ts`, context);
      // A package path Next.js resolves without its extension
      // (`next/headers`, imported, never called, by the order page's reads).
      if (/^[a-z@][^:]*\/[^/]+$/.test(specifier))
        return nextResolve(`${specifier}.js`, context);
      throw error;
    }
  },
});

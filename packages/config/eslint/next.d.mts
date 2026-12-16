// Types for next.mjs, for TypeScript code that calls nextApp()
// (packages/db's service-key-eslint.test.ts checks that a bad
// serviceKeyAllowed list throws, issue #277).

export declare function nextApp(
  app: string,
  options?: {
    authAllowed?: readonly string[];
    priceWriterAllowed?: readonly string[];
    serviceKeyAllowed?: readonly string[];
  },
): unknown[];

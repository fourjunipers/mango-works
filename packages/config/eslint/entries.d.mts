// Types for entries.mjs, for TypeScript code that reads its lists
// (packages/booking's book-online.test.ts takes TEST_FILES from here, so
// its idea of test code is the lint rule's own).

/** Tests, e2e helpers and the test runners' configs, from a workspace's folder. */
export declare const TEST_FILES: readonly string[];

/** TEST_FILES and scripts: where the scripts' entries may be imported. */
export declare const SCRIPT_FILES: readonly string[];

export declare const entriesPlugin: {
  meta: { name: string };
  rules: Record<string, unknown>;
};

export declare function entriesRuleBlocks(options?: {
  allowed?: readonly string[];
}): unknown[];

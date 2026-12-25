import { defineConfig } from "eslint/config";
import { sharedPackage } from "@mango/config/eslint/package";

export default defineConfig([
  ...sharedPackage(),
  // The one place for a payment provider's own code (entries.mjs).
  { rules: { "mango-entries/payment-provider-only": "off" } },
]);

/**
 * `npm run test:stripe --workspace @mango/payments`: the suite for every
 * provider against Stripe's own test mode. Real requests, no real money. Not
 * part of `npm test`, and not run by CI. Without a restricted test key in
 * the environment it stops before the first request.
 */
import { providerSuite } from "../provider-suite";
import { testMode } from "./test-mode";

const { makeBench, cannot } = testMode({ env: process.env });
providerSuite("Stripe's test mode", makeBench, cannot);

/** Stripe's provider against the stand-in on this computer. */
import { providerSuite } from "../../tests/provider-suite";
import { standInBench } from "../../tests/stripe/bench";

providerSuite("Stripe, with a stand-in", async () => standInBench().bench, {
  refundByCall: "the restricted key may not refund",
});

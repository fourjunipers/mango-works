// Before the database suite, on the new stack only (MW_DB_STACK=new; the
// switch: packages/db/testing/stack.mts): the test setup (the users stand-in
// and the price-writing grants), supabase/seed.sql as Supabase loads it on
// a reset (two files use its shops and users), and the proxy
// that serves PostgREST under /rest/v1. On Supabase it does nothing.
import { onNewStack, prepareNewStack, startRestProxy } from "@mango/db/testing";

export default async function setup() {
  if (!onNewStack()) return;
  await prepareNewStack({ seed: true });
  const proxy = await startRestProxy();
  return () =>
    new Promise<void>((resolve) => {
      proxy.closeAllConnections();
      proxy.close(() => resolve());
    });
}

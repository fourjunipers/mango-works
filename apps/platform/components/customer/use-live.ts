import { useSyncExternalStore } from "react";

const noSubscribe = () => () => {};
/**
 * False in the server's HTML, true once the page is live. A choice made
 * before that would show on the control and be unknown to the page.
 */
export const useLive = () =>
  useSyncExternalStore(
    noSubscribe,
    () => true,
    () => false,
  );

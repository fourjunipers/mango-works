/** Where the mail about an online booking's cancel stands (platform.booking_canceled_mail()). */
export const canceledMailStates = ["offer", "no_email", "waiting", "sent", "not_sent", "unclear"] as const;
export type CanceledMail = {
  state: (typeof canceledMailStates)[number];
  /** When it was pressed, tried or sent. */
  at?: string;
};

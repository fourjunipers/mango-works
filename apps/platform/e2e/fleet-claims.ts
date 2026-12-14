/**
 * Which browser spec may use which of BSR's demo bikes (issue 114). The one
 * place this is written down: `tests/fleet-claims.test.ts` reads every file
 * in e2e/ and fails when a file names a seed plate or model it has not
 * claimed here, or when two files claim to book the same bike.
 *
 * - `books`: the file books, changes or moves these bikes (or any bike of
 *   these models). No other file may book them. Plates are listed even
 *   when the file books a model by name and lets the database choose.
 * - `reads`: the file opens these bikes' pages, searches for them or picks
 *   the model from a list, and changes nothing that a booking reads. Any
 *   number of files may read a bike, also one that another file books.
 *
 * Tests that book "from now" or drag on the timeline use vehicles of their
 * own instead (`own-fleet.ts`), so they claim nothing. Bookings by a claimed
 * model on a far day (`farDay()`, 3 to 9 years out) never meet the seed's
 * own demo bookings, which lie in the next three weeks.
 *
 * The seed (`scripts/seed.mts`) owns the Honda Wave 125i (DEMO-021 to
 * DEMO-026): its demo orders in every status. No browser test may use it.
 */

/** BSR's demo fleet (scripts/demo/bsr-fleet.csv): model → plates. */
export const SEED_FLEET: Record<string, readonly string[]> = {
  "Honda PCX 160": ["DEMO-001", "DEMO-002", "DEMO-003"],
  "Honda ADV 160": ["DEMO-004", "DEMO-005"],
  "Honda Click 160": ["DEMO-006", "DEMO-007", "DEMO-008"],
  "Yamaha NMAX": ["DEMO-009", "DEMO-010"],
  "Yamaha Aerox 155 (2nd Gen)": ["DEMO-011", "DEMO-012"],
  "Honda Scoopy (New Gen)": ["DEMO-013", "DEMO-014"],
  "Yamaha Fazzio": ["DEMO-015"],
  "Honda Giorno": ["DEMO-016"],
  "Honda NX500": ["DEMO-017", "DEMO-018"],
  "Honda CB500X (2022-2023)": ["DEMO-019"],
  // The Forza has no plate in the demo (its unit is found by frame number).
  "Honda Forza 350": [],
  "Honda Wave 125i": ["DEMO-021", "DEMO-022", "DEMO-023", "DEMO-024", "DEMO-025", "DEMO-026"],
};

/** The seed's own: its demo orders in every status. */
export const SEED_OWNS = ["Honda Wave 125i"] as const;

export type Claim = { books?: readonly string[]; reads?: readonly string[] };

/**
 * By file name in e2e/. A model's name stands for all its plates. A file
 * not listed claims nothing, and may name no seed bike.
 */
export const CLAIMS: Record<string, Claim> = {
  // Aerox for the board, NX500 for the permissions, Giorno for the phone's
  // search, CB500X for the swaps. The Click only on New order's pickers and
  // its Pricing tab.
  "board.spec.ts": {
    books: ["Yamaha Aerox 155 (2nd Gen)", "Honda NX500", "Honda Giorno", "Honda CB500X (2022-2023)"],
    reads: ["Honda Click 160"],
  },
  // The Click and the Fazzio on far days (the overlap, add to order, Thai);
  // every "from now" test has a vehicle of its own.
  "orders.spec.ts": { books: ["Honda Click 160", "Yamaha Fazzio"] },
  "orders.ts": { reads: ["Honda Click 160", "Yamaha Fazzio"] },
  // The PCX's unit pages and records; DEMO-002 and DEMO-003 are changed
  // (one per width). The ADV's unit pages are only opened; the NMAX and the
  // Forza are picked as a product on a form.
  "fleet.spec.ts": {
    books: ["Honda PCX 160"],
    reads: ["Honda ADV 160", "Yamaha NMAX", "Honda Forza 350"],
  },
  "lists-mobile.spec.ts": { reads: ["Honda PCX 160"] },
  "products.spec.ts": { reads: ["Honda PCX 160"] },
  "products-stage-b.spec.ts": { reads: ["Honda PCX 160"] },
  "products-stage-c.spec.ts": { reads: ["Honda PCX 160", "Honda Forza 350"] },
  "timings.spec.ts": { reads: ["Honda PCX 160", "DEMO-001"] },
  // DEMO-006's QR sticker is what the stand-in camera shows.
  "scan.spec.ts": { reads: ["DEMO-006"] },
  // New order's price fields, with no booking.
  "order-follow-ups.spec.ts": { reads: ["Honda Click 160"] },
  // Reads what the seed left: its orders in every status.
  "demo-seed.spec.ts": { reads: ["Honda Wave 125i"] },
};

/** Plates a claim stands for (a model's name: all of its plates). */
export function platesOf(names: readonly string[] = []): string[] {
  return names.flatMap((n) => SEED_FLEET[n] ?? [n]);
}

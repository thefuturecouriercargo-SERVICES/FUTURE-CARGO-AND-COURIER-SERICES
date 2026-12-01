/**
 * Notes shown in the full-screen "UPDATE REQUIRED" popup.
 * The popup opens automatically on every driver, admin and vendor page whenever a
 * new version is deployed (the build ID changes) — UPDATE THESE LINES WITH
 * EVERY EDIT so the popup describes what is new. Keep each line short, 2–4
 * items per list. Leave a list empty to show only "bugs cleared".
 */
export const RELEASE_NOTES = {
  driver: [
    "BANK PAYMENT: ADD 2 RECEIPTS WHEN THE CUSTOMER PAID IN TWO PARTS",
    "BOTH RECEIPT AMOUNTS TOGETHER MUST TALLY THE CN AMOUNT",
  ],
  admin: [
    "BANK RECEIPTS: SPLIT PAYMENTS (2 RECEIPTS ON ONE CN) SHOWN AS RECEIPT 1 OF 2 / 2 OF 2",
    "BOTH AMOUNTS ADDED AND CHECKED AGAINST THE CN — CONFIRMED ONLY WHEN BOTH ARE ON THE STATEMENT",
  ],
  vendor: [] as string[],
};

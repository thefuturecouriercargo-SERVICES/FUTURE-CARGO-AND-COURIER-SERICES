/**
 * Notes shown in the full-screen "UPDATE REQUIRED" popup.
 * The popup opens automatically on every driver, admin and vendor page whenever a
 * new version is deployed (the build ID changes) — UPDATE THESE LINES WITH
 * EVERY EDIT so the popup describes what is new. Keep each line short, 2–4
 * items per list. Leave a list empty to show only "bugs cleared".
 */
export const RELEASE_NOTES = {
  driver: [] as string[],
  admin: [
    "BANK RECEIPTS: RECEIPT DATES LIKE 04/12/2026 NOW READ AS 4 DEC (NOT 12 APR)",
    "BANK RECEIPTS: A STATEMENT ONLY MARKS \"NOT RECEIVED\" FOR DAYS IT ACTUALLY COVERS",
    "BANK RECEIPTS: ALL OPEN RECEIPTS RE-CHECKED AGAINST UPLOADED STATEMENTS",
  ],
  vendor: [
    "DAILY: ALL TAB SHOWS TOTAL − DL CHARGE = BALANCE FOR EVERY ENTRY OF THE DAY",
    "DAILY: CANCELLED PARCELS NO LONGER CHANGE THE ALL TOTALS",
    "DAILY: ON THE WAY / DELIVERED / CANCELLED SHOW THEIR OWN TOTAL − DL CHARGE = BALANCE",
  ],
};

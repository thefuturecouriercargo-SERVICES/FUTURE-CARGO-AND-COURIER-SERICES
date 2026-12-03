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
    "AWAITING PICKUP: NEW \"AWAITING + PICKED\" TAB — COUNT AND AMOUNT WITHOUT REJECTED ORDERS",
    "AWAITING PICKUP: WEBSITE ORDERS PRINTED BY THE VENDOR NOW SHOW A GREEN TICK WITH \"WEBSITE\"",
    "WEBSITE ORDERS COMPLETED LATE (KEPT ON HOLD 2+ DAYS) NOW IMPORT AUTOMATICALLY",
  ],
  vendor: [
    "WEBSITE ORDERS COMPLETED LATE (KEPT ON HOLD 2+ DAYS) NOW COME IN AUTOMATICALLY",
  ],
};

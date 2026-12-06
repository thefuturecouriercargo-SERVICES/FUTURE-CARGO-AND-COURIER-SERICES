/**
 * Notes shown in the full-screen "UPDATE REQUIRED" popup.
 * The popup opens automatically on every driver, admin and vendor page whenever a
 * new version is deployed (the build ID changes) — UPDATE THESE LINES WITH
 * EVERY EDIT so the popup describes what is new. Keep each line short, 2–4
 * items per list. Leave a list empty to show only "bugs cleared".
 */
export const RELEASE_NOTES = {
  driver: [
    "SCROLLING IS NOW SMOOTH — NO MORE PAGE ZOOM-OUT WHILE SCROLLING",
  ],
  admin: [
    "CANCEL & PICKUP: TICK CNS IN THE PENDING LIST AND TAP \"RECEIVED SELECTED\"",
    "CANCEL & PICKUP: SELECT ALL BOX TO RECEIVE THE WHOLE LIST AT ONCE",
  ],
  vendor: [] as string[],
};

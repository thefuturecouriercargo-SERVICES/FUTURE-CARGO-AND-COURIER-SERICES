/**
 * Notes shown in the full-screen "UPDATE REQUIRED" popup.
 * The popup opens automatically on every driver, admin and vendor page whenever a
 * new version is deployed (the build ID changes) — UPDATE THESE LINES WITH
 * EVERY EDIT so the popup describes what is new. Keep each line short, 2–4
 * items per list. Leave a list empty to show only "bugs cleared".
 */
export const RELEASE_NOTES = {
  driver: [
    "BY AREA: BACK / SEARCH / SCAN ROW NOW SCROLLS UNDER THE COUNTER BOX",
  ],
  admin: [] as string[],
  vendor: [
    "HOME: TOTAL = OUT FOR DELIVERY + DELIVERED TODAY + CANCELLED TODAY",
    "HOME: BOXES AND CHART NOW SHOW THE SAME NUMBERS",
  ],
};

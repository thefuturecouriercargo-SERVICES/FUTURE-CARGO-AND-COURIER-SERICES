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
    "VENDOR PORTAL NOW HAS A PROPER DESKTOP LAYOUT WITH A SIDE MENU",
    "VENDOR SEARCH SHOWS ANIMATED STEPS LIKE THE ADMIN POPUP",
  ],
  vendor: [
    "SEARCH: ENTERED, WITH DRIVER / AGENT, DELIVERED — ANIMATED STEPS",
    "ON A COMPUTER: SIDE MENU, BIGGER HOME AND TODAY'S ORDERS ON HOME",
  ],
};

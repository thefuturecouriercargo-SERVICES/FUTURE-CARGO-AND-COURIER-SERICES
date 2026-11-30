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
    "VENDORS NOW GET THE UPDATE POPUP TOO",
    "VENDOR PAGES OPEN INSTANTLY, NO LOADING SCREEN BETWEEN PAGES",
  ],
  vendor: [
    "NEW CONSIGNMENT: TAP PASTE AND THE FORM FILLS ITSELF",
    "SAVED LIST: TICK CONSIGNMENTS TO PRINT, EDIT OR DELETE",
    "EDIT OR DELETE ONLY BEFORE THE LABEL IS PRINTED",
    "PAGES OPEN FASTER WITH SMOOTH ANIMATIONS",
  ],
};

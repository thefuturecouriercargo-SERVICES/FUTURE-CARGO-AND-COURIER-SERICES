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
    "PASTED ORDERS: \"• NAME:\" / \"• CONTACT NUMBER:\" BULLET FORMS READ CORRECTLY (NO MORE NAME IN ITEMS)",
    "LABEL ON ONE LINE, VALUE ON THE NEXT (NAME / SABEERA) READ CORRECTLY; EMIRATE TYPOS LIKE DUBAIL FIXED",
  ],
  vendor: [
    "SAVED: EDIT AND DELETE WORK UNTIL PICKUP, EVEN AFTER PRINTING (PRINT THE LABEL AGAIN AFTER EDITING)",
    "PASTED ORDERS: BULLET FORMS (• NAME:, • CONTACT NUMBER:) AND LABEL-ON-ITS-OWN-LINE READ CORRECTLY",
    "EMIRATE TYPOS LIKE \"DUBAIL\" READ AS DUBAI",
  ],
};

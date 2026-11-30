/**
 * Notes shown in the full-screen "UPDATE REQUIRED" popup.
 * The popup opens automatically on every driver, admin and vendor page whenever a
 * new version is deployed (the build ID changes) — UPDATE THESE LINES WITH
 * EVERY EDIT so the popup describes what is new. Keep each line short, 2–4
 * items per list. Leave a list empty to show only "bugs cleared".
 */
export const RELEASE_NOTES = {
  driver: [] as string[],
  admin: [] as string[],
  vendor: [
    "READ ORDER PHOTOS: NEW CLEAN FULL-SCREEN PAGE WITH BACK BUTTON",
    "TAKE A PHOTO WITH THE CAMERA OR PICK FROM GALLERY",
    "CHECK WARNING WHEN THE ADDRESS LOOKS LIKE ANOTHER EMIRATE",
    "PHONE CHECK: SHOWS WHEN A UAE MOBILE HAS A DIGIT MISSING",
  ],
};

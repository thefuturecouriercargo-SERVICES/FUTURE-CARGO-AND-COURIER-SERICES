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
    "DAILY REPORT SHARE NOW SENDS A 2ND IMAGE: FUEL & KM OF EACH DRIVER",
    "SHOWS START / END KM, KM DRIVEN, FUEL AED, LITRES AND KM PER DELIVERY",
  ] as string[],
  vendor: [] as string[],
};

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
    "ORDERS PAGE NOW MATCHES HOME: CARRIED FORWARD + NEW PARCELS",
    "ON THE WAY, DELIVERED AND CANCELLED COUNTED FOR THAT DAY",
    "PENDING PARCELS CARRY FORWARD TO THE NEXT DAY",
  ] as string[],
};

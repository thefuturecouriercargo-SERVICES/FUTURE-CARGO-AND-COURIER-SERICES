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
    "PASTED ORDERS: ADDRESS LINES WITH STREET / AREA / EMIRATE (E.G. 132 RAS AL KHOR ST - DUBAI) NO LONGER READ AS ITEMS",
    "PASTED ORDERS: CORRIDOR / FLOOR / OFFICE NO. STAY IN THE ADDRESS, COMPANY NAME READ AS CUSTOMER",
  ],
  vendor: [
    "PASTED ORDERS: ADDRESS LINES WITH STREET / AREA / EMIRATE (E.G. 132 RAS AL KHOR ST - DUBAI) NO LONGER READ AS ITEMS",
    "PASTED ORDERS: CORRIDOR / FLOOR / OFFICE NO. STAY IN THE ADDRESS, COMPANY NAME READ AS CUSTOMER",
  ],
};

import type { Metadata } from "next";
import UpdatePopup from "@/components/UpdatePopup";

// Vendor pages use their own home-screen manifest, so "Add to Home Screen"
// from the vendor portal opens the vendor portal — not the admin app.
export const metadata: Metadata = {
  manifest: "/manifest-vendor.json?v=1",
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "FC Vendor",
  },
};

export default function VendorLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      {children}
      <UpdatePopup portal="vendor" />
    </>
  );
}

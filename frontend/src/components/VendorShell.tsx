"use client";

import { useEffect } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useVendorAuth } from "@/context/VendorAuthContext";
import VendorNav from "@/components/VendorNav";

import VendorHeader from "@/components/VendorHeader";
/** Header + menu for vendor portal pages. Must be inside VendorAuthProvider. */
export default function VendorShell({ children }: { children: React.ReactNode }) {
  const { vendor, loading, logout } = useVendorAuth();
  const router = useRouter();
  const path = usePathname();

  useEffect(() => {
    if (!loading && !vendor) router.push("/vendor-login");
  }, [loading, vendor, router]);

  if (loading || !vendor)
    return (
      <div className="theme-midnight fixed inset-0 flex items-center justify-center bg-paper">
        <span className="vp-spin h-8 w-8 rounded-full border-2 border-[#1F2636] border-t-[#D9B55A]" aria-label="Loading" role="status" />
      </div>
    );

  return (
    <div className="theme-midnight admin-shell vp-app fixed inset-0 flex flex-col bg-paper text-ink" style={{ paddingTop: "env(safe-area-inset-top)" }}>
      <div className="shrink-0">
        <VendorHeader name={vendor.name} onLogout={logout} />
      </div>
      <div className="flex min-h-0 flex-1">
      {/* Desktop: sidebar instead of the bottom bar */}
      <aside className="hidden w-64 shrink-0 overflow-y-auto border-r border-[#1A2030] bg-[#0A0E18] lg:block" style={{ padding: "18px 14px" }}>
        <VendorNav side />
      </aside>
      <main className="vp-scroll min-h-0 flex-1 overflow-y-auto overscroll-none px-4 md:px-8">
        {/* top/bottom space lives inside the scroller (not on it) so sticky headings sit flush under the header */}
        <div key={path} className="vp-page mx-auto max-w-5xl pb-4 pt-4 lg:max-w-none lg:pt-5">{children}</div>
      </main>
      </div>
      <div className="lg:hidden">
        <VendorNav inFlow />
      </div>
    </div>
  );
}

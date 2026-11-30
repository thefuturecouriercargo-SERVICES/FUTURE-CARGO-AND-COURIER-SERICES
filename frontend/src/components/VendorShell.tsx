"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { useVendorAuth } from "@/context/VendorAuthContext";
import VendorNav from "@/components/VendorNav";

import VendorHeader from "@/components/VendorHeader";
/** Header + menu for vendor portal pages. Must be inside VendorAuthProvider. */
export default function VendorShell({ children }: { children: React.ReactNode }) {
  const { vendor, loading, logout } = useVendorAuth();
  const router = useRouter();

  useEffect(() => {
    if (!loading && !vendor) router.push("/vendor-login");
  }, [loading, vendor, router]);

  if (loading || !vendor) return <div className="theme-midnight flex min-h-screen items-center justify-center bg-paper text-ink-soft">Loading…</div>;

  return (
    <div className="theme-midnight admin-shell vp-app fixed inset-0 flex flex-col bg-paper text-ink" style={{ paddingTop: "env(safe-area-inset-top)" }}>
      <div className="shrink-0">
        <VendorHeader name={vendor.name} onLogout={logout} />
      </div>
      <main className="vp-scroll min-h-0 flex-1 overflow-y-auto overscroll-none px-4 md:px-8">
        {/* top/bottom space lives inside the scroller (not on it) so sticky headings sit flush under the header */}
        <div className="mx-auto max-w-5xl pb-4 pt-4">{children}</div>
      </main>
      <VendorNav inFlow />
    </div>
  );
}

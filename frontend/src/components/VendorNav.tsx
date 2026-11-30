"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { apiFetch } from "@/lib/api";

const ICON: Record<string, string> = {
  home: "M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z",
  orders: "M21 8l-9-5-9 5 9 5 9-5zM3 8v8l9 5 9-5V8M12 13v8",
  daily: "M3 5h18v16H3zM3 10h18M8 3v4M16 3v4",
  requests: "M3 13h5l2 3h4l2-3h5M5 5h14l2 8v6H3v-6z",
  account: "M3 6h18v12H3zM3 10h18M7 15h3",
};

const TABS = [
  { href: "/vendor-portal/home", label: "Home", icon: "home" },
  { href: "/vendor-portal/orders", label: "Orders", icon: "orders" },
  { href: "/vendor-portal/daily", label: "Daily", icon: "daily" },
  { href: "/vendor-portal", label: "Account", icon: "account" },
];

/** Bottom bar on every vendor portal page: New consignment button + Home · Orders · Daily · Account. */
export default function VendorNav({ inFlow = false, side = false }: { inFlow?: boolean; side?: boolean }) {
  const path = usePathname();
  // Customer-link tab only for shops that have it (e.g. ZZAISHA), with the count of new requests.
  const [req, setReq] = useState<{ enabled: boolean; count: number }>({ enabled: false, count: 0 });
  useEffect(() => {
    const check = () =>
      apiFetch<{ enabled: boolean; requests: unknown[] }>("/vendor-portal/customer-requests", { query: { status: "PENDING" } })
        .then((r) => setReq({ enabled: r.enabled, count: r.requests.length }))
        .catch(() => {});
    check();
    const t = setInterval(check, 60000);
    return () => clearInterval(t);
  }, []);
  const tabs = req.enabled
    ? [...TABS.slice(0, 3), { href: "/vendor-portal/requests", label: `Requests${req.count ? ` (${req.count})` : ""}`, icon: "requests" }, ...TABS.slice(3)]
    : TABS;
  const onNew = path === "/vendor-portal/consignments" || path === "/vendor-portal/labels";

  // Desktop: the same tabs as a left sidebar, New consignment on top.
  if (side) {
    return (
      <nav aria-label="Vendor portal" className="flex flex-col gap-1.5 p-4">
        <Link href="/vendor-portal/consignments" className={`vp-press mb-3 flex h-12 items-center justify-center gap-2 rounded-2xl text-[14px] font-semibold ${path === "/vendor-portal/consignments" ? "border border-[#D9B55A] text-[#D9B55A]" : "bg-[#D9B55A] text-[#0B0F19]"}`}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden>
            <path d="M12 5v14M5 12h14" />
          </svg>
          New consignment
        </Link>
        {[...tabs, { href: "/vendor-portal/consignments/saved", label: "Saved consignments", icon: "orders" }].map((t) => {
          const active = path === t.href;
          return (
            <Link
              key={t.href}
              href={t.href}
              aria-current={active ? "page" : undefined}
              className={`flex h-11 items-center gap-3 rounded-xl px-3 text-[12.5px] transition ${active ? "bg-[#131927] font-semibold text-[#F2F4F8]" : "text-[#8B93A7] hover:bg-[#0F1420] hover:text-white"}`}
            >
              <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke={active ? "#D9B55A" : "currentColor"} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <path d={ICON[t.icon]} />
              </svg>
              {t.label}
              {active && <span className="ml-auto h-5 w-1 rounded-full bg-[#D9B55A]" />}
            </Link>
          );
        })}
      </nav>
    );
  }

  return (
    <>
      {/* pages outside the app frame: room at the bottom so the fixed bar never covers content */}
      {!inFlow && <style>{`body{padding-bottom:calc(${onNew ? 80 : 150}px + env(safe-area-inset-bottom))}`}</style>}
      <div className={`${inFlow ? "relative shrink-0" : "fixed inset-x-0 bottom-0"} z-30 border-t border-[#1A2030] bg-[#0B0F19]/95 backdrop-blur`} style={{ paddingBottom: "env(safe-area-inset-bottom)" }}>
        {!onNew && (
          <div className="mx-auto max-w-xl px-4 pt-2.5">
            <Link
              href="/vendor-portal/consignments"
              className="vp-press flex h-[48px] items-center justify-center gap-2 rounded-2xl bg-[#D9B55A] text-[15px] font-semibold text-[#0B0F19]"
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden>
                <path d="M12 5v14M5 12h14" />
              </svg>
              New consignment
            </Link>
          </div>
        )}
        <nav aria-label="Vendor portal" className="mx-auto grid max-w-xl" style={{ gridTemplateColumns: `repeat(${tabs.length}, minmax(0, 1fr))` }}>
          {tabs.map((t) => {
            const active = path === t.href;
            return (
              <Link
                key={t.href}
                href={t.href}
                aria-current={active ? "page" : undefined}
                className={`flex h-[58px] flex-col items-center justify-center gap-1 text-[11px] transition ${active ? "font-semibold text-[#F2F4F8]" : "text-[#8B93A7] hover:text-white"}`}
              >
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke={active ? "#D9B55A" : "currentColor"} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  <path d={ICON[t.icon]} />
                </svg>
                {t.label}
              </Link>
            );
          })}
        </nav>
      </div>
    </>
  );
}

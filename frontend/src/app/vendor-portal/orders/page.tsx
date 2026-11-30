"use client";

import { useCallback, useEffect, useState } from "react";
import { apiFetch } from "@/lib/api";
import { peek, keep } from "@/lib/vendorCache";
import VendorSkeleton from "@/components/VendorSkeleton";
import { VendorAuthProvider, useVendorAuth } from "@/context/VendorAuthContext";
import VendorShell from "@/components/VendorShell";
import { useLiveRefresh } from "@/lib/useLiveRefresh";
import { DailyData, VendorOrderCard, dayItems, dubaiToday } from "@/components/VendorCards";

type Tab = "all" | "out" | "done";
const OUT = new Set(["PENDING", "TRANSFER"]);

function Orders() {
  const { vendor } = useVendorAuth();
  const [data, setData] = useState<DailyData | null>(() => peek<DailyData>(`daily:${dubaiToday()}`));
  const [tab, setTab] = useState<Tab>("all");
  const [flip, setFlip] = useState(0);
  const [openKey, setOpenKey] = useState<string | null>(null);

  const load = useCallback(async () => {
    const d = dubaiToday();
    setData(keep(`daily:${d}`, await apiFetch<DailyData>("/vendor-portal/daily", { query: { date: d } })));
  }, []);
  useLiveRefresh(load);
  useEffect(() => {
    if (vendor) load();
  }, [vendor, load]);

  const items = data ? dayItems(data) : [];
  const out = items.filter((i) => OUT.has(i.status));
  const done = items.filter((i) => i.status === "DELIVERED");
  const shown = tab === "all" ? items : tab === "out" ? out : done;
  const tabs: { id: Tab; label: string }[] = [
    { id: "all", label: `All ${items.length}` },
    { id: "out", label: `On the way ${out.length}` },
    { id: "done", label: `Delivered ${done.length}` },
  ];
  const idx = tabs.findIndex((t) => t.id === tab);

  return (
    <div className="mx-auto max-w-xl lg:max-w-none">
      <div className="vp-sticky">
      <h1 className="text-[20px] font-semibold text-[#F2F4F8]">Orders</h1>
      <div role="tablist" className="relative mt-4 grid grid-cols-3 rounded-xl bg-[#131927] p-1">
        <span
          aria-hidden
          className="absolute bottom-1 top-1 rounded-[9px] bg-[#D9B55A] transition-[left] duration-300"
          style={{ left: `calc(4px + ${idx} * (100% - 8px) / 3)`, width: "calc((100% - 8px) / 3)", transitionTimingFunction: "cubic-bezier(.2,.7,.2,1)" }}
        />
        {tabs.map((t) => (
          <button
            key={t.id}
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => {
              if (t.id !== tab) {
                setTab(t.id);
                setFlip((f) => f + 1);
              }
            }}
            className={`relative h-[38px] rounded-[9px] text-[12px] font-semibold transition-colors duration-300 ${tab === t.id ? "text-[#0B0F19]" : "text-[#8B93A7]"}`}
          >
            {t.label}
          </button>
        ))}
      </div>
      </div>

      <div className="space-y-2 lg:grid lg:grid-cols-2 xl:grid-cols-3 lg:gap-3 lg:space-y-0">
        {!data && <VendorSkeleton rows={6} />}
        {data && shown.length === 0 && <p className="py-8 text-center text-sm text-[#8B93A7]">No orders here today.</p>}
        {shown.map((it, i) => (
          <VendorOrderCard
            key={`${flip}-${it.key}`}
            item={it}
            open={openKey === it.key}
            onToggle={() => setOpenKey(openKey === it.key ? null : it.key)}
            vendorName={vendor?.name}
            delay={Math.min(i, 12) * 0.04}
            animClass={flip % 2 ? "vp-in-b" : "vp-in"}
          />
        ))}
      </div>
    </div>
  );
}

export default function VendorOrdersPage() {
  return (
    <VendorAuthProvider>
      <VendorShell>
        <Orders />
      </VendorShell>
    </VendorAuthProvider>
  );
}

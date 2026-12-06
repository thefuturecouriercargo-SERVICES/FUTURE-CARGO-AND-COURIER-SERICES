"use client";

import { useCallback, useEffect, useState } from "react";
import { apiFetch } from "@/lib/api";
import { peek, keep } from "@/lib/vendorCache";
import VendorSkeleton from "@/components/VendorSkeleton";
import { VendorAuthProvider, useVendorAuth } from "@/context/VendorAuthContext";
import VendorShell from "@/components/VendorShell";
import { useLiveRefresh } from "@/lib/useLiveRefresh";
import { DailyData, DateSwitch, VendorOrderCard, dayItems, dubaiToday } from "@/components/VendorCards";
import { useVendorFilters } from "@/components/VendorFilters";

/** Orders of one day, carry-forward: parcels still pending when the day started + that day's new ones (status as at the day's end) — date, search, status and emirate filters. */
function Orders() {
  const { vendor } = useVendorAuth();
  const [date, setDate] = useState(dubaiToday());
  const [data, setData] = useState<DailyData | null>(() => peek<DailyData>(`orders:${dubaiToday()}`));
  const [openKey, setOpenKey] = useState<string | null>(null);

  const load = useCallback(async () => {
    setData(keep(`orders:${date}`, await apiFetch<DailyData>("/vendor-portal/daily", { query: { date, carry: "1" } })));
  }, [date]);
  useLiveRefresh(load);
  useEffect(() => {
    if (vendor) load();
  }, [vendor, load]);

  const items = data && data.date === date ? dayItems(data) : [];
  const { shown, bar, key } = useVendorFilters(items);

  return (
    <div className="mx-auto max-w-xl lg:max-w-none">
      <div className="vp-sticky">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <h1 className="text-[20px] font-semibold text-[#F2F4F8]">Orders</h1>
          <div className="lg:w-[420px]">
            <DateSwitch
              date={date}
              onChange={(d) => {
                setDate(d);
                setOpenKey(null);
              }}
            />
          </div>
        </div>
        {bar}
      </div>

      <div className="space-y-2 lg:grid lg:grid-cols-2 xl:grid-cols-3 lg:gap-3 lg:space-y-0">
        {(!data || data.date !== date) && <VendorSkeleton rows={6} />}
        {data && data.date === date && shown.length === 0 && <p className="py-8 text-center text-sm text-[#8B93A7] lg:col-span-full">No orders match.</p>}
        {shown.map((it, i) => (
          <VendorOrderCard
            key={`${key}-${it.key}`}
            item={it}
            open={openKey === it.key}
            onToggle={() => setOpenKey(openKey === it.key ? null : it.key)}
            vendorName={vendor?.name}
            showEntered
            delay={Math.min(i, 12) * 0.04}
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

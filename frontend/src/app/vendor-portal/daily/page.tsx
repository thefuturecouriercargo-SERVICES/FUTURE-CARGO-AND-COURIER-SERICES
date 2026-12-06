"use client";

import { useCallback, useEffect, useState } from "react";
import { apiFetch } from "@/lib/api";
import { peek, keep } from "@/lib/vendorCache";
import VendorSkeleton from "@/components/VendorSkeleton";
import { fmtNumber } from "@/lib/format";
import { VendorAuthProvider, useVendorAuth } from "@/context/VendorAuthContext";
import VendorShell from "@/components/VendorShell";
import { useLiveRefresh } from "@/lib/useLiveRefresh";
import { DateSwitch, VendorCardItem, VendorOrderCard, dubaiToday } from "@/components/VendorCards";
import { useVendorFilters } from "@/components/VendorFilters";

interface NewEntriesData {
  date: string;
  entries: (VendorCardItem & { deliveryCharge: number })[];
  summary: { entries: number; totalAmount: number; deliveryCharge: number };
}

/** Daily: every new entry of the chosen date. All = plain total of every entry;
 *  a status tab = that tab's total − DL charge = balance (so cancels never shift the All figure). */
function Daily() {
  const { vendor } = useVendorAuth();
  const [date, setDate] = useState(dubaiToday());
  const [data, setData] = useState<NewEntriesData | null>(() => peek<NewEntriesData>(`new:${dubaiToday()}`));
  const [flip, setFlip] = useState(0);
  const [openKey, setOpenKey] = useState<string | null>(null);

  const load = useCallback(async () => {
    setData(keep(`new:${date}`, await apiFetch<NewEntriesData>("/vendor-portal/new-entries", { query: { date } })));
  }, [date]);
  useLiveRefresh(load);
  useEffect(() => {
    if (vendor) load();
  }, [vendor, load]);

  const items = data?.entries ?? [];
  const { shown, bar, key, active, status } = useVendorFilters(items);
  // Totals follow what is on screen (tab + search + emirate), counting every entry shown.
  const total = shown.reduce((s, e) => s + (e.amount || 0), 0);
  const dl = shown.reduce((s, e) => s + ((e as { deliveryCharge?: number }).deliveryCharge || 0), 0);
  const isAll = status === "all";

  return (
    <div className="mx-auto max-w-xl lg:max-w-none">
      <div className="vp-sticky">
      <h1 className="text-[20px] font-semibold text-[#F2F4F8]">Daily</h1>
      <div className="mt-4">
        <DateSwitch
          date={date}
          onChange={(d) => {
            setDate(d);
            setFlip((f) => f + 1);
            setOpenKey(null);
          }}
        />
      </div>

      {data && (
        <>
          {isAll ? (
            <section className="mt-3 flex items-center justify-between rounded-[14px] bg-[#131927] px-3.5 py-3">
              <div>
                <div className="text-[10px] text-[#8B93A7]">Total amount</div>
                <div className="mt-1 text-[16px] font-semibold tabular-nums text-[#F2F4F8]">{fmtNumber(total)}</div>
              </div>
              <div className="text-right">
                <div className="text-[10px] text-[#8B93A7]">Consignments</div>
                <div className="mt-1 text-[16px] font-semibold tabular-nums text-[#D9B55A]">{shown.length}</div>
              </div>
            </section>
          ) : (
            <section className="mt-3 grid grid-cols-3 rounded-[14px] bg-[#131927] py-3">
              <div className="px-3.5">
                <div className="text-[10px] text-[#8B93A7]">Total amount</div>
                <div className="mt-1 text-[16px] font-semibold tabular-nums text-[#F2F4F8]">{fmtNumber(total)}</div>
              </div>
              <div className="border-l border-[#1F2636] px-3.5">
                <div className="text-[10px] text-[#8B93A7]">DL charge</div>
                <div className="mt-1 text-[16px] font-semibold tabular-nums text-[#F87171]">− {fmtNumber(dl)}</div>
              </div>
              <div className="border-l border-[#1F2636] px-3.5">
                <div className="text-[10px] text-[#8B93A7]">Balance</div>
                <div className="mt-1 text-[16px] font-semibold tabular-nums text-[#D9B55A]">{fmtNumber(total - dl)}</div>
              </div>
            </section>
          )}

          {bar}
          <div className="mt-3 flex items-baseline justify-between">
            <span className="text-[13px] font-semibold text-[#F2F4F8]">{active ? `${shown.length} of ${items.length}` : items.length} new entries</span>
            <span className="text-[10px] text-[#8B93A7]">Entered on this date</span>
          </div>
        </>
      )}
      </div>

      {!data ? (
        <div className="mt-2"><VendorSkeleton rows={6} /></div>
      ) : (
        <>
          <div className="space-y-2 lg:grid lg:grid-cols-2 xl:grid-cols-3 lg:gap-3 lg:space-y-0">
            {shown.length === 0 && <p className="py-8 text-center text-sm text-[#8B93A7] lg:col-span-full">{items.length ? "No entries match." : "No entries on this day."}</p>}
            {shown.map((it, i) => (
              <VendorOrderCard
                key={`${flip}-${key}-${it.key}`}
                item={it}
                open={openKey === it.key}
                onToggle={() => setOpenKey(openKey === it.key ? null : it.key)}
                vendorName={vendor?.name}
                delay={Math.min(i, 12) * 0.04}
                animClass={flip % 2 ? "vp-in-b" : "vp-in"}
              />
            ))}
          </div>
        </>
      )}
    </div>
  );
}

export default function VendorDailyPage() {
  return (
    <VendorAuthProvider>
      <VendorShell>
        <Daily />
      </VendorShell>
    </VendorAuthProvider>
  );
}

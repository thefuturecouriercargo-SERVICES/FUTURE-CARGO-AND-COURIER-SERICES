"use client";

import { useCallback, useEffect, useState } from "react";
import { apiFetch } from "@/lib/api";
import { peek, keep } from "@/lib/vendorCache";
import VendorSkeleton from "@/components/VendorSkeleton";
import { fmtNumber, fmtDate } from "@/lib/format";
import { VendorAuthProvider, useVendorAuth } from "@/context/VendorAuthContext";
import VendorShell from "@/components/VendorShell";
import { useLiveRefresh } from "@/lib/useLiveRefresh";
import { DateSwitch, dubaiToday } from "@/components/VendorCards";

interface CreditSummary {
  openingAmount: number;
  openingCancelled: number;
  todayAmount: number;
  todayCancelled: number;
  totalAmount: number;
  cancelledTotal: number;
  totalDeliveryCharge: number;
  totalPaid: number;
  balance: number;
  deliveredTotal: number;
  deliveredCharge: number;
  deliveredBalance: number;
}

interface VendorPayment {
  id: string;
  date: string;
  amount: number;
  note?: string | null;
}

/** Account: the vendor's ledger and payment history only. */
function Account() {
  const { vendor } = useVendorAuth();
  const [date, setDate] = useState(dubaiToday());
  const [credit, setCredit] = useState<CreditSummary | null>(() => peek<CreditSummary>(`credit:${dubaiToday()}`));
  const [payments, setPayments] = useState<VendorPayment[] | null>(() => peek<VendorPayment[]>("payments"));

  const load = useCallback(async () => {
    const [c, p] = await Promise.all([
      apiFetch<CreditSummary>("/vendor-portal/credit", { query: { date } }),
      apiFetch<VendorPayment[]>("/vendor-portal/credit/payments"),
    ]);
    setCredit(keep(`credit:${date}`, c));
    setPayments(keep("payments", p));
  }, [date]);
  useLiveRefresh(load);
  useEffect(() => {
    if (vendor) load();
  }, [vendor, load]);

  const owed = (n: number) => (n > 0 ? "#F87171" : "#34D399");
  const rows: [string, number][] = credit
    ? [
        ["Opening amount", credit.openingAmount],
        ["Opening cancelled", credit.openingCancelled],
        ["Today's amount", credit.todayAmount],
        ["Today's cancelled", credit.todayCancelled],
        ["Total amount", credit.totalAmount],
        ["Delivery charge", credit.totalDeliveryCharge],
        ["Paid", credit.totalPaid],
      ]
    : [];

  return (
    <div className="mx-auto max-w-xl lg:max-w-3xl">
      <div className="vp-sticky">
        <h1 className="text-[20px] font-semibold text-[#F2F4F8]">Account</h1>
        <div className="mt-4">
          <DateSwitch date={date} onChange={setDate} />
        </div>
      </div>

      {!credit ? (
        <div className="mt-3"><VendorSkeleton rows={4} /></div>
      ) : (
        <>
          <section className="vp-in flex items-end justify-between rounded-2xl border-[1.5px] border-[#D9B55A] px-4 py-4" style={{ animationDelay: ".1s" }}>
            <div>
              <div className="text-[11px] text-[#8B93A7]">Balance</div>
              <div className="mt-0.5 text-[26px] font-semibold tabular-nums" style={{ color: owed(credit.balance) }}>
                {fmtNumber(credit.balance)}
              </div>
            </div>
            <div className="text-right">
              <div className="text-[11px] text-[#8B93A7]">Delivered balance</div>
              <div className="mt-0.5 text-[17px] font-semibold tabular-nums" style={{ color: owed(credit.deliveredBalance) }}>
                {fmtNumber(credit.deliveredBalance)}
              </div>
            </div>
          </section>

          <section className="vp-in mt-3 rounded-2xl bg-[#131927] px-4 py-1" style={{ animationDelay: ".15s" }}>
            {rows.map(([label, val], i) => {
              const strong = label === "Total amount";
              return (
                <div key={label} className={`flex justify-between py-2.5 text-[13px] ${i ? "border-t border-[#1F2636]" : ""} ${strong ? "font-semibold" : ""}`}>
                  <span className={strong ? "text-[#F2F4F8]" : "text-[#8B93A7]"}>{label}</span>
                  <span className="tabular-nums text-[#F2F4F8]">{fmtNumber(val)}</span>
                </div>
              );
            })}
          </section>
        </>
      )}

      <h2 className="vp-in mb-2 mt-5 text-[14px] font-semibold text-[#F2F4F8]" style={{ animationDelay: ".2s" }}>
        Payment history
      </h2>
      <section className="vp-in rounded-2xl bg-[#131927] px-4" style={{ animationDelay: ".25s" }}>
        {payments === null ? (
          <VendorSkeleton rows={3} />
        ) : payments.length === 0 ? (
          <p className="py-4 text-sm text-[#8B93A7]">No payments recorded yet.</p>
        ) : (
          payments.map((p, i) => (
            <div key={p.id} className={`flex items-center justify-between gap-3 py-3 ${i ? "border-t border-[#1F2636]" : ""}`}>
              <span className="min-w-0">
                <span className="block text-[13px] font-medium text-[#F2F4F8]">{fmtDate(p.date)}</span>
                <span className="block truncate text-[11px] text-[#8B93A7]">{p.note || "Payment received"}</span>
              </span>
              <span className="shrink-0 text-[14px] font-semibold tabular-nums text-[#34D399]">AED {fmtNumber(p.amount)}</span>
            </div>
          ))
        )}
      </section>
    </div>
  );
}

export default function VendorAccountPage() {
  return (
    <VendorAuthProvider>
      <VendorShell>
        <Account />
      </VendorShell>
    </VendorAuthProvider>
  );
}

"use client";

import { useEffect, useRef, useState } from "react";
import { fmtNumber } from "@/lib/format";
import OrderDetails from "@/components/OrderDetails";
import { OrderBookingDetails } from "@/types";

/** One row as the vendor portal cards show it (a Daily Entry order or a waiting booking). */
export interface VendorCardItem {
  key: string;
  cnNo: number;
  name: string;
  emirate: string;
  amount: number;
  prepaid: boolean;
  status: string;
  note?: string | null;
  booking?: OrderBookingDetails | null;
  /** Search results: show the status track + who has the parcel (driver or agent). */
  track?: boolean;
  holder?: { name: string; isAgent?: boolean } | null;
  /** Short time line under the name, e.g. "Delivered 2:14 PM". */
  when?: string | null;
}

export interface DayOrder {
  id: string;
  cnNo: number;
  total: number;
  deliveryCharge: number;
  status: string;
  emirate: string;
  remarks?: string | null;
  booking?: OrderBookingDetails | null;
}

export interface WaitingBooking extends OrderBookingDetails {
  id: string;
  cnNo: number;
  status: string;
  rejectReason?: string | null;
  createdAt: string;
}

export interface DailyData {
  date: string;
  orders: DayOrder[];
  waiting: WaitingBooking[];
  summary: {
    total: number;
    delivered: number;
    pending: number;
    cancelled: number;
    awaitingPickup: number;
    codTotal: number;
    deliveredAmount: number;
    deliveryCharge: number;
  };
}

export const dubaiToday = () => new Date(Date.now() + 4 * 60 * 60 * 1000).toISOString().slice(0, 10);
export function addDays(d: string, n: number) {
  const x = new Date(`${d}T00:00:00Z`);
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
}

/** Orders + waiting bookings of one day as card items. */
export function dayItems(d: DailyData): VendorCardItem[] {
  return [
    ...d.orders.map((o) => ({
      key: `o-${o.id}`,
      cnNo: o.cnNo,
      name: o.booking?.customerName ?? "",
      emirate: o.emirate,
      amount: o.total,
      prepaid: o.total === 0 && !!o.booking,
      status: o.status,
      note: o.remarks,
      booking: o.booking,
    })),
    ...d.waiting.map((b) => ({
      key: `b-${b.id}`,
      cnNo: b.cnNo,
      name: b.customerName,
      emirate: b.emirate,
      amount: b.codAmount,
      prepaid: b.codAmount === 0,
      status: b.status,
      note: b.rejectReason,
      booking: b,
    })),
  ];
}

const STATUS: Record<string, { label: string; color: string }> = {
  DELIVERED: { label: "Delivered", color: "#34D399" },
  PENDING: { label: "On the way", color: "#D9B55A" },
  TRANSFER: { label: "On the way", color: "#D9B55A" },
  CANCELLED: { label: "Cancelled", color: "#F87171" },
  AWAITING_PICKUP: { label: "Awaiting pickup", color: "#8B93A7" },
  REJECTED: { label: "Rejected", color: "#F87171" },
};


const TRACK_COLOR: Record<string, string> = { AWAITING: "#D9B55A", DRIVER: "#7FA8F0", DELIVERED: "#34D399", CANCELLED: "#F87171" };

/** Awaiting → With driver → Delivered (or Cancelled): line fills step by step, current dot pulses. */
export function StatusTrack({ status, delay = 0 }: { status: string; delay?: number }) {
  const end = status === "CANCELLED" || status === "REJECTED" ? "CANCELLED" : "DELIVERED";
  const step = status === "AWAITING_PICKUP" ? 0 : status === "DELIVERED" || status === "CANCELLED" ? 2 : status === "REJECTED" ? 0 : 1;
  const keys = ["AWAITING", "DRIVER", end];
  const labels = ["Awaiting", "With driver", status === "REJECTED" ? "Rejected" : end === "CANCELLED" ? "Cancelled" : "Delivered"];
  const cur = status === "REJECTED" ? "#F87171" : TRACK_COLOR[keys[step]];
  return (
    <div className="relative flex px-0.5" aria-label={`Status: ${labels[step]}`}>
      <div className="absolute left-2 right-2 top-[6px] h-[2px] bg-[#1F2636]" />
      {step > 0 && (
        <div
          className="vp-track-fill absolute left-2 top-[6px] h-[2px]"
          style={{ width: step === 2 ? "calc(100% - 16px)" : "calc(50% - 8px)", background: `linear-gradient(90deg, #D9B55A, ${cur})`, animationDelay: `${delay + 0.15}s`, animationDuration: `${0.35 * step + 0.2}s` }}
        />
      )}
      {labels.map((l, i) => {
        const on = i <= step;
        const c = i === step ? cur : on ? TRACK_COLOR[keys[i]] : "#2A3245";
        return (
          <div key={l} className={`relative z-[1] flex flex-1 flex-col gap-1 ${i === 0 ? "items-start" : i === 2 ? "items-end" : "items-center"}`}>
            <span
              className={`vp-step block h-[14px] w-[14px] rounded-full border-2 ${i === step ? "vp-step-now" : ""}`}
              style={{ borderColor: c, background: on ? c : "#0F1420", animationDelay: `${delay + 0.2 + i * 0.3}s`, ["--pc" as string]: `${c}88` }}
            />
            <span className="text-[8.5px]" style={{ color: on ? c : "#6B7385", fontWeight: i === step ? 600 : 500 }}>{l}</span>
          </div>
        );
      })}
    </div>
  );
}

/** Tappable order card — opens the full details below it. */
export function VendorOrderCard({
  item,
  open,
  onToggle,
  vendorName,
  delay = 0,
  animClass = "vp-in",
}: {
  item: VendorCardItem;
  open: boolean;
  onToggle: () => void;
  vendorName?: string;
  delay?: number;
  animClass?: string;
}) {
  const st = STATUS[item.status] ?? { label: item.status, color: "#8B93A7" };
  return (
    <div className={`${animClass} overflow-hidden rounded-[14px] bg-[#131927]`} style={{ animationDelay: `${delay}s` }}>
      {item.track && (
        <div className="px-4 pb-2.5 pt-3">
          <StatusTrack status={item.status} delay={delay} />
        </div>
      )}
      <button type="button" onClick={onToggle} className={`vp-press flex w-full flex-col gap-1 px-4 text-left ${item.track ? "border-t border-[#1F2636] pb-3 pt-2.5" : "py-3"}`}>
        <span className="flex w-full justify-between gap-3 text-[14px] font-medium text-[#F2F4F8]">
          <span className="truncate">{item.name || "—"}</span>
          <span className="shrink-0">{item.prepaid ? "Prepaid" : `AED ${fmtNumber(item.amount)}`}</span>
        </span>
        <span className="flex w-full justify-between gap-3 text-[11px]">
          <span className="truncate text-[#8B93A7]">
            {item.emirate} · {item.cnNo}
          </span>
          <span className="shrink-0" style={{ color: st.color }}>
            {item.track && item.when ? item.when : st.label}
          </span>
        </span>
        {item.track && (
          <span className="mt-1 flex items-center gap-2 text-[10.5px]">
            <span className="flex h-[22px] w-[22px] items-center justify-center rounded-full bg-[#1F2636] text-[#B7BECC]">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
                <path d="M12 12a4 4 0 1 0 0-8a4 4 0 1 0 0 8M4 21a8 8 0 0 1 16 0" />
              </svg>
            </span>
            {item.holder ? (
              <span className="text-[#F2F4F8]">
                <span className="text-[#8B93A7]">{item.holder.isAgent ? "Agent: " : "Driver: "}</span>
                {item.holder.name}
              </span>
            ) : (
              <span className="text-[#6B7385]">No driver yet</span>
            )}
          </span>
        )}
      </button>
      {open && (
        <div className="border-t border-[#1F2636] bg-[#0F1420] p-3">
          {item.note && <p className="mb-2 text-sm text-[#F87171]">{item.note}</p>}
          <OrderDetails booking={item.booking} cnNo={item.cnNo} vendorName={vendorName} total={item.amount} />
        </div>
      )}
    </div>
  );
}

/** Number that counts up from 0 on first show (and eases to new values later). */
export function useCountUp(target: number, ms = 1100) {
  const [val, setVal] = useState(0);
  const from = useRef(0);
  useEffect(() => {
    const start = performance.now();
    const a = from.current;
    let raf = 0;
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / ms);
      const v = a + (target - a) * (1 - Math.pow(1 - t, 3));
      setVal(v);
      from.current = v;
      if (t < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [target, ms]);
  return Math.round(val);
}

/** Gold-bordered date switcher used on Daily. */
export function DateSwitch({ date, onChange }: { date: string; onChange: (d: string) => void }) {
  const today = dubaiToday();
  return (
    <div className="flex items-center gap-2">
      <button type="button" aria-label="Previous day" onClick={() => onChange(addDays(date, -1))} className="flex h-[46px] w-[46px] items-center justify-center rounded-xl border border-[#1F2636] bg-[#131927] text-[#F2F4F8]">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
          <path d="M15 5l-7 7 7 7" />
        </svg>
      </button>
      <label className="relative flex h-[46px] flex-1 items-center justify-center gap-2 rounded-xl border-[1.5px] border-[#D9B55A] text-[14px] font-semibold text-[#F2F4F8]">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#D9B55A" strokeWidth="2" aria-hidden>
          <rect x="3" y="5" width="18" height="16" rx="2" />
          <path d="M3 10h18M8 3v4M16 3v4" />
        </svg>
        <DateText date={date} />
        {date === today ? <span className="text-[#8B93A7]">· Today</span> : null}
        <input type="date" value={date} max={today} onChange={(e) => e.target.value && onChange(e.target.value)} className="absolute inset-0 cursor-pointer opacity-0" aria-label="Pick a date" />
      </label>
      <button
        type="button"
        aria-label="Next day"
        disabled={date >= today}
        onClick={() => onChange(addDays(date, 1))}
        className="flex h-[46px] w-[46px] items-center justify-center rounded-xl border border-[#1F2636] bg-[#131927] text-[#F2F4F8] disabled:opacity-40"
      >
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
          <path d="M9 5l7 7-7 7" />
        </svg>
      </button>
    </div>
  );
}

function DateText({ date }: { date: string }) {
  const d = new Date(`${date}T00:00:00Z`);
  const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return <span>{`${days[d.getUTCDay()]}, ${String(d.getUTCDate()).padStart(2, "0")} ${months[d.getUTCMonth()]} ${d.getUTCFullYear()}`}</span>;
}

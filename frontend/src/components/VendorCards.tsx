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
  enteredAt?: string | null;
  resolvedAt?: string | null;
  vendorName?: string | null;
}

export interface DayOrder {
  id: string;
  cnNo: number;
  total: number;
  deliveryCharge: number;
  status: string;
  emirate: string;
  remarks?: string | null;
  createdAt?: string;
  booking?: (OrderBookingDetails & { createdAt?: string }) | null;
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
    outNow?: number;
    liveDelivered?: number;
    liveDeliveredAmount?: number;
    liveCancelled?: number;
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
      // Day the vendor / office typed it in (booking first, else the Daily Entry row).
      enteredAt: o.booking?.createdAt ?? o.createdAt ?? null,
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
      enteredAt: b.createdAt,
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


const enteredDay = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "Asia/Dubai" });

const ST_GOLD = "#D9B55A", ST_GREEN = "#34D399", ST_RED = "#F87171", ST_DIM = "#2A3245";
const shortWhen = (iso?: string | null) =>
  iso ? `${new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "Asia/Dubai" })} · ${new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Dubai" })}` : "";

type StepKind = "done" | "now" | "todo" | "good" | "bad";
function Step({ kind, label, sub, delay, color }: { kind: StepKind; label: string; sub: string; delay: number; color: string }) {
  const filled = kind === "done" || kind === "good" || kind === "bad";
  return (
    <div className="relative z-[1] flex w-[84px] shrink-0 flex-col items-center gap-1.5 text-center">
      <span
        className={`vp-st-pop relative flex h-7 w-7 items-center justify-center rounded-full border-2 ${kind === "now" ? "vp-st-ring" : ""} ${kind === "bad" ? "vp-st-shake" : ""}`}
        style={{ borderColor: color, background: filled ? color : "transparent", animationDelay: `${delay}s${kind === "now" || kind === "bad" ? `, ${delay + 0.5}s` : ""}` }}
      >
        {kind === "good" && <span className="vp-st-burst absolute -inset-0.5 rounded-full border-2" style={{ borderColor: color, animationDelay: `${delay + 0.3}s` }} />}
        {(kind === "done" || kind === "good") && (
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#0B0F19" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path className="vp-st-draw" d="M5 12l5 5 9-10" style={{ animationDelay: `${delay + 0.3}s` }} />
          </svg>
        )}
        {kind === "bad" && (
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#0B0F19" strokeWidth="3.2" strokeLinecap="round" aria-hidden>
            <path className="vp-st-draw" d="M6 6l12 12M18 6L6 18" style={{ animationDelay: `${delay + 0.3}s` }} />
          </svg>
        )}
        {kind === "now" && <span className="vp-st-blink h-[9px] w-[9px] rounded-full" style={{ background: color }} />}
      </span>
      <span className="vp-st-txt text-[10px] font-bold leading-tight" style={{ color: kind === "todo" ? "#6B7385" : kind === "done" ? "#F2F4F8" : color, animationDelay: `${delay}s` }}>
        {label}
      </span>
      <span className="vp-st-txt -mt-1 max-w-full truncate text-[8.5px] text-[#8B93A7]" style={{ animationDelay: `${delay}s` }}>
        {sub}
      </span>
    </div>
  );
}
function StepLine({ on, color, delay }: { on: boolean; color: string; delay: number }) {
  return (
    <div className="relative mt-[13px] h-[2px] flex-1 overflow-hidden rounded bg-[#2A3245]">
      {on && <div className="vp-st-line absolute inset-0" style={{ background: color, animationDelay: `${delay}s` }} />}
    </div>
  );
}

/**
 * Entered → Awaiting pickup / With driver / With agent → Delivered (or Cancelled).
 * Animated like the admin search popup: ticks draw, lines fill, current step pulses,
 * delivered bursts green, cancelled shakes red.
 */
export function StatusTrack({ item }: { item: VendorCardItem }) {
  const s = item.status;
  const awaiting = s === "AWAITING_PICKUP";
  const rejected = s === "REJECTED";
  const delivered = s === "DELIVERED";
  const cancelled = s === "CANCELLED";
  const t1 = 0.1, t2 = 0.85, t3 = 1.6;
  const who = item.holder?.name ?? "Not assigned";
  const mid: { kind: StepKind; label: string; sub: string; color: string } = awaiting
    ? { kind: "now", label: "Awaiting pickup", sub: item.vendorName ?? "", color: ST_GOLD }
    : rejected
      ? { kind: "bad", label: "Rejected", sub: "Not picked up", color: ST_RED }
      : { kind: delivered || cancelled ? "done" : "now", label: item.holder?.isAgent ? "With agent" : "With driver", sub: who, color: ST_GOLD };
  const last: { kind: StepKind; label: string; sub: string; color: string } = delivered
    ? { kind: "good", label: "Delivered", sub: shortWhen(item.resolvedAt), color: ST_GREEN }
    : cancelled
      ? { kind: "bad", label: "Cancelled", sub: item.note || shortWhen(item.resolvedAt), color: ST_RED }
      : { kind: "todo", label: "Delivered", sub: "Not yet", color: ST_DIM };
  return (
    <div className="flex items-start px-1.5" aria-label={`Status: ${last.kind === "todo" ? mid.label : last.label}`}>
      <Step kind="done" label="Entered" sub={shortWhen(item.enteredAt)} delay={t1} color={ST_GOLD} />
      <StepLine on color={ST_GOLD} delay={t1 + 0.35} />
      <Step kind={mid.kind} label={mid.label} sub={mid.sub} delay={t2} color={mid.color} />
      <StepLine on={delivered || cancelled} color={`linear-gradient(90deg, ${ST_GOLD}, ${delivered ? ST_GREEN : ST_RED})`} delay={t2 + 0.35} />
      <Step kind={last.kind} label={last.label} sub={last.sub} delay={t3} color={last.color} />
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
  showEntered = false,
}: {
  item: VendorCardItem;
  /** Orders page: show the day it was typed in ("Entered 5 Dec") beside the CN. */
  showEntered?: boolean;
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
        <div className="px-2 pb-3 pt-3.5">
          <StatusTrack item={item} />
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
            {showEntered && item.enteredAt && <> · Entered {enteredDay(item.enteredAt)}</>}
          </span>
          <span className="shrink-0" style={{ color: st.color }}>
            {item.track && item.when ? item.when : st.label}
          </span>
        </span>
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

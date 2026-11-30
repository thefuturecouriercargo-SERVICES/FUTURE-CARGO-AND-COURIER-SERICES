"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { apiFetch, vendorTabToken } from "@/lib/api";
import { fmtNumber, fmtDateLong } from "@/lib/format";
import { VendorAuthProvider, useVendorAuth } from "@/context/VendorAuthContext";
import VendorShell from "@/components/VendorShell";
import OrderDetails from "@/components/OrderDetails";
import { Booking } from "@/types";
import { useLiveRefresh } from "@/lib/useLiveRefresh";

type Status = "" | "AWAITING_PICKUP" | "ACCEPTED" | "REJECTED" | "UNPRINTED";
type Source = "ALL" | "MANUAL" | "WEBSITE";

const dubaiDay = (iso: string) => new Date(iso).toLocaleDateString("en-CA", { timeZone: "Asia/Dubai" });
const todayStr = () => dubaiDay(new Date().toISOString());
function addDays(d: string, n: number) {
  const x = new Date(`${d}T00:00:00Z`);
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
}
const isWeb = (b: Booking) => b.createdBy === "WEBSITE";

function statusOf(b: Booking): { label: string; color: string; bg: string } {
  if (b.status === "AWAITING_PICKUP") return { label: "Awaiting pickup", color: "#D9B55A", bg: "#2A2414" };
  if (b.status === "REJECTED") return { label: "Rejected", color: "#F87171", bg: "#2E1719" };
  const s = b.order?.status ?? "PENDING";
  if (s === "DELIVERED") return { label: "Delivered", color: "#34D399", bg: "#10291E" };
  if (s === "CANCELLED") return { label: "Cancelled", color: "#F87171", bg: "#2E1719" };
  return { label: "Picked up", color: "#7FA8F0", bg: "#16223A" };
}

const Ico = ({ d, s = 14 }: { d: string; s?: number }) => (
  <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d={d} />
  </svg>
);
const PRINT = "M7 9V3h10v6M7 17H4v-7h16v7h-3M7 14h10v7H7z";
const mini = "inline-flex h-[30px] items-center gap-1.5 rounded-[8px] border border-[#2A3245] px-2.5 text-[10px] font-semibold text-[#D9B55A]";
const chip = (on: boolean) =>
  `h-[32px] shrink-0 rounded-[9px] border px-3 text-[10px] font-semibold transition ${on ? "border-[#D9B55A] bg-[#D9B55A] text-[#0B0F19]" : "border-[#1F2636] bg-[#131927] text-[#B7BECC]"}`;

function Saved() {
  const { vendor } = useVendorAuth();
  const router = useRouter();
  const [bookings, setBookings] = useState<Booking[] | null>(null);
  const [date, setDate] = useState(todayStr());
  const [status, setStatus] = useState<Status>("");
  const [source, setSource] = useState<Source>("ALL");
  const [q, setQ] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [flip, setFlip] = useState(0); // re-runs the flip-in when filters change

  const load = useCallback(async () => {
    const res = await apiFetch<{ bookings: Booking[] }>("/vendor-portal/bookings");
    setBookings(res.bookings);
  }, []);
  useLiveRefresh(load);
  useEffect(() => {
    if (vendor) load();
  }, [vendor, load]);

  const search = q.trim().toLowerCase();
  // Searching looks across all days; otherwise the chosen day.
  const dayList = useMemo(
    () =>
      (bookings ?? [])
        .filter((b) => (search ? `${b.cnNo} ${b.vendorRef ?? ""} ${b.customerName} ${b.customerPhone}`.toLowerCase().includes(search) : dubaiDay(b.createdAt) === date))
        .sort((x, y) => (x.createdAt < y.createdAt ? 1 : -1)), // newest first
    [bookings, search, date]
  );
  const bySource = dayList.filter((b) => (source === "ALL" ? true : source === "WEBSITE" ? isWeb(b) : !isWeb(b)));
  const shown = bySource.filter((b) => (status === "UNPRINTED" ? !b.labelPrintedAt : status ? b.status === status : true));
  const sum = (l: Booking[]) => l.reduce((s, b) => s + b.codAmount, 0);
  const count = (st: Status) => bySource.filter((b) => (st === "UNPRINTED" ? !b.labelPrintedAt : st ? b.status === st : true)).length;
  const unprinted = shown.filter((b) => !b.labelPrintedAt);

  const pick = <T,>(setter: (v: T) => void) => (v: T) => {
    setter(v);
    setFlip((f) => f + 1);
  };
  const print = (ids: string[]) => ids.length && router.push(`/vendor-portal/labels?ids=${ids.join(",")}`);

  async function remove(b: Booking) {
    if (!confirm(`Delete consignment CN ${b.cnNo} for ${b.customerName}?`)) return;
    setError("");
    try {
      await apiFetch(`/vendor-portal/bookings/${b.id}`, { method: "DELETE" });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not delete");
    }
  }

  const web = dayList.filter(isWeb);
  const man = dayList.filter((b) => !isWeb(b));

  return (
    <div className="mx-auto max-w-xl">
      <div className="vp-sticky">
        <div className="flex items-center gap-3">
          <Link href="/vendor-portal/consignments" aria-label="Back to new consignment" className="flex h-9 w-9 items-center justify-center rounded-[10px] bg-[#131927] text-[#F2F4F8]">
            <Ico d="M15 18l-6-6 6-6" s={18} />
          </Link>
          <h1 className="flex-1 text-[18px] font-semibold text-[#F2F4F8]">Saved consignments</h1>
          <span className="text-[12px] font-bold text-[#D9B55A]">{shown.length}</span>
        </div>

        {!search && (
          <div className="mt-3 flex gap-2">
            <button type="button" aria-label="Previous day" onClick={() => pick(setDate)(addDays(date, -1))} className="flex h-10 w-11 items-center justify-center rounded-[11px] border border-[#2A3245] text-[#F2F4F8]">
              <Ico d="M15 18l-6-6 6-6" s={16} />
            </button>
            <label className="relative flex h-10 flex-1 items-center justify-center rounded-[11px] border border-[#D9B55A] text-[12px] font-semibold text-[#F2F4F8]">
              {fmtDateLong(date)}
              {date === todayStr() && <span className="ml-1.5 font-normal text-[#8B93A7]">· Today</span>}
              <input type="date" value={date} max={todayStr()} onChange={(e) => e.target.value && pick(setDate)(e.target.value)} className="absolute inset-0 opacity-0" aria-label="Pick a date" />
            </label>
            <button
              type="button"
              aria-label="Next day"
              disabled={date >= todayStr()}
              onClick={() => pick(setDate)(addDays(date, 1))}
              className="flex h-10 w-11 items-center justify-center rounded-[11px] border border-[#2A3245] text-[#F2F4F8] disabled:opacity-30"
            >
              <Ico d="M9 6l6 6-6 6" s={16} />
            </button>
          </div>
        )}

        <label className="mt-2.5 flex h-10 items-center gap-2.5 rounded-[11px] border border-[#1F2636] bg-[#131927] px-3 text-[#8B93A7]">
          <Ico d="M11 4a7 7 0 1 0 0 14a7 7 0 1 0 0-14M20 20l-3.5-3.5" s={15} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search CN, name, phone (all days)" className="min-w-0 flex-1 border-0 bg-transparent text-[13px] text-[#F2F4F8] outline-none placeholder:text-[#6B7385]" aria-label="Search" />
          {q && (
            <button type="button" aria-label="Clear search" onClick={() => setQ("")}>
              <Ico d="M6 6l12 12M18 6L6 18" />
            </button>
          )}
        </label>

        <div className="vp-scroll -mx-4 mt-2.5 flex gap-1.5 overflow-x-auto px-4">
          {([
            ["ALL", `All · AED ${fmtNumber(sum(dayList))}`],
            ["MANUAL", `Manual ${man.length} · AED ${fmtNumber(sum(man))}`],
            ["WEBSITE", `Website ${web.length} · AED ${fmtNumber(sum(web))}`],
          ] as [Source, string][]).map(([k, l]) => (
            <button key={k} type="button" onClick={() => pick(setSource)(k)} className={chip(source === k)}>{l}</button>
          ))}
        </div>
        <div className="vp-scroll -mx-4 mt-1.5 flex gap-1.5 overflow-x-auto px-4">
          {([
            ["", "All"],
            ["AWAITING_PICKUP", "Awaiting"],
            ["ACCEPTED", "Picked up"],
            ["REJECTED", "Rejected"],
            ["UNPRINTED", "Not printed"],
          ] as [Status, string][]).map(([k, l]) => (
            <button key={k || "all"} type="button" onClick={() => pick(setStatus)(k)} className={chip(status === k)}>{l} {count(k)}</button>
          ))}
        </div>

        {shown.length > 0 && (
          <div className="mt-2.5 grid grid-cols-2 gap-2">
            <button type="button" onClick={() => print(shown.map((b) => b.id))} className="vp-press flex h-10 items-center justify-center gap-2 rounded-[11px] bg-[#D9B55A] text-[11px] font-semibold text-[#0B0F19]">
              <Ico d={PRINT} /> Print all ({shown.length})
            </button>
            <button
              type="button"
              disabled={!unprinted.length}
              onClick={() => print(unprinted.map((b) => b.id))}
              className="flex h-10 items-center justify-center gap-2 rounded-[11px] border border-[#2A3245] text-[11px] font-semibold text-[#D9B55A] disabled:opacity-40"
            >
              <Ico d={PRINT} /> New only ({unprinted.length})
            </button>
          </div>
        )}
      </div>

      {error && <p className="mb-2 text-[11px] text-[#F87171]">{error}</p>}
      {!bookings ? (
        <p className="py-6 text-center text-[12px] text-[#8B93A7]">Loading…</p>
      ) : shown.length === 0 ? (
        <p className="py-10 text-center text-[12px] text-[#8B93A7]">{search ? `Nothing found for “${q.trim()}”.` : "No consignments here for this day."}</p>
      ) : (
        <div className="flex flex-col gap-2">
          {shown.map((b, i) => {
            const st = statusOf(b);
            const open = openId === b.id;
            const waiting = b.status === "AWAITING_PICKUP";
            return (
              <div
                key={`${b.id}-${flip}`}
                className="vp-flip rounded-[14px] border border-[#1F2636] bg-[#131927] px-3.5 py-3"
                style={{ animationDelay: `${Math.min(i, 12) * 0.05}s` }}
              >
                <button type="button" onClick={() => setOpenId(open ? null : b.id)} className="block w-full text-left">
                  <span className="flex items-center justify-between">
                    <span className="text-[14px] font-bold tracking-wider text-[#D9B55A]">{b.cnNo}</span>
                    <span className="text-[13px] font-semibold text-[#F2F4F8]">AED {fmtNumber(b.codAmount)}</span>
                  </span>
                  <span className="mt-1.5 flex items-center justify-between gap-2 text-[11px]">
                    <span className="min-w-0 truncate text-[#F2F4F8]">
                      {b.customerName} <span className="text-[#8B93A7]">· {b.emirate}</span>
                    </span>
                    <span className="shrink-0 rounded-[6px] px-1.5 py-0.5 text-[9px] font-bold" style={{ color: st.color, background: st.bg }}>{st.label}</span>
                  </span>
                </button>
                {b.status === "REJECTED" && b.rejectReason && <p className="mt-1 text-[10px] text-[#F87171]">{b.rejectReason}</p>}
                <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                  <button type="button" onClick={() => print([b.id])} className={mini}><Ico d={PRINT} s={13} /> Label</button>
                  {waiting && (
                    <Link href={`/vendor-portal/consignments?edit=${b.id}`} className={mini}><Ico d="M4 20h4L19 9l-4-4L4 16z" s={13} /> Edit</Link>
                  )}
                  <button type="button" onClick={() => setOpenId(open ? null : b.id)} className={mini}>
                    <Ico d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 9.5a2.5 2.5 0 1 0 0 5a2.5 2.5 0 1 0 0-5" s={13} /> {open ? "Hide" : "View"}
                  </button>
                  {b.hasPhoto && (
                    <a href={`/api/vendor-portal/bookings/${b.id}/photo${vendorTabToken() ? `?vt=${encodeURIComponent(vendorTabToken()!)}` : ""}`} target="_blank" rel="noreferrer" className={mini}>Photo</a>
                  )}
                  {waiting && !b.labelPrintedAt && (
                    <button type="button" onClick={() => remove(b)} className={`${mini} border-[#5A2A2E] text-[#F87171]`}>Delete</button>
                  )}
                  {isWeb(b) && b.webStatus && (
                    <span title="Status on your website" className={`rounded-[6px] px-1.5 py-0.5 text-[9px] font-bold ${b.webStatus === "completed" ? "bg-[#10291E] text-[#34D399]" : "bg-[#2A2414] text-[#D9B55A]"}`}>Web: {b.webStatus}</span>
                  )}
                  <span className="ml-auto text-[9px] text-[#8B93A7]">{b.labelPrintedAt ? (waiting ? "Printed · ask us to cancel" : "Label printed") : "Not printed"}</span>
                </div>
                {open && (
                  <div className="vp-in-b mt-3 rounded-[12px] bg-[#0F1420] p-3">
                    <OrderDetails booking={b} cnNo={b.cnNo} vendorName={b.vendor.name} />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export default function SavedConsignmentsPage() {
  return (
    <VendorAuthProvider>
      <VendorShell>
        <Saved />
      </VendorShell>
    </VendorAuthProvider>
  );
}

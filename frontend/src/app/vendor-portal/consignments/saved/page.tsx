"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { apiFetch, vendorTabToken } from "@/lib/api";
import { fmtNumber, fmtDateLong, fmtDateTime } from "@/lib/format";
import { VendorAuthProvider, useVendorAuth } from "@/context/VendorAuthContext";
import VendorShell from "@/components/VendorShell";
import OrderDetails from "@/components/OrderDetails";
import { Booking } from "@/types";
import { useLiveRefresh } from "@/lib/useLiveRefresh";
import { peek, keep } from "@/lib/vendorCache";
import VendorSkeleton from "@/components/VendorSkeleton";

type Status = "AWAITING_PICKUP" | "ACCEPTED" | "";
type Src = "" | "WEB" | "MANUAL";

const dubaiDay = (iso: string) => new Date(iso).toLocaleDateString("en-CA", { timeZone: "Asia/Dubai" });
const todayStr = () => dubaiDay(new Date().toISOString());
function addDays(d: string, n: number) {
  const x = new Date(`${d}T00:00:00Z`);
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
}
const isWeb = (b: Booking) => b.createdBy === "WEBSITE";
// Website orders are printed from the vendor's own website, then marked "completed" there —
// the connected website sends that status to us (webStatus), so "completed" = printed.
function labelOf(b: Booking): { label: string; color: string } {
  if (b.labelPrintedAt) return { label: "Printed", color: "#8B93A7" };
  if (isWeb(b)) {
    if (b.webStatus === "completed") return { label: "Printed (website)", color: "#8B93A7" };
    if (b.webStatus && /cancel|refund|fail|trash/.test(b.webStatus)) return { label: "Cancelled on website", color: "#F87171" };
  }
  return { label: "Not printed", color: "#D9B55A" };
}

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
const COLS = "grid grid-cols-[36px_110px_minmax(0,1.6fr)_minmax(0,0.8fr)_100px_150px_120px_90px] items-center gap-3";
const mini = "inline-flex h-[30px] items-center gap-1.5 rounded-[8px] border border-[#2A3245] px-2.5 text-[10px] font-semibold text-[#D9B55A]";
function Saved() {
  const { vendor } = useVendorAuth();
  const router = useRouter();
  const [bookings, setBookings] = useState<Booking[] | null>(() => peek<Booking[]>("bookings"));
  const [date, setDate] = useState(todayStr());
  const [status, setStatus] = useState<Status>("AWAITING_PICKUP");
  const [src, setSrc] = useState<Src>("");
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [q, setQ] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [flip, setFlip] = useState(0); // re-runs the flip-in when filters change

  const load = useCallback(async () => {
    const res = await apiFetch<{ bookings: Booking[] }>("/vendor-portal/bookings");
    setBookings(keep("bookings", res.bookings));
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
        .sort((x, y) => (x.createdAt < y.createdAt ? -1 : 1)), // first saved on top, last saved at the bottom
    [bookings, search, date]
  );
  // Website vs manual switch — only for vendors that have website orders (INSPIRED, ESCALO).
  const hasWeb = (bookings ?? []).some(isWeb);
  const srcOk = (b: Booking, k: Src) => (k === "WEB" ? isWeb(b) : k === "MANUAL" ? !isWeb(b) : true);
  const base = hasWeb ? dayList.filter((b) => srcOk(b, src)) : dayList;
  const shown = base.filter((b) => (status ? b.status === status : true));
  const srcCount = (k: Src) => dayList.filter((b) => (status ? b.status === status : true)).filter((b) => srcOk(b, k)).length;
  const sum = (l: Booking[]) => l.reduce((t, b) => t + b.codAmount, 0);
  const count = (st: Status) => base.filter((b) => (st ? b.status === st : true)).length;
  const picked = shown.filter((b) => sel.has(b.id));
  const toggle = (id: string) =>
    setSel((cur) => {
      const n = new Set(cur);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  const pick = <T,>(setter: (v: T) => void) => (v: T) => {
    setter(v);
    setSel(new Set());
    setFlip((f) => f + 1);
  };
  const print = (ids: string[]) => ids.length && router.push(`/vendor-portal/labels?ids=${ids.join(",")}`);

  // Ticked ones: delete every one still allowed (waiting for pickup, label not printed).
  async function removeSelected() {
    const ok = picked.filter((b) => b.status === "AWAITING_PICKUP");
    const skip = picked.length - ok.length;
    if (!ok.length) {
      setError("Already picked up by Future Courier — can't delete. Ask the office to change it.");
      return;
    }
    const printed = ok.filter((b) => b.labelPrintedAt).length;
    if (!confirm(`Delete ${ok.length} consignment${ok.length > 1 ? "s" : ""}?${printed ? `\n\n${printed} already printed — remove that label from the parcel.` : ""}${skip ? `\n\n${skip} already picked up and will stay.` : ""}`)) return;
    setError("");
    const failed: number[] = [];
    for (const b of ok) {
      try {
        await apiFetch(`/vendor-portal/bookings/${b.id}`, { method: "DELETE" });
      } catch {
        failed.push(b.cnNo);
      }
    }
    setSel(new Set());
    if (failed.length) setError(`Could not delete CN ${failed.join(", ")}.`);
    await load();
  }

  async function remove(b: Booking) {
    if (!confirm(`Delete consignment CN ${b.cnNo} for ${b.customerName}?${b.labelPrintedAt ? "\n\nThe label is already printed — remove it from the parcel." : ""}`)) return;
    setError("");
    try {
      await apiFetch(`/vendor-portal/bookings/${b.id}`, { method: "DELETE" });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not delete");
    }
  }


  return (
    <div className="mx-auto max-w-xl lg:max-w-none">
      <div className="vp-sticky">
        <div className="flex items-center gap-3">
          <Link href="/vendor-portal/consignments" aria-label="Back to new consignment" className="flex h-9 w-9 items-center justify-center rounded-[10px] bg-[#131927] text-[#F2F4F8]">
            <Ico d="M15 18l-6-6 6-6" s={18} />
          </Link>
          <h1 className="flex-1 text-[18px] font-semibold text-[#F2F4F8]">Saved</h1>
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

        <div className="mt-2.5 grid grid-cols-3 gap-1 rounded-[12px] bg-[#131927] p-1">
          {([
            ["AWAITING_PICKUP", "Awaiting"],
            ["ACCEPTED", "Picked up"],
            ["", "All"],
          ] as [Status, string][]).map(([k, l]) => (
            <button
              key={k || "all"}
              type="button"
              onClick={() => pick(setStatus)(k)}
              className={`h-9 rounded-[9px] text-[10.5px] font-semibold transition ${status === k ? "bg-[#D9B55A] text-[#0B0F19]" : "text-[#8B93A7]"}`}
            >
              {l} {count(k)}
            </button>
          ))}
        </div>

        {hasWeb && (
          <div className="mt-2 grid grid-cols-3 gap-1">
            {([
              ["", "All", "#D9B55A"],
              ["WEB", "Website", "#7FA8F0"],
              ["MANUAL", "Manual", "#A7AEBD"],
            ] as [Src, string, string][]).map(([k, l, c]) => (
              <button
                key={k || "all"}
                type="button"
                onClick={() => pick(setSrc)(k)}
                className="h-8 rounded-[9px] border text-[10.5px] font-semibold transition"
                style={src === k ? { background: c, borderColor: c, color: "#0B0F19" } : { borderColor: "#2A3245", color: c }}
              >
                {l} {srcCount(k)}
              </button>
            ))}
          </div>
        )}

        {shown.length > 0 && (
          <div className="mt-2.5 flex items-center justify-between text-[10.5px] text-[#8B93A7]">
            <span>
              {shown.length} · AED {fmtNumber(sum(shown))}
            </span>
            <button
              type="button"
              onClick={() => setSel(picked.length === shown.length ? new Set() : new Set(shown.map((b) => b.id)))}
              className="font-semibold text-[#D9B55A]"
            >
              {picked.length === shown.length ? "Clear all" : "Select all"}
            </button>
          </div>
        )}
      </div>

      {error && <p className="mb-2 text-[11px] text-[#F87171]">{error}</p>}
      {!bookings ? (
        <VendorSkeleton rows={6} />
      ) : shown.length === 0 ? (
        <p className="py-10 text-center text-[12px] text-[#8B93A7]">{search ? `Nothing found for “${q.trim()}”.` : "No consignments here for this day."}</p>
      ) : (
        <div className="flex flex-col gap-2">
          {/* Desktop column headings */}
          <div className="hidden items-center gap-3 px-3.5 text-[9.5px] font-semibold tracking-wider text-[#6B7385] lg:flex">
            <span className="w-[24px] shrink-0" />
            <div className={`${COLS} flex-1`}>
              <span>SL</span>
              <span>CN NO.</span>
              <span>Name / phone</span>
              <span>Emirate</span>
              <span className="text-right">Amount</span>
              <span>Entered</span>
              <span>Status</span>
              <span>Label</span>
            </div>
          </div>
          {shown.map((b, i) => {
            const st = statusOf(b);
            const open = openId === b.id;
            const waiting = b.status === "AWAITING_PICKUP";
            return (
              <div
                key={`${b.id}-${flip}`}
                className={`vp-flip rounded-[14px] border bg-[#131927] px-3.5 py-3 transition-colors ${sel.has(b.id) ? "border-[#D9B55A88]" : "border-[#1F2636]"}`}
                style={{ animationDelay: `${Math.min(i, 12) * 0.05}s`, ...(hasWeb ? { borderLeft: `3px solid ${isWeb(b) ? "#4D8DFF" : "#4A5163"}` } : {}) }}
              >
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={sel.has(b.id)}
                    aria-label={`Select CN ${b.cnNo}`}
                    onClick={() => toggle(b.id)}
                    className={`flex h-[24px] w-[24px] shrink-0 items-center justify-center rounded-[7px] border-[1.5px] transition ${sel.has(b.id) ? "border-[#D9B55A] bg-[#D9B55A] text-[#0B0F19]" : "border-[#2A3245] text-transparent"}`}
                  >
                    <Ico d="M5 12l5 5 9-10" s={14} />
                  </button>
                  {/* Desktop: one row, fixed columns */}
                  <button type="button" onClick={() => setOpenId(open ? null : b.id)} className={`${COLS} hidden min-w-0 flex-1 text-left text-[11.5px] text-[#F2F4F8] lg:grid`}>
                    <span className="text-[#8B93A7]">{i + 1}</span>
                    <span className="min-w-0">
                      <b className="block font-semibold tracking-wider text-[#D9B55A]">{b.cnNo}</b>
                      {isWeb(b) && b.vendorRef && <span className="block truncate text-[10px] text-[#7FA8F0]">#{b.vendorRef}</span>}
                    </span>
                    <span className="min-w-0">
                      <span className="block truncate font-medium">{b.customerName}</span>
                      <span className="block truncate text-[10px] text-[#8B93A7]">{b.customerPhone}</span>
                    </span>
                    <span className="truncate">{b.emirate}</span>
                    <span className="text-right font-semibold">AED {fmtNumber(b.codAmount)}</span>
                    <span className="text-[10.5px] text-[#8B93A7]">{fmtDateTime(b.createdAt)}</span>
                    <span className="text-[10.5px]" style={{ color: st.color }}>{st.label}</span>
                    <span className="text-[10.5px]" style={{ color: labelOf(b).color }}>{labelOf(b).label}</span>
                  </button>
                  {/* Phone: card as before */}
                  <button type="button" onClick={() => setOpenId(open ? null : b.id)} className="min-w-0 flex-1 text-left lg:hidden">
                    <span className="flex items-center justify-between gap-2">
                      <span className="truncate text-[12.5px] font-medium text-[#F2F4F8]">{b.customerName}</span>
                      <span className="shrink-0 text-[12.5px] font-semibold text-[#F2F4F8]">AED {fmtNumber(b.codAmount)}</span>
                    </span>
                    <span className="mt-1 flex items-center justify-between gap-2 text-[9.5px]">
                      <span className="truncate text-[#8B93A7]">
                        <b className="font-semibold tracking-wider text-[#D9B55A]">{b.cnNo}</b> · {b.emirate} · {isWeb(b) && b.vendorRef ? <span className="text-[#7FA8F0]">#{b.vendorRef} · </span> : null}<span style={{ color: labelOf(b).color }}>{labelOf(b).label}</span>
                      </span>
                      <span className="shrink-0" style={{ color: st.color }}>{st.label}</span>
                    </span>
                  </button>
                </div>
                {b.status === "REJECTED" && b.rejectReason && <p className="mt-1 text-[10px] text-[#F87171]">{b.rejectReason}</p>}
                {open && (
                <div className="vp-in-b mt-2.5 flex flex-wrap items-center gap-1.5 pl-9">
                  <button type="button" onClick={() => print([b.id])} className={mini}><Ico d={PRINT} s={13} /> Label</button>
                  {waiting && (
                    <Link href={`/vendor-portal/consignments?edit=${b.id}`} className={mini}><Ico d="M4 20h4L19 9l-4-4L4 16z" s={13} /> Edit</Link>
                  )}
                  {b.hasPhoto && (
                    <a href={`/api/vendor-portal/bookings/${b.id}/photo${vendorTabToken() ? `?vt=${encodeURIComponent(vendorTabToken()!)}` : ""}`} target="_blank" rel="noreferrer" className={mini}>Photo</a>
                  )}
                  {waiting && (
                    <button type="button" onClick={() => remove(b)} className={`${mini} border-[#5A2A2E] text-[#F87171]`}>Delete</button>
                  )}
                  {isWeb(b) && b.webStatus && (
                    <span title="Status on your website" className={`rounded-[6px] px-1.5 py-0.5 text-[9px] font-bold ${b.webStatus === "completed" ? "bg-[#10291E] text-[#34D399]" : "bg-[#2A2414] text-[#D9B55A]"}`}>Web: {b.webStatus}</span>
                  )}
                  {waiting && b.labelPrintedAt && <span className="ml-auto text-[9px] text-[#8B93A7]">Printed — after editing, print the label again.</span>}
                </div>
                )}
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

      {/* Ticked ones → print their labels together */}
      {picked.length > 0 && (
        <div className="vp-in-b fixed inset-x-4 bottom-[calc(env(safe-area-inset-bottom)+132px)] z-40 mx-auto flex max-w-xl lg:bottom-6 lg:left-[calc(15rem+1rem)] items-center gap-2.5 rounded-[16px] border-[1.5px] border-[#D9B55A] bg-[#131927] py-2.5 pl-4 pr-2.5 shadow-2xl shadow-black/60">
          <span className="min-w-0 flex-1">
            <span className="block text-[12px] font-semibold text-[#F2F4F8]">{picked.length} selected</span>
            <button type="button" onClick={() => setSel(new Set())} className="text-[9.5px] text-[#8B93A7]">Clear</button>
            {error && <span className="block text-[9.5px] text-[#F87171]">{error}</span>}
          </span>
          {picked.length === 1 && picked[0].status === "AWAITING_PICKUP" && (
            <Link href={`/vendor-portal/consignments?edit=${picked[0].id}`} aria-label="Edit" className="flex h-10 items-center gap-1.5 rounded-[11px] border border-[#2A3245] px-3 text-[10.5px] font-semibold text-[#D9B55A]">
              <Ico d="M4 20h4L19 9l-4-4L4 16z" s={13} /> Edit
            </Link>
          )}
          <button type="button" onClick={removeSelected} aria-label="Delete selected" className="flex h-10 items-center gap-1.5 rounded-[11px] border border-[#5A2A2E] px-3 text-[10.5px] font-semibold text-[#F87171]">
            <Ico d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" s={13} /> Delete
          </button>
          <button type="button" onClick={() => print(picked.map((b) => b.id))} className="vp-press flex h-10 items-center gap-1.5 rounded-[11px] bg-[#D9B55A] px-3 text-[10.5px] font-semibold text-[#0B0F19]">
            <Ico d={PRINT} s={13} /> Print
          </button>
        </div>
      )}
      {picked.length > 0 && <div className="h-16" />}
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

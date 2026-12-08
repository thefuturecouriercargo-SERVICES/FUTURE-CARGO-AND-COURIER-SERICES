"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { apiFetch } from "@/lib/api";
import { peek, keep } from "@/lib/vendorCache";
import VendorSkeleton from "@/components/VendorSkeleton";
import { fmtNumber, fmtDateLong } from "@/lib/format";
import { VendorAuthProvider, useVendorAuth } from "@/context/VendorAuthContext";
import VendorShell from "@/components/VendorShell";
import { useLiveRefresh } from "@/lib/useLiveRefresh";
import { OrderBookingDetails } from "@/types";
import Link from "next/link";
import { createPortal } from "react-dom";
import VendorDashboard, { type WeekDay } from "@/components/VendorDashboard";
import DeliveryStatusRing from "@/components/charts/DeliveryStatusRing";
import { DailyData, VendorCardItem, VendorOrderCard, addDays, dayItems, dubaiToday, useCountUp } from "@/components/VendorCards";

interface SearchResponse {
  orders: {
    id: string;
    cnNo: number;
    status: string;
    total: number;
    emirate: string;
    remarks?: string | null;
    resolvedAt?: string | null;
    createdAt?: string | null;
    booking?: OrderBookingDetails | null;
    employee?: { name: string; isAgent?: boolean } | null;
  }[];
  bookings?: (OrderBookingDetails & { id: string; cnNo: number; status: string; rejectReason?: string | null; createdAt: string })[];
}

const hhmm = (iso?: string | null) => (iso ? new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Dubai" }) : "");

function Tile({ label, value, color, delay }: { label: string; value: number; color: string; delay: number }) {
  const v = useCountUp(value);
  return (
    <div className="vp-in rounded-[14px] bg-[#131927] px-4 py-2.5 lg:px-5 lg:py-4" style={{ animationDelay: `${delay}s` }}>
      <div className="text-[11px] text-[#8B93A7]">{label}</div>
      <div className="mt-0.5 text-[19px] font-semibold tabular-nums lg:mt-1 lg:text-[26px]" style={{ color }}>
        {fmtNumber(v)}
      </div>
    </div>
  );
}

function StatusChart({ pending, delivered, cancelled }: { pending: number; delivered: number; cancelled: number }) {
  const total = pending + delivered + cancelled;
  const [grow, setGrow] = useState(0);
  useEffect(() => {
    const t = setTimeout(() => setGrow(1), 120);
    return () => clearTimeout(t);
  }, []);
  // Small bounce on the Delivered count whenever a new delivery comes in.
  const prev = useRef(delivered);
  const [bump, setBump] = useState(0);
  useEffect(() => {
    if (delivered > prev.current) setBump((b) => b + 1);
    prev.current = delivered;
  }, [delivered]);

  const C = 2 * Math.PI * 52;
  const gap = 2;
  const seg = (n: number) => (total ? Math.max(0, (n / total) * C * grow - (n > 0 ? gap : 0)) : 0);
  const startP = total ? (delivered / total) * C * grow : 0;
  const startC = total ? ((delivered + pending) / total) * C * grow : 0;
  const pct = (n: number) => (total ? `${Math.round((n / total) * 100)}%` : "0%");
  const t = useCountUp(total);
  const p = useCountUp(pending);
  const d = useCountUp(delivered);
  const c = useCountUp(cancelled);
  const ring = { transition: "stroke-dasharray .7s cubic-bezier(.2,.7,.2,1), stroke-dashoffset .7s cubic-bezier(.2,.7,.2,1)" };
  const rows = [
    { label: "Pending", val: p, pct: pct(pending), color: "#F5B942", br: "vp-br1" },
    { label: "Delivered", val: d, pct: pct(delivered), color: "#34D399", br: "vp-br2", bump: true },
    { label: "Cancelled", val: c, pct: pct(cancelled), color: "#F87171", br: "vp-br3" },
  ];

  return (
    <section className="vp-in mt-3 rounded-[18px] border border-[#1F2636] bg-[#131927] px-4 py-3 lg:px-5 lg:py-4" style={{ animationDelay: ".5s" }}>
      <div className="flex items-center gap-2">
        <span className="text-[14px] font-bold tracking-wide text-[#F2F4F8]">Delivery status</span>
        <span className="flex h-[22px] items-center gap-1.5 rounded-full bg-[#10291E] px-2 text-[10px] font-semibold text-[#34D399]">
          <span className="vp-pulse h-1.5 w-1.5 rounded-full bg-[#34D399]" />
          Live
        </span>
      </div>
      <div className="mt-2 flex items-center gap-4">
        <div className="relative h-[112px] w-[112px] shrink-0 lg:h-[150px] lg:w-[150px]">
          <svg width="100%" height="100%" viewBox="0 0 132 132" role="img" aria-label={`${delivered} of ${total} delivered`}>
            <circle cx="66" cy="66" r="52" fill="none" stroke="#1F2636" strokeWidth="16" />
            <circle className="vp-br2" cx="66" cy="66" r="52" fill="none" stroke="#34D399" strokeWidth="16" strokeDasharray={`${seg(delivered)} ${C}`} transform="rotate(-90 66 66)" style={ring} />
            <circle className="vp-br1" cx="66" cy="66" r="52" fill="none" stroke="#F5B942" strokeWidth="16" strokeDasharray={`${seg(pending)} ${C}`} strokeDashoffset={-startP} transform="rotate(-90 66 66)" style={ring} />
            <circle className="vp-br3" cx="66" cy="66" r="52" fill="none" stroke="#F87171" strokeWidth="16" strokeDasharray={`${seg(cancelled)} ${C}`} strokeDashoffset={-startC} transform="rotate(-90 66 66)" style={ring} />
          </svg>
          <div className="absolute inset-0 flex flex-col items-center justify-center">
            <div className="text-[24px] font-bold leading-none text-[#F2F4F8] lg:text-[32px]">{fmtNumber(t)}</div>
            <div className="mt-1 text-[9px] tracking-widest text-[#8B93A7]">Total</div>
          </div>
        </div>
        <div className="min-w-0 flex-1">
          {rows.map((r, i) => (
            <div key={r.label} className={`flex items-center gap-2.5 py-1.5 lg:py-3 ${i ? "border-t border-[#1F2636]" : ""}`}>
              <span className={`${r.br} h-2.5 w-2.5 shrink-0 rounded-[3px]`} style={{ background: r.color }} />
              <span className="flex-1 text-[11px] tracking-wide text-[#B7BECC]">{r.label}</span>
              <span key={r.bump ? bump : 0} className={`${r.bump && bump ? "vp-bump" : ""} text-[15px] font-semibold tabular-nums`} style={{ color: r.color }}>
                {fmtNumber(r.val)}
              </span>
              <span className="w-9 text-right text-[10px] text-[#8B93A7]">{r.pct}</span>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}



/** Last 7 days as small boxes: delivered count; fill = green delivered, light red cancelled, gold pending. */
function WeekBoxes({ days, selected, onPick }: { days: WeekDay[]; selected?: string; onPick?: (d: string) => void }) {
  const today = dubaiToday();
  return (
    <div className="mt-2.5 flex gap-[5px]" aria-label="Last 7 days">
      {days.map((d, i) => {
        const n = d.delivered + d.pending + d.cancelled;
        const pc = (v: number) => (n ? (v / n) * 100 : 0);
        const isToday = d.date === today;
        const label = isToday ? "Today" : new Date(`${d.date}T00:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", timeZone: "UTC" });
        const isSel = d.date === (selected ?? today);
        return (
          <button
            type="button"
            key={d.date}
            onClick={() => onPick?.(d.date)}
            aria-pressed={isSel}
            title={`${d.delivered} delivered · ${d.pending} pending · ${d.cancelled} cancelled`}
            className={`vp-in relative h-[50px] flex-1 overflow-hidden rounded-[10px] border bg-[#0F1420] text-left transition hover:border-[#D9B55A88] lg:h-[68px] ${isSel ? `${isToday ? "vp-today " : ""}border-[#D9B55A]` : "border-[#1F2636]"}`}
            style={{ animationDelay: `${0.6 + i * 0.05}s` }}
          >
            {n > 0 && (
              <div className="absolute inset-0 flex flex-col-reverse">
                <div className="vp-grow bg-[#34D399]/25" style={{ height: `${pc(d.delivered)}%`, animationDelay: `${0.8 + i * 0.06}s` }} />
                {d.cancelled > 0 && <div className="vp-grow bg-[#F87171]/35" style={{ height: `${pc(d.cancelled)}%`, animationDelay: `${1.2 + i * 0.06}s` }} />}
                <div className="vp-in bg-[#F5B942]/15" style={{ height: `${pc(d.pending)}%`, animationDelay: `${1.3 + i * 0.06}s` }} />
              </div>
            )}
            <div className="relative flex h-full flex-col items-center justify-center gap-0.5">
              <span className={`text-[8px] lg:text-[10px] ${isSel ? "text-[#D9B55A]" : "text-[#B7BECC]"}`}>{label}</span>
              <span className="text-[15px] font-bold tabular-nums text-[#F2F4F8] lg:text-[20px]">{d.delivered}</span>
            </div>
          </button>
        );
      })}
    </div>
  );
}


/** Phone: renders in place. Desktop: moves its content into the centre of the header. */
function HeaderSlot({ children }: { children: React.ReactNode }) {
  const [target, setTarget] = useState<HTMLElement | null>(null);
  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1024px)");
    const sync = () => setTarget(mq.matches ? document.getElementById("vp-header-center") : null);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);
  return target ? createPortal(children, target) : <>{children}</>;
}

function Home() {
  const { vendor } = useVendorAuth();
  const [day, setDay] = useState(dubaiToday());
  const [data, setData] = useState<DailyData | null>(() => peek<DailyData>(`daily:${dubaiToday()}`));
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<VendorCardItem[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [week, setWeek] = useState<WeekDay[] | null>(() => peek<WeekDay[]>(`week:${dubaiToday()}`));
  const todayItems = data ? dayItems(data).reverse() : [];

  const load = useCallback(async () => {
    const t = dubaiToday();
    const [dd, wk] = await Promise.all([
      apiFetch<DailyData>("/vendor-portal/daily", { query: { date: day } }),
      apiFetch<{ days: WeekDay[] }>("/vendor-portal/week", { query: { date: t } }).catch(() => null),
    ]);
    setData(keep(`daily:${day}`, dd));
    if (wk) setWeek(keep(`week:${t}`, wk.days));
  }, [day]);
  const pickDay = (d: string) => {
    setData(peek<DailyData>(`daily:${d}`));
    setDay(d);
  };
  useLiveRefresh(load);
  useEffect(() => {
    if (vendor) load();
  }, [vendor, load]);

  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) {
      setHits(null);
      return;
    }
    setSearching(true);
    const t = setTimeout(async () => {
      try {
        const r = await apiFetch<SearchResponse>("/vendor-portal/search", { query: { q: term } });
        const waiting: VendorCardItem[] = (r.bookings ?? []).map((b) => ({
          key: `sb-${b.id}`,
          cnNo: b.cnNo,
          name: b.customerName,
          emirate: b.emirate,
          amount: b.codAmount,
          prepaid: b.codAmount === 0,
          status: b.status,
          note: b.rejectReason,
          booking: b,
          track: true,
          holder: null,
          enteredAt: b.createdAt,
          vendorName: vendor?.name,
          when: b.status === "REJECTED" ? "Rejected" : `Entered ${hhmm(b.createdAt)}`,
        }));
        const list: VendorCardItem[] = [
          ...waiting,
          ...r.orders.map((o) => ({
            key: `s-${o.id}`,
            cnNo: o.cnNo,
            name: o.booking?.customerName ?? "",
            emirate: o.emirate,
            amount: o.total,
            prepaid: o.total === 0 && !!o.booking,
            status: o.status,
            note: o.remarks,
            booking: o.booking,
            track: true,
            holder: o.employee ?? null,
            enteredAt: o.createdAt,
            resolvedAt: o.resolvedAt,
            vendorName: vendor?.name,
            when:
              o.status === "DELIVERED" ? `Delivered ${hhmm(o.resolvedAt)}`.trim() : o.status === "CANCELLED" ? `Cancelled ${hhmm(o.resolvedAt)}`.trim() : "On the way",
          })),
        ];
        setHits(list);
        if (list.length === 1) setOpenKey(list[0].key);
      } catch {
        setHits([]);
      } finally {
        setSearching(false);
      }
    }, 350);
    return () => clearTimeout(t);
  }, [q]);

  const s = data?.summary;
  // Carry-forward: Total = pending carried into the day + that day's new parcels;
  // Out for delivery = Total − Delivered − Cancelled (pending at the day's end).
  const live = s
    ? {
        out: s.outNow ?? s.pending,
        delivered: s.liveDelivered ?? s.delivered,
        cancelled: s.liveCancelled ?? s.cancelled,
        amount: s.liveDeliveredAmount ?? s.deliveredAmount,
      }
    : null;
  // Desktop dashboard, live flow and status ring use the same carry-forward numbers
  // as the phone tiles and the Orders page (On the way includes earlier days' pending).
  const liveSummary = s && live
    ? { ...s, total: live.out + live.delivered + live.cancelled, pending: live.out, delivered: live.delivered, cancelled: live.cancelled, deliveredAmount: live.amount }
    : null;
  const tiles =
    s && live
      ? [
          { label: "Total", value: live.out + live.delivered + live.cancelled, color: "#F2F4F8" },
          { label: "Delivered", value: live.delivered, color: "#34D399" },
          { label: "Out for delivery", value: live.out, color: "#D9B55A" },
          { label: "Cancelled", value: live.cancelled, color: "#F87171" },
          { label: "Awaiting pickup", value: s.awaitingPickup, color: "#F2F4F8" },
          { label: "Delivered (AED)", value: live.amount, color: "#34D399" },
        ]
      : [];

  return (
    <div className="relative mx-auto max-w-xl lg:max-w-none">
      <HeaderSlot>
        <div className="relative">
      <label className="vp-search vp-in flex h-[50px] items-center lg:h-[44px] gap-2.5 rounded-[14px] border-[1.5px] border-[#D9B55A] bg-[#131927] px-4 text-[#D9B55A] transition">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
          <circle cx="11" cy="11" r="7" />
          <path d="M20 20l-3.5-3.5" />
        </svg>
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search CN no., name or phone"
          className="min-w-0 flex-1 border-0 bg-transparent text-[14px] text-[#F2F4F8] outline-none placeholder:text-[#8B93A7]"
          aria-label="Search consignments"
        />
        {q && (
          <button type="button" aria-label="Clear search" onClick={() => setQ("")} className="text-[#8B93A7]">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        )}
      </label>

      {q.trim().length >= 2 && (
        <div className="absolute inset-x-0 top-[58px] z-40 max-h-[62vh] lg:top-[52px] lg:max-h-[75vh] space-y-2 overflow-y-auto overscroll-contain rounded-2xl border border-[#1F2636] bg-[#0F1420] p-2 shadow-2xl shadow-black/60">
          {searching && <p className="p-2 text-sm text-[#8B93A7]">Searching…</p>}
          {!searching && hits && hits.length === 0 && <p className="p-2 text-sm text-[#8B93A7]">Nothing found for “{q.trim()}”.</p>}
          {hits?.map((h, i) => (
            <VendorOrderCard key={h.key} item={h} open={openKey === h.key} onToggle={() => setOpenKey(openKey === h.key ? null : h.key)} vendorName={vendor?.name} delay={i * 0.04} />
          ))}
        </div>
      )}

        </div>
      </HeaderSlot>

      <div className="vp-in mt-4 flex items-center justify-between lg:mt-0" style={{ animationDelay: ".08s" }}>
        <h1 className="text-[18px] font-semibold text-[#F2F4F8]">{day === dubaiToday() ? "Today" : "Day view"}</h1>
        <div className="flex items-center gap-1.5">
          <button type="button" aria-label="Previous day" onClick={() => pickDay(addDays(day, -1))} className="flex h-8 w-8 items-center justify-center rounded-[9px] border border-[#1F2636] bg-[#131927] text-[#F2F4F8]">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden><path d="M15 18l-6-6 6-6" /></svg>
          </button>
          <label className="relative flex h-8 items-center rounded-[9px] border border-[#D9B55A66] bg-[#131927] px-2.5 text-[11px] font-semibold text-[#F2F4F8]">
            {fmtDateLong(day)}
            <input type="date" value={day} max={dubaiToday()} onChange={(e) => e.target.value && pickDay(e.target.value)} className="absolute inset-0 opacity-0" aria-label="Pick a day" />
          </label>
          <button type="button" aria-label="Next day" disabled={day >= dubaiToday()} onClick={() => pickDay(addDays(day, 1))} className="flex h-8 w-8 items-center justify-center rounded-[9px] border border-[#1F2636] bg-[#131927] text-[#F2F4F8] disabled:opacity-30">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden><path d="M9 6l6 6-6 6" /></svg>
          </button>
          {day !== dubaiToday() && (
            <button type="button" onClick={() => pickDay(dubaiToday())} className="h-8 rounded-[9px] bg-[#D9B55A] px-2.5 text-[10.5px] font-semibold text-[#0B0F19]">
              Today
            </button>
          )}
        </div>
      </div>

      {!data ? (
        <div className="mt-3"><VendorSkeleton rows={6} tiles /></div>
      ) : (
        <>
          {/* Phone */}
          <div className="lg:hidden">
            <div className="mt-2.5 grid grid-cols-2 gap-2">
              {tiles.map((t, i) => (
                <Tile key={t.label} label={t.label} value={t.value} color={t.color} delay={0.14 + i * 0.06} />
              ))}
            </div>
            <StatusChart pending={live!.out} delivered={live!.delivered} cancelled={live!.cancelled} />
            {week && <WeekBoxes days={week} selected={day} onPick={pickDay} />}
          </div>

          {/* Desktop: big dashboard like the admin one */}
          <div className="hidden lg:block">
            <VendorDashboard summary={liveSummary!} week={day === dubaiToday() ? week : null} />
            <div className="grid grid-cols-3 items-stretch gap-5">
              <div className="col-span-2 flex flex-col gap-5">
                {week && (
                  <section className="rounded-2xl border border-line bg-white p-5">
                    <h2 className="mb-3 font-display text-[16px] font-semibold text-navy">Last 7 days · delivered</h2>
                    <WeekBoxes days={week} selected={day} onPick={pickDay} />
                  </section>
                )}
                <section className="rounded-2xl border border-line bg-white p-5">
                  <div className="mb-3 flex items-baseline justify-between">
                    <h2 className="font-display text-[16px] font-semibold text-navy">{day === dubaiToday() ? "Today\u2019s orders" : `Orders · ${fmtDateLong(day)}`}</h2>
                    <Link href="/vendor-portal/orders" className="text-[12px] font-semibold text-[#D9B55A]">See all {todayItems.length} ›</Link>
                  </div>
                  {todayItems.length === 0 ? (
                    <p className="rounded-[14px] border border-dashed border-[#1F2636] py-8 text-center text-[12px] text-[#8B93A7]">No orders yet today.</p>
                  ) : (
                    <div className="grid grid-cols-2 items-start gap-2.5 xl:grid-cols-3 [&>div]:border [&>div]:border-[#1F2636] [&>div]:!bg-[#0F1420]">
                      {todayItems.slice(0, 12).map((it, i) => (
                        <VendorOrderCard key={it.key} item={it} open={openKey === it.key} onToggle={() => setOpenKey(openKey === it.key ? null : it.key)} vendorName={vendor?.name} delay={0.7 + i * 0.04} />
                      ))}
                    </div>
                  )}
                </section>
              </div>
              <section className="flex flex-col rounded-2xl border border-line bg-white p-5">
                <h2 className="mb-4 border-b border-line pb-2.5 font-display text-[16px] font-semibold text-navy">Delivery status</h2>
                <div className="flex flex-1 flex-col justify-center">
                <DeliveryStatusRing pending={liveSummary!.pending} delivered={liveSummary!.delivered} transferred={0} cancelled={liveSummary!.cancelled} hideTransfer />
                </div>
              </section>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

export default function VendorHomePage() {
  return (
    <VendorAuthProvider>
      <VendorShell>
        <Home />
      </VendorShell>
    </VendorAuthProvider>
  );
}

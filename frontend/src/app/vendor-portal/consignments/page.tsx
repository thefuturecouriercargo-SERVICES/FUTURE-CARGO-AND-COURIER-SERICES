"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { apiFetch } from "@/lib/api";
import { fmtNumber } from "@/lib/format";
import { VendorAuthProvider, useVendorAuth } from "@/context/VendorAuthContext";
import VendorShell from "@/components/VendorShell";
import VendorQuickForm from "@/components/VendorQuickForm";
import PhotoBulkEntry from "@/components/PhotoBulkEntry";
import { Booking, BookingInput } from "@/types";
import { useLiveRefresh } from "@/lib/useLiveRefresh";
import { peek, keep } from "@/lib/vendorCache";

const dubaiDay = (iso: string) => new Date(iso).toLocaleDateString("en-CA", { timeZone: "Asia/Dubai" });

/** New consignment — one screen: form, then the gold "Saved today" bar that opens the saved list. */
function NewConsignment() {
  const { vendor } = useVendorAuth();
  const router = useRouter();
  const [bookings, setBookings] = useState<Booking[]>(() => peek<Booking[]>("bookings") ?? []);
  const [editing, setEditing] = useState<Booking | null>(null);
  const [showPhotos, setShowPhotos] = useState(false);
  const [saved, setSaved] = useState<{ b: Booking; k: number } | null>(null);
  const [stop, setStop] = useState<{ active: boolean; stoppedAt: string | null }>({ active: false, stoppedAt: null });

  const load = useCallback(async () => {
    const res = await apiFetch<{ bookings: Booking[] }>("/vendor-portal/bookings");
    setBookings(keep("bookings", res.bookings));
    return res.bookings;
  }, []);
  useLiveRefresh(load);

  useEffect(() => {
    if (!vendor) return;
    apiFetch<{ active: boolean; stoppedAt: string | null }>("/vendor-portal/orders-stop").then(setStop).catch(() => {});
    load().then((list) => {
      // Opened from the saved list with ?edit=<id> → load that consignment into the form.
      const id = new URLSearchParams(window.location.search).get("edit");
      const b = id && list.find((x) => x.id === id);
      if (b && b.status === "AWAITING_PICKUP" && !b.labelPrintedAt) setEditing(b); // only before printing
    });
  }, [vendor, load]);

  // Saved message disappears by itself.
  useEffect(() => {
    if (!saved) return;
    const t = setTimeout(() => setSaved(null), 3200);
    return () => clearTimeout(t);
  }, [saved]);

  const today = dubaiDay(new Date().toISOString());
  const todays = useMemo(() => bookings.filter((b) => dubaiDay(b.createdAt) === today), [bookings, today]);
  const total = todays.reduce((s, b) => s + b.codAmount, 0);

  async function save(input: BookingInput) {
    if (editing) {
      const b = await apiFetch<Booking>(`/vendor-portal/bookings/${editing.id}`, { method: "PUT", body: input });
      setEditing(null);
      router.replace("/vendor-portal/consignments");
      setSaved({ b, k: Date.now() });
    } else {
      const b = await apiFetch<Booking>("/vendor-portal/bookings", { method: "POST", body: input });
      setSaved({ b, k: Date.now() });
    }
    await load();
  }

  async function toggleStop(on: boolean) {
    if (on && !window.confirm("Stop taking orders for today?\n\nOrders from now on will show in tomorrow's list.")) return;
    try {
      setStop(await apiFetch("/vendor-portal/orders-stop", { method: "POST", body: { stop: on } }));
    } catch (err) {
      alert(err instanceof Error ? err.message : "Could not change it");
    }
  }

  const roll = saved ? (saved.k % 2 ? "vp-roll-a" : "vp-roll-b") : "";

  return (
    <div className="mx-auto flex max-w-xl flex-col gap-3 lg:max-w-2xl lg:pt-2">
      <div className="flex items-center justify-between">
        <h1 className="text-[18px] font-semibold text-[#F2F4F8]">{editing ? "Edit consignment" : "New consignment"}</h1>
        {stop.active ? (
          <button type="button" onClick={() => toggleStop(false)} className="flex h-8 items-center gap-1.5 rounded-[9px] border border-[#D9B55A] px-2.5 text-[10px] font-semibold text-[#D9B55A]">
            Resume today
          </button>
        ) : (
          <button type="button" onClick={() => toggleStop(true)} className="flex h-8 items-center gap-1.5 rounded-[9px] border border-[#5A2A2E] px-2.5 text-[10px] font-semibold text-[#F87171]">
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" aria-hidden><path d="M6 6h12v12H6z" /></svg>
            Stop today
          </button>
        )}
      </div>
      {stop.active && stop.stoppedAt && (
        <p className="-mt-1 text-[10px] text-[#D9B55A]">
          Stopped at {new Date(stop.stoppedAt).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Dubai" })} — new orders go to tomorrow. Starts again after midnight.
        </p>
      )}

      <VendorQuickForm
        editing={editing}
        onSubmit={save}
        onCancelEdit={() => {
          setEditing(null);
          router.replace("/vendor-portal/consignments");
        }}
        onPhotos={() => setShowPhotos(true)}
      />

      <Link
        href="/vendor-portal/consignments/saved"
        className="vp-press mt-1 flex h-[58px] items-center gap-3 rounded-[14px] border-[1.5px] border-[#D9B55A] bg-[#131927] px-4 text-[#F2F4F8]"
      >
        <span className="inline-block h-[30px] overflow-hidden">
          <span key={saved?.k ?? 0} className={`block text-[24px] font-bold leading-[30px] text-[#D9B55A] tabular-nums ${roll}`}>{todays.length}</span>
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-[11px] font-semibold">Saved today</span>
          <span className="mt-0.5 block text-[9.5px] text-[#8B93A7]">AED {fmtNumber(total)} · tap to see all</span>
        </span>
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden><path d="M9 6l6 6-6 6" /></svg>
      </Link>

      {/* "Saved" message — rises above the bar, then goes */}
      {saved && (
        <div key={saved.k} className="vp-toast pointer-events-none fixed inset-x-4 bottom-[calc(env(safe-area-inset-bottom)+76px)] z-40 lg:bottom-6 lg:left-[calc(15rem+1rem)] mx-auto flex h-12 max-w-xl items-center gap-2.5 rounded-[14px] border border-[#34D39966] bg-[#10291E] px-3.5 text-[12px] font-semibold text-[#34D399]">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path className="vp-draw" d="M5 12l5 5 9-10" />
          </svg>
          <span className="flex-1">Saved · CN {saved.b.cnNo}</span>
          <span className="max-w-[45%] truncate text-[10px] text-[#8B93A7]">{saved.b.customerName}</span>
        </div>
      )}

      {showPhotos && vendor && (
        <div className="fixed inset-0 z-50 overflow-y-auto bg-[#0B0F19] p-4 pt-[calc(env(safe-area-inset-top)+16px)]">
          <div className="mx-auto max-w-3xl">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-[16px] font-semibold text-[#F2F4F8]">Enter orders from photos</h2>
              <button type="button" onClick={() => setShowPhotos(false)} className="h-9 rounded-[10px] border border-[#2A3245] px-3 text-[11px] text-[#F2F4F8]">
                Close
              </button>
            </div>
            <PhotoBulkEntry
              mode="vendor"
              vendorName={vendor.name}
              onSaved={load}
              onPrint={(ids) => ids.length && router.push(`/vendor-portal/labels?ids=${ids.join(",")}`)}
            />
          </div>
        </div>
      )}
    </div>
  );
}

export default function VendorConsignmentsPage() {
  return (
    <VendorAuthProvider>
      <VendorShell>
        <NewConsignment />
      </VendorShell>
    </VendorAuthProvider>
  );
}

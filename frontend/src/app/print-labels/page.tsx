"use client";

import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import AuthGate from "@/components/AuthGate";
import LabelSheet from "@/components/LabelSheet";
import { apiFetch } from "@/lib/api";
import { Booking } from "@/types";
import { readOrderLabels } from "@/lib/orderLabels";

// EW labels (read from photos of handwritten slips) print in bill-number order, so
// staff can stick them slip by slip. Other vendors keep the order they were picked in.
const isEw = (b: Booking) => /^EW$/i.test(b.vendor?.name?.trim() ?? "");
const billKey = (b: Booking) => (b.vendorRef ?? "").trim();
function compareBill(a: Booking, b: Booking) {
  const ra = billKey(a), rb = billKey(b);
  if (!ra || !rb) return ra ? -1 : rb ? 1 : 0; // no bill number → at the end
  return ra.localeCompare(rb, undefined, { numeric: true, sensitivity: "base" });
}
function sortForPrint(list: Booking[]): Booking[] {
  const ew = list.filter(isEw);
  if (ew.length < 2) return list;
  const sortedEw = ew.map((b, i) => ({ b, i })).sort((x, y) => compareBill(x.b, y.b) || x.i - y.i).map((x) => x.b);
  // EW labels together, in bill order, where the first EW label was.
  const first = list.findIndex(isEw);
  const rest = list.filter((b) => !isEw(b));
  return [...rest.slice(0, first), ...sortedEw, ...rest.slice(first)];
}

// Office label printing — outside the admin layout so the page is just the labels.
function Labels() {
  const params = useSearchParams();
  const ids = params.get("ids") ?? "";
  const fromOrders = params.get("from") === "orders";
  const [bookings, setBookings] = useState<Booking[] | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    // Reprint from Daily Entry (⋯ → Print label): labels built from the consignments, nothing marked.
    if (fromOrders) {
      setBookings(readOrderLabels());
      return;
    }
    if (!ids) return;
    apiFetch<{ bookings: Booking[] }>("/bookings", { query: { ids } })
      .then((r) => {
        const order = ids.split(",");
        setBookings(sortForPrint([...r.bookings].sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id))));
      })
      .catch((e) => setError(e instanceof Error ? e.message : "Could not load labels"));
  }, [ids, fromOrders]);

  if (error) return <p className="p-6 text-cancelled">{error}</p>;
  if (!bookings) return <p className="p-6 text-ink-soft">Loading labels…</p>;

  if (fromOrders) return <LabelSheet bookings={bookings} backHref="/orders" />;

  return (
    <LabelSheet
      bookings={bookings}
      backHref="/awaiting-pickup"
      onPrinted={(printed) => {
        apiFetch<{ website?: { marked: number; failed: number; error?: string } }>("/bookings/mark-printed", { method: "POST", body: { ids: printed } })
          .then((r: { website?: { marked: number; failed: number; error?: string } }) => {
          if (r?.website?.failed) alert(`Labels printed. ${r.website.failed} website order(s) could not be marked "Completed" on the website — please mark them there.\n\n${r.website.error ?? ""}`);
        })
          .catch(() => {});
      }}
    />
  );
}

export default function PrintLabelsPage() {
  return (
    <AuthGate allow={["SUPER_ADMIN", "MANAGER"]}>
      <Suspense fallback={<p className="p-6 text-ink-soft">Loading…</p>}>
        <Labels />
      </Suspense>
    </AuthGate>
  );
}

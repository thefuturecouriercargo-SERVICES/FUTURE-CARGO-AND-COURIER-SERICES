"use client";

import KpiCard, { ACCENTS } from "@/components/KpiCard";
import KpiFocusRow from "@/components/KpiFocusRow";
import LiveFlowPanel from "@/components/LiveFlowPanel";
import { DailyData } from "@/components/VendorCards";

export interface WeekDay {
  date: string;
  delivered: number;
  pending: number;
  cancelled: number;
  total?: number;
  deliveredAmount?: number;
  deliveryCharge?: number;
}

/**
 * Vendor Home on a computer: the admin-style dashboard — KPI boxes that slide
 * into focus (with "vs yesterday" and a 7-day line) and the Live Flow panel.
 * Transfer never shows (vendors see it as pending).
 */
export default function VendorDashboard({ summary, week }: { summary: DailyData["summary"]; week: WeekDay[] | null }) {
  const days = week ?? [];
  const series = (f: (d: WeekDay) => number) => (days.length >= 2 ? days.map(f) : undefined);
  const diff = (f: (d: WeekDay) => number) => (days.length >= 2 ? f(days[days.length - 1]) - f(days[days.length - 2]) : null);
  const total = summary.total;
  const pct = (n: number) => (total ? `${Math.round((n / total) * 100)}% of consignments` : "—");
  const sales = summary.deliveredAmount;
  const dl = summary.deliveryCharge;

  return (
    <>
      <KpiFocusRow
        gridClassName="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-3"
        items={[
          { key: "Delivered AED", color: ACCENTS.gold, node: <KpiCard label="Delivered (AED)" value={sales} unit="AED" accent="gold" sub="Delivered value" delta={diff((d) => d.deliveredAmount ?? 0)} spark={series((d) => d.deliveredAmount ?? 0)} /> },
          { key: "DL charge", color: ACCENTS.violet, node: <KpiCard label="DL charge" value={dl} unit="AED" accent="violet" sub={sales > 0 ? `${((dl / sales) * 100).toFixed(1)}% of delivered` : "—"} delta={diff((d) => d.deliveryCharge ?? 0)} upIsGood={false} spark={series((d) => d.deliveryCharge ?? 0)} /> },
          { key: "Delivered", color: ACCENTS.delivered, node: <KpiCard label="Delivered" value={summary.delivered} accent="delivered" sub={pct(summary.delivered)} delta={diff((d) => d.delivered)} spark={series((d) => d.delivered)} /> },
          { key: "Pending", color: ACCENTS.pending, node: <KpiCard label="Out for delivery" value={summary.pending} accent="pending" sub={pct(summary.pending)} spark={series((d) => d.pending)} /> },
          { key: "Cancelled", color: ACCENTS.cancelled, node: <KpiCard label="Cancelled" value={summary.cancelled} accent="cancelled" sub={pct(summary.cancelled)} delta={diff((d) => d.cancelled)} upIsGood={false} spark={series((d) => d.cancelled)} /> },
          { key: "Awaiting", color: ACCENTS.neutral, node: <KpiCard label="Awaiting pickup" value={summary.awaitingPickup} accent="neutral" sub="Not picked up yet" /> },
          { key: "Total", color: ACCENTS.neutral, node: <KpiCard label="Total consignments" value={total} accent="neutral" sub="All statuses" delta={diff((d) => d.total ?? 0)} spark={series((d) => d.total ?? 0)} /> },
        ]}
      />
      <LiveFlowPanel pending={summary.pending} transferred={0} delivered={summary.delivered} cancelled={summary.cancelled} totalConsignments={total} hideTransfer />
    </>
  );
}

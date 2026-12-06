"use client";

import { useCallback, useEffect, useState } from "react";
import { apiFetch } from "@/lib/api";
import { saveBlob } from "@/lib/savePdf";
import { todayStr } from "@/lib/format";

interface Parcel {
  cnNo: number;
  vendor: string;
  vendorRef: string | null;
  customerName: string;
  address: string;
  area: string;
  codAmount: number;
}
interface Day {
  day: string;
  inspired: number;
  escalo: number;
  total: number;
  list: Parcel[];
}
interface MonthData {
  month: string;
  areas: string[];
  days: Day[];
}

const fmtDay = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" }).toUpperCase();
const fmtWeekday = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", timeZone: "UTC" }).toUpperCase();
const fmtMonth = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "short", year: "numeric", timeZone: "UTC" }).toUpperCase();
const shiftMonth = (m: string, n: number) => {
  const [y, mo] = m.split("-").map(Number);
  const d = new Date(Date.UTC(y, mo - 1 + n, 1));
  return d.toISOString().slice(0, 7);
};
const SHORT: Record<string, string> = {
  "UMM AL QUWAIN": "UAQ",
  FUJAIRAH: "FUJAIRAH",
  "AL AIN": "AL AIN",
  "RAS AL KHAIMAH": "RAK",
  SAJJA: "SAJJA",
  KALBA: "KALBA",
  "DAMAC HILLS 2": "DAMAC H2",
};
/** jsPDF's built-in font has no Arabic etc. — keep printable ASCII only. */
const safe = (s: string) => s.replace(/[^\x20-\x7E]/g, "").replace(/\s+/g, " ").trim().toUpperCase();

/* ------------------------------------------------------------ PDF ---- */
type RGB = [number, number, number];
const NAVY: RGB = [10, 16, 32];
const GOLD: RGB = [212, 175, 90];
const GOLD_SOFT: RGB = [248, 241, 222];

async function loadLogo(): Promise<string | null> {
  try {
    const blob = await (await fetch("/fc-icon-512.png")).blob();
    return await new Promise((res) => {
      const r = new FileReader();
      r.onload = () => res(typeof r.result === "string" ? r.result : null);
      r.onerror = () => res(null);
      r.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
}

async function newDoc(title: string, sub: string, landscape = false) {
  const [{ jsPDF }, autoTableMod, logo] = await Promise.all([import("jspdf"), import("jspdf-autotable"), loadLogo()]);
  const doc = new jsPDF({ unit: "mm", format: "a4", orientation: landscape ? "landscape" : "portrait" });
  const W = doc.internal.pageSize.getWidth();
  doc.setFillColor(...NAVY);
  doc.rect(0, 0, W, 26, "F");
  doc.setFillColor(...GOLD);
  doc.rect(0, 26, W, 1.2, "F");
  if (logo) doc.addImage(logo, "PNG", 12, 5, 16, 16);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(15);
  doc.setTextColor(...GOLD);
  doc.text(title, logo ? 32 : 14, 13);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(9);
  doc.setTextColor(230, 233, 240);
  doc.text(sub, logo ? 32 : 14, 19.5);
  doc.setFontSize(8);
  doc.text("FUTURE COURIER", W - 14, 13, { align: "right" });
  return { doc, autoTable: autoTableMod.default, W };
}

const head = { fillColor: NAVY, textColor: GOLD, fontStyle: "bold" as const, fontSize: 9 };
const foot = { fillColor: GOLD_SOFT, textColor: NAVY, fontStyle: "bold" as const, fontSize: 9 };

/** One day: area × vendor counts, then the CN list. */
async function dayPdf(d: Day, areas: string[]) {
  const { doc, autoTable } = await newDoc(`OUTSIDE AREAS · ${fmtDay(d.day)}`, `INSPIRED ${d.inspired}  ·  ESCALO ${d.escalo}  ·  TOTAL ${d.total}`);
  const used = areas.filter((a) => d.list.some((p) => p.area === a));
  const n = (a: string, v?: string) => d.list.filter((p) => p.area === a && (!v || p.vendor === v)).length;
  autoTable(doc, {
    startY: 34,
    head: [["AREA", "INSPIRED", "ESCALO", "TOTAL"]],
    body: used.map((a) => [a, n(a, "INSPIRED"), n(a, "ESCALO"), n(a)]),
    foot: [["TOTAL", d.inspired, d.escalo, d.total]],
    headStyles: head,
    footStyles: foot,
    styles: { fontSize: 10, cellPadding: 2.4 },
    columnStyles: { 1: { halign: "center" }, 2: { halign: "center" }, 3: { halign: "center", fontStyle: "bold" } },
    theme: "grid",
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const y = (doc as any).lastAutoTable.finalY + 8;
  autoTable(doc, {
    startY: y,
    head: [["#", "CN NO", "VENDOR", "ORDER", "CUSTOMER", "AREA", "ADDRESS"]],
    body: d.list.map((p, i) => [i + 1, p.cnNo, p.vendor, p.vendorRef ?? "", safe(p.customerName), p.area, safe(p.address)]),
    headStyles: head,
    styles: { fontSize: 7.5, cellPadding: 1.6, overflow: "linebreak" },
    columnStyles: { 0: { cellWidth: 7 }, 1: { cellWidth: 18, fontStyle: "bold" }, 2: { cellWidth: 18 }, 3: { cellWidth: 15 }, 4: { cellWidth: 30 }, 5: { cellWidth: 24 } },
    theme: "grid",
  });
  return { blob: doc.output("blob"), name: `Outside areas ${fmtDay(d.day)}.pdf` };
}

/** Whole month: one row per day, a column per outside area. */
async function monthPdf(data: MonthData) {
  const days = data.days.filter((d) => d.total > 0);
  const total = (f: (d: Day) => number) => data.days.reduce((t, d) => t + f(d), 0);
  const all = total((d) => d.total);
  const { doc, autoTable } = await newDoc(`OUTSIDE AREAS · ${fmtMonth(data.month)}`, `INSPIRED ${total((d) => d.inspired)}  ·  ESCALO ${total((d) => d.escalo)}  ·  TOTAL ${all}`, true);
  const n = (d: Day, a: string) => d.list.filter((p) => p.area === a).length;
  autoTable(doc, {
    startY: 34,
    head: [["DATE", ...data.areas.map((a) => SHORT[a] ?? a), "INSPIRED", "ESCALO", "TOTAL"]],
    body: days.map((d) => [`${fmtDay(d.day)}  ${fmtWeekday(d.day)}`, ...data.areas.map((a) => n(d, a) || "-"), d.inspired, d.escalo, d.total]),
    foot: [["TOTAL", ...data.areas.map((a) => total((d) => n(d, a))), total((d) => d.inspired), total((d) => d.escalo), all]],
    headStyles: { ...head, halign: "center" },
    footStyles: { ...foot, halign: "center" },
    styles: { fontSize: 9, cellPadding: 2, halign: "center" },
    columnStyles: { 0: { halign: "left", cellWidth: 40 }, [data.areas.length + 3]: { fontStyle: "bold" } },
    theme: "grid",
  });
  return { blob: doc.output("blob"), name: `Outside areas ${fmtMonth(data.month)}.pdf` };
}

/** Share sheet (WhatsApp etc.) where the phone supports it, otherwise download. */
async function sharePdf(blob: Blob, name: string) {
  const file = new File([blob], name, { type: "application/pdf" });
  if (typeof navigator !== "undefined" && typeof navigator.share === "function" && (!navigator.canShare || navigator.canShare({ files: [file] }))) {
    try {
      await navigator.share({ files: [file], title: name });
      return;
    } catch (e) {
      if ((e as Error)?.name === "AbortError") return;
    }
  }
  await saveBlob(blob, name);
}

/* ------------------------------------------------------------ UI ----- */
const ShareIcon = ({ className = "" }: { className?: string }) => (
  <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <circle cx="18" cy="5" r="3" />
    <circle cx="6" cy="12" r="3" />
    <circle cx="18" cy="19" r="3" />
    <path d="M8.6 13.5l6.8 4M15.4 6.5l-6.8 4" />
  </svg>
);

export default function OutsideMonthPopup({ startDay, onClose }: { startDay: string; onClose: () => void }) {
  const [month, setMonth] = useState(startDay.slice(0, 7));
  const [data, setData] = useState<MonthData | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    setData(null);
    setData(await apiFetch<MonthData>("/bookings/outside-month", { query: { month } }));
  }, [month]);
  useEffect(() => {
    load().catch(() => undefined);
  }, [load]);

  const share = async (key: string, make: () => Promise<{ blob: Blob; name: string }>) => {
    if (busy) return;
    setBusy(key);
    try {
      const { blob, name } = await make();
      await sharePdf(blob, name);
    } catch {
      alert("COULD NOT MAKE THE PDF. PLEASE TRY AGAIN.");
    } finally {
      setBusy(null);
    }
  };

  const days = data ? [...data.days].reverse() : [];
  const sum = (f: (d: Day) => number) => (data?.days ?? []).reduce((t, d) => t + f(d), 0);
  const monthTotal = sum((d) => d.total);

  return (
    <div className="fixed inset-0 z-[80] flex items-end justify-center bg-black/60 p-3 sm:items-center" onClick={onClose}>
      <div
        role="dialog"
        aria-label="Outside areas by date"
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[88vh] w-full max-w-lg flex-col rounded-2xl border border-line bg-white p-4 shadow-2xl"
        style={{ paddingBottom: "max(16px, env(safe-area-inset-bottom, 0px))" }}
      >
        <div className="mb-3 flex items-center justify-between">
          <div className="font-display text-lg font-semibold uppercase text-navy">Outside areas</div>
          <button type="button" onClick={onClose} className="grid h-9 w-9 place-items-center rounded-full border border-line text-lg" aria-label="Close">
            ×
          </button>
        </div>

        <div className="mb-3 flex items-center gap-2">
          <div className="flex items-center overflow-hidden rounded-lg border border-line">
            <button onClick={() => setMonth(shiftMonth(month, -1))} className="px-3 py-2 text-sm text-ink-soft hover:text-ink" aria-label="Previous month">
              ‹
            </button>
            <span className="min-w-[78px] text-center font-mono text-xs font-semibold">{fmtMonth(month)}</span>
            <button onClick={() => setMonth(shiftMonth(month, 1))} disabled={month >= todayStr().slice(0, 7)} className="px-3 py-2 text-sm text-ink-soft hover:text-ink disabled:opacity-30" aria-label="Next month">
              ›
            </button>
          </div>
          <button
            type="button"
            disabled={!data || !monthTotal || !!busy}
            onClick={() => data && share("ALL", () => monthPdf(data))}
            className="ml-auto flex items-center gap-2 rounded-lg bg-navy px-3 py-2 text-xs font-bold uppercase text-paper disabled:opacity-40"
          >
            <ShareIcon className="h-4 w-4" />
            {busy === "ALL" ? "Making…" : "Share all days"}
          </button>
        </div>

        <div className="mb-1 grid grid-cols-[1fr_52px_52px_52px_40px] items-center px-3 font-mono text-[10px] uppercase tracking-wider text-ink-soft">
          <span>Date</span>
          <span className="text-center">Insp</span>
          <span className="text-center">Esca</span>
          <span className="text-center">Total</span>
          <span />
        </div>
        <div className="-mx-1 flex-1 overflow-y-auto px-1">
          {!data && <div className="py-8 text-center text-xs uppercase text-ink-soft">Loading…</div>}
          {data && !days.length && <div className="py-8 text-center text-xs uppercase text-ink-soft">No days yet</div>}
          {days.map((d) => (
            <div key={d.day} className={`mb-1.5 grid grid-cols-[1fr_52px_52px_52px_40px] items-center rounded-xl border border-line px-3 py-2 ${d.total ? "" : "opacity-45"}`}>
              <div>
                <div className="font-mono text-sm font-bold text-ink">{fmtDay(d.day)}</div>
                <div className="font-mono text-[10px] text-ink-soft">{fmtWeekday(d.day)}</div>
              </div>
              <span className="text-center font-mono text-base font-semibold text-ink">{d.inspired}</span>
              <span className="text-center font-mono text-base font-semibold text-ink">{d.escalo}</span>
              <span className={`text-center font-mono text-base font-bold ${d.total ? "text-cancelled" : "text-ink-soft"}`}>{d.total}</span>
              <button
                type="button"
                disabled={!d.total || !!busy}
                onClick={() => data && share(d.day, () => dayPdf(d, data.areas))}
                className="grid h-9 w-9 place-items-center justify-self-end rounded-lg border border-brass text-brass disabled:border-line disabled:text-ink-soft disabled:opacity-40"
                aria-label={`Share ${fmtDay(d.day)} PDF`}
              >
                {busy === d.day ? <span className="text-[10px]">…</span> : <ShareIcon className="h-4 w-4" />}
              </button>
            </div>
          ))}
        </div>

        {data && monthTotal > 0 && (
          <div className="mt-2 grid grid-cols-[1fr_52px_52px_52px_40px] items-center rounded-xl border border-brass/50 bg-paper-2 px-3 py-2.5 text-ink">
            <span className="font-mono text-xs font-bold uppercase">{fmtMonth(month)} total</span>
            <span className="text-center font-mono font-semibold">{sum((d) => d.inspired)}</span>
            <span className="text-center font-mono font-semibold">{sum((d) => d.escalo)}</span>
            <span className="text-center font-mono font-bold text-brass">{monthTotal}</span>
            <span />
          </div>
        )}
      </div>
    </div>
  );
}

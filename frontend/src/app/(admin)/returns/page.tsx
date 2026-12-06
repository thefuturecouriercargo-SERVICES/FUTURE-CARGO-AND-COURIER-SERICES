"use client";

import Icon from "@/components/Icon";
import { useEffect, useMemo, useRef, useState } from "react";
import { apiFetch } from "@/lib/api";
import { fmtNumber, fmtDate, fmtDateTime, todayStr } from "@/lib/format";
import { saveBlob, savePdf } from "@/lib/savePdf";
import { confirmDialog } from "@/components/ui/Feedback";

interface PickupOrder {
  date: string;
  status: string;
  total: number;
  vendor: string;
  customer: string | null;
  holder: string | null;
  isAgent: boolean;
}
type PickupType = "CANCEL" | "PICKUP";
interface PickupPending {
  cn: string;
  on: string;
  order: PickupOrder;
}
interface PickupReceived extends PickupPending {
  receivedAt: string;
  by: string | null;
}
interface PickupList {
  pending: PickupPending[];
  received: PickupReceived[];
}
interface PickupData {
  start: string;
  cancel: PickupList;
  pickup: PickupList;
}

const PICK_INFO: Record<PickupType, { title: string; on: string; note: string }> = {
  CANCEL: { title: "Cancelled (RTO)", on: "Cancelled", note: "Cancelled in Daily Entry, or RTO on the agent's Excel — parcel comes back to the office." },
  PICKUP: { title: "Pickup delivery", on: "Picked up", note: "Label says PICKUP — collected from the customer, comes back to the office." },
};

/**
 * Parcels to collect back from the agent. One scan bar — the server decides whether the CN
 * is a Cancelled (RTO) parcel or a Pickup delivery, and it lands in that box as Received back.
 */
export default function ReturnsPage() {
  const [data, setData] = useState<PickupData | null>(null);
  const [error, setError] = useState("");
  const [scan, setScan] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  function load() {
    apiFetch<PickupData>("/agent-report/pickup")
      .then((r) => {
        setData(r);
        setError("");
      })
      .catch((e) => setError(e instanceof Error ? e.message : "Could not load pickup list"));
  }
  useEffect(() => {
    load();
    inputRef.current?.focus();
  }, []);
  const [who, setWho] = useState("ALL");
  const [tab, setTab] = useState<PickupType>("CANCEL");

  async function receive(raw: string) {
    const cn = raw.replace(/\D/g, "");
    setScan("");
    if (!cn || busy) return;
    setBusy(true);
    try {
      const r = await apiFetch<{ cn: string; type: PickupType; order: PickupOrder | null }>("/agent-report/pickup/receive", { method: "POST", body: { cn } });
      setMsg({
        ok: true,
        text: `✓ CN ${r.cn} received back — ${r.type === "CANCEL" ? "CANCELLED" : "PICKUP"}${r.order ? ` · ${r.order.vendor}${r.order.customer ? " · " + r.order.customer : ""}` : ""}`,
      });
      setTab(r.type);
      load();
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : "Could not mark received" });
    } finally {
      setBusy(false);
      inputRef.current?.focus();
    }
  }

  // Tick several CNs in the pending list and mark them all received back in one tap.
  async function receiveMany(cns: string[]) {
    if (cns.length === 0 || busy) return;
    if (!(await confirmDialog(`Mark ${cns.length} CN${cns.length > 1 ? "s" : ""} as received back?`))) return;
    setBusy(true);
    let ok = 0;
    const failed: string[] = [];
    for (const cn of cns) {
      try {
        await apiFetch("/agent-report/pickup/receive", { method: "POST", body: { cn } });
        ok++;
      } catch (e) {
        failed.push(`${cn}: ${e instanceof Error ? e.message : "failed"}`);
      }
    }
    setMsg(
      failed.length === 0
        ? { ok: true, text: `✓ ${ok} CN${ok === 1 ? "" : "s"} received back` }
        : { ok: false, text: `${ok} received · ${failed.length} not done — ${failed.join(" | ")}` },
    );
    setBusy(false);
    load();
  }

  async function undo(cn: string, type: PickupType) {
    if (!(await confirmDialog(`Undo "received back" for CN ${cn}? It goes back on the list to receive.`))) return;
    try {
      await apiFetch("/agent-report/pickup/undo", { method: "POST", body: { cn, type } });
      setMsg({ ok: true, text: `CN ${cn} back on the list to receive` });
      load();
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : "Undo failed" });
    }
  }

  const holders = useMemo(() => {
    const m = new Map<string, boolean>();
    for (const l of [data?.cancel, data?.pickup]) for (const r of [...(l?.pending ?? []), ...(l?.received ?? [])]) if (r.order.holder) m.set(r.order.holder, r.order.isAgent);
    return [...m.entries()].sort((a, b) => Number(b[1]) - Number(a[1]) || a[0].localeCompare(b[0]));
  }, [data]);
  const keep = (r: PickupPending) => who === "ALL" || (who === "AGENT" ? r.order.isAgent : who === "DRIVERS" ? !r.order.isAgent : r.order.holder === who);
  const filt = (l?: PickupList): PickupList | undefined => l && { pending: l.pending.filter(keep), received: l.received.filter(keep) };
  const cancel = filt(data?.cancel);
  const pickup = filt(data?.pickup);
  const nCancel = cancel?.pending.length ?? 0;
  const nPickup = pickup?.pending.length ?? 0;

  return (
    <div className="max-w-6xl">
      <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-[0.2em] text-brass">Operations</p>
      <h1 className="mb-1 font-display text-[26px] font-semibold tracking-tight text-navy md:text-[32px]">Cancel &amp; Pickup</h1>

      <div className="mb-4 grid grid-cols-2 gap-2">
        {(
          [
            ["CANCEL", "Cancelled", nCancel, cancel?.received.length ?? 0],
            ["PICKUP", "Pickup", nPickup, pickup?.received.length ?? 0],
          ] as const
        ).map(([k, l, n, got]) => (
          <button
            key={k}
            type="button"
            onClick={() => setTab(k)}
            className={`border p-3 text-left transition ${tab === k ? "border-navy bg-navy text-paper" : "border-line bg-white text-navy"}`}
          >
            <p className={`font-mono text-[10px] uppercase tracking-wide ${tab === k ? "text-paper/70" : "text-ink-soft"}`}>{l} — to receive</p>
            <p className={`font-display text-2xl font-semibold ${tab === k ? "text-brass-light" : k === "CANCEL" ? "text-cancelled" : "text-navy"}`}>{n}</p>
            <p className={`font-mono text-[10px] uppercase ${tab === k ? "text-paper/70" : "text-ink-soft"}`}>Received {got}</p>
          </button>
        ))}
      </div>

    <section className="mb-6 border border-brass bg-white p-3 md:p-4">

      <form
        className="mb-3 flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          receive(scan);
        }}
      >
        <input
          ref={inputRef}
          value={scan}
          onChange={(e) => setScan(e.target.value)}
          inputMode="numeric"
          placeholder="Scan or type CN — received back"
          className="min-w-0 flex-1 rounded border border-line bg-paper px-3 py-2 font-mono text-sm text-navy"
        />
        <button type="submit" disabled={busy || !scan.trim()} className="rounded bg-navy px-4 py-2 font-mono text-xs font-bold uppercase tracking-wide text-paper disabled:opacity-40">
          {busy ? "…" : "Received"}
        </button>
      </form>
      {msg && (
        <p className={`mb-3 rounded border p-2 text-sm ${msg.ok ? "border-delivered bg-delivered-bg text-delivered" : "border-cancelled bg-cancelled-bg text-cancelled"}`}>{msg.text}</p>
      )}
      {error && <p className="mb-2 text-sm text-cancelled">{error}</p>}

      <div className="mb-3 flex flex-wrap items-center gap-2 text-xs">
        <span className="font-mono uppercase tracking-wide text-ink-soft">With</span>
        <select value={who} onChange={(e) => setWho(e.target.value)} className="rounded border border-line bg-paper px-2 py-1.5 text-sm text-navy">
          <option value="ALL">Everyone</option>
          <option value="DRIVERS">Our drivers</option>
          <option value="AGENT">Agent</option>
          {holders.map(([h, ag]) => (
            <option key={h} value={h}>
              {h}
              {ag ? " (agent)" : ""}
            </option>
          ))}
        </select>
      </div>

      <PickupBox key={tab} type={tab} list={tab === "CANCEL" ? cancel : pickup} onUndo={undo} onReceive={receiveMany} receiving={busy} who={who} />
    </section>
    </div>
  );
}

function PickupBox({
  type,
  list,
  onUndo,
  onReceive,
  receiving,
  who,
}: {
  type: PickupType;
  list?: PickupList;
  onUndo: (cn: string, type: PickupType) => void;
  onReceive: (cns: string[]) => Promise<void>;
  receiving: boolean;
  who: string;
}) {
  const [view, setView] = useState<"pending" | "received">("pending");
  const [sel, setSel] = useState<Set<string>>(new Set());
  const info = PICK_INFO[type];
  const pending = list?.pending ?? [];
  const received = list?.received ?? [];
  const total = pending.reduce((s, r) => s + r.order.total, 0);
  // Drop ticks for CNs no longer in the pending list (received, or filtered out).
  const picked = pending.filter((r) => sel.has(r.cn));
  const allPicked = pending.length > 0 && picked.length === pending.length;
  const toggle = (cn: string) =>
    setSel((s) => {
      const n = new Set(s);
      if (n.has(cn)) n.delete(cn);
      else n.add(cn);
      return n;
    });

  const [busy, setBusy] = useState(false);
  const whoLabel = who === "ALL" ? "" : who === "AGENT" ? "AGENTS" : who === "DRIVERS" ? "DRIVERS" : who.toUpperCase();
  const fileBase = `${type === "CANCEL" ? "cancelled" : "pickup"}-pending-to-receive-${todayStr()}${whoLabel ? `-${whoLabel.replace(/\s+/g, "_")}` : ""}`;
  const title = `${type === "CANCEL" ? "CANCELLED (RTO)" : "PICKUP"} — PENDING TO RECEIVE`;
  const head = ["CN", info.on.toUpperCase(), "ORDER DATE", "VENDOR", "CUSTOMER", "AMOUNT"];
  const rowOf = (r: PickupPending): (string | number)[] => [r.cn, fmtDate(r.on), fmtDate(r.order.date), r.order.vendor, r.order.customer ?? "", r.order.total];
  // One group per driver / agent — drivers first, then agents, each by name.
  const groups = useMemo(() => {
    const m = new Map<string, { name: string; isAgent: boolean; rows: PickupPending[] }>();
    for (const r of pending) {
      const name = r.order.holder ?? "NOT ASSIGNED";
      const g = m.get(name) ?? { name, isAgent: r.order.isAgent, rows: [] };
      g.rows.push(r);
      m.set(name, g);
    }
    return [...m.values()].sort((x, y) => Number(x.isAgent) - Number(y.isAgent) || x.name.localeCompare(y.name));
  }, [pending]);
  const label = (g: { name: string; isAgent: boolean }) => `${g.name.toUpperCase()}${g.isAgent ? " (AGENT)" : ""}`;
  const sumOf = (rows: PickupPending[]) => rows.reduce((s, r) => s + r.order.total, 0);

  async function excel() {
    setBusy(true);
    try {
      const ExcelJS = (await import("exceljs")).default;
      const wb = new ExcelJS.Workbook();
      const used = new Set<string>();
      const sheet = (name: string, rows: PickupPending[], withCol: boolean) => {
        let n = name.replace(/[\\/?*[\]:]/g, " ").slice(0, 31) || "SHEET";
        while (used.has(n)) n = `${n.slice(0, 28)} ${used.size}`;
        used.add(n);
        const ws = wb.addWorksheet(n);
        const cols = withCol ? [...head.slice(0, 5), "WITH", head[5]] : head;
        const widths = withCol ? [10, 13, 13, 16, 22, 16, 10] : [10, 13, 13, 16, 22, 10];
        ws.columns = cols.map((header, i) => ({ header, key: `c${i}`, width: widths[i] }));
        for (const r of rows) {
          const v = rowOf(r);
          ws.addRow(withCol ? [...v.slice(0, 5), label({ name: r.order.holder ?? "NOT ASSIGNED", isAgent: r.order.isAgent }), v[5]] : v);
        }
        const h = ws.getRow(1);
        h.font = { bold: true, color: { argb: "FFFFFFFF" } };
        h.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF141F33" } };
        ws.views = [{ state: "frozen", ySplit: 1 }];
        ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: cols.length } };
        ws.getColumn(cols.length).numFmt = "#,##0";
        const tot: (string | number)[] = new Array(cols.length).fill("");
        tot[0] = "TOTAL";
        tot[1] = rows.length;
        tot[cols.length - 1] = sumOf(rows);
        ws.addRow(tot).font = { bold: true };
      };
      if (groups.length > 1) sheet("ALL", groups.flatMap((g) => g.rows), true);
      for (const g of groups) sheet(label(g), g.rows, false);
      const buf = await wb.xlsx.writeBuffer();
      await saveBlob(new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), `${fileBase}.xlsx`);
    } catch (e) {
      alert(`Could not make the Excel file: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  }

  async function pdf() {
    setBusy(true);
    try {
      const [{ jsPDF }, autoTableMod] = await Promise.all([import("jspdf"), import("jspdf-autotable")]);
      const autoTable = autoTableMod.default;
      const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
      const W = doc.internal.pageSize.getWidth();
      const H = doc.internal.pageSize.getHeight();
      doc.setFont("helvetica", "bold");
      doc.setFontSize(14);
      doc.text(title, 10, 13);
      doc.setFont("helvetica", "normal");
      doc.setFontSize(9.5);
      doc.text(`${fmtDate(todayStr())}   ·   ${whoLabel ? `${whoLabel}   ·   ` : ""}${pending.length} CNs   ·   AED ${fmtNumber(total)}`, 10, 19);
      doc.text("The Future Courier Service L.L.C", W - 10, 13, { align: "right" });
      const style = {
        theme: "grid" as const,
        headStyles: { fillColor: [20, 31, 51] as [number, number, number], textColor: 255 },
        footStyles: { fillColor: [240, 236, 224] as [number, number, number], textColor: 20, fontStyle: "bold" as const },
      };
      // Summary: count and amount per driver / agent.
      autoTable(doc, {
        ...style,
        startY: 24,
        margin: { left: 8, right: 8 },
        head: [["WITH", "CNS", "AMOUNT"]],
        body: groups.map((g) => [label(g), String(g.rows.length), fmtNumber(sumOf(g.rows))]),
        foot: [["TOTAL", String(pending.length), fmtNumber(total)]],
        styles: { fontSize: 8.5, cellPadding: 1.5, lineColor: 140, lineWidth: 0.15 },
        columnStyles: { 1: { halign: "center", cellWidth: 20 }, 2: { halign: "right", cellWidth: 30 } },
      });
      // Then one section per driver / agent.
      for (const g of groups) {
        let y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 9;
        if (y > H - 40) {
          doc.addPage();
          y = 15;
        }
        doc.setFont("helvetica", "bold");
        doc.setFontSize(11);
        doc.text(`${label(g)}   ·   ${g.rows.length} CNs   ·   AED ${fmtNumber(sumOf(g.rows))}`, 8, y);
        autoTable(doc, {
          ...style,
          startY: y + 2.5,
          margin: { left: 8, right: 8 },
          head: [head],
          body: g.rows.map((r) => rowOf(r).map((v, i) => (i === 5 ? fmtNumber(Number(v)) : String(v)))),
          foot: [["TOTAL", String(g.rows.length), "", "", "", fmtNumber(sumOf(g.rows))]],
          styles: { fontSize: 8, cellPadding: 1.4, overflow: "linebreak", lineColor: 140, lineWidth: 0.15 },
          columnStyles: { 0: { cellWidth: 16, fontStyle: "bold" }, 5: { halign: "right", cellWidth: 20 } },
        });
      }
      await savePdf(doc, `${fileBase}.pdf`);
    } catch (e) {
      alert(`Could not make the PDF: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="border border-line p-3">
      <div className="mb-2 flex flex-wrap items-end justify-between gap-2">
        <div>
          <h3 className={`font-display text-base font-semibold ${type === "CANCEL" ? "text-cancelled" : "text-navy"}`}>
            {info.title}
          </h3>
        </div>
        {view === "pending" && pending.length > 0 && (
          <div className="flex gap-2">
            {(["Excel", "PDF"] as const).map((k) => (
              <button
                key={k}
                onClick={k === "Excel" ? excel : pdf}
                disabled={busy}
                className="rounded border border-navy bg-white px-3 py-1 font-mono text-[11px] font-bold uppercase text-navy disabled:opacity-40"
              >
                <Icon name="download" size={12} className="mr-1 inline-block align-[-2px]" />
                {k}
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="mb-2 flex flex-wrap gap-1">
        {(
          [
            ["pending", `Pending to receive (${pending.length})`],
            ["received", `Received back (${received.length})`],
          ] as const
        ).map(([k, l]) => (
          <button
            key={k}
            onClick={() => setView(k)}
            className={`rounded px-3 py-1.5 font-mono text-[11px] uppercase tracking-wide ${view === k ? "bg-navy text-paper" : "border border-line bg-white text-ink-soft"}`}
          >
            {l}
          </button>
        ))}
      </div>

      {view === "pending" && pending.length > 0 && (
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2 border border-line bg-paper px-3 py-2">
          <label className="flex cursor-pointer items-center gap-2 font-mono text-[11px] uppercase tracking-wide text-navy">
            <input type="checkbox" className="h-4 w-4 accent-navy" checked={allPicked} onChange={() => setSel(allPicked ? new Set() : new Set(pending.map((r) => r.cn)))} />
            {picked.length > 0 ? `${picked.length} selected · AED ${fmtNumber(picked.reduce((s, r) => s + r.order.total, 0))}` : "Select all"}
          </label>
          <button
            type="button"
            disabled={picked.length === 0 || receiving}
            onClick={async () => {
              await onReceive(picked.map((r) => r.cn));
              setSel(new Set());
            }}
            className="rounded bg-navy px-3 py-1.5 font-mono text-[11px] font-bold uppercase tracking-wide text-paper disabled:opacity-40"
          >
            {receiving ? "…" : `Received selected${picked.length ? ` (${picked.length})` : ""}`}
          </button>
        </div>
      )}

      {view === "pending" &&
        (pending.length === 0 ? (
          <p className="border border-line bg-paper p-3 text-sm text-delivered">✓ Nothing pending to receive.</p>
        ) : (
          <div className="table-wrap border border-line">
            <table className="data-table min-w-[560px]">
              <thead>
                <tr>
                  <th className="w-8"></th>
                  <th>CN</th>
                  <th>{info.on}</th>
                  <th>Vendor / Customer</th>
                  <th>With</th>
                  <th className="text-right">Amount</th>
                </tr>
              </thead>
              <tbody>
                {pending.map((r) => (
                  <tr key={r.cn} onClick={() => toggle(r.cn)} className={`cursor-pointer ${sel.has(r.cn) ? "bg-paper-2" : ""}`}>
                    <td onClick={(e) => e.stopPropagation()}>
                      <input type="checkbox" className="h-4 w-4 accent-navy" checked={sel.has(r.cn)} onChange={() => toggle(r.cn)} />
                    </td>
                    <td className="font-mono font-bold text-navy">
                      {r.cn}
                      <span className="block text-[10px] font-normal text-ink-soft">{fmtDate(r.order.date)}</span>
                    </td>
                    <td className="font-mono text-xs">{fmtDate(r.on)}</td>
                    <td>
                      <span className="block">{r.order.vendor}</span>
                      {r.order.customer && <span className="text-xs text-ink-soft">{r.order.customer}</span>}
                    </td>
                    <td className="text-xs">
                      {r.order.holder ?? ""}
                      {r.order.isAgent && <span className="ml-1 rounded bg-paper-2 px-1 font-mono text-[9px] uppercase text-brass">agent</span>}
                    </td>
                    <td className="text-right font-mono">{fmtNumber(r.order.total)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td colSpan={5}>Pending to receive ({pending.length})</td>
                  <td className="text-right font-mono">{fmtNumber(total)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        ))}

      {view === "received" &&
        (received.length === 0 ? (
          <p className="border border-line bg-paper p-3 text-sm text-ink-soft">Nothing received back yet.</p>
        ) : (
          <div className="table-wrap border border-line">
            <table className="data-table min-w-[560px]">
              <thead>
                <tr>
                  <th>CN</th>
                  <th>Received back</th>
                  <th>Vendor / Customer</th>
                  <th>With / By</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {received.map((r) => (
                  <tr key={r.cn}>
                    <td className="font-mono font-bold text-navy">
                      {r.cn}
                      <span className="block text-[10px] font-normal text-ink-soft">
                        {info.on} {fmtDate(r.on)}
                      </span>
                    </td>
                    <td className="font-mono text-xs">{fmtDateTime(r.receivedAt)}</td>
                    <td>
                      <span className="block">{r.order.vendor}</span>
                      {r.order.customer && <span className="text-xs text-ink-soft">{r.order.customer}</span>}
                    </td>
                    <td className="text-xs">
                      {r.order.holder ?? ""}
                      {r.by && <span className="block text-[10px] text-ink-soft">by {r.by}</span>}
                    </td>
                    <td className="text-right">
                      <button onClick={() => onUndo(r.cn, type)} className="font-mono text-[11px] uppercase text-cancelled underline">
                        Undo
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
    </div>
  );
}

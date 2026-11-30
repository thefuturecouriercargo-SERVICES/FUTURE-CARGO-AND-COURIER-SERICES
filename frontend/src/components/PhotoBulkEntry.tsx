"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { apiFetch, ApiClientError } from "@/lib/api";
import { Booking, BookingInput, EMIRATES, Vendor } from "@/types";
import { EW_AGENTS, NO_AGENT, PICKUP_RE } from "@/lib/notes";
import Icon from "@/components/Icon";
import { emirateWarning } from "@/lib/areas";
import { moveAddressOutOfItems } from "@/lib/parseWhatsappOrder";

/**
 * Bulk entry from photos of handwritten order slips (e.g. a vendor that only
 * sends WhatsApp pictures). Each photo is read by the AI photo reader, shown
 * next to its suggested fields for checking, then saved as consignments.
 */

type Status = "queued" | "reading" | "ready" | "error" | "saving" | "saved" | "duplicate" | "blocked";

interface Fields {
  vendorRef: string;
  customerName: string;
  customerPhone: string;
  address: string;
  emirate: string;
  items: string;
  codAmount: string;
  agent: string;
  notes: string;
}

interface Card {
  key: string;
  fileName: string;
  preview: string;
  status: Status;
  message?: string;
  photoId?: string | null;
  fields: Fields;
  unclear: string[];
  booking?: Booking;
}

interface ReadOrder {
  vendorRef: string | null;
  customerName: string | null;
  agent?: string | null;
  customerPhone: string | null;
  address: string | null;
  emirate: string | null;
  items: string | null;
  codAmount: number | null;
  notes: string | null;
  unclear: string[];
}

const EMPTY: Fields = { vendorRef: "", customerName: "", customerPhone: "", address: "", emirate: "", items: "", codAmount: "", agent: "", notes: "" };
const CONCURRENCY = 3;

/** Shrink a photo in the browser (keeps upload small and fast on phones). */
async function shrink(file: Blob, maxSide: number, quality: number): Promise<string> {
  let bitmap: ImageBitmap | HTMLImageElement;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" } as ImageBitmapOptions);
  } catch {
    bitmap = await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = URL.createObjectURL(file);
    });
  }
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const w = Math.round(bitmap.width * scale);
  const h = Math.round(bitmap.height * scale);
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(bitmap, 0, 0, w, h);
  return canvas.toDataURL("image/jpeg", quality);
}

/**
 * UAE phone check (vendor portal). Returns the neat form of a good number, or a
 * reason when a UAE mobile looks wrong (e.g. a digit missing). Numbers that are
 * clearly not UAE mobiles (landlines, foreign) are left alone.
 */
export function phoneCheck(raw: string): { ok: boolean; neat?: string; why?: string } {
  let d = raw.replace(/\D/g, "");
  if (d.startsWith("00971")) d = "0" + d.slice(5);
  else if (d.startsWith("971")) d = "0" + d.slice(3);
  else if (/^5\d{8}$/.test(d)) d = "0" + d;
  if (/^05\d{8}$/.test(d)) return { ok: true, neat: `${d.slice(0, 3)} ${d.slice(3, 6)} ${d.slice(6)}` };
  if (/^0?5/.test(d)) {
    const len = d.startsWith("0") ? d.length : d.length + 1;
    if (len < 10) return { ok: false, why: `${10 - len} digit${10 - len > 1 ? "s" : ""} missing · UAE mobile is 10 digits` };
    if (len > 10) return { ok: false, why: `${len - 10} digit${len - 10 > 1 ? "s" : ""} too many · UAE mobile is 10 digits` };
  }
  return { ok: true };
}

function problems(f: Fields, needBill = false, strictPhone = false): string[] {
  const p: string[] = [];
  if (needBill && !f.vendorRef.trim()) p.push("vendorRef");
  // EW: every bill must carry its agent.
  if (needBill && ![...EW_AGENTS, NO_AGENT].includes(f.agent.trim().toUpperCase() as never)) p.push("agent");
  if (f.customerPhone.replace(/\D/g, "").length < 7 || (strictPhone && !phoneCheck(f.customerPhone).ok)) p.push("customerPhone");
  if (!f.address.trim()) p.push("address");
  if (!f.emirate) p.push("emirate");
  if (f.codAmount.trim() === "" || !Number.isFinite(Number(f.codAmount)) ) p.push("codAmount");
  if (!f.customerName.trim()) p.push("customerName");
  return p;
}

export default function PhotoBulkEntry({
  mode,
  vendors,
  vendorName,
  onSaved,
  onPrint,
  onClose,
}: {
  mode: "admin" | "vendor";
  vendors?: Vendor[];
  vendorName?: string;
  onSaved?: () => void;
  onPrint: (ids: string[]) => void;
  onClose?: () => void;
}) {
  const base = mode === "admin" ? "/bookings" : "/vendor-portal";
  const [vendorId, setVendorId] = useState("");
  const [cards, setCards] = useState<Card[]>([]);
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [savingAll, setSavingAll] = useState(false);
  const [bigPhoto, setBigPhoto] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const camRef = useRef<HTMLInputElement>(null);
  const cardsRef = useRef<Card[]>([]);
  cardsRef.current = cards;

  const chosenVendorName = mode === "admin" ? vendors?.find((v) => v.id === vendorId)?.name ?? "" : vendorName ?? "";
  // EW: the bill No. is the only way to tell their orders apart — always required.
  const needBill = /^EW$/i.test(chosenVendorName.trim());
  const problemsOf = (f: Fields) => problems(f, needBill, mode === "vendor");

  useEffect(() => {
    apiFetch<{ configured: boolean }>(`${mode === "admin" ? "/bookings" : "/vendor-portal"}/photo-reader/status`)
      .then((r) => setConfigured(r.configured))
      .catch(() => setConfigured(null));
  }, [mode]);

  const patch = useCallback((key: string, change: Partial<Card> | ((c: Card) => Partial<Card>)) => {
    setCards((list) => list.map((c) => (c.key === key ? { ...c, ...(typeof change === "function" ? change(c) : change) } : c)));
  }, []);

  const setField = (key: string, name: keyof Fields, value: string) =>
    patch(key, (c) => {
      const fields = { ...c.fields, [name]: value };
      // Placeholder name follows the bill No. ("EW customer · 7509").
      if (name === "vendorRef" && /^\S+ customer( · .*)?$/.test(c.fields.customerName)) {
        fields.customerName = `${c.fields.customerName.split(" customer")[0]} customer${value.trim() ? ` · ${value.trim()}` : ""}`;
      }
      return { fields, unclear: c.unclear.filter((u) => u !== name) };
    });

  /** Read one photo; a slip with several orders becomes several cards. */
  async function readOne(card: Card, file: Blob, vName: string, vId: string) {
    patch(card.key, { status: "reading" });
    try {
      const [image, thumb] = await Promise.all([shrink(file, 1600, 0.85), shrink(file, 1000, 0.6)]);
      const res = await apiFetch<{ orders: ReadOrder[]; photoId: string | null }>(`${base}/photo-read`, {
        method: "POST",
        body: mode === "admin" ? { vendorId: vId, image, thumb } : { image, thumb },
      });
      // EW never writes the customer's name: a name on their slip is the agent (K, KD, Haira…).
      const noCustomerNames = /^EW$/i.test((vName || "").trim());
      const toFields = (o: ReadOrder): Fields => {
        const agent = (o.agent || (noCustomerNames ? o.customerName : null) || "").trim().toUpperCase();
        const name = noCustomerNames ? null : o.customerName;
        return {
          vendorRef: o.vendorRef ?? "",
          customerName: name || `${vName || "Vendor"} customer${o.vendorRef ? ` · ${o.vendorRef}` : ""}`,
          customerPhone: o.customerPhone ?? "",
          // the item box never keeps an address part
          address: moveAddressOutOfItems(o.items, o.address).address,
          emirate: o.emirate ?? "",
          items: moveAddressOutOfItems(o.items, o.address).items,
          codAmount: o.codAmount === null || o.codAmount === undefined ? "" : String(o.codAmount),
          agent,
          notes: o.notes ?? "",
        };
      };
      if (!res.orders.length) {
        patch(card.key, { status: "ready", photoId: res.photoId, message: "No order found on this photo — type it in or remove it." });
        return;
      }
      const [first, ...rest] = res.orders;
      setCards((list) => {
        const i = list.findIndex((c) => c.key === card.key);
        if (i < 0) return list;
        const main: Card = { ...list[i], status: "ready", photoId: res.photoId, fields: toFields(first), unclear: first.unclear ?? [], message: undefined };
        const extra: Card[] = rest.map((o, n) => ({
          key: `${card.key}-${n + 2}`,
          fileName: `${card.fileName} (order ${n + 2})`,
          preview: card.preview,
          status: "ready",
          photoId: null,
          fields: toFields(o),
          unclear: o.unclear ?? [],
        }));
        return [...list.slice(0, i), main, ...extra, ...list.slice(i + 1)];
      });
    } catch (err) {
      patch(card.key, { status: "error", message: err instanceof Error ? err.message : "Could not read this photo" });
    }
  }

  async function addFiles(files: File[]) {
    const imgs = files.filter((f) => f.type.startsWith("image/"));
    if (!imgs.length) return;
    if (mode === "admin" && !vendorId) {
      alert("Choose the vendor first.");
      return;
    }
    const vName = chosenVendorName;
    const vId = vendorId;
    const stamp = Date.now();
    const fresh: { card: Card; file: File }[] = imgs.map((file, i) => ({
      file,
      card: {
        key: `${stamp}-${i}`,
        fileName: file.name || `Photo ${i + 1}`,
        preview: URL.createObjectURL(file),
        status: "queued",
        fields: { ...EMPTY },
        unclear: [],
      },
    }));
    setCards((list) => [...list, ...fresh.map((f) => f.card)]);
    // Read a few at a time.
    let next = 0;
    const worker = async () => {
      while (next < fresh.length) {
        const job = fresh[next++];
        await readOne(job.card, job.file, vName, vId);
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, fresh.length) }, worker));
  }

  // Paste photos straight from WhatsApp Web / clipboard.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const files = Array.from(e.clipboardData?.files ?? []).filter((f) => f.type.startsWith("image/"));
      if (files.length) {
        e.preventDefault();
        addFiles(files);
      }
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  });

  async function saveCard(card: Card, confirmDuplicate = false) {
    const f = card.fields;
    const missing = problemsOf(f);
    if (missing.length) {
      patch(card.key, { message: "Fill the red boxes first." });
      return false;
    }
    patch(card.key, { status: "saving", message: undefined });
    const payload: BookingInput & { photoId?: string; vendorId?: string } = {
      // Slip bill numbers repeat (like names), so they are not stored as a unique
      // order No. — only shown in the name and notes to identify the parcel.
      vendorRef: undefined,
      billNo: f.vendorRef.trim() || undefined,
      customerName: f.customerName.trim(),
      customerPhone: f.customerPhone.trim(),
      address: f.address.trim(),
      emirate: f.emirate,
      items: f.items.trim() || undefined,
      codAmount: Math.round(Number(f.codAmount)),
      notes:
        [f.vendorRef.trim() ? `Bill ${f.vendorRef.trim()}` : "", f.agent.trim() ? `Agent ${f.agent.trim().toUpperCase()}` : "", f.notes.trim()]
          .filter(Boolean)
          .join(" · ") || undefined,
      ...(confirmDuplicate ? { confirmDuplicate: true } : {}),
      ...(card.photoId ? { photoId: card.photoId } : {}),
      ...(mode === "admin" ? { vendorId } : {}),
    };
    try {
      const booking = await apiFetch<Booking>(mode === "admin" ? "/bookings" : "/vendor-portal/bookings", { method: "POST", body: payload });
      patch(card.key, { status: "saved", booking, message: undefined });
      return true;
    } catch (err) {
      const details = err instanceof ApiClientError ? (err.details as { code?: string } | undefined) : undefined;
      if (details?.code === "BILL_REPEAT") {
        patch(card.key, { status: "blocked", message: err instanceof Error ? err.message : "Already entered" });
      } else if (details?.code === "POSSIBLE_DUPLICATE") {
        patch(card.key, { status: "duplicate", message: err instanceof Error ? err.message : "Possible duplicate" });
      } else {
        patch(card.key, { status: "ready", message: err instanceof Error ? err.message : "Could not save" });
      }
      return false;
    }
  }

  async function saveAll() {
    setSavingAll(true);
    try {
      for (const c of cardsRef.current) {
        if (c.status === "ready" && !problemsOf(c.fields).length) await saveCard(c);
      }
      onSaved?.();
    } finally {
      setSavingAll(false);
    }
  }

  const ready = cards.filter((c) => c.status === "ready");
  const readyOk = ready.filter((c) => !problemsOf(c.fields).length);
  const saved = cards.filter((c) => c.status === "saved" && c.booking);
  const reading = cards.filter((c) => c.status === "queued" || c.status === "reading").length;
  // Everything not saved yet, with the reason — so a skipped photo is never missed.
  const notSaved = cards
    .map((c, i) => ({ c, n: i + 1 }))
    .filter(({ c }) => c.status !== "saved" && c.status !== "queued" && c.status !== "reading" && c.status !== "saving")
    .map(({ c, n }) => ({
      key: c.key,
      n,
      why:
        c.status === "blocked"
          ? "same bill already entered"
          : c.status === "duplicate"
            ? "possible duplicate — confirm or remove"
            : c.status === "error"
              ? "photo could not be read"
              : problemsOf(c.fields).length
                ? `missing ${problemsOf(c.fields)
                    .map((k) => ({ vendorRef: "bill no.", customerName: "name", customerPhone: "phone", address: "address", emirate: "emirate", codAmount: "COD" })[k as string] ?? k)
                    .join(", ")}`
                : c.message ?? "not saved yet",
    }));

  if (mode === "vendor") {
    if (typeof document === "undefined") return null;
    const toFix = ready.length - readyOk.length;
    const vField = (c: Card, name: keyof Fields) =>
      `w-full rounded-[10px] border px-3 py-2 text-[13px] text-[#F2F4F8] outline-none placeholder:text-[#6B7385] ${
        problemsOf(c.fields).includes(name)
          ? "border-[#F87171] bg-[#2E1719]"
          : c.unclear.includes(name)
            ? "border-[#D9B55A] bg-[#2A2414]"
            : "border-[#2A3245] bg-[#0F1420] focus:border-[#D9B55A]"
      }`;
    const vLbl = "mb-1 block text-[10.5px] tracking-wide text-[#8B93A7]";
    const grow = (el: HTMLTextAreaElement | null) => {
      if (!el) return;
      el.style.height = "auto";
      el.style.height = `${el.scrollHeight}px`;
    };
    const emName = (e: string) => (e === "ABUDHABI" ? "Abu Dhabi" : e);
    const VIco = ({ d, s = 16 }: { d: string; s?: number }) => (
      <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d={d} />
      </svg>
    );
    const CAM = "M4 8h3l2-3h6l2 3h3v11H4zM12 10.5a3 3 0 1 0 0 6a3 3 0 1 0 0-6";
    const GAL = "M4 5h16v14H4zM4 15l4-4 5 5 3-3 4 4M15 9h.01";
    const fileInputs = (
      <>
        <input ref={fileRef} type="file" accept="image/*" multiple className="hidden" onChange={(e) => { addFiles(Array.from(e.target.files ?? [])); e.target.value = ""; }} />
        <input ref={camRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => { addFiles(Array.from(e.target.files ?? [])); e.target.value = ""; }} />
      </>
    );

    return createPortal(
      <div className="theme-midnight vp-app fixed inset-0 z-[70] flex flex-col bg-[#0B0F19] text-[#F2F4F8]" style={{ paddingTop: "env(safe-area-inset-top)" }}>
        {fileInputs}
        {/* Header */}
        <div className="flex shrink-0 items-center gap-2.5 border-b border-[#1A2030] px-4 py-3">
          <button type="button" aria-label="Back" onClick={onClose} className="flex h-9 w-9 items-center justify-center rounded-[10px] bg-[#131927]">
            <VIco d="M15 18l-6-6 6-6" s={18} />
          </button>
          <h2 className="flex-1 text-[15px] font-semibold tracking-wide">Read order photos</h2>
          {cards.length > 0 && (
            <>
              <button type="button" aria-label="Take a photo" onClick={() => camRef.current?.click()} className="flex h-9 w-9 items-center justify-center rounded-[10px] bg-[#131927] text-[#D9B55A]">
                <VIco d={CAM} />
              </button>
              <button type="button" aria-label="Add photos" onClick={() => fileRef.current?.click()} className="flex h-9 w-9 items-center justify-center rounded-[10px] bg-[#131927] text-[#D9B55A]">
                <VIco d="M12 5v14M5 12h14" />
              </button>
            </>
          )}
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-3">
          <div className="mx-auto max-w-3xl">
            {configured === false && (
              <p className="mb-3 rounded-[10px] border border-[#D9B55A] bg-[#2A2414] p-2.5 text-[11px] text-[#D9B55A]">The photo reader isn&apos;t switched on yet. Please contact Future Courier.</p>
            )}

            {cards.length === 0 ? (
              <div className="mt-6 flex flex-col items-center rounded-[16px] border-[1.5px] border-dashed border-[#2A3245] px-5 py-10 text-center">
                <div className="flex h-14 w-14 items-center justify-center rounded-[16px] bg-[#2A2414] text-[#D9B55A]">
                  <VIco d={CAM} s={26} />
                </div>
                <p className="mt-3 text-[14px] font-semibold">Add slip photos</p>
                <p className="mt-1 text-[11px] text-[#8B93A7]">Select many at once, or paste them</p>
                <div className="mt-5 flex w-full max-w-xs gap-2">
                  <button type="button" onClick={() => camRef.current?.click()} className="vp-press flex h-11 flex-1 items-center justify-center gap-1.5 rounded-[12px] bg-[#D9B55A] text-[12px] font-semibold text-[#0B0F19]">
                    <VIco d={CAM} /> Camera
                  </button>
                  <button type="button" onClick={() => fileRef.current?.click()} className="flex h-11 flex-1 items-center justify-center gap-1.5 rounded-[12px] border border-[#2A3245] text-[12px] font-semibold text-[#D9B55A]">
                    <VIco d={GAL} /> Gallery
                  </button>
                </div>
              </div>
            ) : (
              <>
                <div className="mb-3 flex flex-wrap items-center gap-1.5 text-[10.5px] font-semibold">
                  <span className="rounded-[7px] bg-[#131927] px-2 py-1">{cards.length} photo{cards.length === 1 ? "" : "s"}</span>
                  {reading > 0 && <span className="rounded-[7px] bg-[#16223A] px-2 py-1 text-[#7FA8F0]">Reading {reading}…</span>}
                  <span className="rounded-[7px] bg-[#2A2414] px-2 py-1 text-[#D9B55A]">{ready.length} to check</span>
                  {toFix > 0 && <span className="rounded-[7px] bg-[#2E1719] px-2 py-1 text-[#F87171]">{toFix} need fixing</span>}
                  <span className="rounded-[7px] bg-[#10291E] px-2 py-1 text-[#34D399]">{saved.length} saved</span>
                  {saved.length > 0 && (
                    <button type="button" onClick={() => setCards((l) => l.filter((c) => c.status !== "saved"))} className="ml-auto text-[10.5px] font-normal text-[#8B93A7]">
                      Clear saved
                    </button>
                  )}
                </div>
                <p className="mb-3 text-[10px] text-[#8B93A7]">Amber = the reader wasn&apos;t sure · Red = must fix</p>

                {saved.length > 0 && notSaved.length > 0 && !savingAll && reading === 0 && (
                  <div className="mb-3 rounded-[12px] border border-[#F87171] bg-[#2E1719] p-3 text-[11px] text-[#F87171]">
                    <b>{saved.length} saved · {notSaved.length} not saved</b> — fix or remove {notSaved.length === 1 ? "it" : "them"}:
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {notSaved.map((x) => (
                        <button key={x.key} type="button" onClick={() => document.getElementById(`photo-card-${x.key}`)?.scrollIntoView({ behavior: "smooth", block: "center" })} className="rounded-[7px] border border-[#5A2A2E] px-2 py-1 text-[10px]">
                          #{x.n}: {x.why} →
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                <div className="flex flex-col gap-2.5 lg:grid lg:grid-cols-2 lg:items-start">
                  {cards.map((c, idx) => {
                    const ph = phoneCheck(c.fields.customerPhone);
                    const emWarn = emirateWarning(c.fields.emirate, c.fields.address);
                    const bad = c.status === "error" || c.status === "duplicate" || c.status === "blocked";
                    return (
                      <div
                        key={c.key}
                        id={`photo-card-${c.key}`}
                        className={`rounded-[14px] border bg-[#131927] p-3 ${c.status === "saved" ? "border-[#34D39966]" : bad ? "border-[#F87171]" : "border-[#1F2636]"}`}
                      >
                        <div className="flex items-center gap-3">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img src={c.preview} alt={c.fileName} onClick={() => setBigPhoto(c.preview)} className="h-16 w-12 shrink-0 cursor-zoom-in rounded-[8px] border border-[#2A3245] bg-white object-cover" />
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-[12.5px] font-semibold">
                              #{idx + 1}
                              {c.fields.customerName ? ` · ${c.fields.customerName}` : ""}
                            </p>
                            {c.status === "queued" || c.status === "reading" ? (
                              <p className="mt-0.5 flex items-center gap-1.5 text-[10.5px] text-[#7FA8F0]">
                                <span className="vp-spin h-3 w-3 rounded-full border-2 border-[#1F2636] border-t-[#7FA8F0]" />
                                {c.status === "queued" ? "Waiting…" : "Reading the photo…"}
                              </p>
                            ) : c.status === "saved" && c.booking ? (
                              <p className="mt-0.5 text-[10.5px] text-[#34D399]">
                                Saved · CN <b className="tracking-wider">{c.booking.cnNo}</b> · AED {c.booking.codAmount}
                              </p>
                            ) : (
                              <p className="mt-0.5 truncate text-[10.5px] text-[#D9B55A]">
                                {c.fields.codAmount ? `AED ${c.fields.codAmount}` : "AED —"}
                                {c.fields.emirate ? ` · ${emName(c.fields.emirate)}` : ""}
                              </p>
                            )}
                            <p className="mt-0.5 text-[9.5px] text-[#6B7385]">Tap photo to zoom</p>
                          </div>
                          {(c.status === "saved" || c.status === "blocked" || c.status === "error") && (
                            <button type="button" aria-label="Remove card" onClick={() => setCards((l) => l.filter((x) => x.key !== c.key))} className="flex h-8 w-8 items-center justify-center rounded-[9px] border border-[#2A3245] text-[#8B93A7]">
                              <VIco d="M6 6l12 12M18 6L6 18" s={14} />
                            </button>
                          )}
                        </div>

                        {c.status === "error" && (
                          <div className="mt-2.5 text-[11px]">
                            <p className="text-[#F87171]">{c.message}</p>
                            <button type="button" onClick={() => patch(c.key, { status: "ready", message: undefined })} className="mt-1 text-[#D9B55A]">
                              Type it in by hand instead
                            </button>
                          </div>
                        )}
                        {c.status === "blocked" && <p className="mt-2.5 text-[11px] font-semibold text-[#F87171]">{c.message}</p>}

                        {(c.status === "ready" || c.status === "saving" || c.status === "duplicate") && (
                          <>
                            <div className="mt-3 grid grid-cols-2 gap-x-2.5 gap-y-2.5">
                              <div>
                                <label className={vLbl}>Bill no.{needBill ? " *" : ""}</label>
                                <input value={c.fields.vendorRef} onChange={(e) => setField(c.key, "vendorRef", e.target.value)} className={vField(c, "vendorRef")} />
                              </div>
                              <div>
                                <label className={vLbl}>Phone *</label>
                                <input
                                  value={c.fields.customerPhone}
                                  onChange={(e) => setField(c.key, "customerPhone", e.target.value)}
                                  onBlur={() => ph.ok && ph.neat && ph.neat !== c.fields.customerPhone && setField(c.key, "customerPhone", ph.neat)}
                                  className={vField(c, "customerPhone")}
                                  inputMode="tel"
                                />
                              </div>
                              <div>
                                <label className={vLbl}>Emirate *</label>
                                <select value={c.fields.emirate} onChange={(e) => setField(c.key, "emirate", e.target.value)} className={vField(c, "emirate")}>
                                  <option value="">—</option>
                                  {EMIRATES.filter((e) => e !== "EXCHANGED").map((e) => (
                                    <option key={e} value={e}>
                                      {e}
                                    </option>
                                  ))}
                                </select>
                              </div>
                              <div>
                                <label className={vLbl}>COD (AED) *</label>
                                <div className="flex gap-1.5">
                                  <button
                                    type="button"
                                    title="Make amount minus / plus"
                                    onClick={() => {
                                      const v = c.fields.codAmount;
                                      setField(c.key, "codAmount", v.startsWith("-") ? v.slice(1) : "-" + v);
                                    }}
                                    className="shrink-0 rounded-[10px] border border-[#2A3245] px-2.5 font-bold"
                                  >
                                    ±
                                  </button>
                                  <input
                                    value={c.fields.codAmount}
                                    onChange={(e) => {
                                      const raw = e.target.value.trim();
                                      const neg = raw.startsWith("-") || raw.startsWith("−");
                                      setField(c.key, "codAmount", (neg ? "-" : "") + raw.replace(/[^\d]/g, ""));
                                    }}
                                    className={`${vField(c, "codAmount")} min-w-0 flex-1 font-bold ${c.fields.codAmount.startsWith("-") ? "text-[#F87171]" : ""}`}
                                    inputMode="text"
                                  />
                                </div>
                              </div>
                              {!ph.ok && <p className="col-span-2 -mt-1 text-[10px] font-semibold text-[#F87171]">Phone: {ph.why}</p>}
                              <div className="col-span-2">
                                <label className={vLbl}>Address / area *</label>
                                <textarea ref={grow} rows={2} value={c.fields.address} onChange={(e) => { setField(c.key, "address", e.target.value); grow(e.target); }} className={`${vField(c, "address")} resize-none leading-snug`} />
                                {emWarn && (
                                  <p className="mt-1.5 rounded-[8px] border border-[#D9B55A] bg-[#2A2414] px-2.5 py-1.5 text-[10px] font-semibold text-[#D9B55A]">
                                    Check: address looks like {emName(emWarn)}, emirate is {emName(c.fields.emirate)}. Your choice is kept.
                                  </p>
                                )}
                              </div>
                              <div className="col-span-2">
                                <label className={vLbl}>Customer name *</label>
                                <input value={c.fields.customerName} onChange={(e) => setField(c.key, "customerName", e.target.value)} className={vField(c, "customerName")} />
                              </div>
                              <div className="col-span-2">
                                <label className={vLbl}>Items</label>
                                <textarea ref={grow} rows={1} value={c.fields.items} onChange={(e) => { setField(c.key, "items", e.target.value); grow(e.target); }} className={`${vField(c, "items")} resize-none leading-snug`} />
                              </div>
                              {needBill && (
                                <div>
                                  <label className={`${vLbl} flex items-center justify-between`}>
                                    <span>Agent *</span>
                                    <button
                                      type="button"
                                      onClick={() => setField(c.key, "agent", c.fields.agent === NO_AGENT ? "" : NO_AGENT)}
                                      className={`rounded-[6px] border px-1.5 text-[9.5px] ${c.fields.agent === NO_AGENT ? "border-[#D9B55A] bg-[#D9B55A] font-bold text-[#0B0F19]" : "border-[#2A3245]"}`}
                                    >
                                      Not mentioned
                                    </button>
                                  </label>
                                  <select value={c.fields.agent} onChange={(e) => setField(c.key, "agent", e.target.value)} className={`${vField(c, "agent")} font-bold`}>
                                    <option value="">—</option>
                                    <option value={NO_AGENT}>Not mentioned</option>
                                    {c.fields.agent && ![...EW_AGENTS, NO_AGENT].includes(c.fields.agent as never) && <option value={c.fields.agent}>{c.fields.agent} (?)</option>}
                                    {EW_AGENTS.map((a) => (
                                      <option key={a} value={a}>
                                        {a}
                                      </option>
                                    ))}
                                  </select>
                                </div>
                              )}
                              <div className={needBill ? "" : "col-span-2"}>
                                <label className={`${vLbl} flex items-center justify-between`}>
                                  <span>Notes</span>
                                  <span className={`flex cursor-pointer items-center gap-1.5 ${PICKUP_RE.test(c.fields.notes) ? "font-bold text-[#D9B55A]" : ""}`}>
                                    <input
                                      type="checkbox"
                                      className="accent-[#D9B55A]"
                                      checked={PICKUP_RE.test(c.fields.notes)}
                                      onChange={(e) => {
                                        const rest = c.fields.notes.split(/\s*·\s*/).filter((x) => x && !PICKUP_RE.test(x));
                                        setField(c.key, "notes", (e.target.checked ? ["PICKUP", ...rest] : rest).join(" · "));
                                      }}
                                    />
                                    Pickup
                                  </span>
                                </label>
                                <input value={c.fields.notes} onChange={(e) => setField(c.key, "notes", e.target.value)} className={vField(c, "notes")} placeholder="e.g. TOP URGENT" />
                              </div>
                            </div>
                            {c.message && <p className={`mt-2 text-[11px] ${c.status === "duplicate" ? "text-[#F87171]" : "text-[#D9B55A]"}`}>{c.message}</p>}
                            <div className="mt-3 flex gap-2">
                              {c.status === "duplicate" ? (
                                <button type="button" onClick={() => saveCard(c, true)} className="h-10 flex-1 rounded-[10px] bg-[#F87171] text-[11px] font-semibold text-[#0B0F19]">
                                  It&apos;s a different order — save anyway
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => saveCard(c)}
                                  disabled={c.status === "saving"}
                                  className="h-10 flex-1 rounded-[10px] border border-[#2A3245] text-[11px] font-semibold text-[#D9B55A] disabled:opacity-50"
                                >
                                  {c.status === "saving" ? "Saving…" : "Save this one"}
                                </button>
                              )}
                              <button type="button" aria-label="Remove" onClick={() => setCards((l) => l.filter((x) => x.key !== c.key))} className="flex h-10 w-11 items-center justify-center rounded-[10px] border border-[#5A2A2E] text-[#F87171]">
                                <VIco d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" s={15} />
                              </button>
                            </div>
                          </>
                        )}
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </div>
        </div>

        {/* Sticky actions */}
        {cards.length > 0 && (
          <div className="shrink-0 border-t border-[#1A2030] bg-[#0B0F19] px-4 pt-3" style={{ paddingBottom: "calc(env(safe-area-inset-bottom) + 12px)" }}>
            <div className="mx-auto flex max-w-3xl gap-2">
              {saved.length > 0 && (
                <button
                  type="button"
                  onClick={() => onPrint(saved.map((c) => c.booking!.id))}
                  className="flex h-12 items-center justify-center gap-1.5 rounded-[12px] border border-[#2A3245] px-3.5 text-[11px] font-semibold text-[#D9B55A]"
                >
                  <VIco d="M7 9V3h10v6M7 17H4v-7h16v7h-3M7 14h10v7H7z" s={15} /> Labels ({saved.length})
                </button>
              )}
              <button
                type="button"
                onClick={saveAll}
                disabled={savingAll || !readyOk.length}
                className="vp-press flex h-12 flex-1 items-center justify-center gap-1.5 rounded-[12px] bg-[#D9B55A] text-[13px] font-semibold text-[#0B0F19] disabled:opacity-40"
              >
                {savingAll ? "Saving…" : reading > 0 && !readyOk.length ? `Reading ${reading}…` : `Save all (${readyOk.length})`}
              </button>
            </div>
          </div>
        )}

        {bigPhoto && (
          <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/85 p-4" onClick={() => setBigPhoto(null)}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={bigPhoto} alt="Order slip" className="max-h-full max-w-full object-contain" />
          </div>
        )}
      </div>,
      document.body
    );
  }

  const input = "w-full rounded border px-2 py-1.5 text-sm";
  const cls = (c: Card, name: keyof Fields) =>
    `${input} ${problemsOf(c.fields).includes(name) ? "border-cancelled bg-cancelled-bg" : c.unclear.includes(name) ? "border-pending bg-pending-bg" : "border-line"}`;
  const lbl = "mb-0.5 block font-mono text-[10px] uppercase tracking-wide text-ink-soft";

  return (
    <div className="border-2 border-navy bg-white p-4 md:p-5">
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <h2 className="font-display text-xl font-semibold text-navy"><Icon name="camera" className="mr-1" />Read order photos</h2>
        <span className="text-sm text-ink-soft">Select all the slip photos at once (or paste them). Check each one, then Save all.</span>
      </div>

      {configured === false && (
        <p className="mb-3 border border-pending bg-pending-bg p-2 text-sm text-pending">
          The photo reader isn&apos;t switched on yet — the Anthropic API key still needs to be added in Railway.
        </p>
      )}

      <div className="mb-3 flex flex-wrap items-end gap-2">
        {mode === "admin" && (
          <div>
            <label className={lbl}>Vendor</label>
            <select value={vendorId} onChange={(e) => setVendorId(e.target.value)} className="rounded border border-line px-2.5 py-2 text-sm">
              <option value="">Choose vendor…</option>
              {(vendors ?? [])
                .filter((v) => v.active)
                .sort((a, b) => a.name.localeCompare(b.name))
                .map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name}
                  </option>
                ))}
            </select>
          </div>
        )}
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          multiple
          className="hidden"
          onChange={(e) => {
            addFiles(Array.from(e.target.files ?? []));
            e.target.value = "";
          }}
        />
        <button
          onClick={() => (mode === "admin" && !vendorId ? alert("Choose the vendor first.") : fileRef.current?.click())}
          className="rounded bg-brass px-4 py-2 font-mono text-xs font-bold uppercase tracking-wide text-white hover:opacity-90"
        >
          <Icon name="plus" className="mr-1" />Add photos
        </button>
        {cards.length > 0 && (
          <>
            <button
              onClick={saveAll}
              disabled={savingAll || !readyOk.length}
              className="rounded bg-navy px-4 py-2 font-mono text-xs uppercase tracking-wide text-paper hover:bg-navy-2 disabled:opacity-50"
            >
              {savingAll ? "Saving…" : <><Icon name="save" className="mr-1" />Save all checked ({readyOk.length})</>}
            </button>
            {saved.length > 0 && (
              <button
                onClick={() => onPrint(saved.map((c) => c.booking!.id))}
                className="rounded border border-navy bg-white px-4 py-2 font-mono text-xs uppercase tracking-wide text-navy hover:bg-paper-2"
              >
                <Icon name="printer" className="mr-1" />Labels for saved ({saved.length})
              </button>
            )}
            <button
              onClick={() => setCards((l) => l.filter((c) => c.status !== "saved"))}
              className="text-xs text-ink-soft hover:underline"
            >
              Clear saved
            </button>
          </>
        )}
      </div>

      {cards.length > 0 && (
        <p className="mb-3 font-mono text-[11px] uppercase tracking-wide text-ink-soft">
          {cards.length} card{cards.length === 1 ? "" : "s"} · {reading > 0 ? `reading ${reading}… · ` : ""}
          {ready.length} to check · {saved.length} saved
          {ready.length - readyOk.length > 0 ? ` · ${ready.length - readyOk.length} need fixing (red)` : ""}
          <span className="ml-2">Amber = the reader wasn&apos;t sure, please check.</span>
        </p>
      )}

      {saved.length > 0 && notSaved.length > 0 && !savingAll && reading === 0 && (
        <div className="mb-3 border-2 border-cancelled bg-cancelled-bg p-3 text-sm text-cancelled">
          <b>
            <Icon name="alert" className="mr-1" />{saved.length} saved · {notSaved.length} NOT saved
          </b>{" "}
          — fix or remove {notSaved.length === 1 ? "it" : "them"}:
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {notSaved.map((x) => (
              <button
                key={x.key}
                onClick={() => document.getElementById(`photo-card-${x.key}`)?.scrollIntoView({ behavior: "smooth", block: "center" })}
                className="rounded border border-cancelled bg-white px-2 py-1 text-xs"
              >
                Photo #{x.n}: {x.why} →
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="space-y-3">
        {cards.map((c, idx) => (
          <div
            key={c.key}
            id={`photo-card-${c.key}`}
            className={`flex flex-col gap-3 border p-3 md:flex-row ${
              c.status === "saved" ? "border-delivered bg-delivered-bg" : c.status === "error" || c.status === "duplicate" || c.status === "blocked" ? "border-cancelled bg-cancelled-bg" : "border-line"
            }`}
          >
            <div className="shrink-0 md:w-40">
              <div className="mb-1 font-mono text-xs font-bold text-ink-soft">#{idx + 1}</div>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={c.preview}
                alt={c.fileName}
                onClick={() => setBigPhoto(c.preview)}
                className="max-h-56 w-full cursor-zoom-in border border-line object-contain md:max-h-52"
              />
            </div>

            <div className="min-w-0 flex-1">
              {(c.status === "queued" || c.status === "reading") && <p className="py-6 text-sm text-ink-soft">{c.status === "queued" ? "Waiting…" : "Reading the photo…"}</p>}

              {c.status === "error" && (
                <div className="py-2 text-sm">
                  <p className="text-cancelled">{c.message}</p>
                  <button onClick={() => patch(c.key, { status: "ready", message: undefined })} className="mt-1 text-xs text-brass hover:underline">
                    Type it in by hand instead
                  </button>
                </div>
              )}

              {c.status === "blocked" && (
                <div className="py-2 text-sm">
                  <p className="font-bold text-cancelled"><Icon name="ban" className="mr-1" />{c.message}</p>
                  <button onClick={() => setCards((l) => l.filter((x) => x.key !== c.key))} className="mt-1 text-xs text-cancelled hover:underline">
                    Remove this card
                  </button>
                </div>
              )}

              {c.status === "saved" && c.booking && (
                <div className="py-2">
                  <div className="text-sm text-delivered">
                    ✓ Saved — {c.booking.customerName} · {c.booking.emirate} · AED {c.booking.codAmount}
                  </div>
                  <div className="font-mono text-3xl font-bold tracking-wider text-navy">CN {c.booking.cnNo}</div>
                </div>
              )}

              {(c.status === "ready" || c.status === "saving" || c.status === "duplicate") && (
                <>
                  <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
                    <div>
                      <label className={lbl}>Bill no.</label>
                      <input value={c.fields.vendorRef} onChange={(e) => setField(c.key, "vendorRef", e.target.value)} className={cls(c, "vendorRef")} />
                    </div>
                    <div>
                      <label className={lbl}>Phone *</label>
                      <input value={c.fields.customerPhone} onChange={(e) => setField(c.key, "customerPhone", e.target.value)} className={cls(c, "customerPhone")} inputMode="tel" />
                    </div>
                    <div>
                      <label className={lbl}>Emirate *</label>
                      <select value={c.fields.emirate} onChange={(e) => setField(c.key, "emirate", e.target.value)} className={cls(c, "emirate")}>
                        <option value="">—</option>
                        {EMIRATES.filter((e) => e !== "EXCHANGED").map((e) => (
                          <option key={e} value={e}>
                            {e}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className={lbl}>COD (AED) *</label>
                      <div className="flex gap-1">
                        <button
                          type="button"
                          title="Make amount minus / plus"
                          onClick={() => {
                            const v = c.fields.codAmount;
                            setField(c.key, "codAmount", v.startsWith("-") ? v.slice(1) : "-" + v);
                          }}
                          className="shrink-0 rounded border border-line px-2 font-mono font-bold"
                        >
                          ±
                        </button>
                        <input
                          value={c.fields.codAmount}
                          onChange={(e) => {
                            const raw = e.target.value.trim();
                            const neg = raw.startsWith("-") || raw.startsWith("−");
                            setField(c.key, "codAmount", (neg ? "-" : "") + raw.replace(/[^\d]/g, ""));
                          }}
                          className={`${cls(c, "codAmount")} min-w-0 flex-1 font-mono font-bold ${c.fields.codAmount.startsWith("-") ? "text-cancelled" : ""}`}
                          inputMode="text"
                        />
                      </div>
                    </div>
                    <div className="col-span-2">
                      <label className={lbl}>Address / area *</label>
                      <input value={c.fields.address} onChange={(e) => setField(c.key, "address", e.target.value)} className={cls(c, "address")} />
                    </div>
                    <div className="col-span-2">
                      <label className={lbl}>Customer name</label>
                      <input value={c.fields.customerName} onChange={(e) => setField(c.key, "customerName", e.target.value)} className={cls(c, "customerName")} />
                    </div>
                    <div className="col-span-2">
                      <label className={lbl}>Items</label>
                      <input value={c.fields.items} onChange={(e) => setField(c.key, "items", e.target.value)} className={cls(c, "items")} />
                    </div>
                    <div>
                      <label className={`${lbl} flex items-center justify-between`}>
                        <span>Agent{needBill ? " *" : ""}</span>
                        <button
                          type="button"
                          onClick={() => setField(c.key, "agent", c.fields.agent === NO_AGENT ? "" : NO_AGENT)}
                          className={`rounded border px-1.5 text-[10px] ${c.fields.agent === NO_AGENT ? "border-gold bg-gold font-bold text-navy" : "border-line"}`}
                        >
                          Not mentioned
                        </button>
                      </label>
                      <select value={c.fields.agent} onChange={(e) => setField(c.key, "agent", e.target.value)} className={`${cls(c, "agent")} font-bold`}>
                        <option value="">—</option>
                        <option value={NO_AGENT}>Not mentioned</option>
                        {c.fields.agent && ![...EW_AGENTS, NO_AGENT].includes(c.fields.agent as never) && <option value={c.fields.agent}>{c.fields.agent} (?)</option>}
                        {EW_AGENTS.map((a) => (
                          <option key={a} value={a}>
                            {a}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className={`${lbl} flex items-center justify-between`}>
                        <span>Notes</span>
                        <span className={`flex cursor-pointer items-center gap-1 ${PICKUP_RE.test(c.fields.notes) ? "font-extrabold text-navy" : ""}`}>
                          <input
                            type="checkbox"
                            checked={PICKUP_RE.test(c.fields.notes)}
                            onChange={(e) => {
                              const rest = c.fields.notes.split(/\s*·\s*/).filter((x) => x && !PICKUP_RE.test(x));
                              setField(c.key, "notes", (e.target.checked ? ["PICKUP", ...rest] : rest).join(" · "));
                            }}
                          />
                          Pickup
                        </span>
                      </label>
                      <input value={c.fields.notes} onChange={(e) => setField(c.key, "notes", e.target.value)} className={cls(c, "notes")} placeholder="e.g. TOP URGENT" />
                    </div>
                  </div>
                  {c.message && <p className={`mt-2 text-sm ${c.status === "duplicate" ? "text-cancelled" : "text-pending"}`}>{c.message}</p>}
                  <div className="mt-2 flex flex-wrap gap-3">
                    {c.status === "duplicate" ? (
                      <button onClick={() => saveCard(c, true)} className="rounded bg-cancelled px-3 py-1.5 font-mono text-[11px] uppercase text-white">
                        It&apos;s a different order — save anyway
                      </button>
                    ) : (
                      <button
                        onClick={() => saveCard(c)}
                        disabled={c.status === "saving"}
                        className="rounded bg-navy px-3 py-1.5 font-mono text-[11px] uppercase text-paper hover:bg-navy-2 disabled:opacity-50"
                      >
                        {c.status === "saving" ? "Saving…" : "Save this one"}
                      </button>
                    )}
                    <button onClick={() => setCards((l) => l.filter((x) => x.key !== c.key))} className="text-xs text-cancelled hover:underline">
                      Remove
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        ))}
      </div>

      {bigPhoto && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4" onClick={() => setBigPhoto(null)}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={bigPhoto} alt="Order slip" className="max-h-full max-w-full object-contain" />
        </div>
      )}
    </div>
  );
}

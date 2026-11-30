"use client";

import { FormEvent, useEffect, useRef, useState } from "react";
import CustomerRiskBadge from "@/components/CustomerRiskBadge";
import { Booking, BookingInput, EMIRATES } from "@/types";
import { parseWhatsappOrder, ParsedOrder, moveAddressOutOfItems } from "@/lib/parseWhatsappOrder";
import { emirateWarning } from "@/lib/areas";
import { apiFetch, ApiClientError } from "@/lib/api";
import { ESCALO_PRODUCTS, INSPIRED_PRODUCTS } from "@/lib/products";
import { confirmDialog } from "@/components/ui/Feedback";

/**
 * Vendor "New consignment" form — compact, fits one phone screen.
 * Paste: one tap reads the copied message and fills the form straight away;
 * the vendor reads / edits and taps Save.
 */

const EMPTY = { vendorRef: "", customerName: "", customerPhone: "", address: "", emirate: "DUBAI", items: "", codAmount: "", notes: "" };
type FormState = typeof EMPTY;

const inp =
  "h-11 w-full rounded-[11px] border border-[#1F2636] bg-[#0F1420] px-3 text-[13px] text-[#F2F4F8] outline-none placeholder:text-[#6B7385] focus:border-[#D9B55A]";
const lab = "mb-1 block text-[9.5px] tracking-[.08em] text-[#8B93A7]";

const MsgIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="M4 5h16v11H9l-5 4z" />
  </svg>
);

export default function VendorQuickForm({
  editing,
  onSubmit,
  onCancelEdit,
  onPhotos,
}: {
  editing?: Booking | null;
  onSubmit: (input: BookingInput) => Promise<void>;
  onCancelEdit?: () => void;
  onPhotos?: () => void;
}) {
  const [form, setForm] = useState<FormState>(EMPTY);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState("");
  const [glow, setGlow] = useState(0); // bumps on each fill → gold glow on the boxes
  // Browser didn't allow reading the clipboard → a box to paste into by hand (fills on paste).
  const [manual, setManual] = useState(false);
  const aiRun = useRef(0);
  const emWarn = emirateWarning(form.emirate, form.address);

  useEffect(() => {
    aiRun.current++;
    if (editing) {
      setForm({
        vendorRef: editing.vendorRef ?? "",
        customerName: editing.customerName,
        customerPhone: editing.customerPhone,
        address: editing.address,
        emirate: editing.emirate,
        items: editing.items ?? "",
        codAmount: String(editing.codAmount),
        notes: editing.notes ?? "",
      });
    } else setForm(EMPTY);
    setError("");
    setNote("");
  }, [editing]);

  const set = (k: keyof FormState) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });

  function readMessage(text: string) {
    const t = text.trim();
    if (!t) return;
    setManual(false);
    const p = parseWhatsappOrder(t);
    // Copied something that isn't an order (a link, one word…) → don't wipe the form.
    if (!p.customerName && !p.customerPhone && !p.address && p.codAmount === undefined) {
      setError("The copied text doesn't look like an order — copy the customer's message and tap Paste again.");
      return;
    }
    fill(t, p);
  }

  async function pasteTap() {
    setError("");
    try {
      const text = await navigator.clipboard.readText();
      if (text.trim()) return readMessage(text);
      setError("Nothing copied — copy the customer's WhatsApp message first.");
    } catch {
      // Browser didn't allow reading the clipboard → let them paste by hand.
      setManual(true);
    }
  }

  // Fill the form from the message (the emirate the customer wrote is kept as written).
  function fill(text: string, p: ParsedOrder) {
    const next: FormState = { ...EMPTY, emirate: form.emirate };
    if (p.customerName) next.customerName = p.customerName;
    if (p.customerPhone) next.customerPhone = p.customerPhone;
    if (p.address) next.address = p.address;
    if (p.emirate && EMIRATES.includes(p.emirate)) next.emirate = p.emirate;
    if (p.items) next.items = p.items;
    if (p.codAmount !== undefined) next.codAmount = String(p.codAmount);
    if (p.notes) next.notes = p.notes;
    if (p.vendorRef) next.vendorRef = p.vendorRef;
    setForm(next);
    setGlow((g) => g + 1);
    const missing = [!p.customerName && "name", !p.customerPhone && "phone", !p.address && "address", p.codAmount === undefined && "amount"].filter(Boolean);
    const warn: string[] = [];
    if (missing.length) warn.push(`Not found: ${missing.join(", ")} — please type ${missing.length > 1 ? "them" : "it"}.`);
    if (p.codAmount && p.itemSum !== undefined && p.itemSum !== p.codAmount) warn.push(`Item prices add up to AED ${p.itemSum} but the total says AED ${p.codAmount} — check the amount.`);
    if (p.notes?.startsWith("Prepaid")) warn.push("Message says paid — amount set to 0.");
    setNote(warn.length ? `! ${warn.join("\n")}` : "Filled — check and save.");
    aiCheck(text, next);
  }

  // Second opinion from AI — only replaces fields the vendor hasn't touched since.
  async function aiCheck(text: string, ruleForm: FormState) {
    const run = ++aiRun.current;
    const low = text.toLowerCase();
    const products = [...ESCALO_PRODUCTS, ...INSPIRED_PRODUCTS].filter((n) => n.length > 2 && low.includes(n.toLowerCase())).slice(0, 60);
    try {
      const res = await apiFetch<{ order: { customerName: string | null; customerPhone: string | null; address: string | null; emirate: string | null; items: string | null; codAmount: number | null; notes: string | null; vendorRef: string | null; unclear: string[] } | null }>(
        "/vendor-portal/message-read",
        { method: "POST", body: { text, products } }
      );
      if (run !== aiRun.current || !res.order) return;
      const a = res.order;
      // the item box never keeps an address part
      const fixed = moveAddressOutOfItems(a.items, a.address);
      a.items = fixed.items || null;
      a.address = fixed.address || null;
      setForm((cur) => {
        const out = { ...cur };
        const put = (k: keyof FormState, v: string | null | undefined) => {
          if (v == null || v === "" || cur[k] !== ruleForm[k]) return;
          if (k === "emirate" && !EMIRATES.includes(v)) return;
          out[k] = v;
        };
        put("customerName", a.customerName);
        put("customerPhone", a.customerPhone);
        put("address", a.address);
        put("emirate", a.emirate);
        put("items", a.items);
        put("codAmount", a.codAmount == null ? null : String(a.codAmount));
        put("notes", a.notes);
        put("vendorRef", a.vendorRef);
        return out;
      });
      const sum = (a.items ?? "").match(/AED\s*([\d,]+)/gi)?.reduce((t, m) => t + Number(m.replace(/[^\d]/g, "")), 0);
      const warn: string[] = [];
      if (sum && a.codAmount != null && sum !== a.codAmount) warn.push(`Item prices add up to AED ${sum} but the amount is AED ${a.codAmount} — check it.`);
      if (a.unclear?.length) warn.push(`Please check: ${a.unclear.join(", ")}.`);
      if (warn.length) setNote(`! ${warn.join("\n")}`);
    } catch {
      /* rules result stays — vendor checks before saving */
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError("");
    const cod = Number(form.codAmount);
    if (form.codAmount.trim() === "" || Number.isNaN(cod)) return setError("Enter the COD amount (0 if prepaid).");
    const payload: BookingInput = {
      vendorRef: form.vendorRef.trim() || undefined,
      customerName: form.customerName.trim(),
      customerPhone: form.customerPhone.trim(),
      address: form.address.trim(),
      emirate: form.emirate,
      items: form.items.trim() || undefined,
      codAmount: Math.round(cod),
      notes: form.notes.trim() || undefined,
    };
    setSaving(true);
    try {
      try {
        await onSubmit(payload);
      } catch (err) {
        const details = err instanceof ApiClientError ? (err.details as { code?: string } | undefined) : undefined;
        if (details?.code !== "POSSIBLE_DUPLICATE") throw err;
        if (!(await confirmDialog(`${err instanceof Error ? err.message : "Possible duplicate."}\n\nIs this a different order? Press OK to save it anyway.`))) {
          setError("Not saved — looks like a duplicate.");
          return;
        }
        await onSubmit({ ...payload, confirmDuplicate: true });
      }
      if (!editing) {
        aiRun.current++;
        setForm({ ...EMPTY, emirate: form.emirate });
        setNote("");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save");
    } finally {
      setSaving(false);
    }
  }

  const g = glow ? `vp-fill-${glow % 2 ? "a" : "b"}` : "";
  const box = (i: number) => ({ className: `${inp} ${g}`, style: { animationDelay: `${0.05 + i * 0.08}s` } });

  return (
    <>
      <form onSubmit={submit} className="flex flex-col gap-2.5">
        {editing ? (
          <div className="flex items-center justify-between rounded-[12px] border border-[#D9B55A66] bg-[#2A2414] px-3 py-2 text-[11px]">
            <span className="font-semibold text-[#D9B55A]">Editing CN {editing.cnNo}</span>
            {onCancelEdit && (
              <button type="button" onClick={onCancelEdit} className="text-[#8B93A7]">
                Cancel
              </button>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-2.5">
            <button type="button" onClick={pasteTap} className="vp-press flex h-10 items-center justify-center gap-2 rounded-[11px] border border-[#D9B55A] text-[10.5px] font-semibold text-[#D9B55A]">
              <MsgIcon /> Paste
            </button>
            <button type="button" onClick={onPhotos} className="vp-press flex h-10 items-center justify-center gap-2 rounded-[11px] border border-[#2A3245] text-[10.5px] font-semibold text-[#D9B55A]">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <path d="M4 8h3l2-3h6l2 3h3v11H4z" />
                <circle cx="12" cy="13" r="3" />
              </svg>
              From photos
            </button>
          </div>
        )}

        {note && (
          <div className={`flex items-start gap-2 text-[10.5px] ${note.startsWith("!") ? "font-semibold text-amber-400" : "text-[#34D399]"}`}>
            <span className="flex-1 whitespace-pre-line">{note.replace(/^! /, "")}</span>
            <button type="button" onClick={() => { setForm({ ...EMPTY, emirate: form.emirate }); setNote(""); aiRun.current++; }} className="text-[10px] text-[#8B93A7]">
              Clear
            </button>
          </div>
        )}

        <div className="flex flex-col gap-2.5">
          <div>
            <label className={lab} htmlFor="qf-name">Customer name *</label>
            <input id="qf-name" key={`n${glow}`} value={form.customerName} onChange={set("customerName")} required maxLength={120} placeholder="Name" {...box(0)} />
          </div>
          <div>
            <label className={lab} htmlFor="qf-phone">Phone *</label>
            <input id="qf-phone" key={`p${glow}`} value={form.customerPhone} onChange={set("customerPhone")} required inputMode="tel" maxLength={30} placeholder="05X XXX XXXX" {...box(1)} />
          </div>
        </div>
        <CustomerRiskBadge phone={form.customerPhone} mode="vendor" excludeCn={editing?.cnNo} />
        <div>
          <label className={lab} htmlFor="qf-addr">Address *</label>
          <input id="qf-addr" key={`a${glow}`} value={form.address} onChange={set("address")} required maxLength={500} placeholder="Building, street, area" {...box(2)} />
        </div>
        <div className="grid grid-cols-2 gap-2.5">
          <div>
            <label className={lab} htmlFor="qf-em">Emirate *</label>
            <select id="qf-em" key={`e${glow}`} value={form.emirate} onChange={set("emirate")} {...box(3)}>
              {EMIRATES.filter((e) => e !== "EXCHANGED").map((e) => (
                <option key={e} value={e}>{e}</option>
              ))}
            </select>
            {emWarn && <div className="mt-1 text-[9.5px] font-semibold text-amber-400">Check: address looks like {emWarn === "ABUDHABI" ? "Abu Dhabi" : emWarn}</div>}
          </div>
          <div>
            <label className={lab} htmlFor="qf-cod">COD (AED) *</label>
            <div className="flex gap-1">
              <input id="qf-cod" key={`c${glow}`} value={form.codAmount} onChange={set("codAmount")} required inputMode="numeric" placeholder="0 if prepaid" {...box(4)} />
              <button
                type="button"
                onClick={() => setForm({ ...form, codAmount: form.codAmount.trim().startsWith("-") ? form.codAmount.trim().slice(1) : `-${form.codAmount.trim()}` })}
                title="Refund: the driver gives this amount to the customer"
                className={`h-11 shrink-0 rounded-[11px] border px-2 text-[9px] font-semibold ${form.codAmount.trim().startsWith("-") ? "border-[#7FA8F0] bg-[#16223A] text-[#7FA8F0]" : "border-[#1F2636] text-[#8B93A7]"}`}
              >
                Refund
              </button>
            </div>
            {form.codAmount.trim().startsWith("-") && <div className="mt-1 text-[9.5px] text-[#7FA8F0]">Refund — driver gives AED {form.codAmount.trim().slice(1) || "…"} to the customer.</div>}
          </div>
        </div>
        <div className="grid grid-cols-2 gap-2.5">
          <div>
            <label className={lab} htmlFor="qf-items">Items</label>
            <input id="qf-items" key={`i${glow}`} value={form.items} onChange={set("items")} maxLength={1500} placeholder="1 box" {...box(5)} />
          </div>
          <div>
            <label className={lab} htmlFor="qf-note">Driver note</label>
            <input id="qf-note" key={`o${glow}`} value={form.notes} onChange={set("notes")} maxLength={500} placeholder="Call first" {...box(6)} />
          </div>
        </div>

        {error && <p className="text-[11px] text-[#F87171]">{error}</p>}

        <button type="submit" disabled={saving} className="vp-press mt-1 flex h-[50px] items-center justify-center rounded-[14px] bg-[#D9B55A] text-[13px] font-semibold text-[#0B0F19] disabled:opacity-60">
          {saving ? "Saving…" : editing ? "Save changes" : "Save"}
        </button>
      </form>

      {/* Only when the browser blocks reading the clipboard: paste here — fills as soon as text lands */}
      {manual && (
        <div className="fixed inset-0 z-50 flex items-start justify-center bg-[#05070Dcc] px-4 pt-[calc(env(safe-area-inset-top)+64px)]" onClick={() => setManual(false)}>
          <div className="vp-in-b w-full max-w-md rounded-[16px] border-[1.5px] border-[#D9B55A] bg-[#131927] p-4 shadow-2xl shadow-black/60" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between text-[11px] font-semibold text-[#D9B55A]">
              <span className="flex items-center gap-2"><MsgIcon /> Paste the message here</span>
              <button type="button" onClick={() => setManual(false)} className="text-[10px] text-[#8B93A7]">Cancel</button>
            </div>
            <textarea
              autoFocus
              rows={4}
              onPaste={(e) => { e.preventDefault(); readMessage(e.clipboardData.getData("text")); }}
              onChange={(e) => e.target.value.trim().length > 15 && readMessage(e.target.value)}
              placeholder="Long-press here and tap Paste"
              className="mt-3 w-full rounded-[11px] border border-[#1F2636] bg-[#0F1420] p-3 text-[12px] normal-case text-[#F2F4F8] outline-none focus:border-[#D9B55A]"
            />
          </div>
        </div>
      )}
    </>
  );
}

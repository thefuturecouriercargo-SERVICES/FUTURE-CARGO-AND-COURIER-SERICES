import { Router } from "express";
import { z } from "zod";
import { prisma } from "../lib/prisma";
import { asyncHandler, ApiError } from "../utils/asyncHandler";
import { authenticate, requireRole } from "../middleware/auth";
import { dubaiDateStr } from "../utils/dates";
import { writeAuditLog } from "../services/audit.service";
import { emitGlobal } from "../lib/socket";
import { createHash } from "crypto";
import { checkReceiptPdf, fileNameRefMismatch } from "../lib/pdfForensics";
import { BANK_CHECK_FROM_DATE, BANK_CHECK_FROM_TIME } from "../lib/bankCheck";

/**
 * Bank-payment receipts (planned 20 Nov 2026, built 22 Nov 2026).
 *  - Driver marks a CN Delivered with payment BANK → must add the receipt (photo or PDF). No typing.
 *  - The receipt is read in the background (amount, date, reference) — file kept 7 days.
 *  - Admin uploads the bank statement → credits are read and matched to the receipts:
 *    RECEIVED (CN marked bank-confirmed) or NOT RECEIVED YET.
 */
const router = Router();
router.use(authenticate);

const MODEL = () => process.env.ANTHROPIC_MODEL || "claude-sonnet-5-5";
const DAY = 24 * 60 * 60 * 1000;
const KEEP_DAYS = 7;
const FROM_TIME = BANK_CHECK_FROM_TIME;

type Part = { type: "image" | "document"; mime: string; base64: string } | { type: "text"; text: string };

async function readWithClaude<T>(part: Part, tool: { name: string; description: string; input_schema: unknown }, prompt: string, maxTokens = 800): Promise<T | null> {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) return null;
  const content =
    part.type === "text"
      ? [{ type: "text", text: part.text }]
      : [{ type: part.type, source: { type: "base64", media_type: part.mime, data: part.base64 } }];
  try {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({
        model: MODEL(),
        max_tokens: maxTokens,
        tools: [tool],
        // Forced tool_choice ("tool"/"any") is refused by newer models — ask for the tool in the prompt instead.
        tool_choice: { type: "auto" },
        messages: [{ role: "user", content: [...content, { type: "text", text: `${prompt}\n\nGive your answer ONLY by calling the ${tool.name} tool.` }] }],
      }),
    });
    const body = (await res.json().catch(() => ({}))) as { content?: { type: string; name?: string; input?: T; text?: string }[] };
    if (!res.ok) {
      console.error("[bank] reader HTTP", res.status, JSON.stringify(body).slice(0, 300));
      return null;
    }
    const used = body.content?.find((c) => c.type === "tool_use" && c.name === tool.name)?.input;
    if (used) return used;
    // Fallback: the answer came back as plain JSON text.
    const text = (body.content ?? []).filter((c) => c.type === "text").map((c) => c.text ?? "").join("\n");
    const m = text.match(/\{[\s\S]*\}/);
    if (m) {
      try {
        return JSON.parse(m[0]) as T;
      } catch {
        /* ignore */
      }
    }
    console.error("[bank] reader gave no answer", text.slice(0, 200));
    return null;
  } catch (err) {
    console.error("[bank] reader failed", err);
    return null;
  }
}

function parseDataUrl(dataUrl: string, maxBytes: number) {
  const m = String(dataUrl ?? "").match(/^data:(image\/(?:jpeg|png|webp)|application\/pdf);base64,(.+)$/);
  if (!m) throw new ApiError(400, "Receipt must be a photo or a PDF");
  const buf = Buffer.from(m[2], "base64");
  if (buf.length > maxBytes) throw new ApiError(413, "File is too large");
  return { mime: m[1], base64: m[2], buf };
}

// ---------- Receipt reading ----------

/** What genuine receipts from each UAE bank look like (from real receipts the owner shared, 24 Nov 2026). */
const BANK_GUIDE = [
  "OUR ACCOUNT: Future Cargo's account is ADCB 14140235920001, IBAN AE190030014140235920001 (often shown as AE xxx001, XXXX…001 or ****920001). Seeing it is a GOOD sign.",
  "Our name is written MANY ways and all are fine: THE FUTURE CARGO AND COURIER SERVICE(S) LLC OPC, The future cargo, future cargo, THE FUTURE CARGO LLC, Future Cargo And Corrier Service, The future courier services llc, The future car service llc, THE OPC, cut-off names, or masked like THE*** FUT*** CAR*** / THEXXXX FUTXXXX.",
  "GENUINE LAYOUTS (none of these is a sign of a fake):",
  "- ADCB app PDF 'Transfer details': masked sender (L*** C***), To 'THE OPC', reference like 049299826327AS7X. ADCB app screen 'Transfer initiated — Your transaction has been initiated successfully' with only a reference number (no amount) is normal.",
  "- Mashreq / Mashreq NEO 'Fund transfer e-receipt — You have initiated a fund transfer', reference MLC + DDMMYY + digits (MLC2311261575509 = 23 Nov 2026), NO separate date printed. Mashreq app screen 'Transfer successfully initiated! … expected to be credited instantly' is normal.",
  "- Emirates NBD / Emirates Islamic PDF 'Transfer Details' saved from iPhone, 12-character hex reference, line 'Full information of this transaction receipt will be available shortly' — normal, NOT pending.",
  "- Emirates Islamic / DIB-style app screen 'Within the UAE — Your transfer's complete!', reference FT + YY + day-of-year + letters (FT26322GPCTJ).",
  "- ADIB 'Receipt' with status 'Submitted' and reference 530P… — Submitted is normal, NOT pending. A small fee (AED 0.5) is normal.",
  "- Al Maryah Community Bank: 'Transaction Initiated Successfully!', reference IPP-YYYYMMDD-nnnnn, 'Name as per Beneficiary Bank THEXXXX FUTXXXX…', 'Amount Deducted' includes charges.",
  "- Wio: 'Success! Beneficiary added and transfer completed', Transaction ID BNK + YY + day-of-year…, Account type 'Individual'.",
  "- Zand / similar: 'Recipient type Individual', 'Status Delivered', reference like EPHC…",
  "- 'Transfer advice' with Status Success and Total amount including charges & VAT.",
  "- 'Domestic Transfer' screen with 'Transfer On: Now' and Fees — normal confirmation screen.",
  "ALSO NORMAL: wording 'initiated', 'submitted', 'expected to be credited'; purposes like Family Support, Commission, Personal transfer, Own Account Transfer, Cards and Mobile wallet, Financial services; 'Individual' account type; photos of a phone screen; masked names/accounts; no time; no sender name (only 'Savings Account' / 'Smart Account').",
  "AMOUNT: give the TRANSFER amount (e.g. 'Amount', 'Transfer amount', 'Net credit amount') — NOT the total debited with fees/VAT (235.50 → 235, 295.51 → 295). If no amount is shown, use null.",
  "DATE: UAE receipts print dates DAY first — 04/12/2026 is 4 December 2026, not 12 April. If no date is printed, take it from the reference when it carries one (MLC DDMMYY…, IPP-YYYYMMDD-…).",
  "Mark fakeRisk high ONLY for clear editing (mismatched fonts/alignment/pasted patches), a FAILED / REJECTED / CANCELLED transfer, money sent to a different account number than ours, or something that is not a transfer at all.",
].join("\n");

/** Keep the note only for a real problem (failed / rejected / not a transfer), short — no AI essays on the page. */
const PROBLEM = /\b(fail|failed|reject|rejected|declin|cancell?ed|not a (transfer|receipt))/i;
function shortNote(note: string | null | undefined): string | null {
  const n = String(note ?? "").replace(/\s+/g, " ").trim();
  if (!n || !PROBLEM.test(n)) return null;
  const first = n.split(/(?<=[.!])\s/)[0];
  return first.length > 90 ? `${first.slice(0, 87)}…` : first;
}

/** Date hidden inside a reference: MLC DDMMYY…, IPP-YYYYMMDD-…, FT/BNK YY + day-of-year. */
function dateFromRef(ref: string | null | undefined): string | null {
  const t = String(ref ?? "").toUpperCase().replace(/\s/g, "");
  let m = t.match(/^MLC(\d{2})(\d{2})(\d{2})/);
  if (m) return ok(`20${m[3]}-${m[2]}-${m[1]}`);
  m = t.match(/^IPP-?(\d{4})(\d{2})(\d{2})/);
  if (m) return ok(`${m[1]}-${m[2]}-${m[3]}`);
  m = t.match(/^(?:FT|BNK)(\d{2})(\d{3})/);
  if (m) {
    const d = new Date(Date.UTC(2000 + Number(m[1]), 0, Number(m[2])));
    return ok(d.toISOString().slice(0, 10));
  }
  return null;
  function ok(d: string) {
    const x = new Date(d);
    return Number.isNaN(x.getTime()) || x.toISOString().slice(0, 10) !== d ? null : d;
  }
}

/**
 * The receipt's real day. UAE receipts print dates as DD/MM/YYYY, and "04/12/2026" was once read as
 * 12 Apr instead of 4 Dec (CN 47204576, 5 Dec 2026). A date far from the day the receipt was added is
 * tried with day and month swapped; if that still doesn't fit, the day it was added is used.
 */
function sensibleDate(read: string | null | undefined, addedAt: Date): string | null {
  if (!read || !/^\d{4}-\d{2}-\d{2}$/.test(read)) return null;
  const added = new Date(dubaiDateStr(addedAt)).getTime();
  const fits = (d: string) => {
    const t = new Date(d).getTime();
    return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === d && t >= added - 10 * DAY && t <= added + 1 * DAY;
  };
  if (fits(read)) return read;
  const [y, m, d] = read.split("-");
  const swapped = `${y}-${d}-${m}`;
  if (fits(swapped)) return swapped;
  return null;
}

const RECEIPT_TOOL = {
  name: "bank_receipt",
  description: "Details printed on a bank transfer / payment receipt.",
  input_schema: {
    type: "object",
    properties: {
      amount: { type: ["number", "null"], description: "Amount transferred in AED. null if not clearly printed." },
      date: { type: ["string", "null"], description: "Transfer date as YYYY-MM-DD, ONLY if a date is printed on the receipt. null when no date is printed — never guess." },
      reference: { type: ["string", "null"], description: "Transaction / reference number" },
      from: { type: ["string", "null"], description: "Sender name or account" },
      note: { type: ["string", "null"], description: "Anything odd, e.g. 'failed', 'pending', 'not a receipt'" },
      fakeRisk: { type: "string", enum: ["low", "medium", "high"], description: "How likely the receipt is fake, edited or not a real completed transfer" },
      fakeSigns: { type: "array", items: { type: "string" }, description: "Short reasons, in capital letters, e.g. 'AMOUNT DIGITS IN A DIFFERENT FONT'. Empty when it looks genuine." },
    },
    required: ["amount", "date", "reference", "from", "note", "fakeRisk", "fakeSigns"],
  },
};

async function readReceipt(id: string, fileName?: string | null) {
  const r = await prisma.bankReceipt.findUnique({ where: { id } });
  if (!r?.data) return;
  const out = await readWithClaude<{
    amount: number | null;
    date: string | null;
    reference: string | null;
    from: string | null;
    note: string | null;
    fakeRisk?: "low" | "medium" | "high";
    fakeSigns?: string[];
  }>(
    { type: r.mime === "application/pdf" ? "document" : "image", mime: r.mime, base64: Buffer.from(r.data).toString("base64") },
    RECEIPT_TOOL,
    "This is a bank transfer / payment receipt (UAE, AED) a customer sent to pay for a delivery. Read the amount transferred, the date, the reference number and the sender. Use null for anything not clearly printed. In note write ONLY if the transfer FAILED / was REJECTED / CANCELLED or it is not a transfer at all — otherwise null.\n\n" +
      "Also check carefully whether it could be FAKE or EDITED: digits or text in a different font, size, colour or alignment from the rest; blurred, smudged or pasted-looking patches around the amount, date or name; numbers that don't add up; money sent to a different account number; a photo of a screen showing an editing app; a date in the future. Give fakeRisk low when it looks like a normal genuine receipt.\n\n" +
      BANK_GUIDE,
    1200
  );
  await prisma.bankReceipt.update({
    where: { id },
    data: {
      readDone: true,
      readAmount: out?.amount ?? null,
      readDate: dateFromRef(out?.reference) ?? sensibleDate(out?.date, r.createdAt),
      readRef: out?.reference ?? null,
      readFrom: out?.from ?? null,
      readNote: out ? shortNote(out.note) : "COULD NOT READ",
    },
  });
  // Hard file-detail checks (PDF maker, created/modified dates, edit layer, file-name reference).
  const hard: string[] = [];
  if (r.mime === "application/pdf") {
    const printed = dateFromRef(out?.reference) ?? (out?.date && /^\d{4}-\d{2}-\d{2}$/.test(out.date) ? out.date : null);
    hard.push(...(await checkReceiptPdf(Buffer.from(r.data), printed)).flags);
  }
  const nameMiss = fileNameRefMismatch(fileName, out?.reference);
  if (nameMiss) hard.push(nameMiss);
  await checkSuspect(id, out?.fakeRisk ?? null, [...hard, ...(out?.fakeSigns ?? [])], hard);
}

/** Last 9 digits of a phone — "+971 55 123 4567" and "0551234567" are the same customer. */
const phoneKey = (p: string | null | undefined) => String(p ?? "").replace(/\D/g, "").slice(-9);

/**
 * Other CNs this same receipt (same file or same bank reference) was added for, and whether
 * they all belong to the same customer (one transfer paying for several of their orders).
 */
async function receiptGroup(r: { id: string; orderId: string; hash: string | null; readRef: string | null }) {
  const ref = norm(r.readRef);
  const others = await prisma.bankReceipt.findMany({
    where: { id: { not: r.id }, orderId: { not: r.orderId }, OR: [...(r.hash ? [{ hash: r.hash }] : []), ...(ref.length >= 5 ? [{ readRef: { not: null } }] : [])] },
    select: { id: true, orderId: true, cnNo: true, amount: true, hash: true, readRef: true },
    orderBy: { createdAt: "desc" },
    take: 2000,
  });
  const same = others.filter((o) => (r.hash && o.hash === r.hash) || (ref.length >= 5 && norm(o.readRef) === ref));
  const byOrder = new Map<string, (typeof same)[number]>();
  for (const o of same) if (!byOrder.has(o.orderId)) byOrder.set(o.orderId, o);
  const group = [...byOrder.values()];
  if (!group.length) return { group, sameCustomer: false };
  const orders = await prisma.order.findMany({
    where: { id: { in: [r.orderId, ...group.map((g) => g.orderId)] } },
    select: { id: true, custPhone: true, booking: { select: { customerPhone: true } } },
  });
  const keys = orders.map((o) => phoneKey(o.booking?.customerPhone || o.custPhone));
  const sameCustomer = orders.length === group.length + 1 && keys.every((k) => k.length >= 7 && k === keys[0]);
  return { group, sameCustomer };
}

/** Reuse + amount flags for one receipt. One transfer for several orders of the SAME customer is fine when the CNs add up. */
async function reuseAndAmountFlags(r: { id: string; orderId: string; cnNo: number; hash: string | null; readRef: string | null; readAmount: number | null; amount: number }) {
  const why: string[] = [];
  const { group, sameCustomer } = await receiptGroup(r);
  const ref = norm(r.readRef);
  if (group.length && !sameCustomer) {
    const byFile = group.find((g) => r.hash && g.hash === r.hash);
    if (byFile) why.push(`SAME FILE ALREADY USED FOR CN ${byFile.cnNo}`);
    const byRef = group.find((g) => ref.length >= 5 && norm(g.readRef) === ref);
    if (byRef) why.push(`SAME REFERENCE ALREADY USED FOR CN ${byRef.cnNo}`);
  }
  // Split payment: the customer paid one CN with 2 transfers → the receipts together must tally the CN.
  const parts = await prisma.bankReceipt.findMany({ where: { orderId: r.orderId }, select: { id: true, readAmount: true, readDone: true } });
  if (parts.length > 1) {
    if (parts.every((p) => p.readDone)) {
      const amts = parts.map((p) => (p.readAmount != null && p.readAmount > 0 ? p.readAmount : null));
      if (amts.some((a) => a == null)) why.push(`${parts.length} RECEIPTS — AMOUNT NOT READ ON ONE`);
      else {
        const sum = Math.round((amts as number[]).reduce((a, b) => a + b, 0) * 100) / 100;
        if (Math.abs(sum - r.amount) >= 0.5) why.push(`RECEIPT AED ${(amts as number[]).join(" + ")} = ${sum} BUT CN AED ${r.amount}`);
      }
    }
  } else if (r.readAmount != null && r.readAmount > 0) {
    if (group.length && sameCustomer) {
      const total = r.amount + group.reduce((s, g) => s + g.amount, 0);
      if (Math.abs(r.readAmount - total) >= 0.5) {
        const cns = [r.cnNo, ...group.map((g) => g.cnNo)];
        why.push(`RECEIPT AED ${r.readAmount} BUT SAME CUSTOMER'S CNS ${cns.join(" + ")} TOTAL AED ${total}`);
      }
    } else if (Math.abs(r.readAmount - r.amount) >= 0.5) {
      why.push(`RECEIPT AED ${r.readAmount} BUT CN AED ${r.amount}`);
    }
  }
  return { why, group };
}

const REUSE_OR_AMOUNT = /^(SAME FILE|SAME REFERENCE|RECEIPT AED |\d RECEIPTS — )/;

/** Re-work only the reuse/amount part of an existing flag (keeps PDF checks and the visual check's reasons). */
async function recheckReuse(id: string) {
  const r = await prisma.bankReceipt.findUnique({ where: { id } });
  if (!r) return;
  const kept = (r.suspectWhy ?? "").split(" · ").filter((x) => x && !REUSE_OR_AMOUNT.test(x));
  const { why } = await reuseAndAmountFlags(r);
  const unique = [...new Set([...kept, ...why])];
  const suspect = unique.length > 0;
  await prisma.bankReceipt.update({ where: { id }, data: { suspect, suspectWhy: suspect ? unique.join(" · ").slice(0, 600) : null } });
  emitGlobal("bankreceipt:suspect", suspect && !r.suspectOk ? { cnNo: r.cnNo } : {});
}

/** Flags a receipt that looks fake or reused, and rings the admin bell. */
async function checkSuspect(id: string, risk: "low" | "medium" | "high" | null, signs: string[], hard: string[] = []) {
  const r = await prisma.bankReceipt.findUnique({ where: { id } });
  if (!r) return;
  const why: string[] = [...hard];
  if (risk === "high") why.push(...(signs.length ? signs : [`LOOKS ${risk === "high" ? "FAKE" : "DOUBTFUL"}`]).map((x) => x.toUpperCase()));
  const reuse = await reuseAndAmountFlags(r);
  why.push(...reuse.why);
  if (r.readDate) {
    const up = dubaiDateStr(r.createdAt);
    const gap = (new Date(up).getTime() - new Date(r.readDate).getTime()) / DAY;
    if (gap < -1) why.push(`RECEIPT DATE ${r.readDate} IS IN THE FUTURE`);
    else if (gap > 3) why.push(`RECEIPT DATED ${r.readDate} — ${Math.round(gap)} DAYS BEFORE DELIVERY`);
  }
  // Only a clearly failed / rejected transfer or a non-receipt — "initiated", "submitted", "pending" wording is normal.
  if (r.readNote && PROBLEM.test(r.readNote)) why.push(r.readNote.toUpperCase());
  const unique = [...new Set(why)];
  const suspect = unique.length > 0;
  await prisma.bankReceipt.update({ where: { id }, data: { suspect, suspectWhy: suspect ? unique.join(" · ").slice(0, 600) : null } });
  if (suspect && !r.suspectOk) emitGlobal("bankreceipt:suspect", { cnNo: r.cnNo });
  // The earlier CNs sharing this receipt: their "reused" / amount flags depend on this one too.
  for (const g of reuse.group) await recheckReuse(g.id).catch(() => undefined);
  // The other receipt of a split payment: its "adds up" check depends on this one too.
  const sibs = await prisma.bankReceipt.findMany({ where: { orderId: r.orderId, id: { not: r.id } }, select: { id: true } });
  for (const s of sibs) await recheckReuse(s.id).catch(() => undefined);
}

/** CN is bank-confirmed only when EVERY receipt of it (split payment = 2) is RECEIVED. */
async function syncOrderConfirmed(orderId: string) {
  const parts = await prisma.bankReceipt.findMany({ where: { orderId }, select: { status: true } });
  const all = parts.length > 0 && parts.every((p) => p.status === "RECEIVED");
  await prisma.order.updateMany({ where: { id: orderId, payment: "BANK" }, data: { bankPaymentConfirmed: all } });
}

// ---------- Statement reading + matching ----------

type Credit = { date: string | null; amount: number; description: string };

const STATEMENT_TOOL = {
  name: "bank_statement",
  description: "Money-in lines (credits) on a bank statement.",
  input_schema: {
    type: "object",
    properties: {
      from: { type: ["string", "null"], description: "Statement period start YYYY-MM-DD" },
      to: { type: ["string", "null"], description: "Statement period end / last transaction date YYYY-MM-DD" },
      totalCredits: { type: ["number", "null"], description: "'Total no of credits' printed in the statement header, null if not printed" },
      totalCreditAmount: { type: ["number", "null"], description: "'Total Credit Amount' printed in the statement header, null if not printed" },
      credits: {
        type: "array",
        items: {
          type: "object",
          properties: {
            date: { type: ["string", "null"], description: "YYYY-MM-DD" },
            amount: { type: "number", description: "Credit amount in AED (money IN only)" },
            description: { type: "string", description: "Sender name (after B/O), bank reference no, customer reference no and payment details, joined with ' · '" },
          },
          required: ["date", "amount", "description"],
        },
      },
    },
    required: ["from", "to", "credits"],
  },
};

const norm = (s: string | null | undefined) => String(s ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
/** Sender name words (3+ letters) from a receipt, e.g. "MUHAMMED ANSHAD S IBRAHIM" → MUHAMMED, ANSHAD, IBRAHIM. */
const nameWords = (s: string | null | undefined) =>
  String(s ?? "").toUpperCase().split(/[^A-Z]+/).filter((w) => w.length >= 3 && !["MR", "MRS", "MBTRF", "THE", "AND", "LLC"].includes(w));
const nameHits = (words: string[], text: string, from?: string | null) => {
  const t = String(text ?? "").toUpperCase().replace(/[^A-Z]+/g, " ");
  let n = words.filter((w) => t.includes(w)).length;
  // ADCB masks the sender: "L*** C***" → initials L, C in order (LUBAIB CHERAPARAMBIL).
  const initials = (String(from ?? "").toUpperCase().match(/\b([A-Z])[*X]{2,}/g) ?? []).map((x) => x[0]);
  if (initials.length >= 2) {
    const tw = t.split(" ").filter((w) => w.length >= 2 && !["BO", "MBTRF"].includes(w));
    for (let i = 0; i + initials.length <= tw.length; i++) {
      if (initials.every((c, k) => tw[i + k][0] === c)) {
        n += initials.length;
        break;
      }
    }
  }
  return n;
};

/**
 * Check every receipt that is not RECEIVED yet against all statements from the last 30 days.
 *
 * Matching is done for all receipts together, best fit first (11 Dec 2026): a bank line whose
 * sender name or reference fits one receipt goes to that receipt, even if another receipt with
 * the same amount was added earlier. Before, receipts were matched one by one, oldest first, so an
 * older AED 120 receipt took Mohammed Suhain's AED 120 line (and another took Harikrishnan's),
 * leaving their real receipts "not received". A receipt that was matched on amount alone gives its
 * line back when another receipt's name or reference fits that line.
 */
async function matchAll() {
  const statements = await prisma.bankStatement.findMany({ where: { createdAt: { gte: new Date(Date.now() - 30 * DAY) }, state: { not: "FAILED" } }, orderBy: { createdAt: "asc" } });
  if (!statements.length) return { received: 0, notReceived: 0 };
  const credits: (Credit & { key: string })[] = [];
  // Days each statement covers (from → to). A receipt is "not received" only when a statement
  // covers its day — a 4 Dec statement says nothing about a 26 Nov transfer.
  const ranges: { from: string; to: string }[] = [];
  for (const s of statements) {
    const list = s.credits as unknown as Credit[];
    list.forEach((c, i) => credits.push({ ...c, key: `${s.id}:${i}` }));
    const days = list.map((c) => c.date ?? "").filter(Boolean).sort();
    const from = s.fromDate ?? days[0] ?? "";
    const to = s.toDate ?? days[days.length - 1] ?? "";
    if (from && to) ranges.push({ from, to });
  }
  const covered = (day: string) => ranges.some((x) => day >= x.from && day <= x.to);
  const creditByKey = new Map(credits.map((c) => [c.key, c]));
  const lineOf = (c: Credit & { key: string }) => `${c.key} | ${c.date ?? ""} · AED ${c.amount} · ${c.description}`.slice(0, 400);

  type R = Awaited<ReturnType<typeof prisma.bankReceipt.findMany>>[number];
  const dayOf = (r: R) => dateFromRef(r.readRef) ?? sensibleDate(r.readDate, r.createdAt) ?? dubaiDateStr(r.createdAt);
  /** How well a bank line fits a receipt: reference 100, each name word 10, amount only 0; null = can't be it. */
  const fit = (r: R, c: Credit, want: number): number | null => {
    if (Math.abs(c.amount - want) >= 0.5) return null;
    const t = new Date(dayOf(r)).getTime();
    if (c.date && (new Date(c.date).getTime() < t - 2 * DAY || new Date(c.date).getTime() > t + 4 * DAY)) return null;
    const ref = norm(r.readRef);
    const refHit = ref.length >= 5 && norm(c.description).includes(ref) ? 100 : 0;
    return refHit + 10 * nameHits(nameWords(r.readFrom), c.description, r.readFrom);
  };
  const wantOf = (r: R) => (r.readAmount != null && r.readAmount > 0 ? r.readAmount : r.amount);

  // Receipts already RECEIVED by amount alone (no name / reference fit) — their line can go to a better fit.
  const receivedAll = await prisma.bankReceipt.findMany({ where: { status: "RECEIVED", matchLine: { not: null }, createdAt: { gte: FROM_TIME } }, orderBy: { createdAt: "asc" } });
  const weak = receivedAll.filter((r) => {
    if (r.matchLine!.startsWith("manual")) return false;
    const c = creditByKey.get(r.matchLine!.split(" | ")[0]);
    return !!c && (fit(r, c, wantOf(r)) ?? 0) === 0;
  });
  const weakIds = new Set(weak.map((r) => r.id));
  // Credits already used by a received receipt can't pay a second one.
  const used = new Set(receivedAll.filter((r) => !weakIds.has(r.id)).map((r) => r.matchLine!.split(" | ")[0]));
  const open = await prisma.bankReceipt.findMany({ where: { status: { not: "RECEIVED" }, createdAt: { gte: FROM_TIME } }, orderBy: { createdAt: "asc" } });

  // Receipts admin marked "not received" by hand stay that way.
  const manualMarks = new Set(
    (await prisma.auditLog.findMany({ where: { action: "BANK_RECEIPT_MARK", entityId: { in: open.map((r) => r.id) } }, select: { entityId: true } }).catch(() => [] as { entityId: string | null }[])).map((a) => a.entityId!)
  );
  let received = 0;
  let notReceived = 0;
  // One transfer paying several CNs of the same customer: the CNs share one bank line.
  const receivedShared = receivedAll
    .filter((x) => !weakIds.has(x.id))
    .map((x) => ({ id: x.id, orderId: x.orderId, hash: x.hash, readRef: x.readRef, matchLine: x.matchLine }));
  const toMatch: R[] = [];
  for (const r of open) {
    const sharedHit = receivedShared.find((x) => x.orderId !== r.orderId && ((r.hash && x.hash === r.hash) || (norm(r.readRef).length >= 5 && norm(x.readRef) === norm(r.readRef))));
    if (sharedHit && (await receiptGroup(r)).sameCustomer) {
      await prisma.bankReceipt.update({ where: { id: r.id }, data: { status: "RECEIVED", checkedAt: new Date(), matchLine: sharedHit.matchLine } });
      await syncOrderConfirmed(r.orderId);
      await clearFlagIfPaid(r.id);
      received++;
      continue;
    }
    // Split payment (2 receipts): each part is matched by its own amount; unread part can't be matched.
    const isSplit = (await prisma.bankReceipt.count({ where: { orderId: r.orderId } })) > 1;
    if (isSplit && !(r.readAmount != null && r.readAmount > 0)) continue;
    toMatch.push(r);
  }

  // Every possible receipt ↔ line pair, best fit first; then closest date; then the older receipt.
  const pool = [...toMatch, ...weak];
  const pairs: { r: R; c: Credit & { key: string }; score: number; gap: number; order: number }[] = [];
  pool.forEach((r, order) => {
    const t = new Date(dayOf(r)).getTime();
    for (const c of credits) {
      if (used.has(c.key)) continue;
      const score = fit(r, c, wantOf(r));
      if (score == null) continue;
      pairs.push({ r, c, score, gap: Math.abs(new Date(c.date ?? dayOf(r)).getTime() - t), order: weakIds.has(r.id) ? -1 : order });
    }
  });
  // A weak match keeps its own line when nothing fits it better (order -1 = first among equals).
  pairs.sort((a, b) => b.score - a.score || a.gap - b.gap || a.order - b.order);
  const got = new Map<string, Credit & { key: string }>();
  for (const p of pairs) {
    if (got.has(p.r.id) || used.has(p.c.key)) continue;
    got.set(p.r.id, p.c);
    used.add(p.c.key);
  }

  for (const r of weak) {
    const c = got.get(r.id);
    const line = c ? lineOf(c) : null;
    if (line && line.split(" | ")[0] === r.matchLine!.split(" | ")[0]) continue; // keeps its line
    if (line) {
      await prisma.bankReceipt.update({ where: { id: r.id }, data: { checkedAt: new Date(), matchLine: line } });
      continue;
    }
    // Its line went to the receipt it really belongs to.
    const back = covered(dayOf(r)) ? "NOT_RECEIVED" : "WAITING";
    await prisma.bankReceipt.update({ where: { id: r.id }, data: { status: back, checkedAt: back === "WAITING" ? null : new Date(), matchLine: null } });
    await syncOrderConfirmed(r.orderId);
    if (back === "NOT_RECEIVED") notReceived++;
  }

  for (const r of toMatch) {
    const hit = got.get(r.id);
    const day = dayOf(r);
    if (hit) {
      await prisma.bankReceipt.update({ where: { id: r.id }, data: { status: "RECEIVED", checkedAt: new Date(), matchLine: lineOf(hit) } });
      await syncOrderConfirmed(r.orderId);
      await clearFlagIfPaid(r.id);
      received++;
    } else if (covered(day)) {
      // A statement covers the receipt's day but the money isn't there.
      if (r.status !== "NOT_RECEIVED") await prisma.bankReceipt.update({ where: { id: r.id }, data: { status: "NOT_RECEIVED", checkedAt: new Date() } });
      notReceived++;
    } else if (r.status === "NOT_RECEIVED" && r.matchLine == null && r.checkedAt && !manualMarks.has(r.id)) {
      // Marked "not received" earlier by a statement that never covered its day — back to waiting.
      await prisma.bankReceipt.update({ where: { id: r.id }, data: { status: "WAITING", checkedAt: null } });
    }
  }
  return { received, notReceived };
}

/** Money found on the statement → the "looks fake" flag goes, unless the same file / reference was used for another CN. */
// These stay even when the money shows on the statement — admin must check them.
const REUSE = /SAME FILE|SAME REFERENCE|PDF |FILE NAME/;
async function clearFlagIfPaid(id: string) {
  const r = await prisma.bankReceipt.findUnique({ where: { id }, select: { suspect: true, suspectWhy: true, status: true } });
  if (!r || r.status !== "RECEIVED" || !r.suspect) return;
  const keep = (r.suspectWhy ?? "").split(" · ").filter((x) => REUSE.test(x));
  await prisma.bankReceipt.update({ where: { id }, data: { suspect: keep.length > 0, suspectWhy: keep.length ? keep.join(" · ") : null } });
  emitGlobal("bankreceipt:suspect", {});
}

/** Remove receipt files older than 7 days (rows and results stay). */
export async function pruneBankReceipts() {
  await prisma.bankReceipt
    .updateMany({ where: { createdAt: { lt: new Date(Date.now() - KEEP_DAYS * DAY) }, data: { not: null } }, data: { data: null } })
    .catch(() => undefined);
}
void pruneBankReceipts();

/** After a restart: statements left half-read are marked failed (upload again), and receipts that could not be read are read again. */
async function recoverOnStart() {
  const noted = await prisma.bankReceipt
    .findMany({ where: { readNote: { not: null }, NOT: { readNote: "COULD NOT READ" } }, select: { id: true, readNote: true, readRef: true, readDate: true } })
    .catch(() => [] as { id: string; readNote: string | null; readRef: string | null; readDate: string | null }[]);
  for (const n of noted) {
    const fixed = shortNote(n.readNote);
    const refDate = dateFromRef(n.readRef);
    if (fixed !== n.readNote || (refDate && refDate !== n.readDate)) {
      await prisma.bankReceipt.update({ where: { id: n.id }, data: { readNote: fixed, ...(refDate ? { readDate: refDate } : {}) } }).catch(() => undefined);
    }
  }
  // Dates the reader guessed while the bank reference carries the real one (BNK26330… = 26 Nov 2026).
  const withRef = await prisma.bankReceipt
    .findMany({ where: { readRef: { not: null }, createdAt: { gte: new Date(Date.now() - 14 * DAY) } }, select: { id: true, readRef: true, readDate: true, createdAt: true, suspectWhy: true, suspectOk: true, cnNo: true, status: true } })
    .catch(() => [] as { id: string; readRef: string | null; readDate: string | null; createdAt: Date; suspectWhy: string | null; suspectOk: boolean; cnNo: number; status: string }[]);
  for (const w of withRef) {
    const refDate = dateFromRef(w.readRef);
    if (!refDate || refDate === w.readDate) continue;
    const kept = (w.suspectWhy ?? "").split(" · ").filter((x) => x && !/^RECEIPT DATE/.test(x));
    const gap = (new Date(dubaiDateStr(w.createdAt)).getTime() - new Date(refDate).getTime()) / DAY;
    if (gap < -1) kept.push(`RECEIPT DATE ${refDate} IS IN THE FUTURE`);
    else if (gap > 3) kept.push(`RECEIPT DATED ${refDate} — ${Math.round(gap)} DAYS BEFORE DELIVERY`);
    await prisma.bankReceipt
      .update({ where: { id: w.id }, data: { readDate: refDate, ...(w.status === "NOT_RECEIVED" ? { status: "WAITING", checkedAt: null } : {}), suspect: kept.length > 0, suspectWhy: kept.length ? kept.join(" · ").slice(0, 600) : null } })
      .catch(() => undefined);
  }
  if (withRef.length) emitGlobal("bankreceipt:suspect", {});
  const flagged = await prisma.bankReceipt
    .findMany({ where: { suspect: true, suspectOk: false, createdAt: { gte: new Date(Date.now() - 14 * DAY) } }, select: { id: true } })
    .catch(() => [] as { id: string }[]);
  for (const f of flagged) await recheckReuse(f.id).catch(() => undefined);
  const paid = await prisma.bankReceipt.findMany({ where: { status: "RECEIVED", suspect: true }, select: { id: true } }).catch(() => [] as { id: string }[]);
  for (const p of paid) await clearFlagIfPaid(p.id).catch(() => undefined);
  await prisma.bankStatement
    .updateMany({ where: { state: "READING" }, data: { state: "FAILED", result: "READING WAS INTERRUPTED — PLEASE UPLOAD THE STATEMENT AGAIN" } })
    .catch(() => undefined);
  const failed = await prisma.bankReceipt
    .findMany({ where: { data: { not: null }, createdAt: { gte: FROM_TIME }, OR: [{ readDone: false }, { readNote: "COULD NOT READ" }] }, select: { id: true } })
    .catch(() => [] as { id: string }[]);
  for (const f of failed) await readReceipt(f.id).catch(() => undefined);
  // Day/month read the wrong way round (12 Apr instead of 4 Dec) — fix the stored date.
  const dated = await prisma.bankReceipt
    .findMany({ where: { readDate: { not: null }, createdAt: { gte: FROM_TIME } }, select: { id: true, readDate: true, readRef: true, createdAt: true } })
    .catch(() => [] as { id: string; readDate: string | null; readRef: string | null; createdAt: Date }[]);
  for (const d of dated) {
    if (dateFromRef(d.readRef)) continue;
    const fixed = sensibleDate(d.readDate, d.createdAt);
    if (fixed !== d.readDate) await prisma.bankReceipt.update({ where: { id: d.id }, data: { readDate: fixed } }).catch(() => undefined);
  }
  // Match again with the fixed rules, against the statements already uploaded.
  await matchAll().catch(() => undefined);
}
setTimeout(() => void recoverOnStart(), 15_000);
setInterval(() => void pruneBankReceipts(), 6 * 60 * 60 * 1000);

// ---------- Routes ----------

/** Driver (or admin): add the receipt for a BANK CN. */
router.post(
  "/",
  requireRole("DRIVER", "SUPER_ADMIN", "MANAGER"),
  asyncHandler(async (req, res) => {
    // One receipt, or 2 when the customer paid the CN in two transfers (split amount — both must tally the CN).
    const fileSchema = z.object({ dataUrl: z.string().min(20), fileName: z.string().max(200).optional() });
    const body = z
      .object({ orderId: z.string().min(1), dataUrl: z.string().min(20).optional(), fileName: z.string().max(200).optional(), files: z.array(fileSchema).min(1).max(2).optional() })
      .refine((b) => b.files || b.dataUrl, "Send the receipt")
      .parse(req.body);
    const orderId = body.orderId;
    const files = body.files ?? [{ dataUrl: body.dataUrl!, fileName: body.fileName }];
    const order = await prisma.order.findUnique({ where: { id: orderId }, include: { employee: { select: { id: true, name: true } } } });
    if (!order) throw new ApiError(404, "CN not found");
    if (req.user!.role === "DRIVER" && order.employeeId !== req.user!.sub) throw new ApiError(403, "This CN is not yours");
    const parsed = files.map((f) => ({ ...parseDataUrl(f.dataUrl, 4_500_000), fileName: f.fileName }));
    const hashes = parsed.map((f) => createHash("sha256").update(f.buf).digest("hex"));
    if (hashes.length === 2 && hashes[0] === hashes[1]) throw new ApiError(400, "BOTH RECEIPTS ARE THE SAME FILE — ADD THE SECOND RECEIPT");
    if (await prisma.bankReceipt.count({ where: { orderId, status: "RECEIVED" } })) throw new ApiError(400, "THIS CN'S BANK PAYMENT IS ALREADY CONFIRMED");
    // New receipts replace the earlier ones for the same CN.
    await prisma.bankReceipt.deleteMany({ where: { orderId } });
    const ids: string[] = [];
    for (let i = 0; i < parsed.length; i++) {
      const r = await prisma.bankReceipt.create({
        data: {
          orderId,
          cnNo: order.cnNo,
          employeeId: order.employeeId,
          employeeName: order.employee.name,
          amount: order.total,
          mime: parsed[i].mime,
          data: parsed[i].buf,
          hash: hashes[i],
        },
        select: { id: true },
      });
      ids.push(r.id);
    }
    await prisma.order.updateMany({ where: { id: orderId, payment: "BANK" }, data: { bankPaymentConfirmed: false } });
    void (async () => {
      for (let i = 0; i < ids.length; i++) await readReceipt(ids[i], parsed[i].fileName);
      await matchAll();
    })().catch(() => undefined);
    res.json({ ok: true, ids });
  })
);

/** Does this CN already have a receipt? */
router.get(
  "/has/:orderId",
  asyncHandler(async (req, res) => {
    const list = await prisma.bankReceipt.findMany({ where: { orderId: req.params.orderId }, orderBy: { createdAt: "desc" }, select: { id: true, status: true } });
    res.json({ has: list.length > 0, count: list.length, status: list[0]?.status ?? null });
  })
);

/** View a receipt file (kept 7 days). */
router.get(
  "/:id/file",
  asyncHandler(async (req, res) => {
    const r = await prisma.bankReceipt.findUnique({ where: { id: req.params.id } });
    if (!r) throw new ApiError(404, "Receipt not found");
    if (req.user!.role === "DRIVER" && r.employeeId !== req.user!.sub) throw new ApiError(403, "Not yours");
    if (!r.data) throw new ApiError(410, "Receipt file removed after 7 days");
    res.setHeader("Content-Type", r.mime);
    res.setHeader("Content-Disposition", `inline; filename="receipt-${r.cnNo}.${r.mime === "application/pdf" ? "pdf" : "jpg"}"`);
    res.send(Buffer.from(r.data));
  })
);

/** Admin list: receipts + BANK deliveries (last 7 days) that have no receipt. */
router.get(
  "/",
  requireRole("SUPER_ADMIN", "MANAGER"),
  asyncHandler(async (_req, res) => {
    const since = new Date(Math.max(Date.now() - 14 * DAY, FROM_TIME.getTime()));
    const receipts = await prisma.bankReceipt.findMany({
      where: { createdAt: { gte: FROM_TIME }, OR: [{ createdAt: { gte: since } }, { status: { not: "RECEIVED" } }] },
      orderBy: { createdAt: "desc" },
      select: {
        id: true, orderId: true, cnNo: true, employeeName: true, amount: true, mime: true, readAmount: true, readDate: true, readRef: true,
        readFrom: true, readNote: true, readDone: true, status: true, matchLine: true, checkedAt: true, createdAt: true,
        suspect: true, suspectWhy: true, suspectOk: true,
      },
    });
    const withFile = new Set(
      (await prisma.bankReceipt.findMany({ where: { id: { in: receipts.map((r) => r.id) }, data: { not: null } }, select: { id: true } })).map((r) => r.id)
    );
    const orders = await prisma.order.findMany({
      where: { id: { in: receipts.map((r) => r.orderId) } },
      select: { id: true, vendor: { select: { name: true } }, booking: { select: { customerName: true } }, status: true, payment: true },
    });
    const byId = new Map(orders.map((o) => [o.id, o]));
    // Split payments: receipts sharing one CN, in the order they were added.
    const partsOf = new Map<string, { id: string; readAmount: number | null }[]>();
    for (const r of [...receipts].reverse()) partsOf.set(r.orderId, [...(partsOf.get(r.orderId) ?? []), { id: r.id, readAmount: r.readAmount }]);

    // BANK deliveries in the last 7 days with no receipt at all.
    const bankDone = await prisma.order.findMany({
      where: { payment: "BANK", status: "DELIVERED", date: { gte: BANK_CHECK_FROM_DATE }, resolvedAt: { gte: new Date(Math.max(Date.now() - KEEP_DAYS * DAY, FROM_TIME.getTime())) } },
      select: { id: true, cnNo: true, total: true, resolvedAt: true, bankPaymentConfirmed: true, vendor: { select: { name: true } }, employee: { select: { name: true } }, booking: { select: { customerName: true } } },
      orderBy: { resolvedAt: "desc" },
    });
    const has = new Set((await prisma.bankReceipt.findMany({ where: { orderId: { in: bankDone.map((o) => o.id) } }, select: { orderId: true } })).map((r) => r.orderId));
    const missing = bankDone
      .filter((o) => !has.has(o.id))
      .map((o) => ({ orderId: o.id, cnNo: o.cnNo, total: o.total, on: o.resolvedAt?.toISOString() ?? null, driver: o.employee.name, vendor: o.vendor.name, customer: o.booking?.customerName ?? null, confirmed: o.bankPaymentConfirmed }));

    const lastStatement = await prisma.bankStatement.findFirst({ orderBy: { createdAt: "desc" }, select: { fileName: true, toDate: true, createdAt: true, credits: true, state: true, result: true } });
    res.json({
      receipts: receipts.map((r) => {
        const o = byId.get(r.orderId);
        return {
          ...r,
          parts: partsOf.get(r.orderId)?.length ?? 1,
          partNo: (partsOf.get(r.orderId)?.findIndex((p) => p.id === r.id) ?? 0) + 1,
          partsTotal: (partsOf.get(r.orderId) ?? []).every((p) => p.readAmount != null)
            ? Math.round((partsOf.get(r.orderId) ?? []).reduce((a, p) => a + (p.readAmount ?? 0), 0) * 100) / 100
            : null,
          matchLine: r.matchLine ? r.matchLine.split(" | ").slice(1).join(" | ") : null,
          createdAt: r.createdAt.toISOString(),
          checkedAt: r.checkedAt?.toISOString() ?? null,
          hasFile: withFile.has(r.id),
          vendor: o?.vendor.name ?? null,
          customer: o?.booking?.customerName ?? null,
          orderStatus: o?.status ?? null,
          payment: o?.payment ?? null,
        };
      }),
      missing,
      lastStatement: lastStatement
        ? { fileName: lastStatement.fileName, toDate: lastStatement.toDate, at: lastStatement.createdAt.toISOString(), credits: (lastStatement.credits as unknown as Credit[]).length, state: lastStatement.state, result: lastStatement.result }
        : null,
    });
  })
);

/** Admin uploads the bank statement (PDF / photo, or Excel/CSV sent as text). */
router.post(
  "/statement",
  requireRole("SUPER_ADMIN", "MANAGER"),
  asyncHandler(async (req, res) => {
    const body = z
      .object({ fileName: z.string().max(200), dataUrl: z.string().optional(), text: z.string().max(400_000).optional() })
      .refine((b) => b.dataUrl || b.text, "Send a file")
      .parse(req.body);
    let part: Part;
    if (body.text) part = { type: "text", text: `Bank statement (${body.fileName}) as rows:\n${body.text}` };
    else {
      const f = parseDataUrl(body.dataUrl!, 9_000_000);
      part = { type: f.mime === "application/pdf" ? "document" : "image", mime: f.mime, base64: f.base64 };
    }
    if (!process.env.ANTHROPIC_API_KEY) throw new ApiError(503, "Statement reader is not set up (ANTHROPIC_API_KEY missing)");
    const user = await prisma.user.findUnique({ where: { id: req.user!.sub }, select: { name: true } });
    const st = await prisma.bankStatement.create({ data: { fileName: body.fileName, uploadedBy: user?.name ?? null, credits: [], state: "READING" } });
    emitGlobal("sharetask:changed", { task: "BANK_STATEMENT" }); // clears the daily bank statement reminder
    const userId = req.user!.sub;
    // Reading a statement can take a minute — done in the background; the page polls GET /.
    void (async () => {
      try {
        type StOut = { from: string | null; to: string | null; totalCredits?: number | null; totalCreditAmount?: number | null; credits: Credit[] };
        const PROMPT =
          "This is a UAE bank statement (e.g. ADCB / Emirates Islamic layout) of a courier company. List EVERY credit (money IN) line with its date, amount in AED and the text that identifies it. " +
          "Each transaction row can wrap over several printed lines — keep one entry per Sr.No. The Credit Amount column holds the money in; the Debit column shows '-' for credits; Running Balance is NOT the amount. " +
          "Dates like 23-Nov-2026 become 2026-11-23. In description put the sender name (the name after B/O, or Remitter Info), the bank reference no, the customer reference no and any payment details (e.g. 'escalo perfume'), joined with ' · '. " +
          "Skip debits, balances and totals. Also give the statement period (Start Date / End Date) and the header's 'Total no of credits' and 'Total Credit Amount'.";
        const sumOf = (o: StOut) => Math.round((o.credits ?? []).filter((c) => typeof c.amount === "number" && c.amount > 0).reduce((a, c) => a + c.amount, 0) * 100) / 100;
        const agrees = (o: StOut) =>
          (o.totalCredits == null || (o.credits ?? []).filter((c) => c.amount > 0).length === o.totalCredits) &&
          (o.totalCreditAmount == null || Math.abs(sumOf(o) - o.totalCreditAmount) < 0.5);
        let out = await readWithClaude<StOut>(part, STATEMENT_TOOL, PROMPT, 16000);
        // The statement prints its own totals — if what was read doesn't add up, read it once more.
        if (out && !agrees(out)) {
          const again = await readWithClaude<StOut>(part, STATEMENT_TOOL, PROMPT + " Read very carefully: the number of credits and their sum must equal the header totals.", 16000);
          if (again && (agrees(again) || !out)) out = again;
        }
        const totalsNote =
          out && !agrees(out)
            ? ` · CHECK: READ ${(out.credits ?? []).length} CREDITS = AED ${sumOf(out)}, STATEMENT SAYS ${out.totalCredits ?? "?"} = AED ${out.totalCreditAmount ?? "?"}`
            : out && out.totalCreditAmount != null
              ? ` · TOTAL AED ${out.totalCreditAmount} MATCHES`
              : "";
        if (!out) {
          await prisma.bankStatement.update({ where: { id: st.id }, data: { state: "FAILED", result: "COULD NOT READ THE STATEMENT — TRY A CLEARER FILE" } });
          return;
        }
        const valid = (d: string | null | undefined) => (d && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null);
        const credits = (out.credits ?? [])
          .filter((c) => typeof c.amount === "number" && c.amount > 0)
          .map((c) => ({ date: valid(c.date), amount: Math.round(c.amount * 100) / 100, description: String(c.description ?? "").slice(0, 200) }));
        await prisma.bankStatement.update({
          where: { id: st.id },
          data: { fromDate: valid(out.from), toDate: valid(out.to) ?? credits.map((c) => c.date ?? "").sort().pop() ?? null, credits },
        });
        // Make sure every receipt has been read before matching.
        const unread = await prisma.bankReceipt.findMany({
          where: { data: { not: null }, createdAt: { gte: FROM_TIME }, OR: [{ readDone: false }, { readNote: "COULD NOT READ" }] },
          select: { id: true },
        });
        for (const u of unread) await readReceipt(u.id);
        const result = await matchAll();
        await prisma.bankStatement.update({
          where: { id: st.id },
          data: { state: "DONE", result: `${credits.length} CREDITS READ · ${result.received} RECEIVED · ${result.notReceived} NOT RECEIVED YET${totalsNote}` },
        });
        await writeAuditLog({ userId, action: "BANK_STATEMENT", entity: "BankStatement", entityId: st.id, meta: { file: body.fileName, credits: credits.length, ...result } });
      } catch (err) {
        console.error("[bank] statement failed", err);
        await prisma.bankStatement.update({ where: { id: st.id }, data: { state: "FAILED", result: "SOMETHING WENT WRONG WHILE READING" } }).catch(() => undefined);
      }
    })();
    res.json({ ok: true, id: st.id });
  })
);

/** Bell: receipts that look fake / reused and nobody has checked yet. */
router.get(
  "/suspect",
  requireRole("SUPER_ADMIN", "MANAGER"),
  asyncHandler(async (_req, res) => {
    const list = await prisma.bankReceipt.findMany({
      where: { suspect: true, suspectOk: false },
      orderBy: { createdAt: "desc" },
      select: { id: true, cnNo: true, employeeName: true, amount: true, suspectWhy: true, createdAt: true },
      take: 100,
    });
    res.json({ list });
  })
);

/** Admin checked a flagged receipt and it is fine. */
router.post(
  "/:id/suspect-ok",
  requireRole("SUPER_ADMIN", "MANAGER"),
  asyncHandler(async (req, res) => {
    await prisma.bankReceipt.update({ where: { id: req.params.id }, data: { suspectOk: true } });
    emitGlobal("bankreceipt:suspect", {});
    res.json({ ok: true });
  })
);

/** Admin: mark a receipt received / not received by hand (e.g. after checking the bank app). */
router.post(
  "/:id/mark",
  requireRole("SUPER_ADMIN", "MANAGER"),
  asyncHandler(async (req, res) => {
    const { status } = z.object({ status: z.enum(["RECEIVED", "NOT_RECEIVED", "WAITING"]) }).parse(req.body);
    const r = await prisma.bankReceipt.update({ where: { id: req.params.id }, data: { status, checkedAt: new Date(), matchLine: status === "RECEIVED" ? "manual | MARKED BY ADMIN" : null } });
    await syncOrderConfirmed(r.orderId);
    if (status === "RECEIVED") await clearFlagIfPaid(r.id);
    await writeAuditLog({ userId: req.user!.sub, action: "BANK_RECEIPT_MARK", entity: "BankReceipt", entityId: r.id, meta: { status, cnNo: r.cnNo } });
    res.json({ ok: true });
  })
);

export default router;

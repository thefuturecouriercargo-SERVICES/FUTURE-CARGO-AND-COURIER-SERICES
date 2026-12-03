/**
 * Best-effort parser for a WhatsApp order message pasted by a vendor.
 * Fills what it can recognise; the vendor reviews every field before saving.
 *
 * Tuned for the two formats Inspired / Escalo receive:
 *  1. WhatsApp catalog confirmation — "✅ Order Received Successfully!", name,
 *     "Ph:", address, "🔹 *product*" blocks with "- Qty : 1", "*Total:* 195.00",
 *     plus thank-you / delivery boilerplate.
 *  2. Manual message — name, "Address:…", "Emirate sharjha", "Mobile no:…",
 *     item lines "Akoya-AED 40," and "Total-AED 160".
 * Also handles generic "Label: value" messages.
 */

import { emirateOfArea, isKnownArea } from "./areas";
import { isKnownProduct } from "./products";

export interface ParsedOrder {
  customerName?: string;
  customerPhone?: string;
  address?: string;
  emirate?: string;
  items?: string;
  codAmount?: number;
  notes?: string;
  vendorRef?: string;
  /** Sum of item prices (+ delivery fee) — to flag when it doesn't match the Total line. */
  itemSum?: number;
}

// Emirate words, including common misspellings seen in real messages.
const EMIRATE_WORDS: [RegExp, string][] = [
  [/\bal\s*ain\b|\balain\b/i, "AL AIN"],
  [/\babu\s*dh?abi\b|\babudh?abi\b|\bauh\b|\bmussafah\b|\bkhalifa\s*city\b|\breem\s*island\b|\bmusaffah\b/i, "ABUDHABI"],
  [/\bras\s*al\s*kh?aima?h?\b|\brak\b/i, "RAS AL KHAIMAH"],
  [/\bumm\s*al\s*q[a-z]*\b|\buaq\b/i, "UMM AL QUWAIN"],
  [/\bfuj[ae]i?rah?\b|\bkhor\s*fakk?an\b|\bkalba\b/i, "FUJAIRAH"],
  [/\bajm[a]+n\b/i, "AJMAN"],
  [/\bsh[a]?r[a]?j[a]?h?\b|\bsharjha\b|\bshj\b|\bal\s*nahda\b|\bmuwaileh\b|\bal\s*majaz\b|\bal\s*taawun\b|\babu\s*shagara\b|\bal\s*qasimia\b/i, "SHARJAH"],
  [/\bdub[a]?[iy]\b|\bdxb\b|\bdeira\b|\bbur\s*dubai\b|\bjlt\b|\bmarina\b|\bal\s*barsha\b|\bkarama\b|\bqusais\b|\bjvc\b|\bmirdif\b|\binternational\s*city\b|\bsilicon\s*oasis\b|\bal\s*nahda\s*1\b|\bdip\b|\bdic\b|\bdso\b|\bjafza\b|\bdafza\b|\bimpz\b|\btecom\b|\bdmcc\b|\bjvt\b|\bjbr\b|\bdifc\b|\bal\s*quoz\b|\bjebel\s*ali\b|\bdubai\s*investment/i, "DUBAI"],
];

// UAE mobiles/landlines in their common written forms.
const PHONE_RE = /(?:\+?971|00971|0)?[\s-]*\(?0?(?:5[024568]|[2-79])\)?[\s-]*\d{3}[\s-]*\d{4}\b/;

// Lines that carry no customer data (confirmation text, separators, headings).
// A label with nothing after it ("Fragrance:", "Items:") — the items follow on the next lines.
const ITEMS_HEADING = /^\(?\s*order\s*here\s*\)?\s*:?$|^(?:fragrances?|perfumes?|scents?|products?|items?|order|order\s+details|your\s+order|selected\s+items?)\s*[:：\-]?$/i;

const BOILERPLATE = [
  /^order\s+received/i,
  /^here\s+(are|is)\s+(your|the)\s+order/i,
  /^order\s+summary/i,
  /^order\s+details?:?$/i,
  /^(new\s+)?order:?$/i,
  /delivery\s+within/i,
  /courier\s+partner/i,
  /^thank\s*(you|s)/i,
  /^(hi|hello|salam|assalam|dear)\b/i,
  /^next\s+type/i,
  /^[-=_*~.\s]+$/,
  /^discount\b/i,
  // Vendor's own order-template text
  /free\s+delivery|delivery\s+(?:all\s+over|across)|cash\s+on\s+delivery\s+available/i,
  /^\(?\s*(?:except|excluding|not\s+including)\b.*\)?$/i,
  /kindly\s+share|please\s+share\s+(?:the|your)|share\s+the\s+following|following\s+details|(?:like|want|wish)\s+to\s+(?:place\s+an\s+)?order|place\s+(?:an|your)\s+order|fill\s+(?:in\s+)?(?:the|your)\s+details/i,
  /^read\s+this\.?$/i,
  /order\s+confirmed\s+after|confirmed\s+after\s+\d+\s+days|delivery\s+(?:with)?in\s+\d+\s*(?:-|to|–)?\s*\d*\s*(?:working\s+)?days/i,
  /^(?:shipping|billing)\s*(?:address|details|info)?\s*:?$/i,
  /^(?:payment\s*(?:method|mode)?\s*[:\-]?\s*)?(?:cod|cash\s*on\s*delivery|cash)\.?$/i,
  /^(?:ok|okay|done|confirmed|order\s+confirmed|your\s+order)\.?$/i,
];

function cleanPhone(raw: string): string {
  let d = raw.replace(/[^\d+]/g, "").replace(/^\+/, "");
  if (d.startsWith("00971")) d = d.slice(5);
  else if (d.startsWith("971")) d = d.slice(3);
  if (!d.startsWith("0")) d = "0" + d;
  if (/^05\d{8}$/.test(d)) return `${d.slice(0, 3)} ${d.slice(3, 6)} ${d.slice(6)}`;
  return d;
}

const EXPLICIT_EMIRATES: [RegExp, string][] = [
  [/\bal\s*ain\b|\balain\b/i, "AL AIN"],
  [/\babu\s*dh?abi\b|\babudh?abi\b/i, "ABUDHABI"],
  [/\bras[\s\-'’]*(?:[aeu]l+)?[\s\-'’]*kh?[aei]{1,2}ma?h?\b/i, "RAS AL KHAIMAH"],
  // Umm Al Quwain · Ummul Kuvain · Um al Qaiwain · Ummulquwain · UAQ
  [/\bu+m+[\s\-'’]*(?:[aeu]l+[\s\-'’]*)?[qkg][aeiouwv]{1,6}n\b|\b[qk]u[wv]+a?i?y?n\b|\bu\.?a\.?q\b/i, "UMM AL QUWAIN"],
  [/\bf[uo]+j+[aeiy]{0,3}r+a*h?\b/i, "FUJAIRAH"],
  [/\bajm[a]+n\b/i, "AJMAN"],
  [/\bsh[a]?r[a]?j[a]?h\b|\bsharjha\b/i, "SHARJAH"],
  [/\bdub[a]?[iy]\b/i, "DUBAI"],
];

function detectEmirate(text: string): string | undefined {
  for (const [re, name] of EXPLICIT_EMIRATES) if (re.test(text)) return name;
  for (const [re, name] of EMIRATE_WORDS) if (re.test(text)) return name;
  return undefined;
}

/** "Dubail", "Sharja", "Abudabi" — an emirate word with a typo (1–2 letters off). */
const EMIRATE_NAMES: [string, string][] = [
  ["dubai", "DUBAI"], ["sharjah", "SHARJAH"], ["ajman", "AJMAN"], ["abudhabi", "ABUDHABI"], ["rasalkhaimah", "RAS AL KHAIMAH"],
  ["fujairah", "FUJAIRAH"], ["ummalquwain", "UMM AL QUWAIN"], ["alain", "AL AIN"],
];
function editDistance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}
function fuzzyEmirate(text: string): string | undefined {
  const t = text.toLowerCase().replace(/[^a-z]/g, "");
  if (t.length < 4) return undefined;
  let best: [number, string] | undefined;
  for (const [k, code] of EMIRATE_NAMES) {
    const dist = editDistance(t, k);
    if (dist <= (k.length <= 5 ? 1 : 2) && (!best || dist < best[0])) best = [dist, code];
  }
  return best?.[1];
}

/** Emirate for the whole order: emirate words first, then a known area name. */
function emirateForOrder(text: string): string | undefined {
  return detectEmirate(text) ?? emirateOfArea(text);
}

const WORD_NUM: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, dozen: 12 };
const UNIT = String.raw`(?:pcs|pc|pieces?|pce|nos|no|numbers?|bottles?|btls?|btl|units?|packs?|pkts?|boxes|box|sets?|qty|quantity)`;
const CUR = String.raw`(?:aed|dhs|dh|dirhams?|drhm)`;
const SIZE_RE = /\b\d+(?:\.\d+)?\s*(?:ml|m\.l|ltr|l|g|gm|gms|grams?|kg|oz|cm|mm|inch|in)\b/gi;
const ADDRESS_WORDS = /\b(dip|dic|dso|jafza|dafza|impz|tecom|dmcc|jvt|jvc|jlt|jbr|difc|street|st\.|st|road|rd|industrial|ind\.?|building|bldg|villa|flat|floor|room|corridor|hallway|lobby|wing|level|mezzanine|basement|entrance|door|near|tower|apartment|apt|block|plot|area|makani|behind|opposite|opp|office|shop|unit|suite|warehouse|store|house|home|gate|cluster|plaza|residence|residency|compound|mall|camp|hotel|school|hospital|clinic|masjid|mosque|signal|roundabout|parking|po\s*box|cent(?:er|re)|business\s+(?:cent(?:er|re)|bay|park)|show\s*-?room|shoroom|metro|station|market|souq|supermarket|hypermarket|pharmacy|bank|restaurant|cafe|cafeteria|stadium|college|university|academy|garage|workshop|labou?r|factory|nissan|toyota|lulu|carrefour|emirates\s*nbd|adcb)\b/i;

/** "2 × Akoya (AED 80)" — the label and order details read this back with splitItems(). */
/** True when an item name is really an address part (and not one of the vendors' products). */
export function looksLikeAddress(name: string): boolean {
  const n = name.replace(/\s+/g, " ").trim();
  if (!n || isKnownProduct(n)) return false;
  return ADDRESS_WORDS.test(n) || !!detectEmirate(n) || PHONE_RE.test(n) || (isKnownArea(n) && !/^[a-z]+$/i.test(n));
}

/**
 * For the AI / photo results: take any address-looking piece out of the items text and add it to
 * the address (if the address doesn't already have it).
 */
export function moveAddressOutOfItems(items: string | null | undefined, address: string | null | undefined): { items: string; address: string } {
  const list = (items ?? "").trim();
  let addr = (address ?? "").trim();
  if (!list) return { items: "", address: addr };
  const parts = /×/.test(list) ? list.split(/\s*,\s*(?=\d+\s*×)/) : list.split(/\s*,\s*/);
  const keep: string[] = [];
  for (const part of parts) {
    const name = part.replace(/^\d+\s*×\s*/, "").replace(/\s*\(AED [\d,.]+\)\s*$/i, "").trim();
    if (name && looksLikeAddress(name)) {
      const words = name.toLowerCase().match(/[a-z0-9]{3,}/g) ?? [];
      const have = addr.toLowerCase();
      const covered = words.length ? words.filter((w) => have.includes(w)).length / words.length : 1;
      if (covered < 0.7) addr = addr ? `${addr}, ${name}` : name;
    } else keep.push(part);
  }
  return { items: keep.join(", "), address: addr };
}

export function fmtItem(qty: number, name: string, price?: number): string {
  return `${qty} × ${name}${price !== undefined && price > 0 ? ` (AED ${price})` : ""}`;
}

export interface ParsedItem { qty: number; name: string; price?: number }

/**
 * One manual item line in any of the ways customers type it, e.g.
 *   "Akoya 2pc-AED 80", "2 Akoya 80aed", "Akoya x2 = 80", "Akoya (2) 80 dhs",
 *   "Akoya qty 2 aed 80", "Akoya*2", "two Akoya", "Akoya 100ml 2 bottles 160",
 *   "Akoya - 2 - 80", "2×Akoya", "Akoya 2nos".
 * Bottle sizes (100ml, 50 g) are kept in the name, never read as the quantity.
 * `strict` (default) only accepts lines with a clear price or quantity marker.
 */
export function parseItemLine(raw: string, strict = true): ParsedItem | null {
  let t = ` ${raw.replace(/[,;.]+\s*$/, "").replace(/\s+/g, " ").trim()} `;
  if (!/[a-z]/i.test(t)) return null;
  let price: number | undefined;
  let qty: number | undefined;
  let marked = false;
  const take = (re: RegExp, f: (m: RegExpMatchArray) => void) => {
    const m = t.match(re);
    if (m) { f(m); t = t.replace(m[0], " "); return true; }
    return false;
  };

  // Protect sizes like "100ml" so they are not read as qty/price.
  const sizes: string[] = [];
  t = t.replace(SIZE_RE, (m) => { sizes.push(m); return ` §${sizes.length - 1}§ `; });

  // "Akoya 40*2=80", "Noir 2 x 35 = 70"
  take(/(\d[\d,]*(?:\.\d+)?)\s*[x×*]\s*(\d[\d,]*(?:\.\d+)?)\s*=\s*(?:aed|dhs?)?\s*(\d[\d,]*(?:\.\d+)?)\s*(?:aed|dhs?|\/-)?/i, (m) => {
    const a = num(m[1]) ?? 0, b = num(m[2]) ?? 0;
    price = num(m[3]);
    const q = a <= 20 && (b > 20 || a <= b) ? a : b <= 20 ? b : undefined;
    if (q) qty = q;
  });

  // Price with currency: "AED 80", "80aed", "80/- dhs"
  if (price === undefined) take(new RegExp(String.raw`[-–:=@]?\s*\b${CUR}\.?\s*[:\-]?\s*(\d[\d,]*(?:\.\d+)?)`, "i"), (m) => (price = num(m[1]))) ||
    take(new RegExp(String.raw`[-–:=@]?\s*(\d[\d,]*(?:\.\d+)?)\s*(?:\/-)?\s*${CUR}\b\.?`, "i"), (m) => (price = num(m[1])));

  // Quantity with a marker
  if (qty === undefined) take(new RegExp(String.raw`\b(?:qty|quantity)\s*[:\-=]?\s*(\d{1,3})\b`, "i"), (m) => (qty = Number(m[1]))) ||
    take(new RegExp(String.raw`(?:^|\s|[-–(])(\d{1,3})\s*${UNIT}\b\.?`, "i"), (m) => (qty = Number(m[1]))) ||
    take(/(?:(?:^|\s)x|[×*])\s*(\d{1,3})\b/i, (m) => (qty = Number(m[1]))) ||
    take(/\b(\d{1,3})\s*[x×*](?=\s|[a-z])/i, (m) => (qty = Number(m[1]))) ||
    take(/\(\s*(\d{1,3})\s*\)/, (m) => (qty = Number(m[1]))) ||
    take(new RegExp(String.raw`^\s*(${Object.keys(WORD_NUM).join("|")})\b\s*(?:${UNIT}\b)?`, "i"), (m) => (qty = WORD_NUM[m[1].toLowerCase()]));
  if (qty !== undefined || price !== undefined) marked = true;

  // Remaining bare numbers: "2 Akoya 80", "Akoya - 2 - 80", "Akoya 80"
  const bare = [...t.matchAll(/(?:^|[\s\-–:=@])(\d[\d,]*(?:\.\d+)?)(?=\s|$|[\-–:=,])/g)].map((m) => ({ s: m[0], n: num(m[1]) ?? 0 }));
  for (const b of bare) {
    if (qty === undefined && b.n >= 1 && b.n <= 20 && (price !== undefined || bare.length > 1 || b === bare[0] && /^\s*\d/.test(t))) {
      qty = b.n; t = t.replace(b.s, " "); marked = true;
    } else if (price === undefined && b.n >= 5) {
      price = b.n; t = t.replace(b.s, " "); marked = true;
    }
  }

  let name = t.replace(/§(\d+)§/g, (_, i) => sizes[Number(i)]).replace(/[\s\-–:=@,*()]+$/g, "").replace(/^[\s\-–:=@,*()]+/g, "").replace(/\s+/g, " ").trim();
  name = name.replace(/\s*[-–]\s*$/, "").replace(/^(?:inspired\s+by\s*:?\s*)/i, "").trim();
  if (!/[a-z]{2}/i.test(name) || name.length > 70) return null;
  if (strict && !marked) return null;
  return { qty: qty && qty > 0 ? qty : 1, name, price };
}

/** Drop "United Arab Emirates" / "UAE" and repeated parts ("Sharjah, Sharjah"). */
function tidyAddress(parts: string[]): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const seg of parts.join(", ").split(/\s*,\s*/)) {
    const t = seg.replace(/\s+/g, " ").trim();
    if (!t || /^(united\s+arab\s+emirates|u\.?a\.?e\.?)$/i.test(t)) continue;
    const k = t.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(t);
  }
  return out.join(", ");
}

function num(s: string): number | undefined {
  const n = Number(s.replace(/,/g, ""));
  return Number.isFinite(n) && n >= 0 && n < 1_000_000 ? Math.round(n) : undefined;
}

/** Strip emojis, WhatsApp bold/italic markers and bullets. */
function tidy(line: string): string {
  return line
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/^\[\d{1,2}\/\d{1,2}\/\d{2,4},?\s*\d{1,2}:\d{2}(?::\d{2})?\s*(?:[AP]M)?\]\s*[^:]{1,40}:\s*/i, "")
    .replace(/^\d{1,2}\/\d{1,2}\/\d{2,4},?\s*\d{1,2}:\d{2}(?::\d{2})?\s*(?:[AP]M)?\s*[-–]\s*[^:]{1,40}:\s*/i, "")
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}\u{200D}]/gu, "")
    .replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069\u00A0]/g, " ")
    .replace(/(\d)\s*\*\s*(?=\d)/g, "$1×") // "40*2" is a multiplication, not bold
    .replace(/[*_~]/g, "")
    .replace(/^[\s•\-–—>·]+/, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** A form field's label at the start of a line ("Name:", "Contact Number -", "Emirate", "Address,"). */
const FIELD_LABEL =
  /^(?:customer\s*)?(?:full\s*)?(?:name|(?:phone|mobile|mob|contact|whats\s*app|whatsapp)(?:\s*(?:number|num|no\.?))?|tel|emirates?|city|state|address|addr|location|area|landmark|building)\b\s*(?:[:：=\-–,]|$)/i;

/**
 * "Name" alone on a line and "Sabeera" on the next → "Name: Sabeera". Only joins when the label line
 * has nothing after it and the next line isn't another label.
 */
function joinLabelLines(lines: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const t = tidy(lines[i]).replace(/[:：=\-–,]\s*$/, "").trim();
    if (t && FIELD_LABEL.test(t) && t.split(/\s+/).length <= 3 && FIELD_LABEL.test(t + ":") && !/[:：]\s*\S/.test(tidy(lines[i]))) {
      let j = i + 1;
      while (j < lines.length && !tidy(lines[j])) j++;
      const next = j < lines.length ? tidy(lines[j]) : "";
      if (next && !FIELD_LABEL.test(next)) {
        out.push(`${t}: ${next}`);
        i = j;
        continue;
      }
      if (!next || FIELD_LABEL.test(next)) continue; // a label with no value — drop it
    }
    out.push(lines[i]);
  }
  return out;
}

export function parseWhatsappOrder(raw: string): ParsedOrder {
  const out: ParsedOrder = {};
  const rawLines = joinLabelLines(raw.split(/\r?\n/));
  const items: string[] = [];
  const addressParts: string[] = [];
  const notes: string[] = [];
  const leftovers: { t: string; i: number }[] = [];
  // Which (non-boilerplate) lines produced an item or a total — plain names next to them are items too.
  const itemLineIdx = new Set<number>();
  let li = -1;
  let itemsSection = false;
  let inAddress = false; // lines right under "Address:" continue the address
  let seenItems = 0;
  let seenTotal: number | undefined;
  let seenPending: unknown = null;
  const itemLi: number[] = []; // line each item came from, to keep the message's order
  const markLine = () => {
    while (itemLi.length < items.length) itemLi.push(Math.max(li, 0));
    if (li >= 0 && (items.length !== seenItems || totalFromLabel !== seenTotal || (pendingItem && pendingItem !== seenPending))) itemLineIdx.add(li);
    seenItems = items.length;
    seenTotal = totalFromLabel;
    seenPending = pendingItem;
  };
  let pendingItem: { name: string; qty: number; rate?: number; amt?: number; fromLabel?: boolean } | null = null;
  let totalFromLabel: number | undefined;
  let subtotal: number | undefined;
  let deliveryFee: number | undefined;
  let prepaid = false;
  let loneAmount: number | undefined;
  const itemPrices: number[] = [];
  const altPhones: string[] = [];
  const addPhone = (p: string) => {
    inAddress = false;
    const c = cleanPhone(p);
    if (!out.customerPhone) out.customerPhone = c;
    else if (c !== out.customerPhone && !altPhones.includes(c)) altPhones.push(c);
  };

  const flushItem = () => {
    if (pendingItem) {
      const price = pendingItem.amt ?? (pendingItem.rate !== undefined ? pendingItem.rate * pendingItem.qty : undefined);
      items.push(fmtItem(pendingItem.qty, pendingItem.name, price));
      if (price !== undefined) itemPrices.push(price);
    }
    pendingItem = null;
  };

  // The order's stated total ("120 AED", "Total: 120"), read up front — a number bigger than it
  // can't be an item's price (e.g. a flat No. "Ss Lootah 305" in an AED 120 order).
  const statedTotal = (() => {
    for (const r of rawLines) {
      const t = tidy(r);
      const m =
        t.match(/^(?:(?:aed|dhs?)\s*(\d[\d,]*(?:\.\d+)?)|(\d[\d,]*(?:\.\d+)?)\s*(?:aed|dhs?|dirhams?))\s*$/i) ??
        t.match(/^(?:grand\s+)?total\s*(?:amount)?\s*[:\-=]?\s*(?:aed|dhs?)?\s*(\d[\d,]*(?:\.\d+)?)/i);
      if (m) return num(m[1] ?? m[2]);
    }
    return undefined;
  })();

  for (const [ri, rawLine] of rawLines.entries()) {
    let line = tidy(rawLine);
    // "• Name: …", "• Contact Number: …" — a bullet in front of a form field, not a product.
    const isProductBullet = /^\s*(?:🔹|🔸|▪️|▫️|•|◾|➤|👉)/u.test(rawLine) && !FIELD_LABEL.test(line);
    if (!line) continue;
    // "( ORDER HERE ) 3pc shoes" — the form's heading with the item on the same line
    const oh = line.match(/^\(?\s*order\s*here\s*\)?\s*[:\-]?\s*([a-z0-9].*)$/i);
    if (oh) line = oh[1].trim();
    // "YOU URGENTLY DELIVERY: yes" / "Urgent delivery: no" (vendor's form field)
    const urg = line.match(/^(?:you\s+)?urgent(?:ly)?\s*deliver(?:y|ed)?\s*[:\-?]?\s*(.*)$/i);
    if (urg) {
      const v = urg[1].trim();
      if (/^(y|yes|yes\b.*|urgent.*|today.*|asap.*)$/i.test(v)) notes.push(`URGENT delivery${/^(y|yes)$/i.test(v) ? "" : `: ${v}`}`);
      // "charge 15 included in total" is the form's own text, not a note for the driver — skip it.
      else if (v && !/^(no|n|normal.*|not\s+urgent.*|-|nil|none)$/i.test(v) && !/\bcharges?\b/i.test(v)) notes.push(`Delivery: ${v}`);
      continue;
    }
    // A form label with nothing typed after it ("SIZE:", "Landmark:") — skip it.
    if (/^(size|colou?r|landmark|remarks?|notes?|place|area\s*name|time)\s*:?\s*$/i.test(line)) continue;
    if (ITEMS_HEADING.test(line)) {
      itemsSection = true;
      inAddress = false;
      continue;
    }
    if (BOILERPLATE.some((re) => re.test(line))) continue;
    markLine();
    li++;

    // --- Map / location links go to notes for the driver
    const url = line.match(/\bhttps?:\/\/\S+|\b(?:maps\.app\.goo\.gl|goo\.gl\/maps|maps\.google\.\S+)\/\S*/i);
    if (url) {
      notes.push(/maps|goo\.gl|location|pin/i.test(line) ? `Location: ${url[0]}` : url[0]);
      line = line.replace(url[0], "").replace(/^(?:location|pin|map|google\s*map)s?\s*(?:link)?\s*[:\-]?\s*$/i, "").trim();
      if (!line) continue;
    }

    // --- Prepaid ("Payment: Paid", "Already paid online", "Prepaid")
    if (/\b(?:pre-?paid|already\s+paid|paid\s+(?:online|already|by\s+card|via|through)|payment\s+(?:done|received|completed)|fully\s+paid)\b|^(?:payment|status)\s*[:\-]?\s*paid\.?$|^paid\.?$/i.test(line) && !/\b(?:to\s+be\s+paid|unpaid|not\s+paid)\b/i.test(line)) {
      prepaid = true;
      continue;
    }

    // --- Delivery fee / subtotal (used only when there is no Total line)
    const fee = line.match(/^(?:delivery|shipping)\s*(?:charges?|fee|cost)?\s*[:\-=]?\s*(?:aed|dhs?)?\s*(\d[\d,]*(?:\.\d+)?|free)/i);
    if (fee) {
      deliveryFee = /free/i.test(fee[1]) ? 0 : num(fee[1]);
      continue;
    }
    const sub = line.match(/^sub\s*-?\s*total\s*[:\-=]?\s*(?:aed|dhs?)?\s*(\d[\d,]*(?:\.\d+)?)/i);
    if (sub) {
      subtotal = num(sub[1]);
      continue;
    }

    // --- Catalog product blocks: "🔹 Inspired by: Noir…" then "Qty : 1", "Rate", "Amt"
    const qty = line.match(/^qty\s*[:\-]?\s*(\d+)/i);
    if (qty) {
      if (pendingItem) pendingItem.qty = Number(qty[1]);
      continue;
    }
    const money = line.match(/^(rate|amt|amount|price|unit\s*price)\s*[:\-]\s*(?:aed|dhs?)?\s*(\d[\d,]*(?:\.\d+)?)/i);
    if (money && pendingItem) {
      const v = num(money[2]);
      if (/^(amt|amount)/i.test(money[1]) || pendingItem.fromLabel) pendingItem.amt = v;
      else pendingItem.rate = v;
      continue;
    }
    if (/^(rate|amt|amount|price|unit\s*price)\s*[:\-]/i.test(line) && pendingItem) continue;
    if (isProductBullet || /^inspired\s+by\s*:/i.test(line)) {
      flushItem();
      const name = line.replace(/^inspired\s+by\s*:\s*/i, "").trim();
      if (name) pendingItem = { name, qty: 1 };
      continue;
    }
    flushItem();

    // --- Order number (kept only as a reference)
    const ref = line.match(/^(?:order|invoice|bill|inv)\s*(?:no\.?|number|id|#)?\s*[:#\-]?\s*#?\s*([A-Za-z]{0,4}\d{3,})\s*$/i);
    if (ref) {
      if (!out.vendorRef) out.vendorRef = ref[1];
      continue;
    }

    // --- Total (wins over any per-item amount)
    const total = line.match(/^(?:grand\s*|net\s*|final\s*)?total\s*(?:amount|price|payable|to\s*(?:pay|collect))?\s*[:\-=]?\s*(?:aed|dhs?|dirhams?)?\s*[:\-]?\s*(\d[\d,]*(?:\.\d+)?)/i);
    if (total) {
      totalFromLabel = num(total[1]);
      continue;
    }
    const cod = line.match(/^(?:cod|cod\s*amount|cash\s*on\s*delivery|cash|to\s*collect|collect|payable|amount(?:\s*to\s*(?:collect|pay|be\s*paid|be\s*collected))?|bill\s*amount|net\s*amount|price|pirce|prise|prize|priсe|cost|total\s*price|payment(?:\s*(?:cod|cash))?)\s*(?:amount)?\s*[:\-=]?\s*(?:cod\s*)?(?:aed|dhs?)?\s*[:\-]?\s*(\d[\d,]*(?:\.\d+)?)/i);
    if (cod) {
      totalFromLabel = num(cod[1]);
      continue;
    }

    // --- "Size 44", "Colour black" right under an item → part of that item, not a new one
    const variant = line.match(/^(size|sz|colou?r|clr|model|variant|type)\s*[:\-=]?\s*([a-z0-9][^]{0,29})$/i);
    const prevPlain = leftovers.length && leftovers[leftovers.length - 1].i === li - 1 && !/\d/.test(leftovers[leftovers.length - 1].t) && leftovers[leftovers.length - 1].t.length <= 40;
    if (variant && (items.length || pendingItem || prevPlain)) {
      const tag = `${variant[1][0].toUpperCase()}${variant[1].slice(1).toLowerCase()} ${variant[2].trim()}`;
      if (pendingItem) pendingItem.name = `${pendingItem.name} · ${tag}`;
      else if (prevPlain && (!items.length || itemLi[itemLi.length - 1] !== li - 1)) {
        // "Shoes" then "Size 44": the line above is the item.
        const prev = leftovers.pop()!;
        items.push(fmtItem(1, `${prev.t} · ${tag}`));
        itemLi.push(prev.i);
        seenItems = items.length;
      } else {
        const k = items.length - 1;
        items[k] = items[k].replace(/^(.*?)( \(AED [\d,]+\))?$/, (_m, a, b) => `${a} · ${tag}${b ?? ""}`);
      }
      continue;
    }

    // --- "Akoya 2 total 80" — a total at the end of another line
    const tail = line.match(/^(.*?[a-z].*?)[\s,;\-–]+(?:grand\s*)?(?:total|cod)\s*(?:amount)?\s*[:\-=]?\s*(?:aed|dhs?)?\s*(\d[\d,]*(?:\.\d+)?)\s*(?:aed|dhs?|dirhams?|\/-)?\s*$/i);
    if (tail) {
      totalFromLabel = num(tail[2]);
      line = tail[1].trim();
    }

    // --- Labelled fields: "Label: value", "Label - value", or "Emirate sharjha"
    const lab = line.match(/^(name|customer(?:\s*name)?|full\s*name|ph|phone|(?:phone|mobile|mob|contact|whats\s*app|whatsapp)\s*(?:number|num|no\.?)|mobile(?:\s*no\.?)?|mob(?:\s*no\.?)?|contact(?:\s*no\.?)?|tel|whats\s*app|whatsapp|number|address|addr|location|loc|place|area\s*name|area|building|landmark|delivery\s*address|delivery\s*time|preferred\s*time|timing|time|emirate|city|state|items?|products?|fragrances?|perfumes?|scents?|order\s*details|notes?|remarks?|instructions?)\s*(?:[:：=\-–,]\s*|\s+(?=\S))(.+)$/i);
    // "No: +971…" — phone
    const noLab = line.match(/^(?:no|num|nmbr|nbr)\.?\s*[:：]\s*(.+)$/i);
    if (noLab && PHONE_RE.test(noLab[1])) {
      for (const pm of noLab[1].matchAll(new RegExp(PHONE_RE.source, "g"))) addPhone(pm[0]);
      continue;
    }

    if (lab) {
      const key = lab[1].toLowerCase();
      inAddress = /^(address|addr|location|loc|delivery\s*address)$/.test(key);
      const value = lab[2].trim().replace(/,$/, "");
      if (/^(ph|phone|mobile|mob|contact|tel|whats|number)/.test(key)) {
        const all = [...value.matchAll(new RegExp(PHONE_RE.source, "g"))];
        for (const pm of all) addPhone(pm[0]);
        if (!all.length) leftovers.push({ t: line, i: li });
      } else if (/^(name|customer|full)/.test(key)) {
        if (!out.customerName) out.customerName = value;
      } else if (/^(address|addr|location|loc|place|area|building|landmark|delivery)/.test(key)) {
        // "Building 4" / "Area 2" without a colon: the word is part of the address
        addressParts.push(/^(building|area)$/.test(key) && !/^\S+\s*[:：=\-–]/.test(line) ? line.replace(/,$/, "") : value);
      } else if (/^(time|timing|delivery\s*time|preferred\s*time)/.test(key)) {
        notes.push(`Time: ${value}`);
      } else if (/^(emirate|city|state)/.test(key)) {
        // Never invent an emirate from a word we don't know ("Dubail" → Dubai; nonsense → left blank).
        const em = detectEmirate(value) ?? fuzzyEmirate(value);
        if (em) out.emirate = em;
        else leftovers.push({ t: value, i: li });
      } else if (/^(item|product|order|fragrance|perfume|scent)/.test(key)) {
        const partsL = value.split(/\s*[,;]\s*/).filter(Boolean);
        const one = partsL.length === 1 ? parseItemLine(partsL[0], false) : null;
        if (one && one.price === undefined && !/\d/.test(partsL[0].replace(SIZE_RE, ""))) {
          // "Product: Akoya" — a "Qty:" / "Price:" line may follow
          pendingItem = { name: one.name, qty: one.qty, fromLabel: true };
          continue;
        }
        for (const part of partsL) {
          const it = parseItemLine(part, false);
          items.push(it ? fmtItem(it.qty, it.name, it.price) : part);
          if (it?.price !== undefined) itemPrices.push(it.price);
        }
      } else {
        notes.push(value);
      }
      continue;
    }

    // --- "Anurag Cp 566905892, Fire Station Road, Muwaileh, Sharjah" — name, phone, address in one line
    const inline = line.match(PHONE_RE);
    if (inline && inline.index !== undefined) {
      const before = line.slice(0, inline.index).replace(/[,\-–:]+\s*$/, "").trim();
      const after = line.slice(inline.index + inline[0].length).replace(/^[\s,\-–:]+/, "").trim();
      const nameLike = before && !/\d/.test(before) && before.split(/\s+/).length <= 5 && !detectEmirate(before);
      if (nameLike && after.length > 3) {
        if (!out.customerName) out.customerName = before;
        addPhone(inline[0]);
        addressParts.push(after);
        continue;
      }
      // "Fatima 0501234567" — name and phone only
      if (nameLike && !after && before.length >= 2) {
        if (!out.customerName) out.customerName = before;
        addPhone(inline[0]);
        continue;
      }
      // "0501234567, Villa 12, Mirdif" — phone then address
      if (!before && after.length > 3 && (ADDRESS_WORDS.test(after) || detectEmirate(after))) {
        addPhone(inline[0]);
        addressParts.push(after);
        continue;
      }
    }

    // --- A line that is only an amount: "120 aed", "AED 120"
    const bare = line.match(/^(?:(?:aed|dhs?)\s*(\d[\d,]*(?:\.\d+)?)|(\d[\d,]*(?:\.\d+)?)\s*(?:aed|dhs?|dirhams?))\s*$/i);
    if (bare) {
      if (totalFromLabel === undefined) totalFromLabel = num(bare[1] ?? bare[2]);
      continue;
    }

    // --- Lines under "Address:" ("Dip 1", "Dubai") are more address, unless clearly an item
    // Stops once the address already names an emirate/area, unless this line is itself one.
    if (inAddress && !itemsSection && !isProductBullet && !PHONE_RE.test(line) &&
        (!emirateForOrder(addressParts.join(" ")) || !!emirateForOrder(line)) &&
        !/[-–=]\s*\d{2,}\s*$/.test(line) &&
        // a known product or a number alone (the amount) ends the address
        !isKnownProduct(line.replace(/\s+\d+\s*$/, "")) && !/^\d{2,6}(?:\.\d+)?\s*(?:\/-)?$/.test(line) &&
        !new RegExp(String.raw`\b${CUR}\b|[x×*]\s*\d|\d\s*[x×*]\s|\d\s*${UNIT}\b|\b(?:qty|quantity)\b`, "i").test(line)) {
      addressParts.push(line);
      continue;
    }
    inAddress = false;

    // --- A number alone on its line ("170") — the amount, when no Total line says otherwise
    const lone = line.match(/^(\d{2,6}(?:\.\d+)?)\s*(?:\/-)?$/);
    if (lone && !PHONE_RE.test(line) && Number(lone[1]) >= 20) {
      loneAmount = num(lone[1]);
      continue;
    }

    // --- Delivery instructions ("Pls delivery on Saturday", "No urgent delivery") → notes, not items
    if (
      /^(?:pls|plz|please|kindly|no\s+urgent)\b|\b(?:deliver\w*|saturday|sunday|monday|tuesday|wednesday|thursday|friday)\b/i.test(line) &&
      !new RegExp(String.raw`\b${CUR}\b|\d\s*${UNIT}\b|[x×*]\s*\d`, "i").test(line) &&
      !/\d{3}/.test(line)
    ) {
      notes.push(line);
      continue;
    }

    // --- Manual item lines in any common style ("Akoya 2pc-AED 80", "2 Akoya 80aed", "Akoya x2", …)
    // A list number ("1.", "2)") in front is not a quantity.
    // "Ss Lootah 305" sitting between address lines ("Near Day to Day" above, "Dubai" below), with a
    // number bigger than the order's total, is a building + flat/room No. — not a product's price.
    const bldg = line.match(/^[a-z][a-z\s'’.&-]{1,40}?\s+(\d{1,5})[a-z]?$/i);
    if (bldg && statedTotal !== undefined && Number(bldg[1]) > statedTotal && !isKnownProduct(line.replace(/\s+\d+[a-z]?$/i, "")) && !PHONE_RE.test(line)) {
      const near = (step: number) => {
        for (let k = ri + step; k >= 0 && k < rawLines.length; k += step) {
          const t = tidy(rawLines[k]);
          if (t) return t;
        }
        return "";
      };
      const addrLike = (t: string) => !!t && !PHONE_RE.test(t) && (ADDRESS_WORDS.test(t) || !!detectEmirate(t) || isKnownArea(t));
      if (addrLike(near(-1)) && addrLike(near(1))) {
        leftovers.push({ t: line, i: li });
        continue;
      }
    }

    const lineBeforeNumber = line;
    line = line.replace(/^\d{1,2}\s*[.)]\s*(?=[a-z])/i, "");
    // A line naming an emirate or area with no AED / qty marker ("132 Ras Al Khor St - … - Dubai") is address.
    const placeLine =
      (!!detectEmirate(line) || isKnownArea(line)) && !isKnownProduct(line.replace(/\b\d+\b/g, " ").replace(/\s+/g, " ").trim()) && !new RegExp(String.raw`\b${CUR}\b|[x×*]\s*\d|\d\s*[x×*]|\d\s*${UNIT}\b|\b(?:qty|quantity)\b`, "i").test(line);
    if (!PHONE_RE.test(line) && !ADDRESS_WORDS.test(line) && !(detectEmirate(line) && !/\d/.test(line)) && !placeLine) {
      // several items on one line: "Akoya 2pc, Noir 1pc", "akoya 2 noir 1", "1 Noir 1 Akoya"
      const noComma = !/[,;]/.test(line) && !detectEmirate(line) && !new RegExp(String.raw`\b${CUR}\b|\btotal\b|[x×*=]\s*\d|\d\s*(?:${UNIT})\b`, "i").test(line);
      const trailing = noComma && /^(?:\s*[a-z][^\d]*?\s+\d{1,2})(?:\s+[a-z][^\d]*?\s+\d{1,2}){1,}\s*$/i.test(line);
      const leading = noComma && /^(?:\s*\d{1,2}\s+[a-z][^\d]*?)(?:\s+\d{1,2}\s+[a-z][^\d]*?){1,}\s*$/i.test(line);
      if (trailing || leading) {
        const re = trailing ? /([a-z][^\d]*?)\s+(\d{1,2})/gi : /(\d{1,2})\s+([a-z][^\d]*?)(?=\s+\d|\s*$)/gi;
        for (const m of line.matchAll(re)) items.push(trailing ? `${m[2]} × ${m[1].trim()}` : `${m[1]} × ${m[2].trim()}`);
        continue;
      }
      // a lone "Akoya 2" (name then a small number)
      const lone = !detectEmirate(line) && !new RegExp(String.raw`\b${CUR}\b`, "i").test(line) && line.match(/^([a-z][a-z\s'’&.-]{1,50}?)\s+(\d{1,2})$/i);
      if (lone && Number(lone[2]) >= 1 && Number(lone[2]) <= 20) {
        items.push(`${lone[2]} × ${lone[1].trim()}`);
        continue;
      }
      const plus = line.split(/\s*\+\s*/).map((x) => x.trim()).filter(Boolean);
      if (plus.length >= 2 && plus.every((x) => /[a-z]{2}/i.test(x) && x.length <= 50)) {
        for (const x of plus) {
          const it = parseItemLine(x, false);
          items.push(it ? fmtItem(it.qty, it.name, it.price) : fmtItem(1, x));
          if (it?.price !== undefined) itemPrices.push(it.price);
        }
        continue;
      }
      const parts = line.split(/\s*[,;]\s*|\s+&\s+/).filter(Boolean);
      const parsed = parts.map((p) => parseItemLine(p));
      if (parsed.length && parsed.every(Boolean)) {
        for (const it of parsed as ParsedItem[]) {
          items.push(fmtItem(it.qty, it.name, it.price));
          if (it.price !== undefined) itemPrices.push(it.price);
        }
        continue;
      }
    }

    line = lineBeforeNumber;
    // --- Unlabelled phone on its own line
    const pm = line.match(PHONE_RE);
    if (pm && line.replace(pm[0], "").replace(/[^A-Za-z]/g, "").length < 4) {
      addPhone(pm[0]);
      continue;
    }

    // --- Driver instructions
    if (/^(?:please\s+)?(?:call|deliver|delivery|don'?t|do not|leave|ring|before|after|urgent|send)\b/i.test(line) && !/\d{3}/.test(line)) {
      notes.push(line);
      continue;
    }

    leftovers.push({ t: line, i: li });
    if (itemsSection) itemLineIdx.add(li);
  }
  flushItem();
  markLine();

  // Plain product names with no qty/price ("Akoya" / "Noir" above "Total 80") sit next to item or
  // total lines; address lines don't. Walk outwards from the known item lines.
  const isPlainName = (t: string) =>
    t.length <= 40 && !/\d/.test(t) && t.split(/\s+/).length <= 5 && !ADDRESS_WORDS.test(t) && !detectEmirate(t) && !isKnownArea(t) && !/[,;:]/.test(t);
  // A line that is exactly one of the vendors' product names ("Alf", "Royal Skin") is an item.
  // (The very first line with no "Name:" label is still the customer's name — someone can be called "Rooh".)
  const nameFirst = !out.customerName && leftovers[0]?.i === 0 ? leftovers[0] : null;
  for (const l of leftovers) if (l !== nameFirst && isKnownProduct(l.t)) itemLineIdx.add(l.i);
  for (let changed = true; changed; ) {
    changed = false;
    for (const l of leftovers) {
      if (itemLineIdx.has(l.i) || !isPlainName(l.t)) continue;
      if (itemLineIdx.has(l.i - 1) || itemLineIdx.has(l.i + 1)) {
        itemLineIdx.add(l.i);
        changed = true;
      }
    }
  }
  const plainItems = leftovers.filter((l) => itemLineIdx.has(l.i));
  // "ALF" above "Alf classic x2" is a heading, not a separate piece.
  const itemNames = items.map((x) => x.replace(/^\d+\s*×\s*/, "").toLowerCase());
  // Never take every leftover as an item — the name and address must remain.
  if (plainItems.length && (plainItems.length < leftovers.length || (out.customerName && addressParts.length))) {
    for (const l of plainItems) {
      const low = l.t.toLowerCase().trim();
      // …unless it is itself a product ("ALF" and "ALF CLASSIC" are both sold).
      const isHeading = !isKnownProduct(l.t) && itemNames.some((n) => n !== low && n.startsWith(low + " "));
      if (isHeading) {
        const at = items.findIndex((x) => x.replace(/^\d+\s*×\s*/, "").toLowerCase().startsWith(low + " "));
        items.splice(at < 0 ? items.length : at, 0, `▸ ${l.t.trim()}`);
        itemLi.splice(at < 0 ? itemLi.length : at, 0, l.i);
      } else {
        items.push(fmtItem(1, l.t));
        itemLi.push(l.i);
      }
    }
    leftovers.splice(0, leftovers.length, ...leftovers.filter((l) => !itemLineIdx.has(l.i)));
  }

  // Name: first short line without digits that isn't an emirate word.
  if (!out.customerName) {
    // Skip address lines ("Unique World Business Center"); a company name ("… Cargo Services LLC") may be longer.
    const company = /\b(?:llc|l\.l\.c|trading|fze|fzco|fzc|fzllc|est|establishment|company|services|group|enterprises?|contracting|logistics|cargo)\b/i;
    const nameOk = (l: string, strict: boolean) =>
      l.length <= 50 && !/\d/.test(l) && (l.split(/\s+/).length <= 5 || company.test(l)) && !detectEmirate(l) && (!strict || (!ADDRESS_WORDS.test(l) && !isKnownArea(l)));
    let idx = leftovers.findIndex(({ t }) => nameOk(t, true));
    if (idx < 0) idx = leftovers.findIndex(({ t }) => nameOk(t, false) && t.split(/\s+/).length <= 5);
    if (idx >= 0) out.customerName = leftovers.splice(idx, 1)[0].t;
  }
  if (out.customerName) out.customerName = out.customerName.replace(/^(?:order\s+for|for|customer|name)\s*[:\-]?\s+/i, "").replace(/[,.\-–:]+$/, "").trim();
  addressParts.push(...leftovers.map((l) => l.t));

  // "Al Quos 3" read as the item "3 × Al Quos": when the address names no known area and an
  // "item" (no price) is just an area name, it is the area — move it to the address.
  // Only when another item is left, so a product that shares an area name ("Palm") isn't lost.
  if (items.length > 1 && !isKnownArea(addressParts.join(" "))) {
    for (let k = items.length - 1; k >= 0; k--) {
      const m = items[k].match(/^(\d+)\s*×\s*([a-z'’\s\-]+)$/i);
      if (!m || !isKnownArea(m[2]) || m[2].trim().split(/\s+/).length > 3) continue;
      addressParts.push(Number(m[1]) > 1 ? `${m[2].trim()} ${m[1]}` : m[2].trim());
      items.splice(k, 1);
      itemLi.splice(k, 1);
      break;
    }
  }

  // Last guard: an "item" that reads like an address (street, building, area, emirate, phone)
  // and isn't one of the vendors' products goes back to the address — the item box never keeps it.
  for (let k = items.length - 1; k >= 0; k--) {
    if (/^▸/.test(items[k])) continue;
    const m = items[k].match(/^\d+\s*×\s*(.*?)(?:\s*\(AED ([\d,.]+)\))?$/);
    if (!m || !looksLikeAddress(m[1])) continue;
    addressParts.splice(Math.min(addressParts.length, addressParts.length), 0, m[1].trim());
    if (m[2]) {
      const v = num(m[2]);
      const at = itemPrices.indexOf(v as number);
      if (at >= 0) itemPrices.splice(at, 1);
    }
    items.splice(k, 1);
    itemLi.splice(k, 1);
  }

  if (addressParts.length) out.address = tidyAddress(addressParts);
  // An "item" that is only a price/size word ("Pirce", "Price", "Size") is not a product.
  for (let k = items.length - 1; k >= 0; k--) {
    if (/^\d+\s*×\s*(price|pirce|prise|prize|cost|amount|size|total)\b\s*(\(AED [\d,]+\))?$/i.test(items[k])) {
      items.splice(k, 1);
      itemLi.splice(k, 1);
    }
  }
  if (items.length) {
    const order = items.map((t, k) => ({ t, k, li: itemLi[k] ?? Number.MAX_SAFE_INTEGER })).sort((a, b) => a.li - b.li || a.k - b.k);
    out.items = order.map((x) => x.t).join(", ");
  }
  if (altPhones.length) notes.unshift(`Alt phone: ${altPhones.join(" / ")}`);
  if (prepaid) notes.unshift("Prepaid");
  if (notes.length) out.notes = notes.join("; ");
  if (!out.emirate) out.emirate = detectEmirate([out.address, raw].filter(Boolean).join(" ")) ?? emirateOfArea(out.address ?? "");
  // No "Total" line: add up the item prices (each line's price is that line's amount).
  const itemSum = subtotal ?? (itemPrices.length ? itemPrices.reduce((a, b) => a + b, 0) : undefined);
  if (itemSum !== undefined) out.itemSum = itemSum + (deliveryFee ?? 0);
  out.codAmount = prepaid ? 0 : totalFromLabel ?? loneAmount ?? (itemSum !== undefined ? itemSum + (deliveryFee ?? 0) : undefined);
  if (!out.customerPhone) {
    const pm = raw.match(PHONE_RE);
    if (pm) out.customerPhone = cleanPhone(pm[0]);
  }
  return out;
}

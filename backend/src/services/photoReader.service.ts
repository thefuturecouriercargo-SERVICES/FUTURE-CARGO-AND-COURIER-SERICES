import { correctEmirate } from "../lib/deliveryCharge";
import { prisma } from "../lib/prisma";
import { ApiError } from "../utils/asyncHandler";

/**
 * Reads handwritten / photographed order slips with Claude (Anthropic API).
 * Needs ANTHROPIC_API_KEY in the environment. ANTHROPIC_MODEL overrides the model.
 */

const EMIRATES = ["DUBAI", "SHARJAH", "ABUDHABI", "AL AIN", "AJMAN", "RAS AL KHAIMAH", "FUJAIRAH", "UMM AL QUWAIN", "OTHER"] as const;

export interface ReadOrder {
  vendorRef: string | null;
  customerName: string | null;
  agent: string | null;
  customerPhone: string | null;
  address: string | null;
  emirate: string | null;
  items: string | null;
  codAmount: number | null;
  notes: string | null;
  unclear: string[];
}

export function photoReaderConfigured() {
  return Boolean(process.env.ANTHROPIC_API_KEY);
}

const MODEL = () => process.env.ANTHROPIC_MODEL || "claude-sonnet-5-5";

/** EW's agents / salesmen. Every slip agent is snapped to one of these.
 *  Keep in sync with EW_AGENTS in frontend/src/lib/notes.tsx. */
export const AGENTS = ["N", "T", "THAHSI", "SULU", "F", "M", "KD", "HAIRA", "RAHIMA", "K"] as const;

/** Match what was read to a real agent. Returns the agent and whether it was a guess. */
function matchAgent(raw: string | null | undefined): { agent: string | null; sure: boolean } {
  const t = String(raw ?? "").toUpperCase().replace(/^AGENT\s*/, "").replace(/[^A-Z]/g, "");
  if (!t) return { agent: null, sure: true };
  if ((AGENTS as readonly string[]).includes(t)) return { agent: t, sure: true };
  // Names written roughly.
  if (t.startsWith("TH") || t.startsWith("TA") || t.startsWith("TAH")) return { agent: "THAHSI", sure: false };
  if (t.startsWith("HA") || t.startsWith("HI") || t.startsWith("HE") || t.startsWith("HY")) return { agent: "HAIRA", sure: false };
  if (t.startsWith("SU") || t.startsWith("SO") || t.startsWith("SL")) return { agent: "SULU", sure: false };
  if (t.startsWith("RA") || t.startsWith("RH") || t.startsWith("RE")) return { agent: "RAHIMA", sure: false };
  // Single letters / two-letter look-alikes.
  if (t === "D" || t === "KO" || t === "XD" || t === "HD" || t === "KP") return { agent: "KD", sure: false };
  if (["L", "I", "J", "Y", "V", "A", "7"].includes(t)) return { agent: "T", sure: false };
  if (t === "X" || t === "R") return { agent: "K", sure: false };
  if (t === "W") return { agent: "M", sure: false };
  if (t === "H") return { agent: "N", sure: false };
  if (t === "E" || t === "P") return { agent: "F", sure: false };
  // Unknown: keep what was read so nothing is lost, but flag it.
  return { agent: t, sure: false };
}

/** "MUSAFFAH" → "Musaffah"; leaves mixed-case text alone. */
function tidyAddress(raw: string | null | undefined): string | null {
  let a = String(raw ?? "").trim();
  if (!a) return null;
  // A leading emirate code written above the area ("AD Musaffa") is not part of the address.
  a = a.replace(/^(AD|AUH|DXB|SHJ|AJM|RAK|FUJ|UAQ)\b[\s,.\-]*/i, "").trim() || a;
  a = a.replace(/\bmus+a(?:l?f)+a?h?\b/gi, "Musaffah");
  if (a === a.toUpperCase() && /[A-Z]{3}/.test(a)) a = a.toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase());
  return a;
}

/** Fill / fix the emirate from the area when the slip names an Abu Dhabi area or the code "AD". */
function fixEmirate(emirate: string | null | undefined, address: string | null, rawAddress: string | null | undefined): string | null {
  const em = emirate && (EMIRATES as readonly string[]).includes(emirate) ? emirate : null;
  const text = `${rawAddress ?? ""} ${address ?? ""}`;
  if (/\bmus+a(?:l?f)+a?h?\b|\bkhalifa\s*city\b|^\s*(AD|AUH)\b/i.test(text)) return "ABUDHABI";
  return em ? correctEmirate(em, text) : em;
}

const PROMPT = `You are reading a photo of an order slip for a courier company in the UAE.
Vendors write these by hand (or send a screenshot/printed bill). Extract every order on it.

How these slips usually look:
- A number at the top (often underlined), e.g. "1211" = the vendor's own bill/order number → vendorRef.
- Emirate written as a word or code: DXB/Dubai → DUBAI, SHJ/Sharjah → SHARJAH, AD/AUH/Abu Dhabi → ABUDHABI (vendors often write just "AD"), AIN/Al Ain → AL AIN, AJM/Ajman → AJMAN, RAK → RAS AL KHAIMAH, FUJ/Fujairah → FUJAIRAH, UAQ → UMM AL QUWAIN. Areas imply the emirate (Business Bay, Deira, JLT, Marina, Al Barsha… → DUBAI; Al Nahda/Muwaileh/Al Majaz → SHARJAH unless the slip says Dubai; Mussafah/Khalifa City → ABUDHABI).
- An emirate WRITTEN on the slip always wins over the area. Ajman, Sharjah and Abu Dhabi all have their own "Industrial Area 1, 2…", so "Ajman / Ind. Area 1" → emirate AJMAN, address "Ajman Industrial Area 1" — never SHARJAH.
- Area / building / street → address (keep the words as written, fix obvious spelling like "Busness bay" → "Business Bay"). A building name with a number ("Ss Lootah 305", "Rak Bank Building 203") is the building + flat/room number — address, not an item or price. Write the address in normal Title Case, not all capitals.
- A short code on its own line ABOVE the area (AD, DXB, SHJ, AJM…) is the EMIRATE, not part of the address. E.g. "AD / Musaffa" → emirate ABUDHABI, address "Musaffah". Handwritten "Musaffa", "Musafa", "Mussafa", "Musalfa" all mean "Musaffah" (Abu Dhabi).
- A UAE phone number, usually 05X XXX XXXX. Write it as "05X XXX XXXX". If a digit is unreadable, give your best reading and add "phone" to unclear.
- Quantity like "1pce", "2 pcs", "1 pc", "2 items" and any product name → items, ALWAYS written as "<qty> × <product>", e.g. "1 × Perfume", "2 × Bag". When no product is named write "<qty> × Item" (e.g. "2 pcs" → "2 × Item"). Never write "2 items" or "2 pcs".
- Shoes are common: "1 shoe", "2 shoes", "1 pair", "1 sh" → items "1 × Shoe" / "2 × Shoe". Read the number before it carefully.
- An amount like "55/-", "AED 55", "55 dhs" → codAmount (whole number). "Paid" / "prepaid" → 0.
- "Refund" / "Rfd" / "return money" next to an amount means the courier PAYS the customer → codAmount is MINUS (e.g. "Refund 120" → -120), and put "REFUND" in notes.
- "Whoop" (a fitness band) is a common product — the handwritten "W" often looks like "L". Read it as "Whoop", never "Loop" (e.g. "1 × Whoop").
- Words like "Top Urgent", "Urgent", "Call before", "Evening" → notes (e.g. "TOP URGENT").
- PICKUP DELIVERY is common: "Pickup", "Pick up", "PU", "P/U", "collect from customer", "take from customer" means the courier COLLECTS a parcel from the customer. Put "PICKUP" in notes (first). codAmount is the amount written (usually just the delivery charge, e.g. "Pickup 20" → 20), or 0 if no amount / "no payment" / "free".
- Customer names are often NOT written — then customerName is null. Do not invent one.
- The AGENT (salesman) is written on its own, usually in a top corner next to the bill number. It is NOT the customer → put it in "agent" and leave customerName null unless the slip clearly labels a customer name.
- The ONLY agents are: ${AGENTS.join(", ")}. The agent must be exactly one of these — never anything else.
  · Single-letter agents: N, T, F, M, K. Two-letter: KD. Names: THAHSI, SULU, HAIRA, RAHIMA.
  · "K" and "KD" are DIFFERENT agents — a lone K is "K"; K with a D beside it is "KD".
  · "M" and "N" are DIFFERENT agents — count the humps/strokes carefully (M has two peaks, N has one diagonal).
  · "T" is often written fast with a hooked or slanted top bar, so it can look like "L", "7", "λ", "ʎ", "Y" or an upside-down "V" (two strokes meeting at an angle, one longer) → it is "T".
  · Only call it "K" when there is a clear straight upright stroke on the LEFT with two separate arms coming off it to the right. A two-stroke angle/tent shape without that upright is "T", never "K".
  · A lone single letter in a corner IS the agent, not a stray mark.
  · THAHSI, SULU, HAIRA and RAHIMA are written as names; read them even if the spelling is rough (e.g. "Thasi", "Tahsi", "Haira", "Hayra", "Sulu", "Rahima", "Rahema").
  · If you are not fully sure which agent it is, give your best match from the list and add "agent" to unclear.
- The bill number (vendorRef) is important — always look for it and read every digit.
- Ignore ticks and check marks — they are internal marks, not data.
Never guess data that is not on the slip; use null. List any field you were unsure about in "unclear".`;

const TOOL = {
  name: "record_orders",
  description: "Record the orders read from the slip photo.",
  input_schema: {
    type: "object",
    properties: {
      orders: {
        type: "array",
        items: {
          type: "object",
          properties: {
            vendorRef: { type: ["string", "null"], description: "Vendor's bill / order number" },
            customerName: { type: ["string", "null"] },
            agent: { type: ["string", "null"], enum: [...AGENTS, null], description: "Agent / salesman written on the slip — one of the fixed agent list" },
            customerPhone: { type: ["string", "null"] },
            address: { type: ["string", "null"] },
            emirate: { type: ["string", "null"], enum: [...EMIRATES, null] },
            items: { type: ["string", "null"] },
            codAmount: { type: ["integer", "null"] },
            notes: { type: ["string", "null"] },
            unclear: { type: "array", items: { type: "string", enum: ["vendorRef", "customerName", "agent", "customerPhone", "address", "emirate", "items", "codAmount", "notes"] } },
          },
          required: ["vendorRef", "customerName", "customerPhone", "address", "emirate", "items", "codAmount", "notes", "unclear"],
        },
      },
    },
    required: ["orders"],
  },
};

/** imageBase64: raw base64 (no data: prefix). */
export async function readOrderPhoto(imageBase64: string, mime = "image/jpeg", vendorId?: string): Promise<ReadOrder[]> {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) throw new ApiError(503, "Photo reader is not set up yet — add ANTHROPIC_API_KEY in Railway");
  void vendorId; // kept for callers; the agent list is fixed (AGENTS)
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
    body: JSON.stringify({
      model: MODEL(),
      max_tokens: 1500,
      tools: [TOOL],
      // Some models don't allow a forced tool choice, so ask for it in the prompt instead.
      tool_choice: { type: "auto" },
      messages: [
        {
          role: "user",
          content: [
            { type: "image", source: { type: "base64", media_type: mime, data: imageBase64 } },
            { type: "text", text: `${PROMPT}\n\nReply only by calling the ${TOOL.name} tool.` },
          ],
        },
      ],
    }),
  });
  const body = (await res.json().catch(() => ({}))) as {
    content?: { type: string; name?: string; text?: string; input?: { orders?: ReadOrder[] } }[];
    error?: { type?: string; message?: string };
  };
  if (!res.ok) {
    const msg = body.error?.message ?? `HTTP ${res.status}`;
    if (res.status === 401) throw new ApiError(502, "Photo reader key is wrong or revoked (Anthropic 401)");
    if (/credit|balance|billing/i.test(msg)) throw new ApiError(502, "Photo reader has no credit left — top up at console.anthropic.com");
    if (res.status === 429 || res.status === 529) throw new ApiError(503, "Photo reader is busy — try again in a moment");
    throw new ApiError(502, `Photo reader error: ${msg}`);
  }
  const tool = body.content?.find((c) => c.type === "tool_use" && c.name === TOOL.name);
  let orders = tool?.input?.orders ?? [];
  if (!tool) {
    // Fallback: the model answered with JSON text instead of the tool.
    const text = body.content?.filter((c) => c.type === "text").map((c) => c.text ?? "").join("\n") ?? "";
    const json = text.match(/\{[\s\S]*\}/);
    try {
      const parsed = json ? JSON.parse(json[0]) : null;
      orders = Array.isArray(parsed?.orders) ? parsed.orders : [];
    } catch {
      orders = [];
    }
  }
  return orders.map((o) => {
    const { agent, sure } = matchAgent(o.agent);
    // The agent has its own box on the entry screen — highlight it when guessed or unsure.
    const unclear = Array.isArray(o.unclear) ? [...o.unclear] : [];
    if (agent && !sure && !unclear.includes("agent")) unclear.push("agent");
    return {
    vendorRef: o.vendorRef ? String(o.vendorRef).trim() : null,
    customerName: o.customerName?.trim() || null,
    agent,
    customerPhone: o.customerPhone?.trim() || null,
    address: tidyAddress(o.address),
    emirate: fixEmirate(o.emirate, tidyAddress(o.address), o.address),
    items: o.items?.trim() || null,
    codAmount: typeof o.codAmount === "number" && Number.isFinite(o.codAmount) ? Math.round(o.codAmount) : null,
    notes: o.notes?.trim() || null,
    unclear,
  };
  });
}


const MESSAGE_PROMPT = `You are reading a WhatsApp order message that a vendor (a small UAE shop) pasted into a courier company's booking form. Fill the booking fields.

Rules:
- customerName: the customer's name. Often the FIRST line on its own with no label (e.g. "Suneer"). Never put a building, company, landmark or product in the name.
- address: everything that tells the driver where to go — building / business center / office or flat number, street, area, landmarks ("Behind Nissan Showroom", "near Lulu"). Keep the vendor's words and order, joined with ", ". Lines like "Golden Business center 208" are ADDRESS (208 is the office number), not items. A "name + number" line sitting between address lines (e.g. "Near Day to Day" / "Ss Lootah 305" / "Dubai") is a building + flat or room number — ADDRESS, never an item, especially when that number is bigger than the order total.
- customerPhone: UAE mobile written "05X XXX XXXX". If there are two numbers put the second in notes as "Alt phone: …".
- emirate: from the area (Deira, Port Saeed, Al Quoz, Business Bay… → DUBAI; Al Nahda/Muwaileh/Al Majaz/Rolla → SHARJAH unless it says Dubai; Mussafah/Khalifa City → ABUDHABI; Al Ain → AL AIN). Use OTHER only if outside the list.
- items: only the products ordered, written like "2 × Akoya (AED 80), 1 × Prestige ruby (AED 40)". "2pc", "x2", "2 nos", "qty 2" are quantities; the AED after an item is that line's amount. Sizes (100ml) stay in the name. Never list names, addresses, totals or delivery words as items.
- codAmount: the "Total" line if there is one, otherwise the sum of the item amounts (+ delivery charge if written). "Paid"/"prepaid" → 0. Whole number.
- notes: delivery instructions only (time, "urgent", "call before", alt phone, location link). If the message is a PICKUP (pick up / collect from the customer), start notes with "PICKUP"; codAmount is then the delivery charge written, or 0 if none.
- vendorRef: the vendor's order / bill number if labelled.
Never invent data; use null when a field isn't in the message. List fields you were unsure about in "unclear".`;

/** Read a pasted WhatsApp order text with Claude → one suggested order. */
export async function readOrderMessage(text: string, products: string[] = []): Promise<ReadOrder | null> {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) throw new ApiError(503, "AI is not set up — add ANTHROPIC_API_KEY in Railway");
  const hint = products.length ? `\n\nThis vendor's product names that appear in the message (spell them like this): ${products.join(", ")}` : "";
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
    body: JSON.stringify({
      model: MODEL(),
      max_tokens: 1000,
      tools: [TOOL],
      tool_choice: { type: "auto" },
      messages: [{ role: "user", content: `${MESSAGE_PROMPT}${hint}\n\nMessage:\n"""\n${text}\n"""\n\nReply only by calling the ${TOOL.name} tool with exactly one order.` }],
    }),
  });
  const body = (await res.json().catch(() => ({}))) as {
    content?: { type: string; name?: string; text?: string; input?: { orders?: ReadOrder[] } }[];
    error?: { message?: string };
  };
  if (!res.ok) {
    const msg = body.error?.message ?? `HTTP ${res.status}`;
    if (res.status === 401) throw new ApiError(502, "AI key is wrong or revoked");
    if (/credit|balance|billing/i.test(msg)) throw new ApiError(502, "AI has no credit left");
    if (res.status === 429 || res.status === 529) throw new ApiError(503, "AI is busy — try again in a moment");
    throw new ApiError(502, `AI error: ${msg}`);
  }
  let o: ReadOrder | undefined = body.content?.find((c) => c.type === "tool_use" && c.name === TOOL.name)?.input?.orders?.[0];
  if (!o) {
    const t = body.content?.filter((c) => c.type === "text").map((c) => c.text ?? "").join("\n") ?? "";
    try {
      o = JSON.parse(t.match(/\{[\s\S]*\}/)?.[0] ?? "null")?.orders?.[0];
    } catch {
      o = undefined;
    }
  }
  if (!o) return null;
  return {
    vendorRef: o.vendorRef ? String(o.vendorRef).trim() : null,
    customerName: o.customerName?.trim() || null,
    agent: null,
    customerPhone: o.customerPhone?.trim() || null,
    address: o.address?.trim() || null,
    emirate: o.emirate && (EMIRATES as readonly string[]).includes(o.emirate) ? o.emirate : null,
    items: o.items?.trim() || null,
    codAmount: typeof o.codAmount === "number" && Number.isFinite(o.codAmount) ? Math.round(o.codAmount) : null,
    notes: o.notes?.trim() || null,
    unclear: Array.isArray(o.unclear) ? o.unclear : [],
  };
}

const MAX_PHOTO_BYTES = 600 * 1024;

/** Store the small copy of the slip so it can be attached to the booking on save. */
export async function storeSlipPhoto(vendorId: string, thumbDataUrl: string | undefined): Promise<string | null> {
  if (!thumbDataUrl) return null;
  const m = thumbDataUrl.match(/^data:(image\/(?:jpeg|png|webp));base64,(.+)$/);
  if (!m) return null;
  const buf = Buffer.from(m[2], "base64");
  if (buf.length > MAX_PHOTO_BYTES) return null;
  const photo = await prisma.bookingPhoto.create({ data: { vendorId, mime: m[1], data: buf }, select: { id: true } });
  return photo.id;
}

/** Attach a stored slip photo to a newly saved booking (same vendor, not yet used). */
export async function attachSlipPhoto(photoId: unknown, bookingId: string, vendorId: string) {
  if (typeof photoId !== "string" || !photoId) return;
  const updated = await prisma.bookingPhoto.updateMany({ where: { id: photoId, vendorId, bookingId: null }, data: { bookingId } });
  if (updated.count) await prisma.booking.update({ where: { id: bookingId }, data: { hasPhoto: true } });
}

export async function getBookingPhoto(bookingId: string, vendorId?: string) {
  const photo = await prisma.bookingPhoto.findUnique({ where: { bookingId } });
  if (!photo || (vendorId && photo.vendorId !== vendorId)) throw new ApiError(404, "No photo for this order");
  return photo;
}

/** Slip photos are only needed briefly: unused uploads go after 1 day, saved ones after 2 days. */
export async function prunePhotos() {
  const day = 24 * 60 * 60 * 1000;
  await prisma.bookingPhoto.deleteMany({ where: { bookingId: null, createdAt: { lt: new Date(Date.now() - 1 * day) } } });
  const old = await prisma.bookingPhoto.findMany({ where: { createdAt: { lt: new Date(Date.now() - 2 * day) } }, select: { id: true, bookingId: true } });
  if (old.length) {
    await prisma.booking.updateMany({ where: { id: { in: old.map((o) => o.bookingId).filter(Boolean) as string[] } }, data: { hasPhoto: false } });
    await prisma.bookingPhoto.deleteMany({ where: { id: { in: old.map((o) => o.id) } } });
  }
}

export function startPhotoPruneScheduler() {
  const run = () => prunePhotos().catch((err) => console.error("[photos] prune failed:", err));
  setTimeout(run, 60 * 1000);
  setInterval(run, 60 * 60 * 1000);
}

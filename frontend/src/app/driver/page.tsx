"use client";

import { isPickup } from "@/lib/notes";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { apiFetch, ApiClientError } from "@/lib/api";
import { fmtNumber, todayStr, agingDays, agingBadgeClass, fmtDate } from "@/lib/format";
import { useSocketEvent } from "@/lib/useSocketEvent";
import { CashClosing, Employee, Order, OrderStatus, STATUSES, Vendor, Summary as SharedSummary } from "@/types";
import StatusDoughnut from "@/components/charts/StatusDoughnut";
import OrderDetails from "@/components/OrderDetails";
import ContactEditModal from "@/components/ContactEditModal";
import BarcodeScanner, { beep, pickClashChoice } from "@/components/BarcodeScanner";
import { DEFAULT_AREA_ROUTE, detectArea, emirateOfAreaName } from "@/lib/areas";
import PrepaidBadge, { isPrepaid } from "@/components/PrepaidBadge";
import { scanFeedback, scannerOpenFx } from "@/lib/scanFx";
import { useLiveRefresh } from "@/lib/useLiveRefresh";
import DriverRace from "@/components/DriverRace";
import DriverHistoryPage from "./history/page";
import DriverPayrollPage from "./payroll/page";
import DriverReturns from "@/components/DriverReturns";
import DriverTargets from "@/components/DriverTargets";
import DriverIcon from "@/components/DriverIcon";
import DriverCashClosing from "@/components/DriverCashClosing";
import { useKmStatus, KmStartCover, KmEntrySheet, shrink } from "@/components/DriverKm";
import Icon from "@/components/Icon";

interface Summary {
  assigned: number;
  delivered: number;
  pending: number;
  cancelled: number;
  transferred: number;
  deliveryChargeEarned: number;
  cashCollected: number;
  bankCollected: number;
}

// Minimal typing for the Web Speech API (not in default TS lib).
interface SpeechRecognitionResultLike {
  transcript: string;
}
interface SpeechRecognitionEventLike {
  results: { [key: number]: { [key: number]: SpeechRecognitionResultLike } };
}
interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

function useVoiceSearch(onResult: (digits: string) => void) {
  const [listening, setListening] = useState(false);
  const [supported, setSupported] = useState(true);

  function start() {
    const w = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionLike;
      webkitSpeechRecognition?: new () => SpeechRecognitionLike;
    };
    const Recognition = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (!Recognition) {
      setSupported(false);
      return;
    }
    const recognition = new Recognition();
    recognition.lang = "en-US";
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;
    recognition.onresult = (event) => {
      const transcript = event.results[0][0].transcript;
      const digits = transcript.replace(/\D/g, "");
      if (digits) onResult(digits);
    };
    recognition.onerror = () => setListening(false);
    recognition.onend = () => setListening(false);
    setListening(true);
    recognition.start();
  }

  return { listening, supported, start };
}

// Full-sentence voice assistant — "56678 delivered bank" — parses a whole spoken
// command instead of just digits. Reuses the same underlying browser API.
function useVoiceAssistant(onResult: (transcript: string) => void) {
  const [listening, setListening] = useState(false);
  const [supported, setSupported] = useState(true);

  function start() {
    const w = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionLike;
      webkitSpeechRecognition?: new () => SpeechRecognitionLike;
    };
    const Recognition = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (!Recognition) {
      setSupported(false);
      return;
    }
    const recognition = new Recognition();
    recognition.lang = "en-US";
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;
    recognition.onresult = (event) => {
      const transcript = event.results[0][0].transcript;
      if (transcript) onResult(transcript);
    };
    recognition.onerror = () => setListening(false);
    recognition.onend = () => setListening(false);
    setListening(true);
    recognition.start();
  }

  return { listening, supported, start };
}

/** UAE number → WhatsApp format (9715XXXXXXXX). */
function waNumber(phone: string) {
  const d = phone.replace(/[^0-9]/g, "");
  if (d.startsWith("00")) return d.slice(2);
  if (d.startsWith("971")) return d;
  if (d.startsWith("0")) return "971" + d.slice(1);
  return "971" + d;
}

/** Pre-filled "delivering today" WhatsApp message for the customer. */
function customerWaLink(o: Order) {
  const b = o.booking!;
  const name = /customer\s*·|^ew customer/i.test(b.customerName) ? "" : ` ${b.customerName}`;
  const payLine = isPrepaid(o)
    ? "💵 Payment: *Already paid* — nothing to pay on delivery"
    : o.total < 0
    ? `💵 Refund: our driver will give you *AED ${-o.total}*`
    : `💵 Amount: *AED ${o.total}*\n_Cash only — card payment is not accepted_`;
  const text = [
    `Hello${name},`,
    "",
    `This is *Future Courier*. Your order from *${o.brandName}* is out for delivery today.`,
    "",
    `📦 CN: *${o.cnNo}*`,
    `🏠 Delivery to: ${b.address}${o.emirate && !b.address.toLowerCase().includes(o.emirate.toLowerCase()) ? `, ${o.emirate}` : ""}`,
    payLine,
    "",
    "📍 *Please share your location* so our driver can reach you easily.",
  ].join("\n");
  return `https://wa.me/${waNumber(b.customerPhone)}?text=${encodeURIComponent(text)}`;
}

/**
 * Address on the card, always scrolling slowly sideways so the driver can read it
 * all without opening Details.
 */
function AddressTicker({ text }: { text: string }) {
  // Scrolls only when the address doesn't fit on one line.
  const boxRef = useRef<HTMLDivElement>(null);
  const [long, setLong] = useState(false);
  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const check = () => {
      const probe = document.createElement("span");
      probe.style.cssText = "position:absolute;visibility:hidden;white-space:nowrap";
      probe.textContent = text;
      el.appendChild(probe);
      setLong(probe.offsetWidth > el.clientWidth + 1);
      probe.remove();
    };
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => ro.disconnect();
  }, [text]);
  return (
    <div className="mt-1 flex max-w-full items-center gap-1 overflow-hidden text-[13px] text-ink">
      <span className="shrink-0"><Icon name="home" /></span>
      <div ref={boxRef} className="relative min-w-0 flex-1 overflow-hidden whitespace-nowrap">
        {long ? (
          <span className="addr-ticker inline-block pr-10" style={{ animationDuration: `${Math.max(7, text.length / 5)}s` }}>
            {text}
            <span className="px-6 text-ink-soft">•</span>
            {text}
          </span>
        ) : (
          <span>{text}</span>
        )}
      </div>
      {long && <style>{`@keyframes addrscroll{0%,10%{transform:translateX(0)}100%{transform:translateX(-50%)}} .addr-ticker{animation:addrscroll linear infinite}`}</style>}
    </div>
  );
}

/** Notes like "urgent", "deliver tomorrow must", "ASAP", "before 5pm" — the card turns red. */
const URGENT_RE =
  /\b(urgent\w*|asap|emergency|immediate(ly)?|priority|important|vip|today\s*itself|same\s*day|must|tomorrow|tmrw|tmw|before\s*\d{1,2}\s*(am|pm|:)?|by\s*\d{1,2}\s*(am|pm))\b|ضروري|عاجل/i;
const isUrgent = (o: Order) => (o.status === "PENDING" || o.status === "TRANSFER") && URGENT_RE.test(o.booking?.notes ?? "");

/** Area of a parcel: driver's choice first, otherwise guessed from the address. */
const areaOf = (o: Order) => o.area || detectArea(o.booking?.address, o.emirate);

/** Emirate used only to GROUP the driver's By Area cards — the parcel's saved emirate is never changed.
 *  An area that belongs to one emirate only (Al Muroor, Khalifa City…) gets one card, even when a
 *  parcel was saved as OTHER or with a different emirate ("Khalifa City · Dubai"). */
const groupEmirate = (o: Order, area: string) => {
  const em = (o.emirate ?? "").toUpperCase().trim();
  return emirateOfAreaName(area) ?? (em || "OTHER");
};

type AreaGroup = { key: string; area: string; emirate: string; orders: Order[] };

/** Group parcels by emirate + area in the standard route order (same on every phone), then
 *  apply today's press-and-hold priority pins (area key → number). Pins reset every day.
 *  Inside an area, parcels follow the driver's dragged order (parcelOrder), new ones at the end. */
function groupByArea(list: Order[], pins: Record<string, number> = {}, parcelOrder: string[] = []): AreaGroup[] {
  const map = new Map<string, AreaGroup>();
  for (const o of list) {
    const area = areaOf(o);
    const em = groupEmirate(o, area);
    const key = `${em}|${area}`;
    const g = map.get(key) ?? { key, area, emirate: em, orders: [] };
    g.orders.push(o);
    map.set(key, g);
  }
  const rank = (k: string) => {
    // By area name too, so a parcel saved with emirate "OTHER" still follows the route.
    let d = DEFAULT_AREA_ROUTE.indexOf(k);
    if (d < 0) d = DEFAULT_AREA_ROUTE.findIndex((r) => r.endsWith(`|${k.split("|")[1]}`));
    return d >= 0 ? d : Number.MAX_SAFE_INTEGER;
  };
  const pRank = (id: string) => {
    const i = parcelOrder.indexOf(id);
    return i < 0 ? Number.MAX_SAFE_INTEGER : i;
  };
  for (const g of map.values()) g.orders = g.orders.map((o, i) => ({ o, i })).sort((a, b) => pRank(a.o.id) - pRank(b.o.id) || a.i - b.i).map((x) => x.o);
  const groups = Array.from(map.values()).sort(
    (a, b) => rank(a.key) - rank(b.key) || a.emirate.localeCompare(b.emirate) || b.orders.length - a.orders.length || a.area.localeCompare(b.area)
  );
  // Pinned areas: lowest number placed first, each at its chosen number.
  const pinned = Object.entries(pins)
    .filter(([k]) => map.has(k))
    .sort((a, b) => a[1] - b[1]);
  for (const [k, pos] of pinned) {
    const i = groups.findIndex((g) => g.key === k);
    const [g] = groups.splice(i, 1);
    groups.splice(Math.max(0, Math.min(pos - 1, groups.length)), 0, g);
  }
  return groups;
}

export default function DriverPortalPage() {
  const date = todayStr();

  // Before 10 AM, a driver may still be closing out last night's work — show
  // yesterday's Cash Closing instead of today's freshly-empty one, so it doesn't
  // become inaccessible the moment the calendar flips over at midnight.
  function effectiveCashClosingDate(): string {
    const dubaiNow = new Date(Date.now() + 4 * 60 * 60 * 1000);
    if (dubaiNow.getUTCHours() < 10) {
      const yesterday = new Date(dubaiNow);
      yesterday.setUTCDate(yesterday.getUTCDate() - 1);
      return yesterday.toISOString().slice(0, 10);
    }
    return dubaiNow.toISOString().slice(0, 10);
  }
  const cashClosingDate = effectiveCashClosingDate();
  const isShowingYesterday = cashClosingDate !== date;

  const [orders, setOrders] = useState<Order[]>([]);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [statusTab, setStatusTab] = useState<OrderStatus | "ALL">("ALL");
  const [raceShown, setRaceShown] = useState(false);
  // KM tracking: Start KM must be saved before the counter box, live race and delivery taps unlock.
  const { km, reload: reloadKm } = useKmStatus();
  const kmLocked = Boolean(km?.enabled && !km.started);
  const [kmSheet, setKmSheet] = useState(false);
  function needStart(): boolean {
    if (!kmLocked) return false;
    setKmSheet(true);
    return true;
  }
  // The counter box shows counters; a tap flips it to the live race and a tap on the race flips back.
  // Every 20 s the counter box tilts to the live race, shows it for 6 s, then tilts back (all driver pages).
  const kmLockedRef = useRef(false);
  kmLockedRef.current = kmLocked;
  useEffect(() => {
    let back: ReturnType<typeof setTimeout> | null = null;
    const i = setInterval(() => {
      if (document.hidden || kmLockedRef.current) return;
      setRaceShown(true);
      back = setTimeout(() => setRaceShown(false), 6000);
    }, 20000);
    return () => {
      clearInterval(i);
      if (back) clearTimeout(back);
    };
  }, []);
  const [search, setSearch] = useState("");
  // "By area" search: pick an area from suggestions (no spelling mistakes) → only its parcels.
  const [areaFilter, setAreaFilter] = useState("");
  const [areaTyped, setAreaTyped] = useState("");
  const [areaSuggestOpen, setAreaSuggestOpen] = useState(false);
  const [transferOrder, setTransferOrder] = useState<Order | null>(null);
  const [statusOrder, setStatusOrder] = useState<Order | null>(null);
  const [detailsId, setDetailsId] = useState<string | null>(null);
  const [claimOpen, setClaimOpen] = useState(false);
  const [claimFrom, setClaimFrom] = useState<DOMRect | null>(null);
  const [statusScanOpen, setStatusScanOpen] = useState(false);
  type DriverView = "home" | "list" | "area" | "cash" | "history" | "payroll" | "returns" | "targets";
  const [view, setViewState] = useState<DriverView>("home");
  // Home is a launcher; Deliveries (#deliveries), By area (#areas) and Cash closing (#cash)
  // are their own pages, so the phone's Back button returns to home.
  const VIEW_HASH: Record<DriverView, string> = { home: "", list: "#deliveries", area: "#areas", cash: "#cash", history: "#history", payroll: "#payroll", returns: "#returns", targets: "#targets" };
  useEffect(() => {
    const sync = () => {
      const h = window.location.hash;
      setViewState(
        h === "#areas" ? "area" : h === "#deliveries" ? "list" : h === "#cash" ? "cash" : h === "#history" ? "history" : h === "#payroll" ? "payroll" : h === "#returns" ? "returns" : h === "#targets" ? "targets" : h === "#fuel" ? "cash" : "home"
      );
    };
    sync();
    window.addEventListener("popstate", sync);
    return () => window.removeEventListener("popstate", sync);
  }, []);
  function setView(v: DriverView) {
    const want = VIEW_HASH[v];
    if (window.location.hash !== want) {
      if (v === "home") window.history.pushState(null, "", window.location.pathname + window.location.search);
      else window.history.pushState(null, "", want);
    }
    setViewState(v);
    setRaceShown(false);
    window.scrollTo(0, 0);
  }
  function goHome() {
    if (window.location.hash && window.history.length > 1) window.history.back();
    else setView("home");
  }
  const [fromScan, setFromScan] = useState(false);
  const [toast, setToast] = useState<{ message: string; type: "info" | "milestone" | "reminder" } | null>(null);

  // Data the voice assistant needs beyond what's already loaded — fetched once.
  const [assistantEmployees, setAssistantEmployees] = useState<Employee[]>([]);
  const [assistantVendors, setAssistantVendors] = useState<Vendor[]>([]);
  useEffect(() => {
    apiFetch<Employee[]>("/employees").then(setAssistantEmployees);
    apiFetch<Vendor[]>("/vendors").then(setAssistantVendors);
  }, []);

  function speak(text: string) {
    try {
      if (!("speechSynthesis" in window)) return;
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.rate = 1;
      utterance.volume = 1;
      window.speechSynthesis.speak(utterance);
    } catch {
      // Speech synthesis unsupported/blocked — silently skip.
    }
  }

  const load = useCallback(async () => {
    const [ordersRes, summaryRes] = await Promise.all([
      apiFetch<{ date: string; orders: Order[] }>("/driver/orders", { query: { date } }),
      apiFetch<Summary>("/driver/summary", { query: { date } }),
    ]);
    setOrders(ordersRes.orders);
    setSummary(summaryRes);
  }, [date]);

  useEffect(() => {
    load();
  }, [load]);

  // Own unconfirmed bank payments carried forward from previous days — a driver
  // gets a warning until they actually confirm the money landed, no matter how
  // many days pass.
  const [unconfirmedBankCarryover, setUnconfirmedBankCarryover] = useState<Order[]>([]);
  // Home: the page boxes stretch to fill the screen exactly — no scroll, no empty space at the bottom.
  const homeBoxesRef = useRef<HTMLDivElement | null>(null);
  const [homeBoxesH, setHomeBoxesH] = useState<number | null>(null);
  useEffect(() => {
    if (view !== "home") return;
    const fit = () => {
      const el = homeBoxesRef.current;
      if (!el) return;
      const top = el.getBoundingClientRect().top + window.scrollY;
      setHomeBoxesH(Math.max(8 * 46 + 7 * 8, window.innerHeight - top - 32));
    };
    fit();
    const t = setTimeout(fit, 300);
    window.addEventListener("resize", fit);
    return () => {
      clearTimeout(t);
      window.removeEventListener("resize", fit);
    };
  }, [view, unconfirmedBankCarryover.length]);
  const loadUnconfirmedBank = useCallback(async () => {
    const res = await apiFetch<{ orders: Order[] }>("/orders/unconfirmed-bank-carryover", { query: { date } });
    setUnconfirmedBankCarryover(res.orders);
  }, [date]);
  useEffect(() => {
    loadUnconfirmedBank();
  }, [loadUnconfirmedBank]);

  function showToast(msg: string, type: "info" | "milestone" | "reminder" | "success" | "push" = "info") {
    setToast({ message: msg, type: type === "success" || type === "push" ? "info" : type });
    setTimeout(() => setToast(null), type === "milestone" ? 3200 : 2600);
    if (type === "reminder") playChime();
    else if (type === "milestone") playCrescendo();
    else if (type === "push") playWhoosh();
    else if (type === "success") playChaChing();
    else playPop();
  }

  // Shared low-level tone helpers — every sound below is generated live (no audio
  // files), same technique as the original cash-closing chime.
  function getAudioCtx(): AudioContext | null {
    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new AudioCtx();
      // Mobile browsers often start AudioContext in a "suspended" state until
      // explicitly resumed — without this, oscillator tones silently produce no
      // sound at all, even though no error is thrown and speechSynthesis (a
      // different API) works fine.
      if (ctx.state === "suspended") {
        ctx.resume();
      }
      return ctx;
    } catch {
      return null;
    }
  }
  function tone(ctx: AudioContext, freq: number, startAt: number, duration: number, type: OscillatorType = "sine") {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.0001, ctx.currentTime + startAt);
    gain.gain.exponentialRampToValueAtTime(0.22, ctx.currentTime + startAt + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + startAt + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(ctx.currentTime + startAt);
    osc.stop(ctx.currentTime + startAt + duration + 0.05);
  }
  function sweepTone(ctx: AudioContext, freqFrom: number, freqTo: number, startAt: number, duration: number, type: OscillatorType = "sine") {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freqFrom, ctx.currentTime + startAt);
    osc.frequency.exponentialRampToValueAtTime(freqTo, ctx.currentTime + startAt + duration);
    gain.gain.setValueAtTime(0.2, ctx.currentTime + startAt);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + startAt + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(ctx.currentTime + startAt);
    osc.stop(ctx.currentTime + startAt + duration + 0.05);
  }

  // 11:30 PM reminder — gentle two-note "ding-dong".
  function playChime() {
    const ctx = getAudioCtx();
    if (!ctx) return;
    tone(ctx, 880, 0, 0.35);
    tone(ctx, 660, 0.18, 0.4);
  }
  // New order assigned — rising whoosh.
  function playWhoosh() {
    const ctx = getAudioCtx();
    if (!ctx) return;
    sweepTone(ctx, 200, 900, 0, 0.3, "sawtooth");
  }
  // Status marked Delivered / cash closing submitted — quick "cha-ching".
  function playChaChing() {
    const ctx = getAudioCtx();
    if (!ctx) return;
    tone(ctx, 1200, 0, 0.08, "square");
    tone(ctx, 1600, 0.06, 0.15, "square");
  }
  // Milestone / achievement — three-note rising crescendo.
  function playCrescendo() {
    const ctx = getAudioCtx();
    if (!ctx) return;
    tone(ctx, 523, 0, 0.25);
    tone(ctx, 659, 0.15, 0.25);
    tone(ctx, 784, 0.3, 0.4);
  }
  // Search / minor confirmation — short soft pop.
  function playPop() {
    const ctx = getAudioCtx();
    if (!ctx) return;
    sweepTone(ctx, 300, 700, 0, 0.09);
  }

  // New order assigned — instant ping the moment admin (or a transfer) hands the
  // driver a fresh consignment, showing which one so they don't have to go hunting.
  useSocketEvent("order:assigned", (payload) => {
    const p = payload as { order?: Order };
    if (p?.order) {
      showToast(`New order assigned — CN ${p.order.cnNo}, ${p.order.brandName}`, "push");
    }
    load();
  });
  useSocketEvent("order:removed", load);
  useSocketEvent("order:changed", load);
  useLiveRefresh(load, { socket: false });

  // Personal milestone celebration — only fires when the count actually crosses a
  // threshold during this session (never retroactively on first load), so a driver
  // who already had 15 deliveries when they opened the app won't suddenly see "10!".
  const MILESTONES = [10, 20, 25, 30];
  const prevDeliveredRef = useRef<number | null>(null);
  useEffect(() => {
    if (!summary) return;
    const prev = prevDeliveredRef.current;
    const curr = summary.delivered;
    if (prev !== null) {
      for (const m of MILESTONES) {
        if (prev < m && curr >= m) {
          showToast(`${m} delivered today!`, "milestone");
        }
      }
    }
    prevDeliveredRef.current = curr;
  }, [summary]);

  // End-of-day cash closing reminder — nudges once, the first time the clock passes
  // 11:30 PM Dubai time, if the driver still has this tab open.
  const reminderShownRef = useRef(false);
  useEffect(() => {
    function checkReminder() {
      const dubaiNow = new Date(Date.now() + 4 * 60 * 60 * 1000);
      const hours = dubaiNow.getUTCHours();
      const mins = dubaiNow.getUTCMinutes();
      if (!reminderShownRef.current && (hours > 23 || (hours === 23 && mins >= 30))) {
        reminderShownRef.current = true;
        showToast("It's getting late — don't forget to submit today's cash closing.", "reminder");
      }
    }
    checkReminder();
    const interval = setInterval(checkReminder, 60000);
    return () => clearInterval(interval);
  }, []);

  // Achievement unlock — fires at every 100, 200, 300… delivered THIS MONTH (not
  // today's count, since triple digits in a single day isn't realistic). Checked
  // every few minutes rather than tied to the daily summary, since it needs the
  // full month's total.
  const [achievement, setAchievement] = useState<{ title: string; subtitle: string; milestone: number } | null>(null);
  const prevMonthlyDeliveredRef = useRef<number | null>(null);

  function showAchievement(title: string, subtitle: string, milestone: number) {
    setAchievement({ title, subtitle, milestone });
    setTimeout(() => setAchievement(null), 8000);
    playCrescendo();
  }

  const checkMonthlyAchievement = useCallback(async () => {
    const month = date.slice(0, 7);
    const res = await apiFetch<{ days: { delivered: number }[] }>("/driver/performance", { query: { month } });
    const total = res.days.reduce((s, d) => s + d.delivered, 0);
    const prev = prevMonthlyDeliveredRef.current;
    if (prev !== null) {
      for (let m = 100; m <= 5000; m += 100) {
        if (prev < m && total >= m) {
          showAchievement("Century Club", `${m} deliveries this month`, m);
          break;
        }
      }
    }
    prevMonthlyDeliveredRef.current = total;
  }, [date]);

  useEffect(() => {
    checkMonthlyAchievement();
    const interval = setInterval(checkMonthlyAchievement, 5 * 60000);
    return () => clearInterval(interval);
  }, [checkMonthlyAchievement]);

  async function updateStatus(order: Order, status: OrderStatus, payment: "CASH" | "BANK", reason?: string, bankPaymentConfirmed?: boolean) {
    // Only marking DELIVERED needs Start KM; pending / cancelled / payment changes stay open.
    if (status === "DELIVERED" && needStart()) {
      showToast("Start delivery first — enter your Start KM", "reminder");
      return;
    }
    // Also re-hits the payment endpoint if only the confirmation checkbox changed
    // (payment method itself staying BANK), not just on an actual CASH/BANK switch.
    if (payment !== order.payment || (payment === "BANK" && bankPaymentConfirmed !== order.bankPaymentConfirmed)) {
      await apiFetch(`/orders/${order.id}/payment`, { method: "PATCH", body: { payment, bankPaymentConfirmed } });
    }
    await apiFetch(`/orders/${order.id}/status`, { method: "PATCH", body: { status, reason } });
    showToast(`CN ${order.cnNo} marked ${status}`, status === "DELIVERED" ? "success" : "info");
    await load();
  }
  const filtered = useMemo(() => {
    return orders.filter((o) => {
      if (statusTab !== "ALL" && o.status !== statusTab && !(statusTab === "PENDING" && o.status === "TRANSFER")) return false;
      if (search && !String(o.cnNo).includes(search) && !o.brandName.toUpperCase().includes(search.toUpperCase())) return false;
      return true;
    });
  }, [orders, statusTab, search]);

  // Area page: its own To deliver / Done / All switch and area search.
  const [areaTab, setAreaTab] = useState<"OPEN" | "DONE" | "ALL">("OPEN");
  const [noteOpenId, setNoteOpenId] = useState<string | null>(null);
  const areaBase = useMemo(
    () =>
      orders.filter((o) =>
        areaTab === "ALL" ? true : areaTab === "OPEN" ? o.status === "PENDING" || o.status === "TRANSFER" : o.status === "DELIVERED" || o.status === "CANCELLED"
      ),
    [orders, areaTab]
  );
  const areaFiltered = useMemo(() => (areaFilter ? areaBase.filter((o) => areaOf(o) === areaFilter) : areaBase), [areaBase, areaFilter]);

  // Area view: group the driver's parcels by emirate + area (from the address), biggest area first.
  // Press-and-hold priority pins for TODAY only (area key → number). Everything else follows the
  // standard route, so every phone shows the same order. Old full saved orders are dropped.
  const [areaPins, setAreaPins] = useState<Record<string, number>>({});
  useEffect(() => {
    try {
      localStorage.removeItem("driverAreaOrder");
      const saved = JSON.parse(localStorage.getItem("driverAreaPins") || "null");
      if (saved && saved.date === date && saved.pins) setAreaPins(saved.pins);
      else localStorage.removeItem("driverAreaPins");
    } catch {
      /* ignore */
    }
  }, [date]);
  // Driver's own delivery order of parcels inside each area (drag ⠿ to change, saved on this phone).
  const [parcelOrder, setParcelOrder] = useState<string[]>([]);
  useEffect(() => {
    try {
      setParcelOrder(JSON.parse(localStorage.getItem("driverParcelOrder") || "[]"));
    } catch {
      /* ignore */
    }
  }, []);
  const areaGroups = useMemo(() => groupByArea(areaFiltered, areaPins, parcelOrder), [areaFiltered, areaPins, parcelOrder]);
  // Area cards (A1): one card per area; tap to open its parcels. Progress counts the whole day.
  const [openAreaKey, setOpenAreaKey] = useState<string | null | undefined>(undefined);
  // Scroll feel on Deliveries / By Area / History: the counter box leans with the
  // scroll speed, and the cards "breathe" (owner's pick #5, 6 Dec 2026) — cards
  // near the middle of the screen stay full size while the rest shrink a little
  // with scroll speed, then settle back when scrolling stops.
  const counterRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (view !== "list" && view !== "area" && view !== "history") return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    let last = window.scrollY;
    let v = 0;
    let raf = 0;
    let cards: HTMLElement[] = [];
    const findCards = () => {
      const el = contentRef.current;
      if (!el) return [];
      // Top-level white cards only (not boxes inside a card).
      return Array.from(el.querySelectorAll<HTMLElement>(".rounded-2xl")).filter((e) => !e.parentElement?.closest(".rounded-2xl"));
    };
    const clearCards = () => {
      for (const e of cards) e.style.transform = "";
      cards = [];
    };
    const tick = () => {
      const cur = window.scrollY;
      v = v * 0.85 + (cur - last) * 0.15;
      last = cur;
      const c = counterRef.current;
      if (Math.abs(v) > 0.05) {
        if (c) c.style.transform = `perspective(400px) rotateX(${Math.max(-14, Math.min(14, v * 0.6)).toFixed(1)}deg)`;
        const el = contentRef.current;
        // Never transform while a pop-up (fixed) is open or a parcel is being dragged.
        if (el && !el.querySelector(".fixed") && !dragRef.current) {
          if (cards.length === 0) cards = findCards();
          const h = window.innerHeight;
          const sp = Math.min(1, Math.abs(v) / 14);
          for (const e of cards) {
            const r = e.getBoundingClientRect();
            if (r.bottom < -50 || r.top > h + 50) {
              if (e.style.transform) e.style.transform = "";
              continue;
            }
            const d = Math.abs((r.top + r.height / 2) / h - 0.55);
            const sc = 1 - sp * Math.min(0.12, d * 0.22);
            e.style.transform = sc < 0.999 ? `scale(${sc.toFixed(3)})` : "";
          }
        } else clearCards();
        raf = requestAnimationFrame(tick);
      } else {
        v = 0;
        if (c) c.style.transform = "";
        clearCards();
        raf = 0;
      }
    };
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(tick);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      if (raf) cancelAnimationFrame(raf);
      clearCards();
      if (counterRef.current) counterRef.current.style.transform = "";
    };
  }, [view]);
  const [priorityPick, setPriorityPick] = useState<AreaGroup | null>(null);
  const holdRef = useRef<{ t: ReturnType<typeof setTimeout> | null; fired: boolean; x: number; y: number }>({ t: null, fired: false, x: 0, y: 0 });
  const areaProgress = useMemo(() => {
    const m = new Map<string, { total: number; done: number; delivered: number; cancelled: number; left: number }>();
    for (const o of orders) {
      const a = areaOf(o);
      const k = `${groupEmirate(o, a)}|${a}`;
      const v = m.get(k) ?? { total: 0, done: 0, delivered: 0, cancelled: 0, left: 0 };
      v.total += 1;
      if (o.status === "DELIVERED" || o.status === "CANCELLED") v.done += 1;
      if (o.status === "DELIVERED") v.delivered += 1;
      else if (o.status === "CANCELLED") v.cancelled += 1;
      else v.left += 1;
      m.set(k, v);
    }
    return m;
  }, [orders]);
  // First visit: open the first area; if the open area disappears (all delivered), open the next one.
  // No area opens by itself — only the one the driver taps.
  const shownOpenKey = openAreaKey && areaGroups.some((g) => g.key === openAreaKey) ? openAreaKey : null;

  /** Quick "not delivered" note on a parcel (tap the same one again to clear). */
  async function setDriverNote(o: Order, note: string) {
    const next = o.driverNote === note ? "" : note;
    setOrders((prev) => prev.map((x) => (x.id === o.id ? { ...x, driverNote: next || null, driverNoteAt: next ? new Date().toISOString() : null } : x)));
    try {
      await apiFetch(`/driver/orders/${o.id}/note`, { method: "PATCH", body: { note: next } });
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Could not save the note", "info");
      load();
    }
  }
  const dragRef = useRef<{ id: string; group: string; ids: string[]; y: number } | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);

  function saveParcelOrder(ids: string[]) {
    // Keep only parcels the driver still has, so the list doesn't grow forever.
    const live = new Set(orders.map((o) => o.id));
    const next = ids.filter((id) => live.has(id));
    try {
      localStorage.setItem("driverParcelOrder", JSON.stringify(next));
    } catch {
      /* ignore */
    }
  }

  function startDrag(e: React.PointerEvent, g: AreaGroup, id: string) {
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    dragRef.current = { id, group: g.key, ids: g.orders.map((o) => o.id), y: e.clientY };
    setDraggingId(id);
  }
  function moveDrag(e: React.PointerEvent) {
    const d = dragRef.current;
    if (!d) return;
    // Auto-scroll near the top/bottom edge of the screen.
    if (e.clientY < 80) window.scrollBy(0, -12);
    else if (e.clientY > window.innerHeight - 80) window.scrollBy(0, 12);
    const hit = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>("[data-drag-group]");
    if (!hit || hit.dataset.dragGroup !== d.group || hit.dataset.id === d.id) return;
    const r = hit.getBoundingClientRect();
    const target = hit.dataset.id!;
    const ids = d.ids.filter((x) => x !== d.id);
    let at = ids.indexOf(target);
    if (e.clientY > r.top + r.height / 2) at += 1;
    ids.splice(at, 0, d.id);
    if (ids.join() === d.ids.join()) return;
    d.ids = ids;
    // Put this area's new order in front; other areas keep theirs.
    setParcelOrder((prev) => [...ids, ...prev.filter((x) => !ids.includes(x))]);
  }
  function endDrag() {
    if (!dragRef.current) return;
    dragRef.current = null;
    setDraggingId(null);
    setParcelOrder((prev) => {
      saveParcelOrder(prev);
      return prev;
    });
  }
  const [areaEdit, setAreaEdit] = useState<Order | null>(null);
  const [contactEdit, setContactEdit] = useState<Order | null>(null);

  /** Move an area up/down in the driver's route order (saved on this phone). */
  /** Press-and-hold an area card → pick its priority number (1 = deliver first). */
  function setAreaPosition(key: string, pos: number) {
    // Only this area is pinned; another area pinned at the same number gives way.
    const next: Record<string, number> = {};
    for (const [k, p] of Object.entries(areaPins)) if (k !== key && p !== pos) next[k] = p;
    next[key] = pos;
    setAreaPins(next);
    try {
      localStorage.setItem("driverAreaPins", JSON.stringify({ date, pins: next }));
    } catch {
      /* ignore */
    }
  }

  async function changeArea(o: Order, area: string) {
    try {
      await apiFetch(`/driver/orders/${o.id}/area`, { method: "PATCH", body: { area } });
      setOrders((list) => list.map((x) => (x.id === o.id ? { ...x, area: area ? area.toUpperCase() : null } : x)));
      showToast(area ? `CN ${o.cnNo} moved to ${area.toUpperCase()}` : `CN ${o.cnNo} back to automatic area`, "info");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Could not change area", "info");
    }
  }

  // By-area page card: CN big on top, customer below, amount on the right;
  // buttons = Call customer · Change location · Update status · ⋯ details.
  const renderAreaCard = (o: Order) => {
    const address = o.booking?.address
      ? `${o.booking.address}${o.emirate && !o.booking.address.toLowerCase().includes(o.emirate.toLowerCase()) ? `, ${o.emirate}` : ""}`
      : "";
    const age = agingDays(o.status, o.date);
    const round = "flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-line bg-white text-base";
    return (
      <div className={`px-3 pb-2.5 pt-3 ${isUrgent(o) ? "bg-cancelled-bg" : ""}`}>
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="font-mono text-[17px] font-extrabold leading-tight text-navy">CN {o.cnNo}</div>
            <div className="mt-0.5 truncate text-[13px] text-ink-soft">
              <b className="font-semibold text-ink">{o.booking?.customerName ?? "—"}</b> · {o.brandName}
            </div>
          </div>
          <div className="shrink-0 text-right">
            <div className={`text-xl font-extrabold leading-none ${o.total < 0 ? "text-transferred" : "text-navy"}`}>{fmtNumber(o.total)}</div>
            <div className="mt-1 font-mono text-[9.5px] font-semibold uppercase text-ink-soft">AED · {isPickup(o.booking) && o.total === 0 ? "NO PAYMENT" : isPickup(o.booking) && o.total > 0 ? "DELIVERY CHARGE" : isPrepaid(o) ? "PREPAID" : o.payment}</div>
          </div>
        </div>
        {address && <AddressTicker text={address} />}
        {isPickup(o.booking) && (
          <div className="mt-1.5 rounded border-2 border-navy px-2 py-1 text-center font-mono text-[13px] font-extrabold uppercase tracking-wider text-navy">
            ⇄ Pickup delivery — collect from customer{o.total > 0 ? ` · charge AED ${fmtNumber(o.total)}` : " · no payment"}
          </div>
        )}
        {isUrgent(o) && <div className="mt-1.5 text-[13px] font-bold text-cancelled"><Icon name="alert" className="mr-1" />{o.booking?.notes}</div>}
        {o.total < 0 && (
          <div className="mt-1.5 rounded bg-transferred-bg px-2 py-1 text-center font-mono text-[12px] font-bold uppercase text-transferred">
            ↩ Refund — give customer AED {fmtNumber(-o.total)}
          </div>
        )}
        {(o.status === "TRANSFER" || o.remarks || o.driverNote || age !== null) && (
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11.5px]">
            {o.status === "TRANSFER" && (
              <span className="rounded bg-transferred-bg px-1.5 py-0.5 font-semibold text-transferred">↪ PENDING · transferred{o.transferredBy ? ` by ${o.transferredBy}` : ""}</span>
            )}
            {age !== null && <span className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase ${agingBadgeClass(age)}`}>{age}d old</span>}
            {o.driverNote && (o.status === "PENDING" || o.status === "TRANSFER") && (
              <span className="font-semibold text-pending">
                <Icon name="truck" className="mr-1" />{o.driverNote}
                {o.driverNoteAt ? ` · ${new Date(o.driverNoteAt).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}` : ""}
              </span>
            )}
            {o.remarks && <span className="text-cancelled">Reason: {o.remarks}</span>}
          </div>
        )}
        <div className="mt-2.5 flex items-center gap-2">
          {o.booking?.customerPhone ? (
            <a href={`tel:${o.booking.customerPhone}`} className={round} title="Call customer" aria-label="Call customer"><Icon name="phone" /></a>
          ) : (
            <span className={`${round} opacity-30`}><Icon name="phone" /></span>
          )}
          <button onClick={() => setAreaEdit(o)} className={round} title={`Change location (${areaOf(o)})`} aria-label="Change location"><Icon name="pin" /></button>
          <button
            onClick={() => {
              setStatusOrder(o);
            }}
            className={`flex h-10 flex-1 items-center justify-center gap-1.5 rounded-full font-mono text-[12.5px] font-bold uppercase tracking-wide text-white active:scale-[0.98] ${
              o.status === "DELIVERED" ? "bg-delivered" : o.status === "CANCELLED" ? "bg-cancelled" : "bg-pending"
            }`}
            title="Tap to change status"
          >
            {o.status === "DELIVERED" ? "✓ Delivered" : o.status === "CANCELLED" ? "✕ Cancelled" : <><Icon name="hourglass" className="mr-1" />Pending</>}
            <span className="text-[10px] opacity-80">▾</span>
          </button>
          <button
            onClick={() => setDetailsId(detailsId === o.id ? null : o.id)}
            className={`${round} ${detailsId === o.id ? "border-navy bg-navy text-paper" : ""} text-lg font-bold`}
            title="Details"
            aria-label="Details"
          >
            ⋯
          </button>
        </div>
        {detailsId === o.id && (
          <div className="mt-3 border-t border-line pt-3">
            <button
              onClick={() => setContactEdit(o)}
              className="mb-2.5 w-full rounded-full border border-brass/60 px-3 py-2 text-[13px] font-semibold text-navy active:scale-[0.98]"
            >
              ✎ Edit address &amp; phone
            </button>
            <OrderDetails riskCheck booking={o.booking} cnNo={o.cnNo} vendorName={o.brandName} total={o.total} compact waHref={o.booking ? customerWaLink(o) : undefined} />
          </div>
        )}
      </div>
    );
  };

  // ── Global voice assistant ──────────────────────────────────────────────────
  // Parses a full spoken command and either answers immediately (questions), or
  // stages a Confirm/Cancel step before touching any data (updates, transfers,
  // vendor payments) — reduces risk from a misheard word or number. A single
  // "undo last" reverses whichever confirmed action ran most recently.
  type ParsedCommand =
    | { kind: "update"; order: Order; status?: OrderStatus; payment?: "CASH" | "BANK"; reason?: string; description: string }
    | { kind: "transfer"; order: Order; toEmployee: Employee; description: string }
    | { kind: "vendorPayment"; vendor: Vendor; amount: number; description: string }
    | { kind: "search"; cnNo: number }
    | { kind: "needsCancelReason"; order: Order }
    | { kind: "question"; answer: string }
    | { kind: "undo" }
    | { kind: "unrecognized"; raw: string };

  const [assistantHeard, setAssistantHeard] = useState<string | null>(null);
  const [lastAction, setLastAction] = useState<{ description: string; undo: () => Promise<void> } | null>(null);

  function parseVoiceCommand(transcript: string): ParsedCommand {
    const lower = transcript.toLowerCase();

    // "undo last" — checked first, doesn't need a CN number.
    if (/\bundo\b/.test(lower)) return { kind: "undo" };

    // Questions — answered immediately via speech, nothing gets changed.
    if (/how many pending/.test(lower)) {
      const n = orders.filter((o) => o.status === "PENDING").length;
      return { kind: "question", answer: `You have ${n} pending order${n === 1 ? "" : "s"}.` };
    }
    if (/how many delivered/.test(lower)) {
      const n = orders.filter((o) => o.status === "DELIVERED").length;
      return { kind: "question", answer: `You have delivered ${n} order${n === 1 ? "" : "s"} today.` };
    }
    if (/how much cash/.test(lower)) {
      const n = summary?.cashCollected ?? 0;
      return { kind: "question", answer: `You have collected ${n} AED in cash today.` };
    }
    if (/how much bank/.test(lower)) {
      const n = summary?.bankCollected ?? 0;
      return { kind: "question", answer: `You have collected ${n} AED via bank today.` };
    }

    // "pay vendor <name> <amount>"
    const payMatch = lower.match(/pay\s+(?:vendor\s+)?(.+?)\s+(\d+)/);
    if (payMatch) {
      const spokenName = payMatch[1].trim();
      const amount = Number(payMatch[2]);
      const vendor = assistantVendors.find((v) => v.name.toLowerCase().includes(spokenName) || spokenName.includes(v.name.toLowerCase()));
      if (!vendor) return { kind: "unrecognized", raw: `Vendor "${spokenName}" not found` };
      return { kind: "vendorPayment", vendor, amount, description: `Pay ${vendor.name} ${amount} AED` };
    }

    // "<cn> transfer to <name>"
    const cnMatch = transcript.match(/\d{3,7}/);
    const cnNo = cnMatch ? Number(cnMatch[0]) : null;
    const transferMatch = lower.match(/transfer\s*(?:to)?\s+([a-z]+)/);
    if (cnNo && transferMatch) {
      const order = orders.find((o) => o.cnNo === cnNo);
      if (!order) return { kind: "unrecognized", raw: `CN ${cnNo} not found` };
      const spokenName = transferMatch[1].trim();
      const toEmployee = assistantEmployees.find((e) => e.id !== order.employeeId && e.name.toLowerCase().startsWith(spokenName));
      if (!toEmployee) return { kind: "unrecognized", raw: `Driver "${spokenName}" not found` };
      return { kind: "transfer", order, toEmployee, description: `Transfer CN ${cnNo} to ${toEmployee.name}` };
    }

    // "<cn> delivered/pending/cancelled [reason], [cash/bank]" — or just a plain
    // number, which is treated as a search (same as the old mic-search button).
    if (!cnNo) return { kind: "unrecognized", raw: transcript };

    let status: OrderStatus | undefined;
    let reason: string | undefined;
    const cancelMatch = lower.match(/\bcancel(?:led)?\b/);
    if (cancelMatch) {
      status = "CANCELLED";
      const afterCancel = lower.slice(cancelMatch.index! + cancelMatch[0].length).trim();
      reason = afterCancel.replace(/^(reason|because|due to|for)\s*[:,]?\s*/i, "").trim();
    } else if (/delivered/.test(lower)) status = "DELIVERED";
    else if (/pending/.test(lower)) status = "PENDING";

    let payment: "CASH" | "BANK" | undefined;
    if (/\bbank\b/.test(lower)) payment = "BANK";
    else if (/\bcash\b/.test(lower)) payment = "CASH";

    // No recognized action keyword — plain CN number, so just search for it.
    if (!status && !payment) return { kind: "search", cnNo };

    const order = orders.find((o) => o.cnNo === cnNo);
    if (!order) return { kind: "unrecognized", raw: `CN ${cnNo} not found in today's orders` };

    // Said "cancel" with no reason attached — ask for it via a follow-up listen,
    // instead of failing outright.
    if (status === "CANCELLED" && !reason) return { kind: "needsCancelReason", order };

    const parts = [`CN ${cnNo}`];
    if (status) parts.push(status + (reason ? ` (${reason})` : ""));
    if (payment) parts.push(payment);
    return { kind: "update", order, status, payment, reason, description: parts.join(" — ") };
  }

  // Undo stays available for only 5 seconds after an action, then auto-clears —
  // a brief safety window, not a persistent button sitting on screen.
  function setLastActionWithExpiry(action: { description: string; undo: () => Promise<void> }) {
    setLastAction(action);
    setTimeout(() => {
      setLastAction((curr) => (curr === action ? null : curr));
    }, 5000);
  }

  async function executeCommand(cmd: ParsedCommand, bankPaymentConfirmed?: boolean) {
    if (cmd.kind === "update") {
      const prevStatus = cmd.order.status;
      const prevPayment = cmd.order.payment;
      const prevBankConfirmed = cmd.order.bankPaymentConfirmed;
      await updateStatus(cmd.order, cmd.status ?? cmd.order.status, cmd.payment ?? cmd.order.payment, cmd.reason, bankPaymentConfirmed);
      setLastActionWithExpiry({
        description: cmd.description,
        undo: async () => {
          await updateStatus(cmd.order, prevStatus, prevPayment, undefined, prevBankConfirmed);
          showToast(`Undone — CN ${cmd.order.cnNo} restored`, "info");
        },
      });
    } else if (cmd.kind === "transfer") {
      await apiFetch(`/orders/${cmd.order.id}/transfer`, { method: "POST", body: { toEmployeeId: cmd.toEmployee.id } });
      showToast(`CN ${cmd.order.cnNo} transferred to ${cmd.toEmployee.name}`, "info");
      await load();
      setLastActionWithExpiry({
        description: cmd.description,
        undo: async () => {
          await apiFetch(`/orders/${cmd.order.id}/transfer`, { method: "POST", body: { toEmployeeId: cmd.order.employeeId } });
          showToast(`Undone — CN ${cmd.order.cnNo} transferred back`, "info");
          await load();
        },
      });
    } else if (cmd.kind === "vendorPayment") {
      const payment = await apiFetch<{ id: string }>("/purchases", {
        method: "POST",
        body: { date: cashClosingDate, amount: cmd.amount, vendorId: cmd.vendor.id },
      });
      showToast(`Logged ${cmd.amount} AED payment to ${cmd.vendor.name}`, "success");
      setLastActionWithExpiry({
        description: cmd.description,
        undo: async () => {
          await apiFetch(`/purchases/${payment.id}`, { method: "DELETE" });
          showToast(`Undone — payment to ${cmd.vendor.name} removed`, "info");
        },
      });
    }
  }

  // Awaiting a spoken yes/no specifically for "was the bank payment received" —
  // separate from a general confirmation step (driver doesn't need one for
  // anything else, commands execute immediately).
  const [awaitingBankConfirm, setAwaitingBankConfirm] = useState<Extract<ParsedCommand, { kind: "update" }> | null>(null);
  // Awaiting a spoken reason after "cancel" was said with nothing following it.
  const [awaitingCancelReason, setAwaitingCancelReason] = useState<Order | null>(null);

  const voiceAssistant = useVoiceAssistant(async (transcript) => {
    setAssistantHeard(transcript);
    const lower = transcript.toLowerCase();

    if (awaitingCancelReason) {
      const order = awaitingCancelReason;
      setAwaitingCancelReason(null);
      const reason = transcript.trim();
      await executeCommand({ kind: "update", order, status: "CANCELLED", reason, description: `CN ${order.cnNo} — CANCELLED (${reason})` });
      setTimeout(() => setAssistantHeard(null), 2000);
      return;
    }

    if (awaitingBankConfirm) {
      const cmd = awaitingBankConfirm;
      setAwaitingBankConfirm(null);
      const received = /\b(yes|received|got it|confirm)\b/.test(lower);
      await executeCommand(cmd, received);
      setTimeout(() => setAssistantHeard(null), 2000);
      return;
    }

    const cmd = parseVoiceCommand(transcript);

    if (cmd.kind === "question") {
      speak(cmd.answer);
      showToast(cmd.answer, "info");
      setTimeout(() => setAssistantHeard(null), 3000);
      return;
    }
    if (cmd.kind === "undo") {
      if (lastAction) {
        lastAction.undo();
        setLastAction(null);
      } else {
        showToast("Nothing to undo", "info");
      }
      setTimeout(() => setAssistantHeard(null), 3000);
      return;
    }
    if (cmd.kind === "unrecognized") {
      showToast(cmd.raw, "info");
      setTimeout(() => setAssistantHeard(null), 3000);
      return;
    }
    if (cmd.kind === "search") {
      setSearch(String(cmd.cnNo));
      showToast(`Searching CN ${cmd.cnNo}`, "info");
      setTimeout(() => setAssistantHeard(null), 2000);
      return;
    }
    if (cmd.kind === "needsCancelReason") {
      setAwaitingCancelReason(cmd.order);
      speak("What's the reason?");
      setTimeout(() => voiceAssistant.start(), 1500);
      return;
    }

    // Only "update" commands with BANK payment need the extra spoken check —
    // everything else (Cash, Pending, Cancel, Transfer, vendor payment) runs
    // immediately with no confirmation step at all.
    if (cmd.kind === "update" && cmd.payment === "BANK") {
      setAwaitingBankConfirm(cmd);
      speak("Is the payment received?");
      setTimeout(() => voiceAssistant.start(), 1500);
      return;
    }

    await executeCommand(cmd);
    setTimeout(() => setAssistantHeard(null), 2000);
  });

  const OPEN_NOTES = ["No answer", "Phone off", "Wrong address", "Customer asked tomorrow", "Shop closed", "Will call back"];
  /** Google Maps directions through the parcels in order (Maps takes up to 10 stops per link). */
  const routeLinks = (list: Order[]) => {
    const stops = list
      .filter((o) => o.status === "PENDING" || o.status === "TRANSFER")
      .map((o) =>
        o.booking?.lat != null && o.booking?.lng != null
          ? `${o.booking.lat},${o.booking.lng}`
          : o.booking?.address
            ? `${o.booking.address}, ${o.emirate}, UAE`
            : null
      )
      .filter((x): x is string => !!x);
    const links: { href: string; from: number; to: number }[] = [];
    for (let i = 0; i < stops.length; i += 10) {
      const part = stops.slice(i, i + 10);
      const dest = part[part.length - 1];
      const way = part.slice(0, -1);
      links.push({
        href: `https://www.google.com/maps/dir/?api=1&travelmode=driving&destination=${encodeURIComponent(dest)}${way.length ? `&waypoints=${encodeURIComponent(way.join("|"))}` : ""}`,
        from: i + 1,
        to: i + part.length,
      });
    }
    return links;
  };

  const areaCounts = {
    OPEN: orders.filter((o) => o.status === "PENDING" || o.status === "TRANSFER").length,
    DONE: orders.filter((o) => o.status === "DELIVERED" || o.status === "CANCELLED").length,
    ALL: orders.length,
  };
  const areaPage = (
    <div>
      <div className="mb-2 flex items-center gap-2">
        <div className="grid min-w-0 flex-1 grid-cols-3 gap-1 rounded-full bg-white p-1 shadow-sm ring-1 ring-line">
          {([
            ["OPEN", "Left"],
            ["DONE", "Done"],
            ["ALL", "All"],
          ] as const).map(([k, label]) => (
            <button
              key={k}
              onClick={() => setAreaTab(k)}
              className={`whitespace-nowrap rounded-full py-2 font-mono text-[11px] font-bold uppercase tracking-wide transition ${areaTab === k ? "bg-navy text-[#F3D58E] shadow" : "text-ink-soft"}`}
            >
              {label} <span className={areaTab === k ? "text-white" : "text-navy"}>{areaCounts[k]}</span>
            </button>
          ))}
        </div>
      </div>
      {(
        <div className="relative z-20 mb-3">
          <div className="flex items-center gap-2">
            <button type="button" onClick={goHome} aria-label="Back" className="flex h-10 shrink-0 items-center gap-1.5 rounded-full bg-navy px-4 font-mono text-[11.5px] font-bold uppercase tracking-wide text-white shadow active:scale-95">← Back</button>
            <input
              value={areaFilter || areaTyped}
              onChange={(e) => {
                setAreaFilter("");
                setAreaTyped(e.target.value);
                setAreaSuggestOpen(true);
              }}
              onFocus={() => setAreaSuggestOpen(true)}
              placeholder="Search area…"
              className={`h-10 w-full min-w-0 rounded-full border px-4 text-sm shadow-sm outline-none focus:border-navy ${areaFilter ? "border-navy bg-navy/5 font-bold uppercase text-navy" : "border-line bg-white"}`}
            />
            {(areaFilter || areaTyped) && (
              <button
                onClick={() => {
                  setAreaFilter("");
                  setAreaTyped("");
                  setAreaSuggestOpen(false);
                }}
                className="shrink-0 rounded-full border border-line bg-white px-3.5 py-2.5 text-sm text-ink-soft shadow-sm"
              >
                ✕ All
              </button>
            )}
            <button
              onClick={() => {
                setStatusScanOpen(true);
              }}
              className="flex h-10 shrink-0 items-center gap-1.5 rounded-full bg-brass px-4 font-mono text-[11.5px] font-bold uppercase tracking-wide text-white shadow active:scale-95"
            >
              <Icon name="scan" className="mr-1" />Scan
            </button>
          </div>
          {areaSuggestOpen && !areaFilter && (() => {
            const counts = new Map<string, number>();
            for (const o of areaBase) counts.set(areaOf(o), (counts.get(areaOf(o)) ?? 0) + 1);
            const t = areaTyped.trim().toUpperCase().replace(/^AL\s+/, "");
            const list = Array.from(counts.entries())
              .filter(([a]) => !t || a.toUpperCase().includes(t))
              .sort((x, y) => (t && x[0].startsWith(t) ? -1 : 0) - (t && y[0].startsWith(t) ? -1 : 0) || x[0].localeCompare(y[0]));
            return (
              <div className="absolute left-0 right-0 z-30 mt-1 max-h-64 overflow-y-auto rounded border border-line bg-white p-2 shadow-lg">
                {list.length === 0 ? (
                  <p className="px-1 py-1 text-sm text-ink-soft">No parcels in an area like “{areaTyped}”.</p>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {list.map(([a, n]) => (
                      <button
                        key={a}
                        onClick={() => {
                          setAreaFilter(a);
                          setAreaTyped("");
                          setAreaSuggestOpen(false);
                        }}
                        className="rounded-full border border-navy/30 bg-paper px-3 py-1.5 font-mono text-[11px] font-bold uppercase text-navy hover:border-brass"
                      >
                        <Icon name="pin" className="mr-1" />{a} <span className="text-ink-soft">({n})</span>
                      </button>
                    ))}
                  </div>
                )}
                <button onClick={() => setAreaSuggestOpen(false)} className="mt-2 w-full text-center text-xs text-ink-soft underline">
                  Close
                </button>
              </div>
            );
          })()}
        </div>
      )}

      {areaGroups.length === 0 ? (
        <div className="rounded border border-line bg-white py-14 text-center text-ink-soft">
          <div className="mb-1 font-display text-lg text-navy">{areaTab === "OPEN" ? "All delivered" : "Nothing here"}</div>
          {areaTab === "OPEN" ? "No parcels left to deliver." : "No parcels match."}
        </div>
      ) : (
        <div className="space-y-2.5">
          {areaGroups.map((g, gi) => {
            const routes = routeLinks(g.orders);
            return (
              <section key={g.key}>
                {(() => {
                  const pr = areaProgress.get(g.key) ?? { total: g.orders.length, done: 0, delivered: 0, cancelled: 0, left: g.orders.length };
                  const pct = pr.total > 0 ? Math.round((pr.done / pr.total) * 100) : 0;
                  const open = shownOpenKey === g.key;
                  return (
                    <div className={`overflow-hidden rounded-2xl bg-white shadow-[0_2px_6px_rgba(20,31,51,0.06)] ring-1 transition ${open ? "ring-brass" : "ring-line"}`}>
                      <button
                        type="button"
                        onPointerDown={(e) => {
                          const h = holdRef.current;
                          h.fired = false;
                          h.x = e.clientX;
                          h.y = e.clientY;
                          if (h.t) clearTimeout(h.t);
                          h.t = setTimeout(() => {
                            h.fired = true;
                            try {
                              navigator.vibrate?.(30);
                            } catch {
                              /* ignore */
                            }
                            setPriorityPick(g);
                          }, 550);
                        }}
                        onPointerMove={(e) => {
                          const h = holdRef.current;
                          if (h.t && (Math.abs(e.clientX - h.x) > 10 || Math.abs(e.clientY - h.y) > 10)) {
                            clearTimeout(h.t);
                            h.t = null;
                          }
                        }}
                        onPointerUp={() => {
                          const h = holdRef.current;
                          if (h.t) clearTimeout(h.t);
                          h.t = null;
                        }}
                        onPointerCancel={() => {
                          const h = holdRef.current;
                          if (h.t) clearTimeout(h.t);
                          h.t = null;
                        }}
                        onContextMenu={(e) => e.preventDefault()}
                        onClick={() => {
                          if (holdRef.current.fired) {
                            holdRef.current.fired = false;
                            return;
                          }
                          setOpenAreaKey(open ? null : g.key);
                        }}
                        style={{ WebkitTouchCallout: "none", userSelect: "none" }}
                        className="block w-full px-3.5 py-3 text-left active:bg-paper"
                      >
                        <div className="flex items-center gap-2.5">
                          <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full font-mono text-[12px] font-bold ${pct === 100 ? "bg-delivered text-white" : "bg-[#F3EBDA] text-brass"}`}>{gi + 1}</span>
                          <div className="min-w-0 flex-1">
                            <div className="truncate font-display text-[16px] font-bold leading-tight text-navy">{g.area}</div>
                            <div className="mt-0.5 font-mono text-[10.5px] uppercase text-ink-soft">
                              {g.emirate} ·{" "}
                              {pr.left === 0 ? <span className="font-bold text-delivered">All done</span> : <><b className="text-navy">{pr.left}</b> left of {pr.total}</>}
                              {pr.cancelled > 0 && <span className="text-cancelled"> · {pr.cancelled} cancelled</span>}
                            </div>
                          </div>
                          <span className={`shrink-0 text-xl leading-none text-[#C9B98F] transition-transform duration-300 ${open ? "rotate-90" : ""}`}>›</span>
                        </div>
                        <div className="mt-2.5 h-1 overflow-hidden rounded-full bg-[#EEE7D6]">
                          <div className="h-full rounded-full bg-delivered transition-[width] duration-700" style={{ width: `${pct}%` }} />
                        </div>
                      </button>
                      {open && (
                        <div className="flex items-center gap-2 border-t border-line px-3.5 py-2">
                          {routes.map((r) => (
                            <a
                              key={r.href}
                              href={r.href}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="shrink-0 rounded-full bg-delivered px-3 py-1.5 font-mono text-[10.5px] font-bold uppercase text-white shadow-sm"
                            >
                              <Icon name="route" className="mr-1" />Route{routes.length > 1 ? ` ${r.from}–${r.to}` : ""}
                            </a>
                          ))}
                          <span className="ml-auto font-mono text-[9.5px] uppercase tracking-wide text-ink-soft">Hold card to change number</span>
                        </div>
                      )}
                    </div>
                  );
                })()}
                <div
                  className="grid"
                  style={{
                    gridTemplateRows: shownOpenKey === g.key ? "1fr" : "0fr",
                    opacity: shownOpenKey === g.key ? 1 : 0,
                    transition: "grid-template-rows .75s cubic-bezier(.65,0,.35,1), opacity .75s cubic-bezier(.65,0,.35,1)",
                  }}
                  aria-hidden={shownOpenKey !== g.key}
                >
                  <div className="min-h-0 overflow-hidden">
                   <div className="space-y-2.5 pb-1 pt-2.5">
                    {g.orders.map((o, oi) => (
                  <div
                    key={o.id}
                    data-drag-group={g.key}
                    data-id={o.id}
                    className={`flex items-stretch overflow-hidden rounded-2xl bg-white shadow-[0_2px_6px_rgba(20,31,51,0.08)] transition-shadow ${isUrgent(o) ? "ring-2 ring-cancelled" : ""} ${draggingId === o.id ? "relative z-20 scale-[1.01] opacity-90 shadow-xl ring-2 ring-brass" : ""}`}
                  >
                    <button
                      type="button"
                      onPointerDown={(e) => startDrag(e, g, o.id)}
                      onPointerMove={moveDrag}
                      onPointerUp={endDrag}
                      onPointerCancel={endDrag}
                      style={{ touchAction: "none" }}
                      className={`flex w-11 shrink-0 cursor-grab select-none flex-col items-center justify-center gap-0.5 text-white active:cursor-grabbing ${isUrgent(o) ? "bg-cancelled" : "bg-navy"}`}
                      title="Hold and drag to change delivery order"
                      aria-label={`Drag to reorder, position ${oi + 1}`}
                    >
                      <span className="font-mono text-base font-extrabold leading-none">{oi + 1}</span>
                      <span className="font-mono text-[8px] font-semibold tracking-wider text-brass-light">STOP</span>
                      <span className="mt-1 text-sm leading-none opacity-60">⠿</span>
                    </button>
                    <div className="min-w-0 flex-1">
                      {renderAreaCard(o)}
                      {detailsId === o.id && (o.status === "PENDING" || o.status === "TRANSFER") && (
                        noteOpenId !== o.id ? (
                          <button
                            onClick={() => setNoteOpenId(o.id)}
                            className="w-full border-t border-line bg-paper px-3 py-1.5 text-left font-mono text-[10.5px] uppercase text-ink-soft"
                          >
                            <Icon name="note" className="mr-1" />
                            {o.driverNote ? "Change note" : "Not delivered? add a note"}
                          </button>
                        ) : (
                        <div className="flex flex-wrap items-center gap-1 border-t border-line bg-paper px-2 py-1.5">
                          {OPEN_NOTES.map((n) => (
                            <button
                              key={n}
                              onClick={() => {
                                setDriverNote(o, n);
                                setNoteOpenId(null);
                              }}
                              className={`rounded-full border px-2 py-0.5 text-[11px] ${o.driverNote === n ? "border-pending bg-pending text-white" : "border-line bg-white text-ink-soft"}`}
                            >
                              {n}
                            </button>
                          ))}
                          <button
                            onClick={() => {
                              const t = window.prompt("Note for this parcel:", o.driverNote && !OPEN_NOTES.includes(o.driverNote) ? o.driverNote : "");
                              if (t !== null) setDriverNote({ ...o, driverNote: null }, t.trim());
                              setNoteOpenId(null);
                            }}
                            className={`rounded-full border px-2 py-0.5 text-[11px] ${
                              o.driverNote && !OPEN_NOTES.includes(o.driverNote) ? "border-pending bg-pending text-white" : "border-line bg-white text-ink-soft"
                            }`}
                          >
                            {o.driverNote && !OPEN_NOTES.includes(o.driverNote) ? `✎ ${o.driverNote}` : "✎ Other"}
                          </button>
                          <button onClick={() => setNoteOpenId(null)} className="ml-auto px-1 text-sm text-ink-soft" aria-label="Close">
                            ✕
                          </button>
                        </div>
                        )
                      )}
                    </div>
                  </div>
                    ))}
                   </div>
                  </div>
                </div>
              </section>
            );
          })}
        </div>
      )}
      {priorityPick && typeof document !== "undefined" && createPortal(
        <div className="fixed inset-0 z-[70] flex items-end justify-center bg-black/50 p-3 sm:items-center" onClick={() => setPriorityPick(null)}>
          <div className="w-full max-w-sm rounded-3xl bg-white p-4 shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <div className="font-mono text-[10.5px] font-bold uppercase tracking-widest text-brass">Priority number</div>
            <div className="mt-0.5 truncate font-display text-lg font-bold uppercase text-navy">{priorityPick.area}</div>
            <div className="mt-3 grid grid-cols-5 gap-2">
              {areaGroups.map((_, idx) => {
                const cur = areaGroups.findIndex((x) => x.key === priorityPick.key) === idx;
                return (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => {
                      setAreaPosition(priorityPick.key, idx + 1);
                      showToast(`${priorityPick.area} is now number ${idx + 1}`, "info");
                      setPriorityPick(null);
                    }}
                    className={`h-11 rounded-xl font-mono text-base font-extrabold active:scale-95 ${cur ? "bg-navy text-[#F3D58E]" : "bg-[#F3EBDA] text-navy"}`}
                  >
                    {idx + 1}
                  </button>
                );
              })}
            </div>
            <button type="button" onClick={() => setPriorityPick(null)} className="mt-3 w-full rounded-full border border-line py-2.5 font-mono text-[11px] font-bold uppercase text-ink-soft">
              Cancel
            </button>
          </div>
        </div>,
        document.body
      )}
    </div>
  );


  return (
    <div className={`mx-auto max-w-5xl px-4 pt-3 ${view === "home" ? "pb-3" : "pb-8"}`}>
      {awaitingBankConfirm ? (
        <div className="fixed bottom-24 right-4 z-50 max-w-[220px] rounded border border-pending bg-pending-bg px-3 py-2.5 text-xs shadow-lg">
          <span className="font-semibold text-pending">Is the payment received?</span> Say &quot;yes&quot; or &quot;no&quot;.
        </div>
      ) : awaitingCancelReason ? (
        <div className="fixed bottom-24 right-4 z-50 max-w-[220px] rounded border border-cancelled bg-cancelled-bg px-3 py-2.5 text-xs shadow-lg">
          <span className="font-semibold text-cancelled">What&apos;s the reason?</span> Just say it now.
        </div>
      ) : (
        assistantHeard && (
          <div className="fixed bottom-24 right-4 z-40 max-w-[200px] rounded border border-brass bg-white px-3 py-2 text-xs shadow-lg">
            <span className="font-mono text-[10px] uppercase text-ink-soft">Heard:</span> &quot;{assistantHeard}&quot;
          </div>
        )
      )}
      {lastAction && !awaitingBankConfirm && !awaitingCancelReason && (
        <button
          onClick={() => {
            lastAction.undo();
            setLastAction(null);
          }}
          className="fixed bottom-24 right-4 z-30 rounded border border-line bg-white px-3 py-1.5 font-mono text-[10px] uppercase text-ink-soft shadow hover:border-cancelled"
          style={{ display: assistantHeard ? "none" : undefined }}
        >
          ↺ Undo: {lastAction.description}
        </button>
      )}

      {(() => {
        const nPend = orders.filter((o) => o.status === "PENDING" || o.status === "TRANSFER").length;
        const nDel = orders.filter((o) => o.status === "DELIVERED").length;
        const nCan = orders.filter((o) => o.status === "CANCELLED").length;
        const pct = orders.length ? Math.round((nDel / orders.length) * 100) : 0;
        const tiles = [
          ["ALL", "Total", orders.length, "text-navy"],
          ["PENDING", "Pending", nPend, "text-brass"],
          ["DELIVERED", "Delivered", nDel, "text-delivered"],
          ["CANCELLED", "Cancelled", nCan, "text-cancelled"],
        ] as const;
        const hl = view === "list" ? statusTab : "ALL";
        return (
          <div className="sticky top-0 z-30 -mx-4 mb-3 bg-paper/95 px-4 pb-2 pt-1 backdrop-blur">
            <div className="flex items-stretch gap-2">
              <div ref={counterRef} className="min-w-0 flex-1" style={{ transformOrigin: "50% 0", willChange: "transform" }}>
                <div key={kmLocked && (view === "list" || view === "area") ? "km" : raceShown ? "race" : "count"} className={`flip-in ${kmLocked && km && (view === "list" || view === "area") ? "h-full" : "h-[82px]"}`}>
                  {kmLocked && km && (view === "list" || view === "area") ? (
                    <KmStartCover km={km} onStart={() => setKmSheet(true)} />
                  ) : raceShown ? (
                    <DriverRace embedded onTap={() => setRaceShown(false)} />
                  ) : (
                    <div className="flex h-full cursor-pointer flex-col justify-center rounded-2xl bg-white px-3 py-2.5 shadow ring-1 ring-line" onClick={() => { if (!kmLocked) setRaceShown(true); }}>
                      <div className="grid grid-cols-4 gap-1.5">
                        {tiles.map(([k, label, n, color]) => (
                          <button
                            key={k}
                            onClick={(e) => {
                              if (view !== "list") return; // bubbles up → flips to the race
                              e.stopPropagation();
                              setStatusTab(k);
                            }}
                            className={`rounded-xl px-1 py-1.5 text-center transition ${hl === k ? "bg-paper ring-1 ring-brass/60" : "bg-transparent"}`}
                          >
                            <div className={`text-lg font-extrabold leading-none ${color}`}>{n}</div>
                            <div className="mt-1 font-mono text-[9px] uppercase tracking-wide text-ink-soft">{label}</div>
                          </button>
                        ))}
                      </div>
                      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-line" aria-label={`${pct}% delivered`}>
                        <div className="h-full rounded-full bg-delivered transition-all" style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>
            <style>{`.flip-in{animation:flipIn .55s cubic-bezier(.3,.7,.3,1);transform-origin:50% 50%}
@keyframes flipIn{0%{transform:perspective(700px) rotateX(-90deg);opacity:.3}100%{transform:perspective(700px) rotateX(0);opacity:1}}
@media (prefers-reduced-motion:reduce){.flip-in{animation:none}}`}</style>
          </div>
        );
      })()}

      <div key={view} ref={contentRef} className={view === "home" ? undefined : "fc-stack"}>
      {view === "area" ? (
        areaPage
      ) : view === "home" ? (
        <>
      {/* Unconfirmed bank payments are shown to admin only (removed from driver home 24 Nov 2026). */}
      <div ref={homeBoxesRef} className="flex flex-col gap-2" style={{ height: homeBoxesH ?? undefined }}>
        <button
          onClick={(e) => {
            setClaimFrom(e.currentTarget.getBoundingClientRect());
            setClaimOpen(true);
          }}
          className="flex min-h-[46px] w-full flex-1 items-center gap-3 rounded-2xl bg-brass text-white shadow px-3.5 text-left active:scale-[0.98]"
        >
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[11px] bg-white/20 text-white">
            <DriverIcon name="assign" />
          </span>
          <span className="min-w-0 flex-1 font-mono text-[13px] font-bold uppercase leading-tight">Assign</span>
          <span className="text-lg opacity-40" aria-hidden>›</span>
        </button>
        <button
          onClick={() => { setStatusTab("ALL"); setView("list"); }}
          className="flex min-h-[46px] w-full flex-1 items-center gap-3 rounded-2xl bg-white text-navy shadow ring-1 ring-line px-3.5 text-left active:scale-[0.98]"
        >
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[11px] bg-[#E9D9B4] text-navy">
            <DriverIcon name="deliveries" />
          </span>
          <span className="min-w-0 flex-1 font-mono text-[13px] font-bold uppercase leading-tight">Deliveries</span>
          <span className="text-lg opacity-40" aria-hidden>›</span>
        </button>
        <button
          onClick={() => setView("area")}
          className="flex min-h-[46px] w-full flex-1 items-center gap-3 rounded-2xl bg-white text-navy shadow ring-1 ring-line px-3.5 text-left active:scale-[0.98]"
        >
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[11px] bg-[#E9D9B4] text-navy">
            <DriverIcon name="area" />
          </span>
          <span className="min-w-0 flex-1 font-mono text-[13px] font-bold uppercase leading-tight">By area</span>
          <span className="text-lg opacity-40" aria-hidden>›</span>
        </button>
        <button
          onClick={() => setView("returns")}
          className="flex min-h-[46px] w-full flex-1 items-center gap-3 rounded-2xl bg-white text-navy shadow ring-1 ring-line px-3.5 text-left active:scale-[0.98]"
        >
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[11px] bg-[#E9D9B4] text-navy">
            <DriverIcon name="returns" />
          </span>
          <span className="min-w-0 flex-1 font-mono text-[13px] font-bold uppercase leading-tight">Pickups &amp; cancels</span>
          <span className="text-lg opacity-40" aria-hidden>›</span>
        </button>
        <button
          onClick={() => setView("targets")}
          className="flex min-h-[46px] w-full flex-1 items-center gap-3 rounded-2xl bg-white text-navy shadow ring-1 ring-line px-3.5 text-left active:scale-[0.98]"
        >
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[11px] bg-[#E9D9B4] text-navy">
            <DriverIcon name="targets" />
          </span>
          <span className="min-w-0 flex-1 font-mono text-[13px] font-bold uppercase leading-tight">Targets &amp; achievements</span>
          <span className="text-lg opacity-40" aria-hidden>›</span>
        </button>
        <button
          onClick={() => setView("history")}
          className="flex min-h-[46px] w-full flex-1 items-center gap-3 rounded-2xl bg-white text-navy shadow ring-1 ring-line px-3.5 text-left active:scale-[0.98]"
        >
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[11px] bg-[#E9D9B4] text-navy">
            <DriverIcon name="history" />
          </span>
          <span className="min-w-0 flex-1 font-mono text-[13px] font-bold uppercase leading-tight">History</span>
          <span className="text-lg opacity-40" aria-hidden>›</span>
        </button>
        <button
          onClick={() => setView("payroll")}
          className="flex min-h-[46px] w-full flex-1 items-center gap-3 rounded-2xl bg-white text-navy shadow ring-1 ring-line px-3.5 text-left active:scale-[0.98]"
        >
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[11px] bg-[#E9D9B4] text-navy">
            <DriverIcon name="payroll" />
          </span>
          <span className="min-w-0 flex-1 font-mono text-[13px] font-bold uppercase leading-tight">Payroll</span>
          <span className="text-lg opacity-40" aria-hidden>›</span>
        </button>
        <button
          onClick={() => setView("cash")}
          className="flex min-h-[46px] w-full flex-1 items-center gap-3 rounded-2xl bg-navy text-white shadow px-3.5 text-left active:scale-[0.98]"
        >
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[11px] bg-white/10 text-brass-light">
            <DriverIcon name="cash" />
          </span>
          <span className="min-w-0 flex-1 font-mono text-[13px] font-bold uppercase leading-tight">Cash closing</span>
          <span className="text-lg opacity-40" aria-hidden>›</span>
        </button>
      </div>
        </>
      ) : view === "returns" ? (
        <DriverReturns onBack={goHome} />
      ) : view === "targets" ? (
        <DriverTargets onBack={goHome} />
      ) : view === "history" ? (
        <div className="-mx-4">
          <DriverHistoryPage />
        </div>
      ) : view === "payroll" ? (
        <div className="-mx-4">
          <DriverPayrollPage />
        </div>
      ) : view === "cash" ? (
        <>
<DriverCashClosing
        date={cashClosingDate}
        readOnly={isShowingYesterday}
        onBack={goHome}
        km={km}
        onKmEnded={reloadKm}
        onSubmitted={() => showToast("Cash closing submitted", "success")}
      />
        </>
      ) : (
        <>
      <div className="mb-4 flex items-center gap-2">
      <button type="button" onClick={goHome} aria-label="Back" className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-navy text-sm font-bold text-white active:scale-95">←</button>
      <div className="flex min-w-0 flex-1 items-center gap-2 rounded-full bg-white py-1 pl-4 pr-1 shadow-sm ring-1 ring-line">
        <span className="text-ink-soft"><Icon name="search" /></span>
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search CN or vendor…"
          className="min-w-0 flex-1 bg-transparent py-1.5 text-sm outline-none"
        />
        <button
          onClick={() => {
            setStatusScanOpen(true);
          }}
          title="Scan a label to update its status"
          className="flex h-9 items-center gap-1 rounded-full bg-brass px-3 font-mono text-[11px] font-bold uppercase text-white"
        >
          <Icon name="scan" className="mr-1" />Scan
        </button>
        {voiceAssistant.supported && (
          <button
            onClick={voiceAssistant.start}
            title="Voice assistant — say a CN number to search, or add a command like 'delivered bank'"
            className={`flex h-9 w-9 items-center justify-center rounded-full text-base transition ${voiceAssistant.listening ? "animate-pulse bg-cancelled text-white" : "bg-navy text-paper"}`}
          >
            <Icon name="mic" />
          </button>
        )}
      </div>
      </div>

      {filtered.length === 0 ? (
        <div className="rounded border border-line bg-white py-16 text-center text-ink-soft">
          <div className="mb-1.5 font-display text-lg text-navy">No consignments here</div>
          Nothing matches this filter right now.
        </div>
      ) : (
        <div className="space-y-3">
          {filtered.map((o, i) => (
            <div key={o.id} className={`flex items-stretch overflow-hidden rounded-2xl bg-white shadow-[0_2px_6px_rgba(20,31,51,0.08)] ${isUrgent(o) ? "ring-2 ring-cancelled" : ""}`}>
              <div className={`flex w-11 shrink-0 flex-col items-center justify-center gap-0.5 text-white ${isUrgent(o) ? "bg-cancelled" : o.status === "DELIVERED" ? "bg-delivered" : o.status === "CANCELLED" ? "bg-cancelled" : "bg-navy"}`}>
                <span className="font-mono text-base font-extrabold leading-none">{i + 1}</span>
              </div>
              <div className="min-w-0 flex-1">
                {renderAreaCard(o)}
                <div className="px-3 pb-2 font-mono text-[10px] uppercase text-ink-soft"><Icon name="pin" className="mr-1" />{areaOf(o)}</div>
              </div>
            </div>
          ))}
        </div>
      )}

      {summary && summary.assigned > 0 && (
        <div className="mb-7 border border-line bg-white p-4">
          <h2 className="mb-3 font-mono text-[11px] uppercase tracking-wide text-ink-soft">Today&apos;s Breakdown</h2>
          <div className="mx-auto max-w-xs">
            <StatusDoughnut
              summary={
                {
                  delivered: summary.delivered,
                  pending: orders.filter((o) => o.status === "PENDING").length,
                  transferred: orders.filter((o) => o.status === "TRANSFER").length,
                  cancelled: summary.cancelled,
                } as unknown as SharedSummary
              }
            />
          </div>
        </div>
      )}

      {summary && (
        <div className="mb-7 grid grid-cols-2 gap-px border border-line bg-line sm:grid-cols-6">
          <Kpi label="Assigned" value={summary.assigned} />
          <Kpi label="Delivered" value={summary.delivered} />
          <Kpi label="Pending" value={orders.filter((o) => o.status === "PENDING" || o.status === "TRANSFER").length} />
          <Kpi label="DL Charge (AED)" value={fmtNumber(summary.deliveryChargeEarned)} />
          <Kpi label="Bank Deliveries" value={orders.filter((o) => o.status === "DELIVERED" && o.payment === "BANK").length} />
          <Kpi label="Cash Deliveries" value={orders.filter((o) => o.status === "DELIVERED" && o.payment === "CASH").length} />
        </div>
      )}

        </>
      )}
      </div>
      <style>{`.fc-stack>*,.fc-stack>:only-child>*{animation:fcStack .55s cubic-bezier(.32,.72,0,1) backwards}
.fc-stack>:only-child{animation:none}
.fc-stack>:nth-child(2),.fc-stack>:only-child>:nth-child(2){animation-delay:.07s}
.fc-stack>:nth-child(3),.fc-stack>:only-child>:nth-child(3){animation-delay:.14s}
.fc-stack>:nth-child(4),.fc-stack>:only-child>:nth-child(4){animation-delay:.21s}
.fc-stack>:nth-child(5),.fc-stack>:only-child>:nth-child(5){animation-delay:.28s}
.fc-stack>:nth-child(n+6),.fc-stack>:only-child>:nth-child(n+6){animation-delay:.33s}
@keyframes fcStack{0%{opacity:0;transform:perspective(900px) translateZ(-200px) translateY(60px) rotateX(25deg)}100%{opacity:1;transform:perspective(900px)}}
@media (prefers-reduced-motion:reduce){.fc-stack>*,.fc-stack>:only-child>*{animation:none}}`}</style>

      {claimOpen && (
        <ClaimModal
          from={claimFrom}
          onClose={() => {
            setClaimOpen(false);
            setClaimFrom(null);
            load();
          }}
        />
      )}

      {contactEdit && (
        <ContactEditModal
          order={contactEdit}
          asDriver
          onClose={() => setContactEdit(null)}
          onSaved={(u) => {
            setOrders((list) => list.map((x) => (x.id === u.id ? { ...x, booking: u.booking } : x)));
            setContactEdit(null);
            showToast(`CN ${u.cnNo} address & phone saved`, "info");
          }}
        />
      )}
      {areaEdit && (
        <AreaPickerModal
          order={areaEdit}
          areas={Array.from(new Set([...orders.map(areaOf), ...areaGroups.map((g) => g.area)])).sort()}
          onClose={() => setAreaEdit(null)}
          onPick={async (area) => {
            const o = areaEdit;
            setAreaEdit(null);
            await changeArea(o, area);
          }}
        />
      )}

      {kmSheet && km?.enabled && (
        <KmEntrySheet
          mode="start"
          km={km}
          onClose={() => setKmSheet(false)}
          onSaved={async () => {
            setKmSheet(false);
            await reloadKm();
            showToast("Delivery started — good luck", "success");
          }}
        />
      )}

      {statusScanOpen && (
        <StatusScanModal
          orders={orders}
          onClose={() => setStatusScanOpen(false)}
          onFound={(o) => {
            setStatusScanOpen(false);
            setFromScan(true);
            setStatusOrder(o);
          }}
          onClaim={() => {
            setStatusScanOpen(false);
            setClaimOpen(true);
          }}
        />
      )}

      {transferOrder && <TransferModal order={transferOrder} onClose={() => setTransferOrder(null)} onDone={() => { setTransferOrder(null); load(); }} />}

      {statusOrder && (
        <StatusModal
          order={statusOrder}
          onClose={() => {
            setStatusOrder(null);
            setFromScan(false);
          }}
          onTransfer={() => {
            setTransferOrder(statusOrder);
            setStatusOrder(null);
            setFromScan(false);
          }}
          onConfirm={async (status, payment, reason, bankPaymentConfirmed) => {
            await updateStatus(statusOrder, status, payment, reason, bankPaymentConfirmed);
            setStatusOrder(null);
            // Came from a scan → straight back to the scanner for the next parcel.
            if (fromScan) setStatusScanOpen(true);
            setFromScan(false);
          }}
        />
      )}

      {toast && (
        <div
          className={`fixed bottom-6 right-6 max-w-xs border-l-2 px-5 py-3 font-mono text-xs shadow-lg ${
            toast.type === "milestone"
              ? "border-brass bg-brass text-navy"
              : toast.type === "reminder"
              ? "border-pending bg-white text-ink"
              : "border-brass bg-navy text-paper"
          }`}
        >
          {toast.type === "milestone" && <span className="mr-1">★</span>}
          {toast.message}
        </div>
      )}

      {achievement && (
        <div className="fixed inset-x-0 top-16 z-50 flex justify-center px-4">
          <div className="flex animate-[achievement-pop_0.5s_cubic-bezier(0.34,1.56,0.64,1)_forwards] items-center gap-3 bg-navy px-5 py-3.5 text-paper shadow-xl">
            <span className="text-2xl"><Icon name="trophy" /></span>
            <div>
              <div className="text-sm font-semibold">{achievement.title}</div>
              <div className="font-mono text-[10px] uppercase tracking-wide text-brass-light">{achievement.subtitle}</div>
            </div>
            <a
              href={`https://wa.me/?text=${encodeURIComponent(
                `🏆 ${orders[0]?.employee.name ?? "A driver"} just hit ${achievement.milestone} deliveries this month with Future Courier! 🎉`
              )}`}
              target="_blank"
              rel="noopener noreferrer"
              className="ml-2 rounded border border-brass-light px-2.5 py-1.5 font-mono text-[10px] uppercase text-brass-light hover:bg-white/10"
            >
              <Icon name="share" className="mr-1" />Share
            </a>
          </div>
        </div>
      )}
    </div>
  );
}


/** Driver picks (or types) the right area for a parcel; "Automatic" goes back to the guessed one. */
function AreaPickerModal({ order, areas, onClose, onPick }: { order: Order; areas: string[]; onClose: () => void; onPick: (area: string) => void }) {
  const [typed, setTyped] = useState("");
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 sm:items-center sm:p-4" onClick={onClose}>
      <div className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-t-lg bg-white p-4 sm:rounded-lg" onClick={(e) => e.stopPropagation()}>
        <div className="mb-2 flex items-center justify-between">
          <h2 className="font-display text-lg font-semibold text-navy"><Icon name="pin" className="mr-1" />Area for CN {order.cnNo}</h2>
          <button onClick={onClose} className="text-2xl leading-none text-ink-soft">
            ×
          </button>
        </div>
        {order.booking?.address && <p className="mb-3 text-sm text-ink-soft">{order.booking.address}</p>}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (typed.trim()) onPick(typed.trim());
          }}
          className="mb-3 flex gap-2"
        >
          <input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Type new area…" className="flex-1 rounded border border-line px-3 py-2 text-sm uppercase" autoFocus />
          <button type="submit" className="rounded bg-navy px-3 py-2 font-mono text-xs uppercase text-paper">
            Set
          </button>
        </form>
        <div className="flex flex-wrap gap-1.5">
          {areas.map((a) => (
            <button key={a} onClick={() => onPick(a)} className="rounded border border-line px-2.5 py-1.5 font-mono text-[11px] font-bold uppercase hover:border-brass">
              {a}
            </button>
          ))}
        </div>
        {order.area && (
          <button onClick={() => onPick("")} className="mt-3 text-xs text-brass underline">
            Reset to automatic ({detectArea(order.booking?.address, order.emirate)})
          </button>
        )}
      </div>
    </div>
  );
}

/** Scan a label (or type the CN) → opens Update Status for that consignment. */
function StatusScanModal({
  orders,
  onClose,
  onFound,
  onClaim,
}: {
  orders: Order[];
  onClose: () => void;
  onFound: (o: Order) => void;
  onClaim: () => void;
}) {
  const [error, setError] = useState<{ text: string; id: number } | null>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    scannerOpenFx(shellRef.current);
  }, []);

  function onCode(raw: string) {
    const code = raw.trim();
    if (!code) return;
    const n = Number(code);
    const o =
      orders.find((x) => Number.isFinite(n) && x.cnNo === n) ??
      orders.find((x) => x.booking?.vendorRef && x.booking.vendorRef === code);
    if (o) {
      beep(true);
      onFound(o);
    } else {
      beep(false);
      scanFeedback(shellRef.current, "err");
      setError({ text: `${code} is not in your list.`, id: Date.now() });
    }
  }

  const GOLD = "#b08a35";
  return (
    <div ref={shellRef} className="fixed inset-0 z-50 flex justify-center" style={{ background: "#05080f", paddingTop: "env(safe-area-inset-top)", paddingBottom: "env(safe-area-inset-bottom)" }}>
      <div className="flex h-full w-full max-w-md flex-col">
        <BarcodeScanner
          variant="gold"
          onCode={onCode}
          autoCamera
          placeholder="Type CN number"
          leading={
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border-2 text-lg"
              style={{ borderColor: GOLD, color: "#e9c46a" }}
            >
              ✕
            </button>
          }
          footer={
            <div className="px-3" style={{ paddingBottom: "max(12px, env(safe-area-inset-bottom))" }}>
              <div data-scan-result className="rounded-2xl border-2 p-3" style={{ borderColor: GOLD, background: "#0b111d" }}>
                <p key={error?.id ?? 0} className="truncate font-mono text-xs font-bold uppercase tracking-wider" style={{ color: error ? "#f09595" : "#8d8163" }}>
                  {error ? `✕ ${error.text}` : "Waiting for scan…"}
                </p>
                {error && (
                  <button
                    type="button"
                    onClick={onClaim}
                    className="mt-2 h-10 w-full rounded-lg font-mono text-xs font-bold uppercase tracking-wider active:scale-[0.98]"
                    style={{ background: GOLD, color: "#141e33" }}
                  >
                    Assign it to me
                  </button>
                )}
              </div>
              <button
                onClick={onClose}
                className="mt-2 h-11 w-full rounded-xl border-2 font-mono text-xs font-bold uppercase tracking-widest"
                style={{ borderColor: GOLD, color: "#e9c46a" }}
              >
                Done
              </button>
            </div>
          }
        />
      </div>
    </div>
  );
}

function Kpi({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="bg-white p-4">
      <div className="mb-1.5 font-mono text-[10px] uppercase tracking-widest text-ink-soft">{label}</div>
      <div className="font-display text-xl font-semibold text-navy">{value}</div>
    </div>
  );
}

function statusSelectedClass(status: OrderStatus) {
  switch (status) {
    case "DELIVERED":
      return "border-delivered bg-delivered text-white";
    case "PENDING":
      return "border-pending bg-pending text-white";
    case "CANCELLED":
      return "border-cancelled bg-cancelled text-white";
    default:
      return "border-transferred bg-transferred text-white";
  }
}

function TransferModal({ order, onClose, onDone }: { order: Order; onClose: () => void; onDone: () => void }) {
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [toId, setToId] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    apiFetch<Employee[]>("/employees").then((list) => setEmployees(list.filter((e) => e.id !== order.employeeId)));
  }, [order.employeeId]);

  async function submit() {
    if (!toId) {
      setError("Pick a driver to transfer to.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await apiFetch(`/orders/${order.id}/transfer`, { method: "POST", body: { toEmployeeId: toId, note } });
      onDone();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Transfer failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/40 px-4">
      <div className="w-full max-w-sm rounded border border-line bg-white p-6">
        <h3 className="mb-1 font-display text-lg font-semibold text-navy">Transfer CN {order.cnNo}</h3>
        <p className="mb-4 text-xs text-ink-soft">Pick another driver to hand this consignment to.</p>
        <select value={toId} onChange={(e) => setToId(e.target.value)} className="mb-3 w-full rounded border border-line px-3 py-2 text-sm">
          <option value="">Select driver…</option>
          {employees.map((e) => (
            <option key={e.id} value={e.id}>
              {e.name}
            </option>
          ))}
        </select>
        <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Reason (optional)" className="mb-3 w-full rounded border border-line px-3 py-2 text-sm" />
        {error && <p className="mb-3 text-xs text-cancelled">{error}</p>}
        <div className="flex gap-2">
          <button onClick={submit} disabled={busy} className="flex-1 rounded bg-navy py-2 font-mono text-xs uppercase tracking-wide text-paper hover:bg-navy-2 disabled:opacity-60">
            {busy ? "Transferring…" : "Confirm transfer"}
          </button>
          <button onClick={onClose} className="rounded border border-line px-4 py-2 font-mono text-xs uppercase tracking-wide text-ink-soft hover:border-brass">
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}

function StatusModal({
  order,
  onClose,
  onConfirm,
  onTransfer,
}: {
  order: Order;
  onClose: () => void;
  onConfirm: (status: OrderStatus, payment: "CASH" | "BANK", reason?: string, bankPaymentConfirmed?: boolean) => Promise<void>;
  onTransfer: () => void;
}) {
  const [selected, setSelected] = useState<OrderStatus | null>(order.status);
  const [payment, setPayment] = useState<"CASH" | "BANK">(order.payment);
  const [bankPaymentConfirmed] = useState(order.bankPaymentConfirmed ?? false);
  const [reason, setReason] = useState(order.status === "CANCELLED" ? order.remarks ?? "" : "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Bank payment: the customer's transfer receipt (photo or PDF) is required — no typing.
  // Up to 2 receipts — customer paid one CN in two transfers (split amount, both together tally the CN).
  const [receipts, setReceipts] = useState<File[]>([]);
  const receipt = receipts[0] ?? null;
  const [hasReceipt, setHasReceipt] = useState<boolean | null>(null);
  const [hasCount, setHasCount] = useState(0);
  const receiptRef = useRef<HTMLInputElement>(null);
  const addingSecond = useRef(false);
  useEffect(() => {
    if (payment !== "BANK" || hasReceipt !== null) return;
    apiFetch<{ has: boolean; count?: number }>(`/bank-receipts/has/${order.id}`)
      .then((r) => {
        setHasReceipt(r.has);
        setHasCount(r.count ?? (r.has ? 1 : 0));
      })
      .catch(() => setHasReceipt(false));
  }, [payment, hasReceipt, order.id]);

  // Speaks the payment method out loud so the driver can confirm by ear without
  // needing to look at the screen — uses the browser's built-in text-to-speech.
  function speak(text: string) {
    try {
      if (!("speechSynthesis" in window)) return;
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.rate = 1;
      utterance.volume = 1;
      window.speechSynthesis.speak(utterance);
    } catch {
      // Speech synthesis unsupported/blocked — silently skip.
    }
  }

  async function confirm() {
    if (!selected) {
      setError("Choose a status.");
      return;
    }
    if (selected === "CANCELLED" && !reason.trim()) {
      setError("Enter a reason for cancelling.");
      return;
    }
    // BANK can never be chosen without the receipt (any status); CASH / DELIVERED alone need none.
    const needReceipt = payment === "BANK" && !hasReceipt;
    if (needReceipt && !receipt) {
      setError("ADD THE BANK RECEIPT (PHOTO OR PDF).");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (payment === "BANK" && receipts.length) {
        const files: { dataUrl: string; fileName: string }[] = [];
        for (const f of receipts) {
          const isPdf = f.type === "application/pdf" || /\.pdf$/i.test(f.name);
          if (isPdf && f.size > 4_400_000) throw new ApiClientError(413, "PDF IS TOO BIG — SEND A PHOTO OR SCREENSHOT INSTEAD.");
          const dataUrl = isPdf
            ? await new Promise<string>((ok, bad) => {
                const fr = new FileReader();
                fr.onload = () => ok(String(fr.result).replace(/^data:[^;]*;/, "data:application/pdf;"));
                fr.onerror = () => bad(fr.error);
                fr.readAsDataURL(f);
              })
            : await shrink(f, 1600, 0.82);
          files.push({ dataUrl, fileName: f.name });
        }
        await apiFetch("/bank-receipts", { method: "POST", body: { orderId: order.id, files } });
        setHasReceipt(true);
        setHasCount(files.length);
        setReceipts([]);
      }
      await onConfirm(selected, payment, selected === "CANCELLED" ? reason.trim() : undefined, payment === "BANK" ? bankPaymentConfirmed : undefined);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to update status");
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/40 px-4">
      <div className="w-full max-w-sm rounded border border-line bg-white p-6">
        <h3 className="mb-1 font-display text-lg font-semibold text-navy">Update CN {order.cnNo}</h3>
        {isPrepaid(order) && <PrepaidBadge large />}
        <p className="mb-1 text-xs text-ink-soft">
          Total <b className="text-ink">{fmtNumber(order.total)} AED</b> · {order.brandName}
        </p>
        <p className="mb-4 text-xs text-ink-soft">
          Currently <b>{order.status}</b>. Pick the new status below.
        </p>
        <div className="mb-3 grid grid-cols-2 gap-2">
          {STATUSES.filter((s) => s !== "TRANSFER").map((s) => (
            <button
              key={s}
              onClick={() => setSelected(s)}
              className={`rounded border px-3 py-2.5 font-mono text-xs font-bold uppercase tracking-wide ${
                selected === s ? statusSelectedClass(s) : "border-line text-ink-soft hover:border-brass"
              }`}
            >
              {s}
            </button>
          ))}
          <button
            onClick={onTransfer}
            className="rounded border px-3 py-2.5 font-mono text-xs font-bold uppercase tracking-wide border-transferred text-transferred hover:bg-transferred-bg"
          >
            TRANSFER
          </button>
        </div>

        <div className="mb-3">
          <label className="mb-1 block font-mono text-[10px] uppercase text-ink-soft">Payment</label>
          <div className="grid grid-cols-2 gap-2">
            {(["CASH", "BANK"] as const).map((p) => (
              <button
                key={p}
                onClick={() => {
                  setPayment(p);
                  speak(p === "CASH" ? "Cash" : "Bank");
                }}
                className={`rounded border px-3 py-2.5 font-mono text-xs font-bold uppercase tracking-wide ${
                  payment === p ? "border-navy bg-navy text-paper" : "border-line text-ink-soft hover:border-brass"
                }`}
              >
                {p}
              </button>
            ))}
          </div>
          {payment === "BANK" && (
            <div className="mt-2">
              <input
                ref={receiptRef}
                type="file"
                accept="image/*,application/pdf,.pdf"
                multiple
                className="hidden"
                onChange={(e) => {
                  const picked = Array.from(e.target.files ?? []);
                  // Adding while one is already picked = 2nd receipt (split payment). Max 2.
                  setReceipts((cur) => [...(addingSecond.current ? cur : []), ...picked].slice(0, 2));
                  addingSecond.current = false;
                  setError(null);
                  e.target.value = "";
                }}
              />
              <button
                type="button"
                onClick={() => {
                  addingSecond.current = false;
                  receiptRef.current?.click();
                }}
                className={`flex w-full items-center justify-center gap-2 rounded border px-3 py-2.5 font-mono text-xs font-bold uppercase tracking-wide ${
                  receipt || hasReceipt ? "border-delivered bg-delivered-bg text-delivered" : "border-pending bg-pending-bg text-pending"
                }`}
              >
                <Icon name={receipt || hasReceipt ? "checkCircle" : "camera"} size={16} />
                {receipts.length === 2
                  ? "2 RECEIPTS ADDED · TAP TO CHANGE"
                  : receipt
                    ? `RECEIPT: ${receipt.name.slice(0, 22)}`
                    : hasReceipt
                      ? `${hasCount > 1 ? `${hasCount} RECEIPTS` : "RECEIPT"} ADDED · TAP TO CHANGE`
                      : "ADD BANK RECEIPT (PHOTO / PDF)"}
              </button>
              {receipts.length === 2 && (
                <div className="mt-1.5 space-y-1">
                  {receipts.map((f, i) => (
                    <div key={i} className="flex items-center justify-between rounded border border-line px-2 py-1 font-mono text-[10px] uppercase text-ink">
                      <span className="truncate">{i + 1}. {f.name.slice(0, 26)}</span>
                      <button type="button" onClick={() => setReceipts((cur) => cur.filter((_, k) => k !== i))} className="ml-2 font-bold text-cancelled">
                        REMOVE
                      </button>
                    </div>
                  ))}
                </div>
              )}
              {receipts.length === 1 && (
                <button
                  type="button"
                  onClick={() => {
                    addingSecond.current = true;
                    receiptRef.current?.click();
                  }}
                  className="mt-1.5 flex w-full items-center justify-center gap-2 rounded border border-dashed border-navy px-3 py-2 font-mono text-[10px] font-bold uppercase tracking-wide text-navy"
                >
                  <Icon name="plus" size={14} />
                  ADD 2ND RECEIPT (SPLIT PAYMENT)
                </button>
              )}
              {receipts.length === 2 && (
                <p className="mt-1 font-mono text-[10px] uppercase text-ink-soft">BOTH AMOUNTS TOGETHER MUST TALLY AED {fmtNumber(order.total)}</p>
              )}
            </div>
          )}
        </div>

        {selected === "CANCELLED" && (
          <div className="mb-3">
            <label className="mb-1 block font-mono text-[10px] uppercase text-ink-soft">Reason for cancelling</label>
            <textarea
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              rows={3}
              className="w-full rounded border border-line px-3 py-2 text-sm"
              placeholder="e.g. customer refused, wrong address…"
            />
          </div>
        )}
        {error && <p className="mb-3 text-xs text-cancelled">{error}</p>}
        <div className="flex gap-2">
          <button
            onClick={confirm}
            disabled={busy || !selected}
            className="flex-1 rounded bg-navy py-2 font-mono text-xs uppercase tracking-wide text-paper hover:bg-navy-2 disabled:opacity-60"
          >
            {busy ? "Saving…" : "Confirm"}
          </button>
          <button onClick={onClose} className="rounded border border-line px-4 py-2 font-mono text-xs uppercase tracking-wide text-ink-soft hover:border-brass">
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}

// Driver scans parcels to take them. Each good scan becomes one of his Pending
// orders straight away; only the office can remove or move an order afterwards.
// Opens full-screen in black & gold: the gold Assign button flies up and turns
// into the camera's scan box. Each scanned parcel can get a short comment.
function ClaimModal({ onClose, from }: { onClose: () => void; from?: DOMRect | null }) {
  const [log, setLog] = useState<{ ok: boolean; already?: boolean; text: string; at: Date; orderId?: string; cnNo?: number; note?: string }[]>([]);
  const [histOpen, setHistOpen] = useState(false);
  const [note, setNote] = useState("");
  const [noteState, setNoteState] = useState<"" | "saving" | "saved" | "error">("");
  const shellRef = useRef<HTMLDivElement>(null);
  const morphRef = useRef<HTMLDivElement>(null);

  // Phone Back button closes the scanner (back to home) instead of leaving the app
  // for the sign-in page: opening adds a history step that Back removes.
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    window.history.pushState({ fcClaim: true }, "", window.location.pathname + window.location.search + "#assign");
    const onPop = () => onCloseRef.current();
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  function close() {
    if ((window.history.state as { fcClaim?: boolean } | null)?.fcClaim) window.history.back();
    else onClose();
  }

  // Opening animation: "focus zoom out" — scanner starts close and blurry, then pulls back sharp.
  useEffect(() => {
    if (morphRef.current) morphRef.current.style.display = "none";
    scannerOpenFx(shellRef.current);
  }, []);
  const addedRef = useRef(0);

  async function onCode(code: string, confirm = false, vendorId?: string): Promise<void> {
    try {
      const r = await apiFetch<{ result: "ACCEPTED" | "REASSIGNED" | "ALREADY"; message: string; order?: { id: string; cnNo: number } }>("/driver/scan-claim", {
        method: "POST",
        body: { code, ...(vendorId ? { vendorId } : {}), ...(confirm ? { confirm: true } : {}) },
      });
      beep(r.result !== "ALREADY");
      if (r.result === "ALREADY") scanFeedback(shellRef.current, "dup");
      else scanFeedback(shellRef.current, "ok", ++addedRef.current);
      setNote("");
      setNoteState("");
      setLog((prev) => [{ ok: true, already: r.result === "ALREADY", text: r.message, at: new Date(), orderId: r.order?.id, cnNo: r.order?.cnNo }, ...prev]);
    } catch (err) {
      // Matched only by the vendor's own bill No. — show what it is and ask.
      if (!confirm && err instanceof ApiClientError && (err.details as { code?: string } | undefined)?.code === "CONFIRM_SCAN") {
        beep(true);
        if (window.confirm(err.message)) return onCode(code, true, vendorId);
        setLog((prev) => [{ ok: false, text: `Skipped — ${err.message}`, at: new Date() }, ...prev]);
        return;
      }
      // Same number is our CN and a vendor bill No. — ask which one.
      const pick = !vendorId ? pickClashChoice(err) : undefined;
      if (pick) return onCode(code, confirm, pick);
      beep(false);
      scanFeedback(shellRef.current, "err");
      setLog((prev) => [{ ok: false, text: pick === null ? `Skipped — ${code}` : err instanceof Error ? err.message : "Failed", at: new Date() }, ...prev]);
    }
  }

  const added = log.filter((l) => l.ok && !l.already).length;
  const last = log[0];
  // The comment goes on the latest parcel that scanned in fine.
  const target = log.find((l) => l.ok && l.orderId);

  async function saveNote() {
    if (!target?.orderId || !note.trim()) return;
    setNoteState("saving");
    try {
      const saved = note.trim();
      await apiFetch(`/driver/orders/${target.orderId}/note`, { method: "PATCH", body: { note: saved } });
      setLog((prev) => prev.map((l) => (l === target ? { ...l, note: saved } : l)));
      setNoteState("saved");
    } catch {
      setNoteState("error");
    }
  }

  const GOLD = "#b08a35";
  const tone = !last ? "#8d8163" : !last.ok ? "#f09595" : last.already ? "#cfc6b0" : "#e9c46a";

  return (
    <>
      <div ref={shellRef} className="fixed inset-0 z-50 flex justify-center" style={{ background: "#05080f", paddingTop: "env(safe-area-inset-top)", paddingBottom: "env(safe-area-inset-bottom)" }}>
        <div className="flex h-full w-full max-w-md flex-col">
          <BarcodeScanner
            variant="gold"
            onCode={(c) => onCode(c)}
            autoCamera
            placeholder="Type CN number"
            leading={
              <button
                type="button"
                onClick={close}
                aria-label="Close"
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border-2 text-lg"
                style={{ borderColor: GOLD, color: "#e9c46a" }}
              >
                ✕
              </button>
            }
            footer={
              <div className="px-3" style={{ paddingBottom: "max(12px, env(safe-area-inset-bottom))" }}>
                <div data-scan-result className="fc-gold-in rounded-2xl border-2 p-3" style={{ borderColor: GOLD, background: "#0b111d" }}>
                  <div className="flex items-center justify-between gap-2">
                    <p key={last?.at.getTime() ?? 0} className="fc-result min-w-0 truncate font-mono text-xs font-bold uppercase tracking-wider" style={{ color: tone }}>
                      {last ? `${last.ok ? (last.already ? "• " : "✓ ") : "✕ "}${last.text}` : "Waiting for scan…"}
                    </p>
                    <button
                      type="button"
                      onClick={() => setHistOpen(true)}
                      className="shrink-0 rounded-md px-2 py-0.5 font-mono text-[11px] font-bold uppercase active:scale-95"
                      style={{ background: GOLD, color: "#141e33" }}
                    >
                      {added} added ›
                    </button>
                  </div>
                  <div className="mt-2 flex gap-2">
                    <input
                      value={note}
                      onChange={(e) => {
                        setNote(e.target.value);
                        if (noteState) setNoteState("");
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") saveNote();
                      }}
                      disabled={!target}
                      maxLength={200}
                      placeholder={target ? `Comment for CN ${target.cnNo ?? ""}` : "Scan a parcel to add a comment"}
                      className="h-10 min-w-0 flex-1 rounded-lg border px-3 text-sm uppercase outline-none placeholder:text-[#8d8163] disabled:opacity-50"
                      style={{ borderColor: "#3a3322", background: "#05080f", color: "#f1efe8" }}
                    />
                    <button
                      type="button"
                      onClick={saveNote}
                      disabled={!target || !note.trim() || noteState === "saving"}
                      className="h-10 shrink-0 rounded-lg px-3 font-mono text-xs font-bold uppercase disabled:opacity-40"
                      style={{ background: noteState === "saved" ? "#97c459" : GOLD, color: "#141e33" }}
                    >
                      {noteState === "saving" ? "…" : noteState === "saved" ? "✓ Saved" : noteState === "error" ? "Retry" : "Save"}
                    </button>
                  </div>
                </div>
                <button
                  onClick={close}
                  className="mt-2 h-11 w-full rounded-xl border-2 font-mono text-xs font-bold uppercase tracking-widest"
                  style={{ borderColor: GOLD, color: "#e9c46a" }}
                >
                  Done
                </button>
                <style>{`@keyframes fcresult{0%{opacity:0;transform:translateY(4px)}100%{opacity:1;transform:none}} .fc-result{animation:fcresult .3s ease-out}`}</style>
              </div>
            }
          />
        </div>
      </div>
      {/* History of this session's scans — opened from the "added" count. */}
      {histOpen && (
        <div className="fixed inset-0 z-[70] flex items-end justify-center p-3" style={{ background: "rgba(5,8,15,.75)" }} onClick={() => setHistOpen(false)}>
          <div
            className="max-h-[70vh] w-full max-w-md overflow-y-auto rounded-2xl border-2 p-3"
            style={{ borderColor: "#b08a35", background: "#0b111d" }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-2 flex items-center justify-between font-mono text-xs font-bold uppercase tracking-wider" style={{ color: "#e9c46a" }}>
              <span>Scanned this session · {added} added</span>
              <button type="button" onClick={() => setHistOpen(false)} aria-label="Close" className="px-2 text-base">
                ✕
              </button>
            </div>
            {log.length === 0 && (
              <p className="py-4 text-center font-mono text-xs uppercase" style={{ color: "#8d8163" }}>
                Nothing scanned yet
              </p>
            )}
            {log.map((l, i) => (
              <div key={i} className="flex items-start justify-between gap-2 border-b py-2 font-mono text-xs uppercase last:border-0" style={{ borderColor: "#1d2433" }}>
                <span className="min-w-0" style={{ color: !l.ok ? "#f09595" : l.already ? "#cfc6b0" : "#e9c46a" }}>
                  {l.ok ? (l.already ? "• " : "✓ ") : "✕ "}
                  {l.text}
                  {l.note && <span className="mt-0.5 block" style={{ color: "#cfc6b0" }}><Icon name="message" className="mr-1" />{l.note}</span>}
                </span>
                <span className="shrink-0" style={{ color: "#8d8163" }}>
                  {l.at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
      {/* The gold Assign button that flies up and becomes the scan box. */}
      <div ref={morphRef} className="pointer-events-none fixed z-[60] border-2" style={{ borderColor: "transparent" }} />
    </>
  );
}

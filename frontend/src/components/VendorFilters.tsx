"use client";

import { useMemo, useState } from "react";
import { VendorCardItem } from "@/components/VendorCards";

export type StatusKey = "all" | "out" | "done" | "cancel" | "await";

const MATCH: Record<StatusKey, (s: string) => boolean> = {
  all: () => true,
  out: (s) => s === "PENDING" || s === "TRANSFER",
  done: (s) => s === "DELIVERED",
  cancel: (s) => s === "CANCELLED" || s === "REJECTED",
  await: (s) => s === "AWAITING_PICKUP",
};
const LABEL: Record<StatusKey, string> = { all: "All", out: "On the way", done: "Delivered", cancel: "Cancelled", await: "Awaiting" };

/**
 * Filters for vendor order lists: search (CN, name, phone, address), status chips with
 * counts, and emirate. Returns the filtered list, the filter bar, and a key that changes
 * whenever a filter changes (so cards can animate in again).
 */
export function useVendorFilters(items: VendorCardItem[], statuses: StatusKey[] = ["all", "out", "done", "cancel", "await"]) {
  const [status, setStatus] = useState<StatusKey>("all");
  const [emirate, setEmirate] = useState("");
  const [q, setQ] = useState("");

  const text = q.trim().toLowerCase();
  const digits = text.replace(/\D/g, "");
  const bySearch = useMemo(
    () =>
      items.filter((i) => {
        if (emirate && i.emirate !== emirate) return false;
        if (!text) return true;
        const b = i.booking;
        const hay = `${i.cnNo} ${i.name} ${b?.address ?? ""} ${b?.vendorRef ?? ""}`.toLowerCase();
        const phone = (b?.customerPhone ?? "").replace(/\D/g, "");
        return hay.includes(text) || (digits.length >= 3 && phone.includes(digits));
      }),
    [items, emirate, text, digits]
  );
  // Hide status chips that would always be 0 for this list (except All).
  const shownStatuses = statuses.filter((k) => k === "all" || k === status || items.some((i) => MATCH[k](i.status)));
  const count = (k: StatusKey) => bySearch.filter((i) => MATCH[k](i.status)).length;
  const shown = bySearch.filter((i) => MATCH[status](i.status));
  const emirates = Array.from(new Set(items.map((i) => i.emirate).filter(Boolean))).sort();
  const active = status !== "all" || !!emirate || !!text;
  const key = `${status}|${emirate}|${text}`;

  const bar = (
    <div className="mt-3 flex flex-col gap-2 lg:flex-row lg:items-center">
      <div className="flex gap-2 lg:order-2 lg:w-[460px] lg:shrink-0">
        <label className="flex h-10 min-w-0 flex-1 items-center gap-2 rounded-[11px] border border-[#1F2636] bg-[#131927] px-3 text-[#8B93A7] focus-within:border-[#D9B55A]">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
            <circle cx="11" cy="11" r="7" />
            <path d="M20 20l-3.5-3.5" />
          </svg>
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search"
            aria-label="Search this list"
            className="min-w-0 flex-1 border-0 bg-transparent text-[12.5px] text-[#F2F4F8] outline-none placeholder:text-[#6B7385]"
          />
          {q && (
            <button type="button" aria-label="Clear search" onClick={() => setQ("")}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
                <path d="M6 6l12 12M18 6L6 18" />
              </svg>
            </button>
          )}
        </label>
        <select
          value={emirate}
          onChange={(e) => setEmirate(e.target.value)}
          aria-label="Filter by emirate"
          className={`h-10 w-[38%] shrink-0 rounded-[11px] border bg-[#131927] px-2.5 text-[11.5px] outline-none lg:w-[170px] ${emirate ? "border-[#D9B55A] text-[#D9B55A]" : "border-[#1F2636] text-[#B7BECC]"}`}
        >
          <option value="">Emirate</option>
          {emirates.map((e) => (
            <option key={e} value={e}>
              {e}
            </option>
          ))}
        </select>
      </div>
      <div className="vp-scroll -mx-4 flex gap-1.5 overflow-x-auto px-4 lg:order-1 lg:mx-0 lg:flex-1 lg:flex-wrap lg:px-0">
        {shownStatuses.map((k) => (
          <button
            key={k}
            type="button"
            onClick={() => setStatus(k)}
            aria-pressed={status === k}
            className={`h-9 shrink-0 rounded-[10px] border px-3 text-[10.5px] font-semibold transition ${status === k ? "border-[#D9B55A] bg-[#D9B55A] text-[#0B0F19]" : "border-[#1F2636] bg-[#131927] text-[#B7BECC] hover:border-[#2A3245]"}`}
          >
            {LABEL[k]} <span className="tabular-nums opacity-70">{count(k)}</span>
          </button>
        ))}
        {active && (
          <button
            type="button"
            onClick={() => {
              setStatus("all");
              setEmirate("");
              setQ("");
            }}
            className="h-9 shrink-0 px-2 text-[10.5px] font-semibold text-[#8B93A7] hover:text-[#F2F4F8]"
          >
            Clear
          </button>
        )}
      </div>
    </div>
  );

  return { shown, bar, key, active, status };
}

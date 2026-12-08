"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import AuthGate from "@/components/AuthGate";
import { useAuth } from "@/context/AuthContext";
import { apiFetch, ApiClientError } from "@/lib/api";
import { revealEditForm } from "@/lib/editForm";
import { currentMonthStr, fmtNumber, previousMonthStr } from "@/lib/format";
import { Employee } from "@/types";

import { confirmDialog, toast } from "@/components/ui/Feedback";

const fmtMonth = (m: string) => {
  const [y, mo] = m.split("-").map(Number);
  return new Date(Date.UTC(y, mo - 1, 1)).toLocaleDateString("en-GB", { month: "short", year: "numeric", timeZone: "UTC" }).toUpperCase();
};
import { PageSkeleton } from "@/components/ui/Skeleton";
import EmptyState from "@/components/ui/EmptyState";
import RowActions from "@/components/ui/RowActions";
import Icon from "@/components/Icon";
interface PayrollRow {
  id: string;
  month: string;
  employeeId: string;
  workingDays: number;
}

interface PayrollEntry {
  id: string;
  month: string;
  date: string;
  employeeId: string;
  employee: { id: string; name: string };
  type: "PAID" | "SHORT" | "BONUS";
  amount: number;
  note?: string | null;
}

export default function PayrollPage() {
  const { user } = useAuth();
  const isReadOnly = user?.role === "MANAGER";
  const [month, setMonth] = useState(previousMonthStr());
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [payrollRows, setPayrollRows] = useState<PayrollRow[]>([]);
  const [entries, setEntries] = useState<PayrollEntry[]>([]);
  const [loading, setLoading] = useState(true);

  const [formEmployeeId, setFormEmployeeId] = useState("");
  const [formType, setFormType] = useState<"PAID" | "SHORT" | "BONUS">("PAID");
  const [formAmount, setFormAmount] = useState("");
  const [formNote, setFormNote] = useState("");
  const [formDate, setFormDate] = useState("");
  const [editingEntryId, setEditingEntryId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [showAddStaff, setShowAddStaff] = useState(false);
  const [staffForm, setStaffForm] = useState({ name: "", username: "", password: "", baseSalary: "", salaryFrom: currentMonthStr() });
  const [originalSalary, setOriginalSalary] = useState<number | null>(null);
  // Salary per employee for the selected month, where it differs over time.
  const [monthSalaries, setMonthSalaries] = useState<Record<string, number>>({});
  const [staffSaving, setStaffSaving] = useState(false);
  const [staffError, setStaffError] = useState<string | null>(null);
  const [editingStaffId, setEditingStaffId] = useState<string | null>(null);

  const [workingDaysInput, setWorkingDaysInput] = useState<Record<string, string>>({});
  // Opened from a manager's salary reminder (bell → Confirm): fill the entry form, admin saves it.
  const [fromReminder, setFromReminder] = useState(false);
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    if (q.get("remind") !== "1") return;
    setFormEmployeeId(q.get("employeeId") ?? "");
    setFormType("PAID");
    setFormAmount(q.get("amount") ?? "");
    setFormDate(q.get("date") ?? "");
    setFormNote(q.get("note") ?? "");
    setFromReminder(true);
    window.history.replaceState(null, "", "/payroll");
    setTimeout(() => document.getElementById("entry-form")?.scrollIntoView({ behavior: "smooth", block: "center" }), 600);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [empList, rows, entryList, salaries] = await Promise.all([
        apiFetch<Employee[]>("/employees", { query: { includeInactive: false, role: "ALL", isAgent: "false" } }),
        apiFetch<PayrollRow[]>("/payroll", { query: { month } }),
        apiFetch<PayrollEntry[]>("/payroll/entries", { query: { month } }),
        apiFetch<Record<string, number>>("/payroll/salaries", { query: { month } }).catch(() => ({})),
      ]);
      setMonthSalaries(salaries);
      setEmployees(empList);
      setPayrollRows(rows);
      setEntries(entryList);
      const wd: Record<string, string> = {};
      empList.forEach((e) => {
        const row = rows.find((r) => r.employeeId === e.id);
        wd[e.id] = String(row?.workingDays ?? 30);
      });
      setWorkingDaysInput(wd);
    } finally {
      setLoading(false);
    }
  }, [month]);

  useEffect(() => {
    load();
  }, [load]);

  function isStaffRecord(e: Employee) {
    return e.role === "MANAGER" && e.username !== "manager";
  }

  function startEditStaff(e: Employee) {
    setEditingStaffId(e.id);
    revealEditForm("staff-form");
    setStaffForm({ name: e.name, username: e.username, password: "", baseSalary: String(e.baseSalary ?? ""), salaryFrom: currentMonthStr() });
    setOriginalSalary(e.baseSalary ?? 0);
    setShowAddStaff(true);
    setStaffError(null);
  }

  function resetStaffForm() {
    setStaffForm({ name: "", username: "", password: "", baseSalary: "", salaryFrom: currentMonthStr() });
    setOriginalSalary(null);
    setEditingStaffId(null);
    setShowAddStaff(false);
    setStaffError(null);
  }

  async function onSubmitStaff(ev: FormEvent) {
    ev.preventDefault();
    setStaffError(null);
    if (editingStaffId) {
      if (!staffForm.name) {
        setStaffError("Please fill in the name.");
        return;
      }
      setStaffSaving(true);
      try {
        await apiFetch(`/employees/${editingStaffId}`, {
          method: "PUT",
          body: {
            name: staffForm.name,
            baseSalary: Number(staffForm.baseSalary) || 0,
            ...((Number(staffForm.baseSalary) || 0) !== originalSalary && staffForm.salaryFrom
              ? { salaryEffectiveFrom: staffForm.salaryFrom }
              : {}),
            ...(staffForm.password ? { password: staffForm.password } : {}),
          },
        });
        resetStaffForm();
        await load();
      } catch (err) {
        setStaffError(err instanceof Error ? err.message : "Failed to update staff member");
      } finally {
        setStaffSaving(false);
      }
      return;
    }
    if (!staffForm.name || !staffForm.username || !staffForm.password) {
      setStaffError("Please fill in name, username and password.");
      return;
    }
    setStaffSaving(true);
    try {
      await apiFetch("/employees", {
        method: "POST",
        body: {
          name: staffForm.name,
          username: staffForm.username,
          password: staffForm.password,
          baseSalary: Number(staffForm.baseSalary) || 0,
          role: "MANAGER",
        },
      });
      resetStaffForm();
      await load();
    } catch (err) {
      setStaffError(err instanceof Error ? err.message : "Failed to add staff member");
    } finally {
      setStaffSaving(false);
    }
  }

  async function deactivateStaff(e: Employee) {
    if (!(await confirmDialog(`Remove ${e.name} from payroll? This can be reversed later if needed.`))) return;
    await apiFetch(`/employees/${e.id}`, { method: "DELETE" });
    await load();
    }

  async function saveWorkingDays(employeeId: string) {
    const workingDays = Number(workingDaysInput[employeeId]) || 0;
    await apiFetch("/payroll", {
      method: "POST",
      body: { month, employeeId, workingDays },
    });
    await load();
  }

  async function onSubmitEntry(ev: FormEvent) {
    ev.preventDefault();
    const amount = Number(formAmount);
    if (!formEmployeeId || !amount || amount <= 0) return;
    setSaving(true);
    try {
      if (editingEntryId) {
        // Editing keeps the entry's payroll month as-is — only the entry's own
        // details (who, type, amount, note, date paid) change.
        await apiFetch(`/payroll/entries/${editingEntryId}`, {
          method: "PUT",
          body: {
            date: formDate || undefined,
            employeeId: formEmployeeId,
            type: formType,
            amount,
            note: formNote || null,
          },
        });
        cancelEditEntry();
      } else {
        const body = {
          month,
          date: new Date().toISOString().slice(0, 10),
          employeeId: formEmployeeId,
          type: formType,
          amount,
          note: formNote || undefined,
        };
        try {
          await apiFetch("/payroll/entries", { method: "POST", body });
        } catch (err) {
          // More than the balance: nothing is saved unless admin agrees to move the extra to next month.
          const d = err instanceof ApiClientError && err.status === 409 ? (err.details as { balance: number; extra: number; nextMonth: string } | undefined) : undefined;
          if (!d) throw err;
          const ok = await confirmDialog(
            `AMOUNT IS MORE THAN THE BALANCE (AED ${fmtNumber(d.balance)}). ADD THE EXTRA AED ${fmtNumber(d.extra)} TO ${fmtMonth(d.nextMonth)}?`,
          );
          if (!ok) {
            toast("Not saved", "warning", `Amount is more than the balance AED ${fmtNumber(d.balance)}`);
            return;
          }
          await apiFetch("/payroll/entries", { method: "POST", body: { ...body, extraToNextMonth: true } });
          toast("Saved", "success", d.balance > 0 ? `AED ${fmtNumber(d.balance)} this month · AED ${fmtNumber(d.extra)} in ${fmtMonth(d.nextMonth)}` : `AED ${fmtNumber(d.extra)} added in ${fmtMonth(d.nextMonth)}`);
        }
        setFormAmount("");
        setFormNote("");
        setFromReminder(false);
      }
      await load();
    } catch (err) {
      toast("Not saved", "error", err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  function startEditEntry(e: PayrollEntry) {
    setEditingEntryId(e.id);
    revealEditForm("entry-form");
    setFormEmployeeId(e.employeeId);
    setFormType(e.type);
    setFormAmount(String(e.amount));
    setFormNote(e.note ?? "");
    setFormDate(e.date.slice(0, 10));
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function cancelEditEntry() {
    setEditingEntryId(null);
    setFormEmployeeId("");
    setFormType("PAID");
    setFormAmount("");
    setFormNote("");
    setFormDate("");
  }

  async function deleteEntry(id: string) {
    if (!(await confirmDialog("Delete this entry?"))) return;
    await apiFetch(`/payroll/entries/${id}`, { method: "DELETE" });
    await load();
  }

  function sumFor(employeeId: string, type: "PAID" | "SHORT" | "BONUS") {
    return entries.filter((e) => e.employeeId === employeeId && e.type === type).reduce((s, e) => s + e.amount, 0);
  }

  const rows = employees.map((e) => {
    const workingDays = Number(workingDaysInput[e.id]) || 0;
    const baseSalary = monthSalaries[e.id] ?? e.baseSalary;
    const proratedSalary = Math.round((baseSalary / 30) * workingDays);
    const short = sumFor(e.id, "SHORT");
    const paid = sumFor(e.id, "PAID");
    const bonus = sumFor(e.id, "BONUS");
    const balance = proratedSalary + bonus - short - paid;
    return { employee: e, baseSalary, workingDays, proratedSalary, short, paid, bonus, balance };
  });

  const totals = rows.reduce(
    (acc, r) => ({
      baseSalary: acc.baseSalary + r.baseSalary,
      proratedSalary: acc.proratedSalary + r.proratedSalary,
    short: acc.short + r.short,
      paid: acc.paid + r.paid,
      bonus: acc.bonus + r.bonus,
      balance: acc.balance + r.balance,
    }),
    { baseSalary: 0, proratedSalary: 0, short: 0, paid: 0, bonus: 0, balance: 0 }
  );

  return (
    <AuthGate allow={["SUPER_ADMIN", "MANAGER"]}>
    <div>
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-[0.2em] text-brass">Salaries</p>
          <h1 className="font-display text-[26px] font-semibold tracking-tight text-navy md:text-[32px]">Payroll Statement</h1>
        </div>
        <div className="flex items-center gap-2">
          <input
            type="month"
            value={month}
            onChange={(e) => setMonth(e.target.value)}
            className="rounded border border-line px-3 py-2 text-sm"
          />
          {!isReadOnly && (
            <button
              type="button"
              onClick={() => (showAddStaff ? resetStaffForm() : setShowAddStaff(true))}
              className="rounded border border-line bg-white px-3 py-2 text-sm hover:border-brass"
            >
              {showAddStaff ? "Cancel" : "+ Add Staff"}
            </button>
          )}
        </div>
      </div>

      {!isReadOnly && showAddStaff && (
        <div id="staff-form" className="mb-6 border border-line bg-white p-5">
          <h2 className="mb-4 font-display text-[18px] font-semibold text-navy">
            {editingStaffId ? "Edit Staff" : "Add Staff (Payroll Only)"}
          </h2>
          <form onSubmit={onSubmitStaff} className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <div>
              <label className="mb-1 block font-mono text-[10px] uppercase text-ink-soft">Full name</label>
              <input
                required
                value={staffForm.name}
                onChange={(e) => setStaffForm({ ...staffForm, name: e.target.value })}
                className="w-full rounded border border-line px-2.5 py-2 text-sm"
              />
            </div>
            <div>
              <label className="mb-1 block font-mono text-[10px] uppercase text-ink-soft">Username</label>
              <input
                required
                disabled={!!editingStaffId}
                value={staffForm.username}
                onChange={(e) => setStaffForm({ ...staffForm, username: e.target.value })}
                className="w-full rounded border border-line px-2.5 py-2 text-sm disabled:bg-paper-2"
              />
            </div>
            <div>
              <label className="mb-1 block font-mono text-[10px] uppercase text-ink-soft">
                {editingStaffId ? "New password (optional)" : "Password"}
              </label>
              <input
                required={!editingStaffId}
                type="password"
                value={staffForm.password}
                onChange={(e) => setStaffForm({ ...staffForm, password: e.target.value })}
                className="w-full rounded border border-line px-2.5 py-2 text-sm"
              />
            </div>
            <div>
              <label className="mb-1 block font-mono text-[10px] uppercase text-ink-soft">Base Salary (AED)</label>
              <input
                type="number"
                value={staffForm.baseSalary}
                onChange={(e) => setStaffForm({ ...staffForm, baseSalary: e.target.value })}
                className="w-full rounded border border-line px-2.5 py-2 text-sm"
              />
            </div>
            {editingStaffId && (Number(staffForm.baseSalary) || 0) !== originalSalary && (
              <div>
                <label className="mb-1 block font-mono text-[10px] uppercase text-ink-soft">New salary from (month)</label>
                <input
                  type="month"
                  required
                  value={staffForm.salaryFrom}
                  onChange={(e) => setStaffForm({ ...staffForm, salaryFrom: e.target.value })}
                  className="w-full rounded border border-line px-2.5 py-2 text-sm"
                />
                <p className="mt-1 text-[10px] text-ink-soft">Months before this keep the old salary.</p>
              </div>
            )}
            <div className="col-span-2 flex items-end gap-3 md:col-span-4">
              <button
                type="submit"
                disabled={staffSaving}
                className="rounded bg-navy px-4 py-2 font-mono text-xs uppercase tracking-wide text-paper hover:bg-navy-2 disabled:opacity-60"
              >     {staffSaving ? "Saving…" : editingStaffId ? "Save changes" : "Add staff member"}
              </button>
              {editingStaffId && (
                <button
                  type="button"
                  onClick={resetStaffForm}
                  className="rounded border border-line px-4 py-2 font-mono text-xs uppercase tracking-wide text-ink-soft hover:border-brass"
                >
                  Cancel
                </button>
              )}
              {staffError && <span className="text-xs text-cancelled">{staffError}</span>}
            </div>
          </form>
        </div>
      )}

      {!isReadOnly && (
      <div id="entry-form" className={`mb-6 border p-5 ${editingEntryId || fromReminder ? "border-brass bg-brass/5" : "border-line bg-white"}`}>
        <h2 className="mb-4 font-display text-[18px] font-semibold text-navy">{editingEntryId ? "Edit Entry" : "New Entry"}</h2>
        {fromReminder && !editingEntryId && (
          <p className="-mt-2 mb-3 text-xs text-brass"><Icon name="bell" className="mr-1" />Filled from the manager&apos;s salary reminder — check the month and press Save.</p>
        )}
        <form onSubmit={onSubmitEntry} className={`grid grid-cols-2 gap-3 ${editingEntryId ? "md:grid-cols-6" : "md:grid-cols-5"}`}>
          <div>
            <label className="mb-1 block font-mono text-[10px] uppercase text-ink-soft">Employee</label>
            <select
              required
              value={formEmployeeId}
              onChange={(e) => setFormEmployeeId(e.target.value)}
              className="w-full rounded border border-line px-2.5 py-2 text-sm"
            >
              <option value="">Select…</option>
              {employees.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block font-mono text-[10px] uppercase text-ink-soft">Type</label>
            <div className="flex items-center gap-3 rounded border border-line px-2.5 py-2 text-sm">
              <label className="flex items-center gap-1.5">
                <input type="radio" checked={formType === "PAID"} onChange={() => setFormType("PAID")} />
                Paid
              </label>
              <label className="flex items-center gap-1.5">
                <input type="radio" checked={formType === "SHORT"} onChange={() => setFormType("SHORT")} />
                Short
              </label>
              <label className="flex items-center gap-1.5">
                <input type="radio" checked={formType === "BONUS"} onChange={() => setFormType("BONUS")} />
                Bonus
              </label>
            </div>
          </div>
          <div>
            <label className="mb-1 block font-mono text-[10px] uppercase text-ink-soft">Amount (AED)</label>
            <input
              required
              type="number"
              value={formAmount}
              onChange={(e) => setFormAmount(e.target.value)}
              className="w-full rounded border border-line px-2.5 py-2 text-sm"
            />
          </div>
          {editingEntryId && (
            <div>
              <label className="mb-1 block font-mono text-[10px] uppercase text-ink-soft">Date Paid</label>
              <input
                type="date"
                value={formDate}
                onChange={(e) => setFormDate(e.target.value)}
                className="w-full rounded border border-line px-2.5 py-2 text-sm"
              />
            </div>
          )}
          <div>
            <label className="mb-1 block font-mono text-[10px] uppercase text-ink-soft">Note (optional)</label>
            <input
              value={formNote}
              onChange={(e) => setFormNote(e.target.value)}
              className="w-full rounded border border-line px-2.5 py-2 text-sm"
            />
          </div>
          <div className="flex items-end gap-2">
            <button
              type="submit"
              disabled={saving}
              className="w-full rounded bg-navy px-4 py-2 font-mono text-xs uppercase tracking-wide text-paper hover:bg-navy-2 disabled:opacity-60"
            >
              {saving ? "Saving…" : editingEntryId ? "Update" : "Save"}
            </button>
            {editingEntryId && (
              <button
                type="button"
                onClick={cancelEditEntry}
                className="rounded border border-line px-3 py-2 font-mono text-xs uppercase tracking-wide text-ink-soft hover:border-cancelled"
              >
                Cancel
              </button>
            )}
          </div>
        </form>
      </div>
      )}

      <div className="mb-6 border border-line bg-white p-5">
        <h2 className="mb-3 border-b border-line pb-2.5 font-display text-[18px] font-semibold text-navy">
          Payroll Statement — {month}
        </h2>
       {loading ? (
          <PageSkeleton rows={6} />
        ) : (
          <>
            {/* Mobile: stacked cards */}
            <div className="space-y-3 md:hidden">
              {rows.map((r) => (
                <div key={r.employee.id} className="rounded border border-line p-3.5">
                  <div className="mb-2.5 flex items-center justify-between">
                    <span className="font-display text-[15px] font-semibold text-navy">{r.employee.name}</span>
                    <span className="font-mono text-sm font-semibold text-navy">{fmtNumber(r.balance)} AED</span>
                  </div>
                  {!isReadOnly && isStaffRecord(r.employee) && (
                    <div className="mb-2.5 flex gap-3 text-xs">
                      <button type="button" onClick={() => startEditStaff(r.employee)} className="text-brass hover:underline">
                        Edit
                      </button>
                      <button type="button" onClick={() => deactivateStaff(r.employee)} className="text-cancelled hover:underline">
                        Remove
                      </button>
                    </div>
                  )}
                  <div className="grid grid-cols-1 gap-x-6 gap-y-1.5 font-mono text-xs sm:grid-cols-2">
                    <div className="flex justify-between">
                      <span className="text-ink-soft">Base Salary</span>
                      <span>{fmtNumber(r.baseSalary)}</span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-ink-soft">Working Days</span>
                      <input
                        type="number"
                        min={0}
                        max={31}
                        readOnly={isReadOnly}
                        value={workingDaysInput[r.employee.id] ?? ""}
                        onChange={(e) =>
                          !isReadOnly && setWorkingDaysInput((prev) => ({ ...prev, [r.employee.id]: e.target.value }))
                        }
                        onBlur={() => !isReadOnly && saveWorkingDays(r.employee.id)}
                        className={`w-12 rounded border border-line px-1 py-0.5 text-right text-xs ${isReadOnly ? "bg-paper-2" : ""}`}
                      />
                    </div>
                    <div className="flex justify-between">
                      <span className="text-ink-soft">Prorated Salary</span>
                      <span>{fmtNumber(r.proratedSalary)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-ink-soft">Short</span>
                      <span>{fmtNumber(r.short)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-ink-soft">Bonus</span>
                      <span>{fmtNumber(r.bonus)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-ink-soft">Paid</span>
                      <span>{fmtNumber(r.paid)}</span>
                    </div>
                  </div>
                </div>
            ))}
              <div className="rounded border-2 border-navy p-3.5">
                <div className="mb-2.5 flex items-center justify-between">
                  <span className="font-display text-[15px] font-semibold text-navy">TOTAL</span>
                  <span className="font-mono text-sm font-semibold text-navy">{fmtNumber(totals.balance)} AED</span>
                </div>
                <div className="grid grid-cols-1 gap-x-6 gap-y-1.5 font-mono text-xs sm:grid-cols-2">
                  <div className="flex justify-between">
                    <span className="text-ink-soft">Base Salary</span>
                    <span>{fmtNumber(totals.baseSalary)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-ink-soft">Prorated Salary</span>
                    <span>{fmtNumber(totals.proratedSalary)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-ink-soft">Short</span>
                    <span>{fmtNumber(totals.short)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-ink-soft">Bonus</span>
                    <span>{fmtNumber(totals.bonus)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-ink-soft">Paid</span>
                    <span>{fmtNumber(totals.paid)}</span>
                  </div>
                </div>
              </div>
            </div>

            {/* Desktop: full table */}
            <div className="table-wrap"><table className="data-table hidden md:table">
              <thead>
                <tr>
                  <th>Employee</th>
                  <th className="text-right">Base Salary</th>
                  <th className="text-right">Working Days</th>
                  <th className="text-right">Prorated Salary</th>
                  <th className="text-right">Short</th>
                  <th className="text-right">Bonus</th>
                  <th className="text-right">Paid</th>
                  <th className="text-right">Balance</th>
                  {!isReadOnly && <th className="text-right">Actions</th>}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.employee.id}>
                    <td>{r.employee.name}</td>
                    <td className="text-right font-mono">{fmtNumber(r.baseSalary)}</td>
                    <td className="text-right font-mono">
                      <div className="flex items-center justify-end gap-1.5">
                        <input
                          type="number"
                          min={0}
                          max={31}
                          readOnly={isReadOnly}
                          value={workingDaysInput[r.employee.id] ?? ""}
                          onChange={(e) =>
                            !isReadOnly && setWorkingDaysInput((prev) => ({ ...prev, [r.employee.id]: e.target.value }))
                          }
                          onBlur={() => !isReadOnly && saveWorkingDays(r.employee.id)}
                          className={`w-14 rounded border border-line px-1.5 py-0.5 text-right text-xs ${isReadOnly ? "bg-paper-2" : ""}`}
                        />
                      </div>
                    </td>
                    <td className="text-right font-mono">{fmtNumber(r.proratedSalary)}</td>
                    <td className="text-right font-mono">{fmtNumber(r.short)}</td>
                    <td className="text-right font-mono">{fmtNumber(r.bonus)}</td>
                    <td className="text-right font-mono">{fmtNumber(r.paid)}</td>
                    <td className="text-right font-mono font-semibold">{fmtNumber(r.balance)}</td>
                    {!isReadOnly && (
                      <td className="whitespace-nowrap text-right">
                        {isStaffRecord(r.employee) && (
                          <RowActions
                            label={`Actions for ${r.employee.name}`}
                            actions={[
                              { label: "Edit", onClick: () => startEditStaff(r.employee) },
                              { label: "Remove", onClick: () => deactivateStaff(r.employee), danger: true },
                            ]}
                          />
                        )}
                      </td>
                    )}
                  </tr>
                ))}
                <tr className="font-semibold border-t-2 border-line">
                  <td>TOTAL</td>
                  <td className="text-right font-mono">{fmtNumber(totals.baseSalary)}</td>
                  <td></td>
                  <td className="text-right font-mono">{fmtNumber(totals.proratedSalary)}</td>
                  <td className="text-right font-mono">{fmtNumber(totals.short)}</td>
                  <td className="text-right font-mono">{fmtNumber(totals.bonus)}</td>
                  <td className="text-right font-mono">{fmtNumber(totals.paid)}</td>
                  <td className="text-right font-mono">{fmtNumber(totals.balance)}</td>
                  {!isReadOnly && <td></td>}
                </tr>
              </tbody>
            </table></div>
          </>
        )}
      </div>

      <div className="border border-line bg-white p-5">
        <h2 className="mb-3 border-b border-line pb-2.5 font-display text-[18px] font-semibold text-navy">
          Entry Log — {month}
        </h2>
        <div className="table-wrap"><table className="data-table">
          <thead>
            <tr>
              <th>Date</th>
              <th>Employee</th>
              <th>Type</th>
              <th className="text-right">Amount</th>
              <th>Note</th>
              <th className="text-right"></th>
            </tr>
          </thead>
          <tbody>
            {entries.length === 0 ? (
              <tr>
                <td colSpan={6} className="!static !shadow-none">
                  <EmptyState compact title="No entries yet" icon="inbox" />
                </td>
              </tr>
            ) : (
              entries.map((e) => (
                <tr key={e.id}>
                  <td className="font-mono">{e.date.slice(0, 10)}</td>
                  <td>{e.employee.name}</td>
                  <td>
                    <span className={`stamp ${e.type === "PAID" ? "delivered" : e.type === "BONUS" ? "pending" : "cancelled"}`}>{e.type}</span>
                  </td>
                  <td className="text-right font-mono">{fmtNumber(e.amount)}</td>
                  <td className="text-ink-soft">{e.note || "—"}</td>
                  <td className="whitespace-nowrap text-right">
                    {!isReadOnly && (
                      <RowActions
                        label="Entry actions"
                        actions={[
                          { label: "Edit", onClick: () => startEditEntry(e) },
                          { label: "Delete", onClick: () => deleteEntry(e.id), danger: true },
                        ]}
                      />
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table></div>
      </div>
    </div>
    </AuthGate>
  );
}

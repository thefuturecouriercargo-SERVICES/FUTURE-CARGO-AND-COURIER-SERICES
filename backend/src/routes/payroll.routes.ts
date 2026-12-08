import { Router } from "express";
import { z } from "zod";
import { prisma } from "../lib/prisma";
import { asyncHandler, ApiError } from "../utils/asyncHandler";
import { authenticate, requireRole } from "../middleware/auth";
import { writeAuditLog } from "../services/audit.service";
import { emitGlobal } from "../lib/socket";
import { salariesForMonth } from "../lib/salary";

const router = Router();
router.use(authenticate);

// GET /payroll?month=2026-08  -> working days per employee for that month
router.get(
  "/",
  requireRole("SUPER_ADMIN", "MANAGER"),
  asyncHandler(async (req, res) => {
    const month = req.query.month as string;
    if (!month) throw new ApiError(400, "month is required");
    const rows = await prisma.payroll.findMany({ where: { month } });
    res.json(rows);
  })
);

// GET /payroll/salaries?month=2026-10 -> { employeeId: salary } for employees
// whose salary changed over time. Anyone missing uses their current baseSalary.
router.get(
  "/salaries",
  requireRole("SUPER_ADMIN", "MANAGER"),
  asyncHandler(async (req, res) => {
    const month = req.query.month as string;
    if (!month) throw new ApiError(400, "month is required");
    res.json(await salariesForMonth(month));
  })
);

const workingDaysSchema = z.object({
  month: z.string(),
  employeeId: z.string(),
  workingDays: z.number().int().min(0).max(31),
});

// POST /payroll  -> upsert working days for an employee/month
router.post(
  "/",
  requireRole("SUPER_ADMIN"),
  asyncHandler(async (req, res) => {
    const data = workingDaysSchema.parse(req.body);
    const row = await prisma.payroll.upsert({
      where: { month_employeeId: { month: data.month, employeeId: data.employeeId } },
      update: { workingDays: data.workingDays },
      create: { month: data.month, employeeId: data.employeeId, workingDays: data.workingDays },
    });
    emitGlobal("payroll:changed", { row });
    res.json(row);
  })
);

// GET /payroll/entries?month=2026-08
router.get(
  "/entries",
  requireRole("SUPER_ADMIN", "MANAGER"),
  asyncHandler(async (req, res) => {
    const month = req.query.month as string;
    if (!month) throw new ApiError(400, "month is required");
    const entries = await prisma.payrollEntry.findMany({
      where: { month },
      include: { employee: { select: { id: true, name: true } } },
      orderBy: { date: "desc" },
    });
    res.json(entries);
  })
);

/** Next payroll month, "2026-12" -> "2027-01". */
function nextMonth(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
}

/** Salary still to pay for one employee in one month (same as the Payroll page's Balance). */
async function balanceFor(employeeId: string, month: string, skipEntryId?: string): Promise<number> {
  const [user, row, salaries, entries] = await Promise.all([
    prisma.user.findUnique({ where: { id: employeeId }, select: { baseSalary: true } }),
    prisma.payroll.findUnique({ where: { month_employeeId: { month, employeeId } } }),
    salariesForMonth(month, [employeeId]),
    prisma.payrollEntry.findMany({ where: { month, employeeId, ...(skipEntryId ? { id: { not: skipEntryId } } : {}) }, select: { type: true, amount: true } }),
  ]);
  const base = salaries[employeeId] ?? user?.baseSalary ?? 0;
  const earned = Math.round((base / 30) * (row?.workingDays ?? 30));
  return entries.reduce((b, e) => (e.type === "BONUS" ? b + e.amount : b - e.amount), earned);
}

const createEntrySchema = z.object({
  month: z.string(),
  date: z.string(),
  employeeId: z.string(),
type: z.enum(["PAID", "SHORT", "BONUS"]),
  amount: z.number().int().min(0),
  note: z.string().max(500).optional(),
  /** Amount is over the balance: save the balance in this month and the rest in next month. */
  extraToNextMonth: z.boolean().optional(),
});

// POST /payroll/entries
router.post(
  "/entries",
  requireRole("SUPER_ADMIN"),
  asyncHandler(async (req, res) => {
    const data = createEntrySchema.parse(req.body);
    // Paid / short can't go over the salary balance — blocked, or the extra moves to next month.
    if (data.type !== "BONUS") {
      const balance = Math.max(0, await balanceFor(data.employeeId, data.month));
      if (data.amount > balance) {
        if (!data.extraToNextMonth) {
          throw new ApiError(409, `Amount is more than the balance AED ${balance}`, { balance, extra: data.amount - balance, nextMonth: nextMonth(data.month) });
        }
        const next = nextMonth(data.month);
        const extra = data.amount - balance;
        const created = await prisma.$transaction([
          ...(balance > 0
            ? [prisma.payrollEntry.create({ data: { month: data.month, date: new Date(data.date), employeeId: data.employeeId, type: data.type, amount: balance, note: data.note } })]
            : []),
          prisma.payrollEntry.create({
            data: { month: next, date: new Date(data.date), employeeId: data.employeeId, type: data.type, amount: extra, note: [`EXTRA FROM ${data.month}`, data.note].filter(Boolean).join(" · ") },
          }),
        ]);
        for (const e of created) {
          await writeAuditLog({ userId: req.user!.sub, action: "PAYROLL_ENTRY_CREATE", entity: "PayrollEntry", entityId: e.id, meta: { month: e.month, amount: e.amount, split: true } });
        }
        emitGlobal("payroll:changed", { entries: created });
        return res.status(201).json(created[0]);
      }
    }
    const entry = await prisma.payrollEntry.create({
      data: {
        month: data.month,
        date: new Date(data.date),
        employeeId: data.employeeId,
        type: data.type,
        amount: data.amount,
        note: data.note,
      },
    });
    await writeAuditLog({
      userId: req.user!.sub,
      action: "PAYROLL_ENTRY_CREATE",
      entity: "PayrollEntry",
      entityId: entry.id,
    });
    emitGlobal("payroll:changed", { entry });
    res.status(201).json(entry);
  })
);

const updateEntrySchema = z.object({
  date: z.string().optional(),
  employeeId: z.string().optional(),
  type: z.enum(["PAID", "SHORT", "BONUS"]).optional(),
  amount: z.number().int().min(0).optional(),
  note: z.string().max(500).optional().nullable(),
});

// PUT /payroll/entries/:id
// Deliberately doesn't touch `month` — that's the payroll month an entry belongs
// to (e.g. August), separate from the date it was actually paid (e.g. in September).
router.put(
  "/entries/:id",
  requireRole("SUPER_ADMIN"),
  asyncHandler(async (req, res) => {
    const existing = await prisma.payrollEntry.findUnique({ where: { id: req.params.id } });
    if (!existing) throw new ApiError(404, "Payroll entry not found");

    const data = updateEntrySchema.parse(req.body);
    const type = data.type ?? existing.type;
    if (type !== "BONUS") {
      const who = data.employeeId ?? existing.employeeId;
      const amount = data.amount ?? existing.amount;
      const balance = Math.max(0, await balanceFor(who, existing.month, existing.id));
      if (amount > balance) throw new ApiError(409, `Amount is more than the balance AED ${balance}`, { balance, extra: amount - balance });
    }
    const entry = await prisma.payrollEntry.update({
      where: { id: req.params.id },
      data: {
        ...(data.date ? { date: new Date(data.date) } : {}),
        ...(data.employeeId ? { employeeId: data.employeeId } : {}),
        ...(data.type ? { type: data.type } : {}),
        ...(data.amount !== undefined ? { amount: data.amount } : {}),
        ...(data.note !== undefined ? { note: data.note } : {}),
      },
      include: { employee: { select: { id: true, name: true } } },
    });

    await writeAuditLog({
      userId: req.user!.sub,
      action: "PAYROLL_ENTRY_UPDATE",
      entity: "PayrollEntry",
      entityId: entry.id,
    });
    emitGlobal("payroll:changed", { entry });
    res.json(entry);
  })
);

// DELETE /payroll/entries/:id
router.delete(
  "/entries/:id",
  requireRole("SUPER_ADMIN"),
  asyncHandler(async (req, res) => {
    const existing = await prisma.payrollEntry.findUnique({ where: { id: req.params.id } });
    if (!existing) throw new ApiError(404, "Payroll entry not found");
    await prisma.payrollEntry.delete({ where: { id: req.params.id } });
    await writeAuditLog({
      userId: req.user!.sub,
      action: "PAYROLL_ENTRY_DELETE",
      entity: "PayrollEntry",
      entityId: req.params.id,
    });
    emitGlobal("payroll:changed", { deleted: req.params.id });
    res.json({ deleted: true });
  })
);

export default router;

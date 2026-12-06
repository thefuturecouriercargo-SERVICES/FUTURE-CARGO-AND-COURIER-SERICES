import { isCnInt } from "../lib/cn";
import { Router } from "express";
import { correctEmirate, chargeFor } from "../lib/deliveryCharge";
import { prisma } from "../lib/prisma";
import { asyncHandler } from "../utils/asyncHandler";
import { authenticateVendor } from "../middleware/auth";
import { parseDateParam, monthRange, formatDate, dayRange } from "../utils/dates";
import { z } from "zod";
import { ApiError } from "../utils/asyncHandler";
import { bookingInputSchema, createBooking, assertRefFree, ordersStopState } from "../services/booking.service";
import { markWebsiteCompleted } from "../services/inspiredWoo.service";
import { writeAuditLog } from "../services/audit.service";
import { readOrderPhoto, readOrderMessage, storeSlipPhoto, attachSlipPhoto, getBookingPhoto, photoReaderConfigured } from "../services/photoReader.service";
import { emitGlobal } from "../lib/socket";
import { isCustomerLinkVendor } from "./public.routes";
import { phoneHistory } from "../lib/customerRisk";

const router = Router();
router.use(authenticateVendor);

// Vendors never see "Transfer" (a driver-to-driver handover is internal) — every
// Transfer order is shown to them as Pending. Rewrites all vendor-portal replies.
function hideTransfer(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(hideTransfer);
  if (v && typeof v === "object" && !(v instanceof Date)) {
    const src = v as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(src)) {
      if (k === "transfers" || k === "transferred") continue;
      out[k] = k === "status" && val === "TRANSFER" ? "PENDING" : hideTransfer(val);
    }
    // Fold any separate Transfer count into Pending.
    if (typeof src.transferred === "number" && typeof src.pending === "number") {
      out.pending = (src.pending as number) + (src.transferred as number);
    }
    return out;
  }
  return v;
}
router.use((_req, res, next) => {
  const json = res.json.bind(res);
  res.json = (body?: unknown) => json(hideTransfer(body));
  next();
});

// Before saving a booking: has this customer phone refused (RTO) parcels before?
// Counts only — vendors never see other vendors' names or CNs.
router.get(
  "/customer-risk",
  asyncHandler(async (req, res) => {
    const h = await phoneHistory(String(req.query.phone ?? ""));
    if (!h) return res.json({ cancelled: 0, delivered: 0, level: "none" });
    res.json({ cancelled: h.cancelled, delivered: h.delivered, level: h.level });
  })
);

// Converts a timestamp to its Dubai calendar date (midnight UTC of that day).
function toDubaiDateOnly(d: Date): number {
  const dubaiOffsetMs = 4 * 60 * 60 * 1000;
  const shifted = new Date(d.getTime() + dubaiOffsetMs);
  return Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate());
}

router.get(
  "/orders",
  asyncHandler(async (req, res) => {
    const vendorId = req.vendor!.sub;
    const where: Record<string, unknown> = { vendorId };

    if (req.query.from || req.query.to) {
      where.date = {
        ...(req.query.from ? { gte: parseDateParam(req.query.from as string) } : {}),
        ...(req.query.to ? { lte: parseDateParam(req.query.to as string) } : {}),
      };
    }
    if (req.query.status) {
      const st = req.query.status as string;
      // Pending includes Transfer (vendors don't see Transfer).
      where.status = st === "PENDING" ? { in: ["PENDING", "TRANSFER"] } : st;
    }
    if (req.query.cn) {
      const cnNum = Number(req.query.cn);
      if (!Number.isNaN(cnNum)) where.cnNo = cnNum;
    }

    const orders = await prisma.order.findMany({
      where,
      include: { booking: { select: { customerName: true, customerPhone: true, address: true, emirate: true, items: true, notes: true, vendorRef: true, codAmount: true, lat: true, lng: true } } },
      orderBy: [{ date: "desc" }, { slNo: "asc" }],
      take: 1000,
    });

    res.json({ orders });
  })
);

// Monthly summary + day-by-day breakdown, scoped to just this vendor.
router.get(
  "/monthly",
  asyncHandler(async (req, res) => {
    const vendorId = req.vendor!.sub;
    const { start, end, year, month } = monthRange(req.query.month as string | undefined);

    const orders = await prisma.order.findMany({
      where: { vendorId, date: { gte: start, lte: end } },
      orderBy: { date: "asc" },
    });

    function summarize(list: typeof orders) {
      const delivered = list.filter((o) => o.status === "DELIVERED");
      return {
        totalOrders: list.length,
        delivered: delivered.length,
        pending: list.filter((o) => o.status === "PENDING").length,
        transferred: list.filter((o) => o.status === "TRANSFER").length,
        cancelled: list.filter((o) => o.status === "CANCELLED").length,
        totalSales: delivered.reduce((s, o) => s + o.total, 0),
        totalDeliveryCharge: delivered.reduce((s, o) => s + o.deliveryCharge, 0),
      };
    }

    const dateMap = new Map<string, typeof orders>();
    for (const o of orders) {
      const key = formatDate(o.date);
      const list = dateMap.get(key) ?? [];
      list.push(o);
      dateMap.set(key, list);
    }
    const dailyBreakdown = Array.from(dateMap.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, list]) => ({ date, ...summarize(list) }));

    res.json({
      month: `${year}-${String(month).padStart(2, "0")}`,
      summary: summarize(orders),
      dailyBreakdown,
    });
  })
);

// Same date-wise ledger the admin Vendor Credit page uses, scoped to just this vendor.
//   Opening Amount    = running Total Amount from everything BEFORE the selected date
//   Opening Cancelled = running Cancelled Total from before the selected date
//   Today Amount / Today Cancelled = just the selected date's own activity
//   Total Amount (running through selected date) = Opening Amount + Today Amount
router.get(
  "/credit",
  asyncHandler(async (req, res) => {
    const vendorId = req.vendor!.sub;
    const { start: selectedDate } = dayRange(req.query.date as string | undefined);

    const allOrders = await prisma.order.findMany({
      where: { vendorId, date: { lte: selectedDate } },
      select: { cnNo: true, status: true, total: true, deliveryCharge: true, date: true, createdAt: true },
      orderBy: [{ date: "desc" }, { createdAt: "desc" }],
    });

    const seenCn = new Set<number>();
    const deduped = allOrders.filter((o) => {
      if (seenCn.has(o.cnNo)) return false;
      seenCn.add(o.cnNo);
      return true;
    });

    let openingAmount = 0;
    let openingCancelled = 0;
    let openingCharge = 0;
    let todayAmount = 0;
    let todayCancelled = 0;
    let todayCharge = 0;
    // Delivered-only figures, tracked separately — Balance for just what's actually
    // Delivered (Total − Delivery Charge), not the overall running Balance above.
    let openingDeliveredAmount = 0;
    let openingDeliveredCharge = 0;
    let todayDeliveredAmount = 0;
    let todayDeliveredCharge = 0;

    for (const o of deduped) {
      // Same rule as the admin Vendor Credit page: "today" means genuinely entered
      // today, not just resolved today (which would bump `date` forward).
      const isToday = toDubaiDateOnly(o.createdAt) === selectedDate.getTime();
      if (isToday) {
        todayAmount += o.total;
        if (o.status === "CANCELLED") todayCancelled += o.total;
        // Delivery charge deducted for anything not Cancelled (Pending/Transfer
        // included), matching the same rule used on the admin Vendor Credit page.
        else todayCharge += o.deliveryCharge;
      } else {
        openingAmount += o.total;
        if (o.status === "CANCELLED") openingCancelled += o.total;
        else openingCharge += o.deliveryCharge;
      }
      if (o.status === "DELIVERED") {
        if (isToday) {
          todayDeliveredAmount += o.total;
          todayDeliveredCharge += o.deliveryCharge;
        } else {
          openingDeliveredAmount += o.total;
          openingDeliveredCharge += o.deliveryCharge;
        }
      }
    }

    const [openingPayments, todayPayments, openingAdjustments, todayAdjustments] = await Promise.all([
      prisma.vendorPayment.aggregate({ where: { vendorId, date: { lt: selectedDate } }, _sum: { amount: true } }),
      prisma.vendorPayment.aggregate({ where: { vendorId, date: selectedDate }, _sum: { amount: true } }),
      prisma.vendorAdjustment.aggregate({ where: { vendorId, date: { lt: selectedDate } }, _sum: { amount: true } }),
      prisma.vendorAdjustment.aggregate({ where: { vendorId, date: selectedDate }, _sum: { amount: true } }),
    ]);

    const openingAdj = openingAdjustments._sum.amount ?? 0;
    const todayAdj = todayAdjustments._sum.amount ?? 0;
    openingAmount += openingAdj;
    todayAmount += todayAdj;

    const openingPaid = openingPayments._sum.amount ?? 0;
    const todayPaid = todayPayments._sum.amount ?? 0;

    const totalAmount = openingAmount + todayAmount;
    const cancelledTotal = openingCancelled + todayCancelled;
    const totalDeliveryCharge = openingCharge + todayCharge;
    const totalPaid = openingPaid + todayPaid;
    const balance = totalAmount - cancelledTotal - totalDeliveryCharge - totalPaid;

    // Delivered-only balance: what's actually been Delivered, minus its own delivery
    // charge, minus what's already been paid — decreases as payments come in, just
    // like the overall Balance above.
    const deliveredTotal = openingDeliveredAmount + todayDeliveredAmount;
    const deliveredCharge = openingDeliveredCharge + todayDeliveredCharge;
    const deliveredBalance = deliveredTotal - deliveredCharge - totalPaid;

    res.json({
      openingAmount,
      openingCancelled,
      todayAmount,
      todayCancelled,
      totalAmount,
      cancelledTotal,
      totalDeliveryCharge,
      totalPaid,
      balance,
      deliveredTotal,
      deliveredCharge,
      deliveredBalance,
    });
  })
);

router.get(
  "/credit/payments",
  asyncHandler(async (req, res) => {
    const vendorId = req.vendor!.sub;
    const payments = await prisma.vendorPayment.findMany({
      where: { vendorId },
      orderBy: { date: "desc" },
    });
    res.json(payments);
  })
);

// ---- Daily view & global search -------------------------------------------

const PORTAL_BOOKING_SELECT = {
  createdAt: true,
  customerName: true,
  customerPhone: true,
  address: true,
  emirate: true,
  items: true,
  notes: true,
  vendorRef: true,
  codAmount: true,
} as const;

function dubaiDayBounds(day: Date) {
  // `day` is midnight UTC of the Dubai calendar date; Dubai is UTC+4.
  const start = new Date(day.getTime() - 4 * 60 * 60 * 1000);
  return { start, end: new Date(start.getTime() + 24 * 60 * 60 * 1000) };
}

// One day: consignments in Daily Entry for that date, plus bookings entered that
// day that are still waiting for pickup (or were rejected), with totals.
router.get(
  "/daily",
  asyncHandler(async (req, res) => {
    const vendorId = req.vendor!.sub;
    const { start: day } = dayRange(req.query.date as string | undefined);
    const { start, end } = dubaiDayBounds(day);

    const [orders, waiting] = await Promise.all([
      prisma.order.findMany({
        where: { vendorId, date: day },
        include: { booking: { select: PORTAL_BOOKING_SELECT } },
        orderBy: [{ slNo: "asc" }],
      }),
      prisma.booking.findMany({
        where: { vendorId, status: { in: ["AWAITING_PICKUP", "REJECTED"] }, createdAt: { gte: start, lt: end } },
        orderBy: { createdAt: "asc" },
      }),
    ]);

    const delivered = orders.filter((o) => o.status === "DELIVERED");
    const notCancelled = orders.filter((o) => o.status !== "CANCELLED");
    // Home boxes for the chosen day (carry-forward, 12 midnight to 12 midnight Dubai):
    //   Total            = parcels still pending when the day started (any earlier day)
    //                      + new parcels of that day
    //   Delivered        = delivered during that day
    //   Cancelled        = cancelled during that day
    //   Out for delivery = Total − Delivered − Cancelled = still pending at the end of
    //                      that day (or right now, for today) → next day's carry-forward.
    const upToDay = { vendorId, date: { lte: day } };
    const [outNow, doneDelivered, doneCancelled] = await Promise.all([
      prisma.order.count({
        where: {
          ...upToDay,
          OR: [
            { status: { in: ["PENDING", "TRANSFER"] } },
            { status: { in: ["DELIVERED", "CANCELLED"] }, resolvedAt: { gte: end } },
          ],
        },
      }),
      prisma.order.findMany({ where: { ...upToDay, status: "DELIVERED", resolvedAt: { gte: start, lt: end } }, select: { total: true } }),
      prisma.order.count({ where: { ...upToDay, status: "CANCELLED", resolvedAt: { gte: start, lt: end } } }),
    ]);
    // Orders page (today): also list parcels from earlier days that are still on the way.
    const older =
      req.query.open === "1"
        ? await prisma.order.findMany({
            where: { vendorId, date: { lt: day }, status: { in: ["PENDING", "TRANSFER"] } },
            include: { booking: { select: PORTAL_BOOKING_SELECT } },
            orderBy: [{ date: "desc" }, { slNo: "asc" }],
          })
        : [];
    // Orders page (carry=1, any day): the day's carry-forward list — every parcel entered
    // that day or earlier that was not yet delivered / cancelled when the day started.
    // Status is shown as it stood at the end of that day (later deliveries show "On the way").
    const carried =
      req.query.carry === "1"
        ? (
            await prisma.order.findMany({
              where: {
                vendorId,
                date: { lte: day },
                OR: [{ status: { in: ["PENDING", "TRANSFER"] } }, { resolvedAt: { gte: start } }],
              },
              include: { booking: { select: PORTAL_BOOKING_SELECT } },
              orderBy: [{ date: "desc" }, { slNo: "asc" }],
            })
          ).map((o) =>
            (o.status === "DELIVERED" || o.status === "CANCELLED") && o.resolvedAt && o.resolvedAt >= end
              ? { ...o, status: "PENDING" as typeof o.status }
              : o
          )
        : null;
    res.json({
      date: formatDate(day),
      orders: carried ?? [...orders, ...older],
      waiting,
      summary: {
        total: orders.length,
        delivered: delivered.length,
        pending: orders.filter((o) => o.status === "PENDING" || o.status === "TRANSFER").length,
        cancelled: orders.filter((o) => o.status === "CANCELLED").length,
        outNow,
        liveDelivered: doneDelivered.length,
        liveDeliveredAmount: doneDelivered.reduce((s, o) => s + o.total, 0),
        liveCancelled: doneCancelled,
        awaitingPickup: waiting.filter((b) => b.status === "AWAITING_PICKUP").length,
        codTotal: notCancelled.reduce((s, o) => s + o.total, 0),
        deliveredAmount: delivered.reduce((s, o) => s + o.total, 0),
        deliveryCharge: notCancelled.reduce((s, o) => s + o.deliveryCharge, 0),
      },
    });
  })
);

// Last 7 days (Daily Entry date, Dubai) — delivered / pending / cancelled per day,
// for the day boxes on the vendor Home. Transfer counts as pending.
router.get(
  "/week",
  asyncHandler(async (req, res) => {
    const vendorId = req.vendor!.sub;
    const { start: today } = dayRange(req.query.date as string | undefined);
    const from = new Date(today.getTime() - 6 * 24 * 60 * 60 * 1000);
    const orders = await prisma.order.findMany({
      where: { vendorId, date: { gte: from, lte: today } },
      select: { date: true, status: true, total: true, deliveryCharge: true },
    });
    const days = Array.from({ length: 7 }, (_, i) => {
      const d = new Date(from.getTime() + i * 24 * 60 * 60 * 1000);
      return { date: formatDate(d), delivered: 0, pending: 0, cancelled: 0, total: 0, deliveredAmount: 0, deliveryCharge: 0 };
    });
    const byDate = new Map(days.map((d) => [d.date, d]));
    for (const o of orders) {
      const d = byDate.get(formatDate(o.date));
      if (!d) continue;
      d.total++;
      if (o.status !== "CANCELLED") d.deliveryCharge += o.deliveryCharge;
      if (o.status === "DELIVERED") d.deliveredAmount += o.total;
      if (o.status === "DELIVERED") d.delivered++;
      else if (o.status === "CANCELLED") d.cancelled++;
      else d.pending++;
    }
    res.json({ days });
  })
);

// New entries of one day (by the day they were ENTERED, 12 midnight to 12 midnight
// Dubai): every booking the vendor/office entered that day — with its current
// status once picked up — plus Daily Entry consignments of that date that have
// no booking. Totals leave out cancelled / rejected ones.
router.get(
  "/new-entries",
  asyncHandler(async (req, res) => {
    const vendorId = req.vendor!.sub;
    const { start: day } = dayRange(req.query.date as string | undefined);
    const { start, end } = dubaiDayBounds(day);

    const [vendor, bookings, loose] = await Promise.all([
      prisma.vendor.findUnique({ where: { id: vendorId }, select: { name: true, deliveryCharge: true } }),
      prisma.booking.findMany({
        where: { vendorId, createdAt: { gte: start, lt: end } },
        select: {
          id: true,
          cnNo: true,
          status: true,
          rejectReason: true,
          createdAt: true,
          ...PORTAL_BOOKING_SELECT,
          order: { select: { status: true, total: true, deliveryCharge: true, emirate: true, remarks: true } },
        },
        orderBy: { createdAt: "asc" },
      }),
      prisma.order.findMany({
        where: { vendorId, date: day, booking: { is: null } },
        select: { id: true, cnNo: true, status: true, total: true, deliveryCharge: true, emirate: true, remarks: true },
        orderBy: [{ slNo: "asc" }],
      }),
    ]);

    const entries = [
      ...bookings.map((b) => {
        const { order, id, cnNo, status, rejectReason, createdAt, ...booking } = b;
        return {
          key: `b-${id}`,
          cnNo,
          name: b.customerName,
          emirate: order?.emirate ?? b.emirate,
          amount: order ? order.total : b.codAmount,
          prepaid: (order ? order.total : b.codAmount) === 0,
          status: order ? order.status : status,
          deliveryCharge: order ? order.deliveryCharge : vendor ? chargeFor(vendor, b.emirate, b.address) : 0,
          note: order?.remarks ?? rejectReason ?? null,
          createdAt,
          booking,
        };
      }),
      ...loose.map((o) => ({
        key: `o-${o.id}`,
        cnNo: o.cnNo,
        name: "",
        emirate: o.emirate,
        amount: o.total,
        prepaid: false,
        status: o.status,
        deliveryCharge: o.deliveryCharge,
        note: o.remarks,
        createdAt: null,
        booking: null,
      })),
    ];
    const counted = entries.filter((e) => e.status !== "CANCELLED" && e.status !== "REJECTED");
    res.json({
      date: formatDate(day),
      entries,
      summary: {
        entries: entries.length,
        totalAmount: counted.reduce((s, e) => s + e.amount, 0),
        deliveryCharge: counted.reduce((s, e) => s + e.deliveryCharge, 0),
      },
    });
  })
);

// Search every consignment this vendor ever had: CN, customer name or phone.
router.get(
  "/search",
  asyncHandler(async (req, res) => {
    const vendorId = req.vendor!.sub;
    const q = String(req.query.q ?? "").trim();
    if (q.length < 2) return res.json({ orders: [], bookings: [] });
    const digits = q.replace(/\D/g, "");
    const cn = /^\d+$/.test(q) ? Number(q) : NaN;
    const text = { contains: q, mode: "insensitive" as const };
    // Phones are stored as typed ("050 123 4567"), so match on digits only.
    let phoneIds: string[] = [];
    if (digits.length >= 6) {
      const tail = digits.slice(-7);
      const all = await prisma.booking.findMany({ where: { vendorId }, select: { id: true, customerPhone: true } });
      phoneIds = all.filter((b) => b.customerPhone.replace(/\D/g, "").includes(tail)).map((b) => b.id);
    }
    // Only consignments already in Daily Entry (orders). Search by CN, customer
    // name, phone, or area (address / driver-set area / emirate).
    const orders = await prisma.order.findMany({
      where: {
        vendorId,
        OR: [
          ...(isCnInt(cn) ? [{ cnNo: cn }] : []),
          { booking: { customerName: text } },
          ...(phoneIds.length ? [{ booking: { id: { in: phoneIds } } }] : []),
          { booking: { address: text } },
          { area: text },
          { emirate: text },
        ],
      },
      include: { booking: { select: PORTAL_BOOKING_SELECT }, employee: { select: { name: true, isAgent: true } } },
      orderBy: [{ date: "desc" }],
      take: 100,
    });
    // Also consignments still waiting for pickup (not in Daily Entry yet) — CN, name or phone.
    const bookings = await prisma.booking.findMany({
      where: {
        vendorId,
        status: { in: ["AWAITING_PICKUP", "REJECTED"] },
        OR: [
          ...(isCnInt(cn) ? [{ cnNo: cn }] : []),
          { customerName: text },
          ...(phoneIds.length ? [{ id: { in: phoneIds } }] : []),
          { address: text },
        ],
      },
      orderBy: { createdAt: "desc" },
      take: 50,
    });
    res.json({ orders, bookings });
  })
);

// ---- Bookings: consignments the vendor enters here, with a printable label ----

const BOOKING_INCLUDE = {
  vendor: { select: { id: true, name: true } },
  order: { select: { id: true, status: true, date: true, resolvedAt: true, employee: { select: { name: true } } } },
} as const;

router.get(
  "/bookings",
  asyncHandler(async (req, res) => {
    const vendorId = req.vendor!.sub;
    const ids = typeof req.query.ids === "string" && req.query.ids ? req.query.ids.split(",") : undefined;
    const status = req.query.status as string | undefined;
    const bookings = await prisma.booking.findMany({
      where: {
        vendorId,
        ...(ids ? { id: { in: ids } } : {}),
        ...(status ? { status: status as "AWAITING_PICKUP" | "ACCEPTED" | "REJECTED" } : {}),
      },
      include: BOOKING_INCLUDE,
      orderBy: { createdAt: "desc" },
      take: ids ? undefined : 300,
    });
    res.json({ bookings });
  })
);

router.post(
  "/bookings",
  asyncHandler(async (req, res) => {
    const input = bookingInputSchema.parse(req.body);
    const booking = await createBooking(req.vendor!.sub, input, "VENDOR");
    await attachSlipPhoto(req.body?.photoId, booking.id, req.vendor!.sub);
    await writeAuditLog({ action: "BOOKING_CREATE", entity: "Booking", entityId: booking.id, meta: { vendor: booking.vendor.name, cnNo: booking.cnNo, by: "VENDOR" } });
    emitGlobal("booking:changed", { type: "created", id: booking.id });
    res.status(201).json(booking);
  })
);

router.post(
  "/message-read",
  asyncHandler(async (req, res) => {
    const d = z.object({ text: z.string().trim().min(5).max(4000), products: z.array(z.string().max(80)).max(60).optional() }).parse(req.body);
    res.json({ order: await readOrderMessage(d.text, d.products) });
  })
);

router.get(
  "/photo-reader/status",
  asyncHandler(async (_req, res) => {
    res.json({ configured: photoReaderConfigured() });
  })
);

router.post(
  "/photo-read",
  asyncHandler(async (req, res) => {
    const data = z.object({ image: z.string().min(100), thumb: z.string().optional() }).parse(req.body);
    const m = data.image.match(/^data:(image\/(?:jpeg|png|webp));base64,(.+)$/);
    if (!m) throw new ApiError(400, "Unsupported image");
    const orders = await readOrderPhoto(m[2], m[1], req.vendor!.sub);
    const photoId = await storeSlipPhoto(req.vendor!.sub, data.thumb);
    res.json({ orders, photoId });
  })
);

router.get(
  "/bookings/:id/photo",
  asyncHandler(async (req, res) => {
    const photo = await getBookingPhoto(req.params.id, req.vendor!.sub);
    res.setHeader("Content-Type", photo.mime);
    res.setHeader("Cache-Control", "private, max-age=86400");
    res.send(Buffer.from(photo.data));
  })
);

async function ownAwaitingBooking(vendorId: string, id: string) {
  const booking = await prisma.booking.findFirst({ where: { id, vendorId } });
  if (!booking) throw new ApiError(404, "Booking not found");
  if (booking.status !== "AWAITING_PICKUP") {
    throw new ApiError(400, "This consignment has already been picked up by Future Courier — contact the office to change it");
  }
  return booking;
}

router.put(
  "/bookings/:id",
  asyncHandler(async (req, res) => {
    // Editable until Future Courier picks it up. A printed label must be printed again after a change.
    const existing = await ownAwaitingBooking(req.vendor!.sub, req.params.id);
    const input = bookingInputSchema.parse(req.body);
    await assertRefFree(existing.vendorId, input.vendorRef || undefined, existing.id);
    const booking = await prisma.booking.update({
      where: { id: existing.id },
      data: {
        vendorRef: input.vendorRef || null,
        customerName: input.customerName,
        customerPhone: input.customerPhone,
        address: input.address,
        emirate: correctEmirate(input.emirate, input.address),
        items: input.items || null,
        codAmount: input.codAmount,
        notes: input.notes || null,
        labelPrintedAt: null,
      },
      include: BOOKING_INCLUDE,
    });
    emitGlobal("booking:changed", { type: "updated", id: booking.id });
    res.json(booking);
  })
);

router.delete(
  "/bookings/:id",
  asyncHandler(async (req, res) => {
    // Deletable until Future Courier picks it up (printed or not).
    const existing = await ownAwaitingBooking(req.vendor!.sub, req.params.id);
    if (existing.createdBy === "WEBSITE") {
      // Keep a record so the website sync doesn't bring the same order back.
      await prisma.booking.update({ where: { id: existing.id }, data: { status: "REJECTED", rejectReason: "Deleted by vendor" } });
    } else {
      await prisma.booking.delete({ where: { id: existing.id } });
    }
    await writeAuditLog({ action: "BOOKING_DELETE", entity: "Booking", entityId: existing.id, meta: { cnNo: existing.cnNo, by: "VENDOR" } });
    emitGlobal("booking:changed", { type: "deleted", id: existing.id });
    res.json({ deleted: true });
  })
);

router.post(
  "/bookings/mark-printed",
  asyncHandler(async (req, res) => {
    const { ids } = z.object({ ids: z.array(z.string()).min(1) }).parse(req.body);
    await prisma.booking.updateMany({ where: { id: { in: ids }, vendorId: req.vendor!.sub }, data: { labelPrintedAt: new Date() } });
    // Printed website orders → "completed" on the vendor's website.
    const website = await markWebsiteCompleted(ids).catch((err) => ({ marked: 0, failed: ids.length, error: String(err) }));
    if (website.marked) emitGlobal("booking:changed", { type: "web-completed" });
    res.json({ ok: true, website });
  })
);

// ── Customer order link (/order/<VENDOR>): requests the customers sent ─────────
router.get(
  "/customer-requests",
  asyncHandler(async (req, res) => {
    const vendor = await prisma.vendor.findUnique({ where: { id: req.vendor!.sub }, select: { name: true, username: true } });
    const enabled = !!vendor && isCustomerLinkVendor(vendor);
    if (!enabled) return res.json({ enabled: false, slug: null, requests: [] });
    const status = typeof req.query.status === "string" ? req.query.status : "PENDING";
    const requests = await prisma.customerRequest.findMany({
      where: { vendorId: req.vendor!.sub, ...(status === "ALL" ? {} : { status }) },
      orderBy: { createdAt: "desc" },
      take: 200,
    });
    res.json({ enabled, slug: (vendor.username || vendor.name).toUpperCase().replace(/[^A-Z0-9]/g, ""), requests });
  })
);

router.post(
  "/customer-requests/:id/accept",
  asyncHandler(async (req, res) => {
    const r = await prisma.customerRequest.findFirst({ where: { id: req.params.id, vendorId: req.vendor!.sub } });
    if (!r) throw new ApiError(404, "Request not found");
    if (r.status !== "PENDING") throw new ApiError(409, `Already ${r.status.toLowerCase()}`);
    const body = z
      .object({
        items: z.string().trim().max(1500).optional(),
        codAmount: z.number().int().min(-100000),
        notes: z.string().trim().max(500).optional(),
        customerName: z.string().trim().min(1).max(120).optional(),
        customerPhone: z.string().trim().min(5).max(30).optional(),
        address: z.string().trim().min(1).max(500).optional(),
        emirate: z.string().trim().min(1).max(30).optional(),
        confirmDuplicate: z.boolean().optional(),
      })
      .parse(req.body);
    const pin = r.lat != null && r.lng != null ? `📍 https://maps.google.com/?q=${r.lat},${r.lng}` : "";
    const input = bookingInputSchema.parse({
      customerName: body.customerName ?? r.customerName,
      customerPhone: body.customerPhone ?? r.customerPhone,
      address: [body.address ?? r.address, r.landmark ? `Near ${r.landmark}` : ""].filter(Boolean).join(", ").slice(0, 500),
      emirate: body.emirate ?? r.emirate,
      items: body.items || undefined,
      codAmount: body.codAmount,
      notes: [body.notes, r.notes, pin].filter(Boolean).join(" · ").slice(0, 500) || undefined,
      confirmDuplicate: body.confirmDuplicate,
    });
    const booking = await createBooking(req.vendor!.sub, input, "VENDOR", { lat: r.lat ?? undefined, lng: r.lng ?? undefined });
    await prisma.customerRequest.update({ where: { id: r.id }, data: { status: "ACCEPTED", bookingId: booking.id } });
    await writeAuditLog({ action: "CUSTOMER_REQUEST_ACCEPT", entity: "Booking", entityId: booking.id, meta: { cnNo: booking.cnNo } });
    emitGlobal("booking:changed", { type: "created", id: booking.id });
    res.json({ booking });
  })
);

router.post(
  "/customer-requests/:id/reject",
  asyncHandler(async (req, res) => {
    const r = await prisma.customerRequest.findFirst({ where: { id: req.params.id, vendorId: req.vendor!.sub }, select: { id: true, status: true } });
    if (!r) throw new ApiError(404, "Request not found");
    if (r.status !== "PENDING") throw new ApiError(409, `Already ${r.status.toLowerCase()}`);
    await prisma.customerRequest.update({ where: { id: r.id }, data: { status: "REJECTED" } });
    res.json({ ok: true });
  })
);

// "Stop today's orders" — later orders today go to tomorrow's list (resets at midnight).
router.get(
  "/orders-stop",
  asyncHandler(async (req, res) => {
    res.json(await ordersStopState(req.vendor!.sub));
  })
);
router.post(
  "/orders-stop",
  asyncHandler(async (req, res) => {
    const { stop } = z.object({ stop: z.boolean() }).parse(req.body);
    await prisma.vendor.update({ where: { id: req.vendor!.sub }, data: { ordersStopAt: stop ? new Date() : null } });
    await writeAuditLog({ action: stop ? "VENDOR_STOP_TODAY" : "VENDOR_RESUME_TODAY", entity: "Vendor", entityId: req.vendor!.sub });
    res.json(await ordersStopState(req.vendor!.sub));
  })
);

export default router;

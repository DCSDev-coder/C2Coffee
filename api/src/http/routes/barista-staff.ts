import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import sharp from 'sharp';
import { z } from 'zod';
import { authenticateAdminRequest, requireAnyAdminRole } from '../../admin/guard.js';
import { mysqlPool } from '../../db/mysql.js';
import { ApiError } from '../errors.js';
import { saveMediaAsset } from '../../lib/media-assets.js';
import { verifyPassword } from '../../lib/password.js';
import { resolveBaristaShiftAccess, shouldBlockBaristaClockOut } from '../../services/barista-shift-access.js';
import { loadBaristaSoundSettings } from '../../services/barista-sound-settings.js';
import { createUserNotification } from '../notifications.js';
import { deliverPushToUser } from '../../services/push-delivery.js';
import { releaseInventoryForOrder } from '../../services/inventory.js';
import { restoreGiftCardForRefund } from '../../services/gift-cards.js';
import { isComplimentaryOrder, restoreVoucherForCancelledOrder } from '../../services/order-voucher.js';
import { issueRefundReplacementVoucher } from '../../services/voucher-replacement.js';
import { calculatePersonalTokenRefund, restoreEmployeeAllowanceForRefund } from '../../services/employee-token-allowance.js';
import { tryConsumeMarketingDrinkInventory, reverseMarketingDrinkInventory } from '../../services/marketing-drink-usage.js';
import { cancelPromotionalAddonForOrder } from '../../services/promotional-addons.js';

const guideTypeSchema = z.enum(['attire', 'rules', 'drink']);
const imageUploadSchema = z.object({
  file_name: z.string().trim().min(1).max(255),
  data_url: z.string().trim().min(1)
});
const attendanceActionSchema = z.object({
  barista_id: z.coerce.number().int().positive(),
  pin: z.string().regex(/^\d{6}$/)
});

const emergencyReasonSchema = z.enum([
  'medical_emergency',
  'safety_incident',
  'power_outage',
  'equipment_failure',
  'other'
]);

const emergencyActionSchema = attendanceActionSchema.extend({
  reason_code: emergencyReasonSchema,
  note: z.string().trim().max(500).nullable().optional(),
  idempotency_key: z.string().trim().min(16).max(100)
});

const sideWorkSchema = z.object({
  title: z.string().trim().min(1).max(120),
  instructions: z.string().trim().max(500).nullable().optional(),
  scheduled_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  scheduled_time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)
});
const sideWorkBatchSchema = z.object({
  title: z.string().trim().min(1).max(120),
  instructions: z.string().trim().max(500).nullable().optional(),
  scheduled_dates: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).min(1).max(31),
  scheduled_time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)
});
const sideWorkUpdateSchema = sideWorkSchema;

const sideWorkCompletionSchema = attendanceActionSchema.extend({
  task_id: z.coerce.number().int().positive()
});

const marketingDrinkPurposeSchema = z.enum(['sampling', 'campaign', 'content_production', 'influencer', 'goodwill', 'other']);
const marketingDrinkUsageSchema = attendanceActionSchema.extend({
  idempotency_key: z.string().trim().min(16).max(100),
  purpose_code: marketingDrinkPurposeSchema,
  campaign_name: z.string().trim().max(160).nullable().optional(),
  reason_note: z.string().trim().max(500).optional().default(''),
  items: z.array(z.object({
    menu_item_id: z.coerce.number().int().positive(),
    quantity: z.coerce.number().int().min(1).max(20)
  })).min(1).max(20)
}).superRefine((value, context) => {
  const ids = value.items.map((item) => item.menu_item_id);
  if (new Set(ids).size !== ids.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'Each drink may only appear once.', path: ['items'] });
  }
});

const marketingReportQuerySchema = z.object({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  store_id: z.coerce.number().int().positive().optional(),
  purpose_code: marketingDrinkPurposeSchema.optional()
});

function malaysiaDate(value = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kuala_Lumpur', year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(value);
  const date = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${date.year}-${date.month}-${date.day}`;
}

type DbConnection = Awaited<ReturnType<typeof mysqlPool.getConnection>>;

async function buildOutletShiftReport(
  connection: DbConnection,
  options: {
    storeId: number;
    startAt: Date | string;
    endAt: Date | string;
    displayStartAt?: Date | string;
    displayEndAt?: Date | string;
    attendanceId: number;
    baristaName: string;
    reportType: 'shift_session' | 'daily_summary';
  }
) {
  const [shiftOrders] = await connection.query<RowDataPacket[]>(
    `SELECT o.id, o.order_ref, o.daily_order_number, o.status, o.payment_mode,
            CAST(o.final_total_rm AS CHAR) AS final_total_rm,
            CAST(o.discount_total_rm AS CHAR) AS discount_total_rm,
            COALESCE(o.token_amount_charged, 0) AS token_amount_charged,
            COALESCE(o.employee_allowance_tokens_used, 0) AS employee_allowance_tokens_used,
            o.created_at,
            (SELECT p.payment_method FROM payments p
             WHERE p.order_id = o.id ORDER BY p.id DESC LIMIT 1) AS payment_method,
            COALESCE((SELECT SUM(r.refund_amount_rm) FROM refunds r
                      WHERE r.order_id = o.id AND r.status = 'completed'), 0) AS refunded_rm,
            COALESCE((SELECT SUM(r.refund_token_amount) FROM refunds r
                      WHERE r.order_id = o.id AND r.status = 'completed'), 0) AS refunded_tokens
     FROM orders o
     WHERE o.store_id = :storeId
       AND o.created_at >= :startAt
       AND o.created_at <= :endAt
       AND (
         o.status IN ('paid', 'accepted', 'preparing', 'ready_for_pickup', 'collected')
         OR EXISTS (
           SELECT 1 FROM refunds r
           WHERE r.order_id = o.id AND r.status = 'completed'
         )
       )
     ORDER BY o.created_at ASC, o.id ASC`,
    {
      storeId: options.storeId,
      startAt: options.startAt,
      endAt: options.endAt,
    }
  );
  const [itemSummary] = await connection.query<RowDataPacket[]>(
    `SELECT oi.item_name_snapshot AS item_name, SUM(oi.quantity) AS quantity
     FROM order_items oi
     JOIN orders o ON o.id = oi.order_id
     WHERE o.store_id = :storeId
       AND o.created_at >= :startAt
       AND o.created_at <= :endAt
       AND o.status IN ('paid', 'accepted', 'preparing', 'ready_for_pickup', 'collected')
     GROUP BY oi.item_name_snapshot
     ORDER BY quantity DESC, item_name ASC`,
    {
      storeId: options.storeId,
      startAt: options.startAt,
      endAt: options.endAt,
    }
  );

  let grossSalesRm = 0;
  let discountTotalRm = 0;
  let refundedRm = 0;
  let refundedTokens = 0;
  let counterSalesRm = 0;
  let onlineSalesRm = 0;
  let creditSalesRm = 0;
  let personalCreditSalesRm = 0;
  let allowanceSalesRm = 0;
  let personalTokensUsed = 0;
  let allowanceTokensUsed = 0;
  let totalTokensCharged = 0;

  for (const order of shiftOrders) {
    const orderTotal = Number(order.final_total_rm || 0);
    const paymentMode = String(order.payment_mode || '').toLowerCase();
    const paymentMethod = String(order.payment_method || '').toLowerCase();
    const orderTokens = Number(order.token_amount_charged || 0);
    const orderAllowanceTokens = Math.min(orderTokens, Number(order.employee_allowance_tokens_used || 0));
    const orderPersonalTokens = Math.max(0, orderTokens - orderAllowanceTokens);

    grossSalesRm += orderTotal;
    discountTotalRm += Number(order.discount_total_rm || 0);
    refundedRm += Number(order.refunded_rm || 0);
    refundedTokens += Number(order.refunded_tokens || 0);
    totalTokensCharged += orderTokens;

    if (paymentMode === 'token') {
      creditSalesRm += orderTotal;
      personalTokensUsed += orderPersonalTokens;
      allowanceTokensUsed += orderAllowanceTokens;
      if (orderTokens > 0) {
        const allowanceShare = orderAllowanceTokens / orderTokens;
        allowanceSalesRm += orderTotal * allowanceShare;
        personalCreditSalesRm += orderTotal * (1 - allowanceShare);
      }
    } else if (paymentMethod === 'manual_counter') {
      counterSalesRm += orderTotal;
    } else {
      onlineSalesRm += orderTotal;
    }
  }

  const salesExclAllowanceRm = counterSalesRm + onlineSalesRm + personalCreditSalesRm;
  const netSalesExclAllowanceRm = Math.max(0, salesExclAllowanceRm - refundedRm);

  const totalItems = itemSummary.reduce((sum, item) => sum + Number(item.quantity || 0), 0);
  const displayStart = options.displayStartAt
    ?? (shiftOrders[0]?.created_at ? new Date(shiftOrders[0].created_at) : options.startAt);
  const displayEnd = options.displayEndAt ?? options.endAt;

  return {
    report_type: options.reportType,
    attendance_id: options.attendanceId,
    barista_name: options.baristaName,
    clocked_in_at: new Date(displayStart).toISOString(),
    clocked_out_at: new Date(displayEnd).toISOString(),
    order_count: shiftOrders.length,
    total_items: totalItems,
    gross_sales_rm: grossSalesRm.toFixed(2),
    discount_total_rm: discountTotalRm.toFixed(2),
    refunded_rm: refundedRm.toFixed(2),
    refunded_tokens: refundedTokens,
    net_sales_rm: Math.max(0, grossSalesRm - refundedRm).toFixed(2),
    counter_sales_rm: counterSalesRm.toFixed(2),
    online_sales_rm: onlineSalesRm.toFixed(2),
    credit_sales_rm: creditSalesRm.toFixed(2),
    personal_credit_sales_rm: personalCreditSalesRm.toFixed(2),
    personal_tokens_used: personalTokensUsed,
    allowance_sales_rm: allowanceSalesRm.toFixed(2),
    allowance_tokens_used: allowanceTokensUsed,
    sales_excl_allowance_rm: salesExclAllowanceRm.toFixed(2),
    net_sales_excl_allowance_rm: netSalesExclAllowanceRm.toFixed(2),
    total_tokens_charged: totalTokensCharged,
    orders: shiftOrders.map((order) => {
      const paymentMode = String(order.payment_mode || '');
      const normalizedPaymentMethod = order.payment_method
        ? String(order.payment_method)
        : paymentMode.toLowerCase() === 'token'
          ? 'c2_credit'
          : 'manual_counter';
      return {
        order_ref: String(order.order_ref),
        daily_order_number: Number(order.daily_order_number),
        status: String(order.status),
        payment_mode: paymentMode,
        payment_method: normalizedPaymentMethod,
        final_total_rm: Number(order.final_total_rm || 0).toFixed(2),
        discount_total_rm: Number(order.discount_total_rm || 0).toFixed(2),
        refunded_rm: Number(order.refunded_rm || 0).toFixed(2),
        token_amount_charged: Number(order.token_amount_charged || 0),
        created_at: new Date(order.created_at).toISOString(),
      };
    }),
    items: itemSummary.map((item) => ({
      name: String(item.item_name),
      quantity: Number(item.quantity),
    })),
  };
}

function addDays(date: string, days: number): string {
  return malaysiaDate(new Date(new Date(`${date}T12:00:00+08:00`).getTime() + days * 86400000));
}

function isRealIsoDate(value: string): boolean {
  const [year, month, day] = value.split('-').map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 && parsed.getUTCDate() === day;
}

function validateSideWorkDates(values: string[]): void {
  const from = malaysiaDate();
  const to = addDays(from, 30);
  for (const value of values) {
    if (!isRealIsoDate(value) || value < from || value > to) {
      throw new ApiError(400, 'side_work_date_out_of_range', 'Side work can be scheduled from today through the next 30 days.');
    }
  }
}

const guideSchema = z.object({
  guide_type: guideTypeSchema,
  menu_item_id: z.coerce.number().int().positive().nullable().optional(),
  guide_title: z.string().trim().min(1).max(120).nullable().optional(),
  image_url: z.string().trim().min(1).max(512),
  sort_order: z.coerce.number().int().min(0).max(999).optional().default(0),
  is_active: z.coerce.boolean().optional().default(true)
}).superRefine((value, context) => {
  if (value.guide_type === 'drink' && !value.menu_item_id) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'A drink guide must be linked to a menu item.', path: ['menu_item_id'] });
  }
  if (value.guide_type !== 'drink' && value.menu_item_id) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'Only drink guides can be linked to a menu item.', path: ['menu_item_id'] });
  }
});

function assertStaffAccess(request: { adminAuth: { roles: string[] } }) {
  requireAnyAdminRole(request as never, ['super_admin', 'operations_admin', 'barista']);
}

export async function resolveAttendanceStoreId(request: {
  headers: Record<string, string | string[] | undefined>;
  method?: string;
  query?: unknown;
  adminAuth: { adminUserId: number; tenantId: number; tenantCode: string; isBaristaOnly: boolean };
}): Promise<number> {
  const requestedStore = request.method === 'GET' && !request.adminAuth.isBaristaOnly && request.query && typeof request.query === 'object'
    ? (request.query as Record<string, unknown>).store_id : undefined;
  if (requestedStore != null) {
    const storeId = Number(requestedStore);
    if (!Number.isSafeInteger(storeId) || storeId <= 0) throw new ApiError(400, 'invalid_store', 'Select a valid outlet.');
    const [stores] = await mysqlPool.query<RowDataPacket[]>(
      `SELECT id FROM stores WHERE id = :storeId AND tenant_id = :tenantId AND status = 'active' LIMIT 1`,
      { storeId, tenantId: request.adminAuth.tenantId }
    );
    if (!stores[0]) throw new ApiError(404, 'store_not_found', 'Outlet not found.');
    return storeId;
  }
  const rawKey = request.headers['x-c2-workstation-key'];
  const key = typeof rawKey === 'string' ? rawKey.trim().toUpperCase() : '';
  if (key) {
    if (!/^C2-[A-Z0-9]{12}$/.test(key)) {
      throw new ApiError(400, 'invalid_workstation_key', 'This tablet needs a valid C2 Store device code.');
    }
    const [devices] = await mysqlPool.query<RowDataPacket[]>(
      `SELECT store_id FROM printer_targets
       WHERE tenant_code = :tenantCode AND direct_print_device_key = :workstationKey
         AND store_id IS NOT NULL
       ORDER BY is_default DESC, id ASC LIMIT 1`,
      { tenantCode: request.adminAuth.tenantCode, workstationKey: key }
    );
    if (devices[0]?.store_id) return Number(devices[0].store_id);
  }

  const [stores] = await mysqlPool.query<RowDataPacket[]>(
    `SELECT s.id
     FROM stores s
     WHERE s.tenant_id = :tenantId AND s.status = 'active'
       AND (
         :isBaristaOnly = 0 AND s.is_customer_facing = 1
         OR EXISTS (
           SELECT 1 FROM admin_user_store_assignments aus
           WHERE aus.admin_user_id = :adminUserId AND aus.store_id = s.id
         )
       )
     ORDER BY s.is_customer_facing DESC, s.id ASC
     LIMIT 2`,
    {
      tenantId: request.adminAuth.tenantId,
      adminUserId: request.adminAuth.adminUserId,
      isBaristaOnly: request.adminAuth.isBaristaOnly ? 1 : 0
    }
  );
  if (stores.length !== 1) {
    throw new ApiError(409, 'workstation_outlet_required', 'Assign this C2 Store device to exactly one outlet before using shift access.');
  }
  return Number(stores[0].id);
}

function guideResponse(row: RowDataPacket) {
  return {
    id: Number(row.id), guide_type: row.guide_type, menu_item_id: row.menu_item_id == null ? null : Number(row.menu_item_id), guide_title: row.guide_title ?? null,
    image_url: row.image_url, sort_order: Number(row.sort_order), is_active: !!row.is_active,
    menu_item_name: row.menu_item_name ?? null, created_at: row.created_at, updated_at: row.updated_at
  };
}

function emergencyCustomerMessage(expectedReopenAt: Date | null, sameDay: boolean): string {
  if (!expectedReopenAt) {
    return 'This outlet has closed early today due to an emergency. Please check the app for the next update.';
  }
  const reopenLabel = new Intl.DateTimeFormat('en-MY', {
    timeZone: 'Asia/Kuala_Lumpur',
    weekday: sameDay ? undefined : 'short',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true
  }).format(expectedReopenAt);
  return sameDay
    ? `This outlet is temporarily closed due to an emergency. We expect to reopen during the next scheduled shift at ${reopenLabel}.`
    : `This outlet has closed early today due to an emergency. The next scheduled shift starts ${reopenLabel}.`;
}

async function nextPublishedShift(
  connection: Awaited<ReturnType<typeof mysqlPool.getConnection>>,
  tenantCode: string,
  storeId: number
): Promise<Date | null> {
  const [rows] = await connection.query<RowDataPacket[]>(
    `SELECT CONVERT_TZ(TIMESTAMP(s.shift_date, s.starts_at), '+08:00', '+00:00') AS starts_at
       FROM barista_dated_shifts s
       JOIN barista_schedule_publications p
         ON p.tenant_code = s.tenant_code AND p.schedule_date = s.shift_date
        AND (p.store_id = s.store_id OR p.store_id IS NULL)
      WHERE s.tenant_code = :tenantCode
        AND (s.store_id = :storeId OR s.store_id IS NULL)
        AND TIMESTAMP(s.shift_date, s.starts_at) > CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', '+08:00')
      ORDER BY s.shift_date, s.starts_at
      LIMIT 1`,
    { tenantCode, storeId }
  );
  return rows[0]?.starts_at ? new Date(rows[0].starts_at) : null;
}

export async function registerBaristaStaffRoutes(app: FastifyInstance) {
  app.post('/v1/barista/orders/:orderRef/payment/confirm', { preHandler: authenticateAdminRequest }, async (request, reply) => {
    assertStaffAccess(request);
    const { orderRef } = z.object({ orderRef: z.string().trim().min(1).max(80) }).parse(request.params);
    const confirmation = z.object({
      payment_method: z.enum(['manual_counter', 'manual_terminal', 'manual_cash']),
      discount_percent: z.coerce.number().finite().min(0.01).max(100).nullish(),
      discount_remarks: z.string().trim().min(3).max(500).nullish(),
    }).superRefine((value, context) => {
      const hasPercent = value.discount_percent != null;
      const hasRemarks = value.discount_remarks != null;
      if (hasPercent !== hasRemarks) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: hasPercent ? ['discount_remarks'] : ['discount_percent'],
          message: 'Discount percentage and remarks are both required.'
        });
      }
    }).parse(request.body);
    const paymentMethod = confirmation.payment_method;
    const connection = await mysqlPool.getConnection();
    try {
      await connection.beginTransaction();
      const [rows] = await connection.query<RowDataPacket[]>(`SELECT o.id, o.store_id, o.status, o.voucher_id, o.subtotal_rm, o.modifier_total_rm, o.discount_total_rm, o.final_total_rm, s.tenant_id, p.id AS payment_id, p.status AS payment_status, p.payment_method FROM orders o JOIN payments p ON p.order_id = o.id JOIN stores s ON s.id = o.store_id JOIN admin_tenants t ON t.id = s.tenant_id WHERE o.order_ref = :orderRef AND o.order_channel = 'counter' AND t.code = :tenantCode LIMIT 1 FOR UPDATE`, { orderRef, tenantCode: request.adminAuth.tenantCode });
      const order = rows[0];
      if (!order) throw new ApiError(404, 'order_not_found', 'Order was not found.');
      const workstationStoreId = await resolveAttendanceStoreId(request);
      if (Number(order.store_id) !== workstationStoreId) throw new ApiError(403, 'store_access_denied', 'This order belongs to another outlet.');
      if (order.status === 'paid' && order.payment_status === 'paid') { await connection.rollback(); return reply.send({ order_ref: orderRef, status: 'paid', already_confirmed: true }); }
      if (order.status !== 'pending_payment' || order.payment_status !== 'pending' || !String(order.payment_method).startsWith('manual_')) throw new ApiError(409, 'manual_payment_not_pending', 'This order is not awaiting manual payment.');
      if (order.payment_method !== paymentMethod) throw new ApiError(409, 'manual_payment_method_mismatch', 'Confirm the payment method selected by the customer.');
      let finalTotalRm = Number(order.final_total_rm || 0);
      let discountAmountRm = 0;
      if (confirmation.discount_percent != null) {
        if (order.voucher_id != null || Number(order.discount_total_rm || 0) > 0) {
          throw new ApiError(409, 'manual_discount_stacking_not_allowed', 'Remove the existing voucher before applying a manual card discount.');
        }
        const grossTotalRm = Number(order.subtotal_rm || 0) + Number(order.modifier_total_rm || 0);
        discountAmountRm = Math.min(
          grossTotalRm,
          Math.round((grossTotalRm * confirmation.discount_percent / 100) * 100) / 100
        );
        finalTotalRm = Math.max(0, Math.round((grossTotalRm - discountAmountRm) * 100) / 100);
        await connection.execute(
          `INSERT INTO order_manual_discounts
             (tenant_id, order_id, discount_percent, discount_amount_rm, remarks, applied_by_admin_user_id)
           VALUES (:tenantId, :orderId, :discountPercent, :discountAmount, :remarks, :adminUserId)`,
          {
            tenantId: order.tenant_id,
            orderId: order.id,
            discountPercent: confirmation.discount_percent.toFixed(2),
            discountAmount: discountAmountRm.toFixed(2),
            remarks: confirmation.discount_remarks!,
            adminUserId: request.adminAuth.adminUserId,
          }
        );
      }
      await connection.execute(`UPDATE payments SET payment_method = :method, provider_payment_ref = :reference, amount_rm = :amountRm, status = 'paid', paid_at = UTC_TIMESTAMP() WHERE id = :paymentId AND status = 'pending'`, { paymentId: order.payment_id, method: paymentMethod, reference: `MANUAL-${randomUUID()}`, amountRm: finalTotalRm.toFixed(2) });
      if (confirmation.discount_percent != null) {
        await connection.execute(
          `UPDATE orders
              SET status = 'paid', discount_total_rm = :discountAmount,
                  final_total_rm = :finalTotal, paid_at = UTC_TIMESTAMP(),
                  updated_at = UTC_TIMESTAMP()
            WHERE id = :orderId AND status = 'pending_payment'`,
          {
            orderId: order.id,
            discountAmount: discountAmountRm.toFixed(2),
            finalTotal: finalTotalRm.toFixed(2),
          }
        );
      } else {
        await connection.execute(
          `UPDATE orders
              SET status = 'paid', paid_at = UTC_TIMESTAMP(), updated_at = UTC_TIMESTAMP()
            WHERE id = :orderId AND status = 'pending_payment'`,
          { orderId: order.id }
        );
      }
      const confirmationReason = paymentMethod === 'manual_counter'
        ? 'Pay-at-counter payment confirmed by barista.'
        : paymentMethod === 'manual_terminal'
          ? 'Manual terminal payment confirmed by barista.'
          : 'Manual cashier payment confirmed by barista.';
      const auditReason = confirmation.discount_percent == null
        ? confirmationReason
        : `${confirmationReason} Manual discount ${confirmation.discount_percent.toFixed(2)}%: ${confirmation.discount_remarks}`;
      await connection.execute(`INSERT INTO order_status_history (order_id, from_status, to_status, changed_by_type, changed_by_id, reason, created_at) VALUES (:orderId, 'pending_payment', 'paid', 'admin', :adminUserId, :reason, UTC_TIMESTAMP())`, { orderId: order.id, adminUserId: request.adminAuth.adminUserId, reason: auditReason.slice(0, 255) });
      await connection.execute(
        `INSERT INTO print_jobs
           (job_ref, tenant_code, order_id, printer_target_id, requested_by_admin_user_id, request_type)
         SELECT :jobRef, t.code, o.id, pt.id, :adminUserId, 'original'
           FROM orders o
           JOIN stores s ON s.id = o.store_id
           JOIN admin_tenants t ON t.id = s.tenant_id
           JOIN printer_targets pt ON pt.store_id = o.store_id AND pt.tenant_code = t.code
          WHERE o.id = :orderId AND pt.delivery_mode = 'android_direct'
            AND pt.status = 'connected' AND pt.is_default = 1
            AND pt.network_host IS NOT NULL AND pt.network_port IS NOT NULL
            AND pt.direct_print_device_key IS NOT NULL
          LIMIT 1`, { jobRef: randomUUID(), adminUserId: request.adminAuth.adminUserId, orderId: order.id });
      await connection.commit();
      return reply.send({
        order_ref: orderRef,
        status: 'paid',
        payment_status: 'paid',
        payment_method: paymentMethod,
        discount_percent: confirmation.discount_percent ?? null,
        discount_amount_rm: discountAmountRm.toFixed(2),
        final_total_rm: finalTotalRm.toFixed(2),
      });
    } catch (error) { await connection.rollback(); throw error; } finally { connection.release(); }
  });
  app.post('/v1/barista/orders/:orderRef/cancel', { preHandler: authenticateAdminRequest }, async (request, reply) => {
    assertStaffAccess(request);
    const { orderRef } = z.object({ orderRef: z.string().trim().min(1).max(80) }).parse(request.params);
    const { reason } = z.object({ reason: z.string().trim().max(300).nullable().optional() }).parse(request.body ?? {});
    const connection = await mysqlPool.getConnection();
    try {
      await connection.beginTransaction();
      const [rows] = await connection.query<RowDataPacket[]>(
        `SELECT o.id, o.store_id, o.status, o.order_channel, o.user_id, o.payment_mode, o.voucher_id, o.final_total_rm, o.token_amount_charged,
                p.id AS payment_id, p.status AS payment_status, p.payment_method
           FROM orders o
           LEFT JOIN payments p ON p.order_id = o.id
           JOIN stores s ON s.id = o.store_id
           JOIN admin_tenants t ON t.id = s.tenant_id
          WHERE o.order_ref = :orderRef AND t.code = :tenantCode
          LIMIT 1 FOR UPDATE`,
        { orderRef, tenantCode: request.adminAuth.tenantCode }
      );
      const order = rows[0];
      if (!order) throw new ApiError(404, 'order_not_found', 'Order was not found.');
      const workstationStoreId = await resolveAttendanceStoreId(request);
      if (Number(order.store_id) !== workstationStoreId) throw new ApiError(403, 'store_access_denied', 'This order belongs to another outlet.');
      if (!['pending_payment', 'paid'].includes(String(order.status))) {
        throw new ApiError(409, 'order_not_cancellable', 'This order is no longer waiting for preparation.');
      }
      const fromStatus = String(order.status);
      const cancellationReason = reason || 'Cancelled by barista at the counter.';
      if (fromStatus === 'pending_payment') {
        await connection.execute(`UPDATE payments SET status = 'cancelled' WHERE id = :paymentId AND status IN ('pending', 'authorized')`, { paymentId: order.payment_id });
        await connection.execute(`UPDATE orders SET status = 'cancelled', cancelled_at = UTC_TIMESTAMP(), updated_at = UTC_TIMESTAMP() WHERE id = :orderId AND status = 'pending_payment'`, { orderId: order.id });
        await releaseInventoryForOrder(connection, Number(order.id));
        await cancelPromotionalAddonForOrder(connection, Number(order.id));
      } else {
        // A mobile/direct order must go through the customer cancellation
        // request flow so the provider refund is reviewed explicitly. Only
        // unpaid orders can be cancelled directly from the barista queue.
        const isComplimentary = isComplimentaryOrder({
          final_total_rm: order.final_total_rm,
          token_amount_charged: order.token_amount_charged,
          payment_mode: order.payment_mode,
          voucher_id: order.voucher_id
        });
        if (String(order.order_channel) !== 'counter' && !isComplimentary) {
          throw new ApiError(409, 'cancellation_request_required', 'Paid mobile orders require a reviewed cancellation request.');
        }
        if (!isComplimentary) {
          const refundRef = `RFD-${new Date().toISOString().slice(0, 10).replaceAll('-', '')}-${randomUUID().slice(0, 6).toUpperCase()}`;
          await connection.execute(
            `INSERT INTO refunds (order_id, payment_id, payment_mode, refund_ref, refund_amount_rm, refund_token_amount, status, reason, created_at)
             VALUES (:orderId, :paymentId, 'direct', :refundRef, :amountRm, NULL, 'pending', :reason, UTC_TIMESTAMP())`,
            { orderId: order.id, paymentId: order.payment_id, refundRef, amountRm: order.final_total_rm, reason: `Barista cancellation: ${cancellationReason}` }
          );
        }
        await connection.execute(`UPDATE orders SET status = 'cancelled', cancelled_at = UTC_TIMESTAMP(), updated_at = UTC_TIMESTAMP() WHERE id = :orderId AND status = 'paid'`, { orderId: order.id });
        await releaseInventoryForOrder(connection, Number(order.id));
        await cancelPromotionalAddonForOrder(connection, Number(order.id));
        if (isComplimentary) {
          await restoreVoucherForCancelledOrder(connection, Number(order.id));
        }
      }
      await connection.execute(
        `INSERT INTO order_status_history (order_id, from_status, to_status, changed_by_type, changed_by_id, reason, created_at)
         VALUES (:orderId, :fromStatus, 'cancelled', 'admin', :adminUserId, :reason, UTC_TIMESTAMP())`,
        { orderId: order.id, fromStatus, adminUserId: request.adminAuth.adminUserId, reason: cancellationReason }
      );
      await connection.commit();
      return reply.send({ order_ref: orderRef, status: 'cancelled', refund_pending: fromStatus === 'paid' && !(Number(order.final_total_rm || 0) <= 0 && Number(order.token_amount_charged || 0) <= 0) });
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  });
  app.post('/v1/barista/orders/:orderRef/cancellation-request', { preHandler: authenticateAdminRequest }, async (request, reply) => {
    assertStaffAccess(request);
    const { orderRef } = z.object({ orderRef: z.string().trim().min(1).max(80) }).parse(request.params);
    const { reason } = z.object({ reason: z.string().trim().min(3).max(300) }).parse(request.body ?? {});
    const connection = await mysqlPool.getConnection();
    try {
      await connection.beginTransaction();
      const [rows] = await connection.query<RowDataPacket[]>(
        `SELECT o.id, o.store_id, o.user_id, o.status, o.order_channel,
                o.payment_mode, o.final_total_rm, o.token_amount_charged, o.voucher_id
           FROM orders o
           JOIN stores s ON s.id = o.store_id
           JOIN admin_tenants t ON t.id = s.tenant_id
          WHERE o.order_ref = :orderRef AND t.code = :tenantCode
          LIMIT 1 FOR UPDATE`,
        { orderRef, tenantCode: request.adminAuth.tenantCode }
      );
      const order = rows[0];
      if (!order) throw new ApiError(404, 'order_not_found', 'Order was not found.');
      const workstationStoreId = await resolveAttendanceStoreId(request);
      if (Number(order.store_id) !== workstationStoreId) throw new ApiError(403, 'store_access_denied', 'This order belongs to another outlet.');
      if (request.adminAuth.roles.includes('barista')) {
        const access = await resolveBaristaShiftAccess(connection, {
          tenantId: request.adminAuth.tenantId,
          tenantCode: request.adminAuth.tenantCode,
          storeId: workstationStoreId
        });
        if (!access.can_prepare_orders) throw new ApiError(409, 'shift_access_locked', access.message);
      }
      if (!['paid', 'accepted'].includes(String(order.status))) {
        throw new ApiError(409, 'order_not_cancellable', 'This order is no longer waiting for preparation.');
      }
      if (String(order.order_channel) === 'counter' || isComplimentaryOrder({
        final_total_rm: order.final_total_rm,
        token_amount_charged: order.token_amount_charged,
        payment_mode: order.payment_mode,
        voucher_id: order.voucher_id
      })) {
        throw new ApiError(409, 'direct_cancellation_available', 'This order can be cancelled directly from the barista queue.');
      }
      const [existing] = await connection.query<RowDataPacket[]>(
        `SELECT id FROM order_cancellation_requests WHERE order_id = :orderId LIMIT 1 FOR UPDATE`,
        { orderId: order.id }
      );
      if (existing[0]) throw new ApiError(409, 'cancellation_request_exists', 'This order already has a cancellation request.');
      const [inserted] = await connection.execute<ResultSetHeader>(
        `INSERT INTO order_cancellation_requests
           (order_id, user_id, status, reason, requested_at, created_at, updated_at)
         VALUES (:orderId, :userId, 'pending', :reason, UTC_TIMESTAMP(), UTC_TIMESTAMP(), UTC_TIMESTAMP())`,
        { orderId: order.id, userId: order.user_id, reason }
      );
      await createUserNotification(connection, {
        userId: Number(order.user_id),
        type: 'order_cancellation_requested',
        title: 'Store cancellation review started',
        body: 'The store has requested cancellation of your order. The team will review the request.'
      });
      await connection.commit();
      try {
        await deliverPushToUser({
          userId: Number(order.user_id),
          title: 'Store cancellation review started',
          body: 'The store has requested cancellation of your order. The team will review the request.',
          data: { type: 'order_cancellation_requested', order_ref: orderRef }
        });
      } catch (error) {
        request.log.warn({ err: error, orderRef }, 'Cancellation request push delivery failed.');
      }
      return reply.send({ status: 'pending', cancellation_request_id: inserted.insertId });
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  });
  app.get('/v1/admin/side-work', { preHandler: authenticateAdminRequest }, async (request) => {
    requireAnyAdminRole(request, ['super_admin', 'operations_admin']);
    const query = z.object({
      from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional()
    }).parse(request.query);
    const [rows] = await mysqlPool.query<RowDataPacket[]>(
      `SELECT t.id, t.title, t.instructions, DATE_FORMAT(t.scheduled_date, '%Y-%m-%d') AS scheduled_date,
              TIME_FORMAT(t.scheduled_time, '%H:%i') AS scheduled_time, t.is_active,
              c.completed_at, c.barista_id AS completed_by_barista_id, b.name AS completed_by_barista_name
       FROM barista_side_work_tasks t
       LEFT JOIN barista_side_work_completions c ON c.task_id = t.id
       LEFT JOIN baristas b ON b.id = c.barista_id
       WHERE t.tenant_id = :tenantId
         AND (:fromDate IS NULL OR t.scheduled_date >= :fromDate)
         AND (:toDate IS NULL OR t.scheduled_date <= :toDate)
       ORDER BY t.scheduled_date ASC, t.scheduled_time ASC, t.id ASC`,
      { tenantId: request.adminAuth.tenantId, fromDate: query.from ?? null, toDate: query.to ?? null }
    );
    return { tasks: rows.map((row) => ({ ...row, id: Number(row.id), is_active: !!row.is_active })) };
  });

  app.post('/v1/admin/side-work', { preHandler: authenticateAdminRequest }, async (request, reply) => {
    requireAnyAdminRole(request, ['super_admin', 'operations_admin']);
    const payload = sideWorkSchema.parse(request.body);
    validateSideWorkDates([payload.scheduled_date]);
    const [result] = await mysqlPool.execute<ResultSetHeader>(
      `INSERT INTO barista_side_work_tasks
         (tenant_id, title, instructions, scheduled_date, scheduled_time, created_by_admin_user_id)
       VALUES (:tenantId, :title, :instructions, :scheduledDate, :scheduledTime, :adminUserId)`,
      {
        tenantId: request.adminAuth.tenantId,
        title: payload.title,
        instructions: payload.instructions || null,
        scheduledDate: payload.scheduled_date,
        scheduledTime: payload.scheduled_time,
        adminUserId: request.adminAuth.adminUserId
      }
    );
    return reply.code(201).send({ id: Number(result.insertId) });
  });

  app.post('/v1/admin/side-work/bulk', { preHandler: authenticateAdminRequest }, async (request, reply) => {
    requireAnyAdminRole(request, ['super_admin', 'operations_admin']);
    const payload = sideWorkBatchSchema.parse(request.body);
    const scheduledDates = [...new Set(payload.scheduled_dates)].sort();
    validateSideWorkDates(scheduledDates);
    const connection = await mysqlPool.getConnection();

    try {
      await connection.beginTransaction();
      const ids: number[] = [];
      let skipped = 0;
      for (const scheduledDate of scheduledDates) {
        const [existing] = await connection.execute<RowDataPacket[]>(
          `SELECT id FROM barista_side_work_tasks
           WHERE tenant_id = :tenantId AND title = :title
             AND scheduled_date = :scheduledDate AND scheduled_time = :scheduledTime
             AND is_active = 1
           LIMIT 1 FOR UPDATE`,
          {
            tenantId: request.adminAuth.tenantId,
            title: payload.title,
            scheduledDate,
            scheduledTime: payload.scheduled_time
          }
        );
        if (existing.length > 0) {
          skipped += 1;
          continue;
        }
        const [result] = await connection.execute<ResultSetHeader>(
          `INSERT INTO barista_side_work_tasks
             (tenant_id, title, instructions, scheduled_date, scheduled_time, created_by_admin_user_id)
           VALUES (:tenantId, :title, :instructions, :scheduledDate, :scheduledTime, :adminUserId)`,
          {
            tenantId: request.adminAuth.tenantId,
            title: payload.title,
            instructions: payload.instructions || null,
            scheduledDate,
            scheduledTime: payload.scheduled_time,
            adminUserId: request.adminAuth.adminUserId
          }
        );
        ids.push(Number(result.insertId));
      }
      await connection.commit();
      return reply.code(201).send({ ids, saved: ids.length, skipped });
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  });

  app.put('/v1/admin/side-work/:taskId', { preHandler: authenticateAdminRequest }, async (request) => {
    requireAnyAdminRole(request, ['super_admin', 'operations_admin']);
    const taskId = z.coerce.number().int().positive().parse((request.params as { taskId: string }).taskId);
    const payload = sideWorkUpdateSchema.parse(request.body);
    validateSideWorkDates([payload.scheduled_date]);
    const [result] = await mysqlPool.execute<ResultSetHeader>(
      `UPDATE barista_side_work_tasks t
       LEFT JOIN barista_side_work_completions c ON c.task_id = t.id
       SET t.title = :title, t.instructions = :instructions,
           t.scheduled_date = :scheduledDate, t.scheduled_time = :scheduledTime,
           t.updated_at = CURRENT_TIMESTAMP
       WHERE t.id = :taskId AND t.tenant_id = :tenantId AND t.is_active = 1 AND c.id IS NULL`,
      {
        taskId,
        tenantId: request.adminAuth.tenantId,
        title: payload.title,
        instructions: payload.instructions || null,
        scheduledDate: payload.scheduled_date,
        scheduledTime: payload.scheduled_time
      }
    );
    if (!result.affectedRows) {
      const [completed] = await mysqlPool.query<RowDataPacket[]>(
        `SELECT c.id FROM barista_side_work_completions c
         JOIN barista_side_work_tasks t ON t.id = c.task_id
         WHERE t.id = :taskId AND t.tenant_id = :tenantId LIMIT 1`,
        { taskId, tenantId: request.adminAuth.tenantId }
      );
      if (completed[0]) throw new ApiError(409, 'side_work_completed', 'Completed side work is locked and cannot be edited.');
      throw new ApiError(404, 'side_work_not_found', 'The side-work task was not found.');
    }
    return { updated: true };
  });

  app.delete('/v1/admin/side-work/:taskId', { preHandler: authenticateAdminRequest }, async (request, reply) => {
    requireAnyAdminRole(request, ['super_admin', 'operations_admin']);
    const taskId = z.coerce.number().int().positive().parse((request.params as { taskId: string }).taskId);
    const [completions] = await mysqlPool.query<RowDataPacket[]>(
      `SELECT c.id FROM barista_side_work_completions c
       JOIN barista_side_work_tasks t ON t.id = c.task_id
       WHERE c.task_id = :taskId AND t.tenant_id = :tenantId LIMIT 1`,
      { taskId, tenantId: request.adminAuth.tenantId }
    );
    if (completions[0]) {
      throw new ApiError(409, 'side_work_has_completion', 'Completed side work is retained as an audit record and cannot be removed.');
    }
    const [result] = await mysqlPool.execute<ResultSetHeader>(
      'DELETE FROM barista_side_work_tasks WHERE id = :taskId AND tenant_id = :tenantId',
      { taskId, tenantId: request.adminAuth.tenantId }
    );
    if (!result.affectedRows) throw new ApiError(404, 'side_work_not_found', 'The side-work task was not found.');
    return reply.code(204).send();
  });

  app.get('/v1/barista/side-work', { preHandler: authenticateAdminRequest }, async (request) => {
    assertStaffAccess(request);
    const query = z.object({
      from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional()
    }).parse(request.query);
    const dateParts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kuala_Lumpur', year: 'numeric', month: '2-digit', day: '2-digit'
    }).formatToParts(new Date());
    const parts = Object.fromEntries(dateParts.map((part) => [part.type, part.value]));
    const today = `${parts.year}-${parts.month}-${parts.day}`;
    const fromDate = query.from ?? today;
    const toDate = query.to ?? fromDate;
    const [rows] = await mysqlPool.query<RowDataPacket[]>(
      `SELECT t.id, t.title, t.instructions, DATE_FORMAT(t.scheduled_date, '%Y-%m-%d') AS scheduled_date,
              TIME_FORMAT(t.scheduled_time, '%H:%i') AS scheduled_time,
              TIMESTAMP(t.scheduled_date, t.scheduled_time) <= CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', '+08:00') AS is_due,
              c.completed_at, c.barista_id AS completed_by_barista_id, b.name AS completed_by_barista_name
       FROM barista_side_work_tasks t
       LEFT JOIN barista_side_work_completions c ON c.task_id = t.id
       LEFT JOIN baristas b ON b.id = c.barista_id
       WHERE t.tenant_id = :tenantId
         AND t.scheduled_date BETWEEN :fromDate AND :toDate
         AND t.is_active = 1
       ORDER BY t.scheduled_date ASC, t.scheduled_time ASC, t.id ASC`,
      { tenantId: request.adminAuth.tenantId, fromDate, toDate }
    );
    return {
      tasks: rows.map((row) => ({
        ...row,
        id: Number(row.id),
        is_due: Boolean(row.is_due)
      }))
    };
  });

  app.post('/v1/barista/side-work/complete', {
    preHandler: authenticateAdminRequest,
    config: { rateLimit: { max: 12, timeWindow: '15 minutes' } }
  }, async (request, reply) => {
    assertStaffAccess(request);
    const payload = sideWorkCompletionSchema.parse(request.body);
    const connection = await mysqlPool.getConnection();
    try {
      await connection.beginTransaction();
      const [baristas] = await connection.query<RowDataPacket[]>(
        `SELECT id, pin_hash FROM baristas
         WHERE id = :baristaId AND tenant_code = :tenantCode AND is_active = 1 LIMIT 1 FOR UPDATE`,
        { baristaId: payload.barista_id, tenantCode: request.adminAuth.tenantCode }
      );
      if (!baristas[0]?.pin_hash || !(await verifyPassword(payload.pin, baristas[0].pin_hash))) {
        throw new ApiError(401, 'invalid_barista_pin', 'The selected barista or PIN is not valid.');
      }
      const [activeAttendance] = await connection.query<RowDataPacket[]>(
        `SELECT id FROM barista_attendance
         WHERE tenant_id = :tenantId AND barista_id = :baristaId AND clocked_out_at IS NULL LIMIT 1`,
        { tenantId: request.adminAuth.tenantId, baristaId: payload.barista_id }
      );
      if (!activeAttendance[0]) {
        throw new ApiError(409, 'barista_not_clocked_in', 'Clock in before completing side work.');
      }
      const [tasks] = await connection.query<RowDataPacket[]>(
        `SELECT t.id, c.id AS completion_id FROM barista_side_work_tasks t
         LEFT JOIN barista_side_work_completions c ON c.task_id = t.id
         WHERE t.id = :taskId AND t.tenant_id = :tenantId AND t.is_active = 1
           AND TIMESTAMP(t.scheduled_date, t.scheduled_time) <= CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', '+08:00')
         LIMIT 1 FOR UPDATE`,
        { taskId: payload.task_id, tenantId: request.adminAuth.tenantId }
      );
      if (!tasks[0]) throw new ApiError(409, 'side_work_not_due', 'This side-work task is not due yet or is no longer available.');
      if (tasks[0].completion_id) throw new ApiError(409, 'side_work_already_completed', 'This side-work task has already been completed.');
      await connection.execute(
        `INSERT IGNORE INTO barista_side_work_completions
           (task_id, barista_id, recorded_by_admin_user_id)
         VALUES (:taskId, :baristaId, :adminUserId)`,
        { taskId: payload.task_id, baristaId: payload.barista_id, adminUserId: request.adminAuth.adminUserId }
      );
      await connection.commit();
      return reply.send({ completed: true });
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  });

  app.get('/v1/barista/attendance/status', { preHandler: authenticateAdminRequest }, async (request) => {
    assertStaffAccess(request);
    const storeId = await resolveAttendanceStoreId(request);
    const connection = await mysqlPool.getConnection();
    try {
      const [baristas, access, closureRows] = await Promise.all([
        connection.query<RowDataPacket[]>(
          `SELECT b.id, b.name, b.pin_hash IS NOT NULL AS pin_configured FROM baristas b
           WHERE b.tenant_code = :tenantCode AND (
             b.is_active = 1 OR EXISTS (
               SELECT 1 FROM barista_attendance a
               WHERE a.tenant_id = :tenantId AND a.barista_id = b.id AND a.clocked_out_at IS NULL
             )
           ) ORDER BY b.name ASC`,
          { tenantCode: request.adminAuth.tenantCode, tenantId: request.adminAuth.tenantId }
        ),
        resolveBaristaShiftAccess(connection, {
          tenantId: request.adminAuth.tenantId,
          tenantCode: request.adminAuth.tenantCode,
          storeId
        }),
        connection.query<RowDataPacket[]>(
          `SELECT id, reason_code, expected_reopen_at, created_at
             FROM outlet_emergency_closures
            WHERE tenant_id = :tenantId AND store_id = :storeId AND status = 'active'
            ORDER BY id DESC LIMIT 1`,
          { tenantId: request.adminAuth.tenantId, storeId }
        )
      ]);
      return {
        baristas: baristas[0].map((row) => ({ id: Number(row.id), name: row.name, pin_configured: !!row.pin_configured })),
        active_attendance: access.active_attendance,
        emergency_closure: closureRows[0][0]
          ? {
              id: Number(closureRows[0][0].id),
              reason_code: String(closureRows[0][0].reason_code),
              expected_reopen_at: closureRows[0][0].expected_reopen_at ? new Date(closureRows[0][0].expected_reopen_at).toISOString() : null,
              created_at: new Date(closureRows[0][0].created_at).toISOString()
            }
          : null
      };
    } finally {
      connection.release();
    }
  });

  app.get('/v1/barista/attendance/history', { preHandler: authenticateAdminRequest }, async (request) => {
    assertStaffAccess(request);
    const storeId = await resolveAttendanceStoreId(request);
    const to = malaysiaDate();
    const from = addDays(to, -30);
    const [rows] = await mysqlPool.query<RowDataPacket[]>(
      `SELECT a.id, a.barista_id, b.name AS barista_name, a.clocked_in_at, a.clocked_out_at
         FROM barista_attendance a JOIN baristas b ON b.id = a.barista_id
        WHERE a.tenant_id = :tenantId AND (a.store_id = :storeId OR a.store_id IS NULL)
          AND a.clocked_in_at >= CONVERT_TZ(CONCAT(:from, ' 00:00:00'), '+08:00', '+00:00')
          AND a.clocked_in_at < CONVERT_TZ(CONCAT(DATE_ADD(:to, INTERVAL 1 DAY), ' 00:00:00'), '+08:00', '+00:00')
        ORDER BY a.clocked_in_at DESC
        LIMIT 500`,
      { tenantId: request.adminAuth.tenantId, storeId, from, to }
    );
    return {
      from,
      to,
      attendance: rows.map((row) => ({
        id: Number(row.id),
        barista_id: Number(row.barista_id),
        barista_name: String(row.barista_name),
        clocked_in_at: new Date(row.clocked_in_at).toISOString(),
        clocked_out_at: row.clocked_out_at ? new Date(row.clocked_out_at).toISOString() : null
      }))
    };
  });

  app.get('/v1/barista/workstation/access-state', { preHandler: authenticateAdminRequest }, async (request) => {
    assertStaffAccess(request);
    const storeId = await resolveAttendanceStoreId(request);
    const connection = await mysqlPool.getConnection();
    try {
      const access = await resolveBaristaShiftAccess(connection, {
        tenantId: request.adminAuth.tenantId,
        tenantCode: request.adminAuth.tenantCode,
        storeId
      });
      const soundSettings = await loadBaristaSoundSettings(
        connection,
        request.adminAuth.tenantId,
        storeId
      );
      return { ...access, sound_settings: soundSettings };
    } finally {
      connection.release();
    }
  });

  app.post('/v1/barista/attendance/clock-in', {
    preHandler: authenticateAdminRequest,
    config: { rateLimit: { max: 12, timeWindow: '15 minutes' } }
  }, async (request, reply) => {
    assertStaffAccess(request);
    const payload = attendanceActionSchema.parse(request.body);
    const storeId = await resolveAttendanceStoreId(request);
    const connection = await mysqlPool.getConnection();
    try {
      await connection.beginTransaction();
      const [baristas] = await connection.query<RowDataPacket[]>(
        `SELECT id, name, pin_hash FROM baristas WHERE id = :baristaId AND tenant_code = :tenantCode AND is_active = 1 LIMIT 1 FOR UPDATE`,
        { baristaId: payload.barista_id, tenantCode: request.adminAuth.tenantCode }
      );
      const barista = baristas[0];
      if (!barista || !barista.pin_hash || !(await verifyPassword(payload.pin, barista.pin_hash))) {
        throw new ApiError(401, 'invalid_barista_pin', 'The selected barista or PIN is not valid.');
      }
      const [existing] = await connection.query<RowDataPacket[]>(
        `SELECT id, clocked_in_at FROM barista_attendance WHERE tenant_id = :tenantId AND barista_id = :baristaId
         AND (store_id = :storeId OR store_id IS NULL)
         AND clocked_out_at IS NULL ORDER BY clocked_in_at DESC FOR UPDATE`,
        { tenantId: request.adminAuth.tenantId, baristaId: payload.barista_id, storeId }
      );
      if (existing.length > 0) {
        const access = await resolveBaristaShiftAccess(connection, {
          tenantId: request.adminAuth.tenantId,
          tenantCode: request.adminAuth.tenantCode,
          storeId
        });
        const stillActiveToday = access.active_attendance.find((item) => item.barista_id === payload.barista_id);
        if (stillActiveToday) {
          await connection.commit();
          return reply.send({
            attendance: { id: stillActiveToday.id, clocked_in_at: stillActiveToday.clocked_in_at, clocked_out_at: null },
            unchanged: true
          });
        }
        await connection.execute(
          `UPDATE barista_attendance
           SET clocked_out_at = UTC_TIMESTAMP()
           WHERE tenant_id = :tenantId AND barista_id = :baristaId
             AND (store_id = :storeId OR store_id IS NULL)
             AND clocked_out_at IS NULL`,
          { tenantId: request.adminAuth.tenantId, baristaId: payload.barista_id, storeId }
        );
      }
      const [result] = await connection.execute<ResultSetHeader>(
        `INSERT INTO barista_attendance (tenant_id, store_id, barista_id, recorded_by_admin_user_id, clocked_in_at)
         VALUES (:tenantId, :storeId, :baristaId, :adminUserId, UTC_TIMESTAMP())`,
        { tenantId: request.adminAuth.tenantId, storeId, baristaId: payload.barista_id, adminUserId: request.adminAuth.adminUserId }
      );
      const [rows] = await connection.query<RowDataPacket[]>('SELECT id, clocked_in_at, clocked_out_at FROM barista_attendance WHERE id = ?', [result.insertId]);
      await connection.commit();
      return reply.code(201).send({ attendance: { id: Number(rows[0].id), clocked_in_at: rows[0].clocked_in_at, clocked_out_at: null } });
    } catch (error) { await connection.rollback(); throw error; } finally { connection.release(); }
  });

  app.post('/v1/barista/attendance/clock-out', {
    preHandler: authenticateAdminRequest,
    config: { rateLimit: { max: 12, timeWindow: '15 minutes' } }
  }, async (request, reply) => {
    assertStaffAccess(request);
    const payload = attendanceActionSchema.parse(request.body);
    const storeId = await resolveAttendanceStoreId(request);
    const [baristas] = await mysqlPool.query<RowDataPacket[]>(
      `SELECT pin_hash FROM baristas WHERE id = :baristaId AND tenant_code = :tenantCode LIMIT 1`,
      { baristaId: payload.barista_id, tenantCode: request.adminAuth.tenantCode }
    );
    if (!baristas[0]?.pin_hash || !(await verifyPassword(payload.pin, baristas[0].pin_hash))) {
      throw new ApiError(401, 'invalid_barista_pin', 'The selected barista or PIN is not valid.');
    }
    const connection = await mysqlPool.getConnection();
    try {
      await connection.beginTransaction();
      await connection.query(
        `SELECT id FROM stores
         WHERE id = :storeId AND tenant_id = :tenantId
         LIMIT 1 FOR UPDATE`,
        { storeId, tenantId: request.adminAuth.tenantId }
      );
      const [activeRows] = await connection.query<RowDataPacket[]>(
        `SELECT id, barista_id, clocked_in_at FROM barista_attendance
         WHERE tenant_id = :tenantId AND (store_id = :storeId OR store_id IS NULL)
           AND clocked_out_at IS NULL
         FOR UPDATE`,
        { tenantId: request.adminAuth.tenantId, storeId }
      );
      const selectedAttendance = activeRows.find((row) => Number(row.barista_id) === payload.barista_id);
      if (!selectedAttendance) {
        await connection.commit();
        return reply.send({ success: true, unchanged: true });
      }

      const access = await resolveBaristaShiftAccess(connection, {
        tenantId: request.adminAuth.tenantId,
        tenantCode: request.adminAuth.tenantCode,
        storeId,
      });
      const currentBaristaIds = new Set(access.active_attendance.map((attendance) => attendance.barista_id));
      const recentBaristaIds = new Set(access.coverage_attendance.map((attendance) => attendance.barista_id));
      const coverageBaristaIds = currentBaristaIds.size > 0 ? currentBaristaIds : recentBaristaIds;
      const selectedProvidesCoverage = coverageBaristaIds.has(payload.barista_id);
      let activeOrderCount = 0;
      let activeOrderRefs: string[] = [];
      if (selectedProvidesCoverage && coverageBaristaIds.size === 1) {
        const [activeOrders] = await connection.query<RowDataPacket[]>(
          `SELECT o.order_ref, o.status FROM orders o
           WHERE o.store_id = :storeId
             AND o.status IN ('paid', 'accepted', 'preparing')
             AND NOT EXISTS (
               SELECT 1 FROM order_cancellation_requests ocr
               WHERE ocr.order_id = o.id
                 AND ocr.status IN ('approved', 'refund_pending', 'completed')
             )
             AND DATE(DATE_ADD(o.created_at, INTERVAL 8 HOUR)) =
                 DATE(DATE_ADD(UTC_TIMESTAMP(), INTERVAL 8 HOUR))`,
          { storeId }
        );
        activeOrderCount = activeOrders.length;
        activeOrderRefs = activeOrders
          .map((order) => String(order.order_ref || '').trim())
          .filter(Boolean)
          .slice(0, 3);
      }
      if (shouldBlockBaristaClockOut({
        activeAttendanceCount: selectedProvidesCoverage ? coverageBaristaIds.size : 0,
        activeOrderCount,
      })) {
        const orderSuffix = activeOrderRefs.length > 0
          ? ` Outstanding order${activeOrderRefs.length === 1 ? '' : 's'}: ${activeOrderRefs.join(', ')}.`
          : '';
        throw new ApiError(409, 'active_orders_require_coverage', `The final barista cannot clock out while active orders still need outlet coverage.${orderSuffix}`);
      }

      const [result] = await connection.execute<ResultSetHeader>(
        `UPDATE barista_attendance SET clocked_out_at = UTC_TIMESTAMP()
         WHERE tenant_id = :tenantId AND barista_id = :baristaId
           AND (store_id = :storeId OR store_id IS NULL)
           AND clocked_out_at IS NULL`,
        {
          tenantId: request.adminAuth.tenantId,
          baristaId: payload.barista_id,
          storeId,
        }
      );
      const [attendanceRows] = await connection.query<RowDataPacket[]>(
        `SELECT a.id, a.clocked_in_at, a.clocked_out_at, b.name AS barista_name
         FROM barista_attendance a
         JOIN baristas b ON b.id = a.barista_id
         WHERE a.id = :attendanceId
         LIMIT 1`,
        { attendanceId: selectedAttendance.id }
      );
      const attendance = attendanceRows[0];
      const shiftReport = await buildOutletShiftReport(connection, {
        storeId,
        startAt: attendance.clocked_in_at,
        endAt: attendance.clocked_out_at,
        displayStartAt: attendance.clocked_in_at,
        displayEndAt: attendance.clocked_out_at,
        attendanceId: Number(attendance.id),
        baristaName: String(attendance.barista_name),
        reportType: 'shift_session',
      });
      await connection.commit();
      return reply.send({
        success: true,
        unchanged: result.affectedRows === 0,
        shift_report: shiftReport,
      });
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  });

  app.get('/v1/barista/attendance/shift-summary', {
    preHandler: authenticateAdminRequest,
  }, async (request, reply) => {
    assertStaffAccess(request);
    const storeId = await resolveAttendanceStoreId(request);
    const today = malaysiaDate();
    const dayStart = new Date(`${today}T00:00:00+08:00`);
    const now = new Date();
    const connection = await mysqlPool.getConnection();
    try {
      const [attendanceRows] = await connection.query<RowDataPacket[]>(
        `SELECT a.id, a.clocked_in_at, b.name AS barista_name
         FROM barista_attendance a
         JOIN baristas b ON b.id = a.barista_id
         WHERE a.tenant_id = :tenantId
           AND (a.store_id = :storeId OR a.store_id IS NULL)
           AND a.clocked_in_at >= :dayStart
         ORDER BY a.clocked_in_at ASC, a.id ASC`,
        {
          tenantId: request.adminAuth.tenantId,
          storeId,
          dayStart,
        }
      );
      const baristaNames = Array.from(
        new Set(
          attendanceRows
            .map((row) => String(row.barista_name || '').trim())
            .filter(Boolean)
        )
      );
      const latestAttendanceId = attendanceRows.length > 0
        ? Number(attendanceRows[attendanceRows.length - 1].id)
        : 0;
      const earliestClockIn = attendanceRows[0]?.clocked_in_at
        ? new Date(attendanceRows[0].clocked_in_at)
        : undefined;
      const shiftReport = await buildOutletShiftReport(connection, {
        storeId,
        startAt: dayStart,
        endAt: now,
        displayStartAt: earliestClockIn,
        displayEndAt: now,
        attendanceId: latestAttendanceId,
        baristaName: baristaNames.length > 0 ? baristaNames.join(', ') : 'All Staff',
        reportType: 'daily_summary',
      });
      return reply.send({ shift_report: shiftReport });
    } finally {
      connection.release();
    }
  });

  app.post('/v1/barista/outlet/emergency-close', {
    preHandler: authenticateAdminRequest,
    config: { rateLimit: { max: 4, timeWindow: '15 minutes' } }
  }, async (request, reply) => {
    assertStaffAccess(request);
    const payload = emergencyActionSchema.parse(request.body);
    const storeId = await resolveAttendanceStoreId(request);
    const connection = await mysqlPool.getConnection();
    const pushMessages: Array<{ userId: number; title: string; body: string; type: string }> = [];
    const cancelledUserIds = new Set<number>();
    try {
      await connection.beginTransaction();
      const [existing] = await connection.query<RowDataPacket[]>(
        `SELECT id, cancelled_order_count, expected_reopen_at
           FROM outlet_emergency_closures
          WHERE tenant_id = :tenantId AND idempotency_key = :idempotencyKey
          LIMIT 1 FOR UPDATE`,
        { tenantId: request.adminAuth.tenantId, idempotencyKey: payload.idempotency_key }
      );
      if (existing[0]) {
        await connection.commit();
        return reply.send({ closure: { id: Number(existing[0].id), status: 'active', expected_reopen_at: existing[0].expected_reopen_at }, cancelled_order_count: Number(existing[0].cancelled_order_count), unchanged: true });
      }

      const [baristas] = await connection.query<RowDataPacket[]>(
        `SELECT b.id, b.pin_hash
           FROM baristas b
           JOIN barista_attendance a ON a.barista_id = b.id
          WHERE b.id = :baristaId AND b.tenant_code = :tenantCode
            AND a.tenant_id = :tenantId AND a.store_id = :storeId
            AND a.clocked_out_at IS NULL
          LIMIT 1 FOR UPDATE`,
        { baristaId: payload.barista_id, tenantCode: request.adminAuth.tenantCode, tenantId: request.adminAuth.tenantId, storeId }
      );
      const barista = baristas[0];
      if (!barista?.pin_hash || !(await verifyPassword(payload.pin, barista.pin_hash))) {
        throw new ApiError(401, 'invalid_barista_pin', 'The selected barista or PIN is not valid.');
      }

      const [stores] = await connection.query<RowDataPacket[]>(
        `SELECT id, temporarily_closed FROM stores
          WHERE id = :storeId AND tenant_id = :tenantId LIMIT 1 FOR UPDATE`,
        { storeId, tenantId: request.adminAuth.tenantId }
      );
      if (!stores[0]) throw new ApiError(404, 'store_not_found', 'The outlet was not found.');
      const [activeClosure] = await connection.query<RowDataPacket[]>(
        `SELECT id FROM outlet_emergency_closures
          WHERE tenant_id = :tenantId AND store_id = :storeId AND status = 'active'
          ORDER BY id DESC LIMIT 1 FOR UPDATE`,
        { tenantId: request.adminAuth.tenantId, storeId }
      );
      if (activeClosure[0]) throw new ApiError(409, 'emergency_closure_active', 'This outlet is already temporarily closed.');

      const [orders] = await connection.query<RowDataPacket[]>(
        `SELECT o.id, o.order_ref, o.user_id, o.status, o.payment_mode,
                o.token_amount_charged, o.final_total_rm,
                p.id AS payment_id
           FROM orders o
           LEFT JOIN payments p ON p.id = (
             SELECT p2.id FROM payments p2 WHERE p2.order_id = o.id ORDER BY p2.id DESC LIMIT 1
           )
          WHERE o.store_id = :storeId
            AND o.status IN ('pending_payment', 'payment_failed', 'paid', 'accepted', 'preparing', 'ready_for_pickup')
            AND DATE(DATE_ADD(o.created_at, INTERVAL 8 HOUR)) =
                DATE(DATE_ADD(UTC_TIMESTAMP(), INTERVAL 8 HOUR))
          ORDER BY o.id FOR UPDATE`,
        { storeId }
      );
      const blockingOrders = orders.filter((order) => ['preparing', 'ready_for_pickup'].includes(String(order.status)));
      if (blockingOrders.length > 0) {
        throw new ApiError(409, 'emergency_active_orders_block', 'Complete all preparing and ready-for-pickup orders before closing the outlet.');
      }

      let cancelledOrderCount = 0;
      for (const order of orders) {
        cancelledUserIds.add(Number(order.user_id));
        const reason = 'Outlet emergency closure before preparation';
        if (['pending_payment', 'payment_failed'].includes(String(order.status))) {
          await connection.execute(
            `UPDATE orders SET status = 'cancelled', cancelled_at = UTC_TIMESTAMP(), updated_at = UTC_TIMESTAMP()
              WHERE id = :orderId AND status IN ('pending_payment', 'payment_failed')`,
            { orderId: order.id }
          );
          await connection.execute(
            `INSERT INTO order_status_history (order_id, from_status, to_status, changed_by_type, changed_by_id, reason, created_at)
             VALUES (:orderId, :fromStatus, 'cancelled', 'admin', :adminUserId, :reason, UTC_TIMESTAMP())`,
            { orderId: order.id, fromStatus: order.status, adminUserId: request.adminAuth.adminUserId, reason }
          );
          await releaseInventoryForOrder(connection, Number(order.id));
          await cancelPromotionalAddonForOrder(connection, Number(order.id));
          await restoreGiftCardForRefund(connection, Number(order.id), Number(order.user_id), `Returned after emergency cancellation ${order.order_ref}`);
          await createUserNotification(connection, { userId: Number(order.user_id), type: 'order_cancelled_emergency', title: 'Order cancelled — outlet temporarily closed', body: 'Your order was cancelled before payment completed because this outlet temporarily closed for an emergency.' });
          pushMessages.push({ userId: Number(order.user_id), type: 'order_cancelled_emergency', title: 'Order cancelled', body: 'This outlet temporarily closed for an emergency. Your unpaid order was cancelled.' });
          cancelledOrderCount += 1;
          continue;
        }

        await connection.execute(
          `INSERT INTO order_cancellation_requests (order_id, user_id, status, reason, requested_at, reviewed_at, reviewed_by_admin_user_id, review_reason, created_at, updated_at)
           VALUES (:orderId, :userId, :status, :reason, UTC_TIMESTAMP(), UTC_TIMESTAMP(), :adminUserId, :reviewReason, UTC_TIMESTAMP(), UTC_TIMESTAMP())
           ON DUPLICATE KEY UPDATE status = VALUES(status), reviewed_at = VALUES(reviewed_at), reviewed_by_admin_user_id = VALUES(reviewed_by_admin_user_id), review_reason = VALUES(review_reason), updated_at = UTC_TIMESTAMP()`,
          { orderId: order.id, userId: order.user_id, status: order.payment_mode === 'direct' ? 'refund_pending' : 'completed', reason, adminUserId: request.adminAuth.adminUserId, reviewReason: reason }
        );

        if (order.payment_mode === 'direct') {
          const [existingRefunds] = await connection.query<RowDataPacket[]>(
            `SELECT id FROM refunds WHERE order_id = :orderId AND status IN ('pending', 'approved', 'completed') LIMIT 1 FOR UPDATE`,
            { orderId: order.id }
          );
          if (!existingRefunds[0]) {
            const refundRef = `RFD-${new Date().toISOString().slice(0, 10).replaceAll('-', '')}-${randomUUID().slice(0, 6).toUpperCase()}`;
            await connection.execute(
              `INSERT INTO refunds (order_id, payment_id, payment_mode, refund_ref, refund_amount_rm, refund_token_amount, status, reason, created_by_admin_id, created_at)
               VALUES (:orderId, :paymentId, 'direct', :refundRef, :amountRm, NULL, 'pending', :reason, :adminUserId, UTC_TIMESTAMP())`,
              { orderId: order.id, paymentId: order.payment_id, refundRef, amountRm: order.final_total_rm, reason, adminUserId: request.adminAuth.adminUserId }
            );
          }
          await createUserNotification(connection, { userId: Number(order.user_id), type: 'order_cancellation_approved', title: 'Order cancelled; refund pending', body: 'This outlet temporarily closed for an emergency. Your payment refund is now being processed.' });
          pushMessages.push({ userId: Number(order.user_id), type: 'order_cancellation_approved', title: 'Order cancelled; refund pending', body: 'This outlet temporarily closed for an emergency. Your refund is being processed.' });
          cancelledOrderCount += 1;
          continue;
        }

        const allowanceRefund = await restoreEmployeeAllowanceForRefund(connection, Number(order.id));
        const tokenAmount = calculatePersonalTokenRefund(Number(order.token_amount_charged), allowanceRefund.allowanceUsed);
        const [existingRefunds] = await connection.query<RowDataPacket[]>(
          `SELECT id FROM refunds WHERE order_id = :orderId AND status IN ('pending', 'approved', 'completed') LIMIT 1 FOR UPDATE`,
          { orderId: order.id }
        );
        if (!existingRefunds[0]) {
          const [accounts] = await connection.query<RowDataPacket[]>(
            `SELECT balance_available FROM token_accounts WHERE user_id = :userId LIMIT 1 FOR UPDATE`,
            { userId: order.user_id }
          );
          if (!accounts[0]) throw new ApiError(409, 'token_account_not_found', 'The customer token account was not found.');
          const balanceAfter = Number(accounts[0].balance_available) + tokenAmount;
          if (tokenAmount > 0) {
            await connection.execute(`UPDATE token_accounts SET balance_available = :balanceAfter, updated_at = UTC_TIMESTAMP() WHERE user_id = :userId`, { balanceAfter, userId: order.user_id });
          }
          const refundRef = `RFD-${new Date().toISOString().slice(0, 10).replaceAll('-', '')}-${randomUUID().slice(0, 6).toUpperCase()}`;
          const replacementVoucherIssued = await issueRefundReplacementVoucher(connection, { orderId: Number(order.id), userId: Number(order.user_id), issueCaseRef: `refund:${refundRef}`, reason: `Replacement voucher for emergency-cancelled order ${order.order_ref}` });
          if (tokenAmount > 0) {
            await connection.execute(
              `INSERT INTO token_ledger (user_id, token_lot_id, direction, source_type, source_id, amount, balance_after, remarks, created_at)
               VALUES (:userId, NULL, 'credit', 'refund_return', :orderId, :amount, :balanceAfter, :remarks, UTC_TIMESTAMP())`,
              { userId: order.user_id, orderId: order.id, amount: tokenAmount, balanceAfter, remarks: `Emergency cancellation for order ${order.order_ref}` }
            );
          }
          await connection.execute(
            `INSERT INTO refunds (order_id, payment_id, payment_mode, refund_ref, refund_amount_rm, refund_token_amount, status, reason, created_by_admin_id, created_at, completed_at)
             VALUES (:orderId, :paymentId, 'token', :refundRef, :amountRm, :tokenAmount, 'completed', :reason, :adminUserId, UTC_TIMESTAMP(), UTC_TIMESTAMP())`,
            { orderId: order.id, paymentId: order.payment_id, refundRef, amountRm: order.final_total_rm, tokenAmount, reason, adminUserId: request.adminAuth.adminUserId }
          );
          await releaseInventoryForOrder(connection, Number(order.id));
          await cancelPromotionalAddonForOrder(connection, Number(order.id));
          await restoreGiftCardForRefund(connection, Number(order.id), Number(order.user_id), `Returned after emergency cancellation ${order.order_ref}`);
          await connection.execute(`UPDATE orders SET status = 'cancelled', cancelled_at = UTC_TIMESTAMP(), updated_at = UTC_TIMESTAMP() WHERE id = :orderId AND status IN ('paid', 'accepted')`, { orderId: order.id });
          await connection.execute(
            `INSERT INTO order_status_history (order_id, from_status, to_status, changed_by_type, changed_by_id, reason, created_at)
             VALUES (:orderId, :fromStatus, 'cancelled', 'admin', :adminUserId, :reason, UTC_TIMESTAMP())`,
            { orderId: order.id, fromStatus: order.status, adminUserId: request.adminAuth.adminUserId, reason }
          );
          await createUserNotification(connection, { userId: Number(order.user_id), type: 'order_cancelled', title: 'Order cancelled and tokens returned', body: replacementVoucherIssued ? `${tokenAmount} tokens were returned and an equivalent voucher was restored.` : `${tokenAmount} tokens were returned to your C2 Coffee account.` });
          pushMessages.push({ userId: Number(order.user_id), type: 'order_cancelled', title: 'Order cancelled and refunded', body: `${tokenAmount} tokens were returned because this outlet temporarily closed for an emergency.` });
        }
        cancelledOrderCount += 1;
      }

      const expectedReopenAt = await nextPublishedShift(connection, request.adminAuth.tenantCode, storeId);
      await connection.execute(`UPDATE stores SET temporarily_closed = 1, updated_at = UTC_TIMESTAMP() WHERE id = :storeId`, { storeId });
      const [closureResult] = await connection.execute<ResultSetHeader>(
        `INSERT INTO outlet_emergency_closures
          (tenant_id, store_id, barista_id, initiated_by_admin_user_id, idempotency_key, reason_code, note, expected_reopen_at, cancelled_order_count, created_at)
         VALUES (:tenantId, :storeId, :baristaId, :adminUserId, :idempotencyKey, :reasonCode, :note, :expectedReopenAt, :cancelledOrderCount, UTC_TIMESTAMP())`,
        { tenantId: request.adminAuth.tenantId, storeId, baristaId: payload.barista_id, adminUserId: request.adminAuth.adminUserId, idempotencyKey: payload.idempotency_key, reasonCode: payload.reason_code, note: payload.note || null, expectedReopenAt, cancelledOrderCount }
      );
      await connection.execute(
        `UPDATE barista_attendance SET clocked_out_at = UTC_TIMESTAMP()
          WHERE tenant_id = :tenantId AND store_id = :storeId AND barista_id = :baristaId AND clocked_out_at IS NULL`,
        { tenantId: request.adminAuth.tenantId, storeId, baristaId: payload.barista_id }
      );
      await connection.execute(
        `INSERT INTO admin_audit_logs (admin_user_id, effective_roles_json, action_code, target_type, target_id, after_json, ip_address, user_agent, created_at)
         VALUES (:adminUserId, :roles, 'outlet_emergency_closed', 'store', :storeId, :afterJson, :ipAddress, :userAgent, UTC_TIMESTAMP())`,
        { adminUserId: request.adminAuth.adminUserId, roles: JSON.stringify(request.adminAuth.roles), storeId, afterJson: JSON.stringify({ closure_id: Number(closureResult.insertId), barista_id: payload.barista_id, reason_code: payload.reason_code, expected_reopen_at: expectedReopenAt, cancelled_order_count: cancelledOrderCount }), ipAddress: request.ip, userAgent: request.headers['user-agent'] ?? null }
      );

      const customerMessage = emergencyCustomerMessage(expectedReopenAt, expectedReopenAt ? malaysiaDate(expectedReopenAt) === malaysiaDate() : false);
      const [linkedUsers] = await connection.query<RowDataPacket[]>(
        `SELECT DISTINCT o.user_id FROM orders o JOIN users u ON u.id = o.user_id
          WHERE o.store_id = :storeId AND u.status = 'active'`,
        { storeId }
      );
      for (const user of linkedUsers) {
        if (cancelledUserIds.has(Number(user.user_id))) continue;
        await createUserNotification(connection, { userId: Number(user.user_id), type: 'outlet_emergency_closed', title: 'Outlet temporarily closed', body: customerMessage, data: { store_id: storeId, closure_id: Number(closureResult.insertId), destination: 'home' }, deliveryKey: `outlet-emergency-${closureResult.insertId}-${user.user_id}` });
        pushMessages.push({ userId: Number(user.user_id), type: 'outlet_emergency_closed', title: 'Outlet temporarily closed', body: customerMessage });
      }
      await connection.commit();

      for (const push of pushMessages) {
        try {
          await deliverPushToUser({ userId: push.userId, title: push.title, body: push.body, data: { type: push.type, store_id: String(storeId) } });
        } catch (error) {
          request.log.warn({ err: error, userId: push.userId, storeId }, 'Emergency closure push delivery failed.');
        }
      }
      return reply.send({ closure: { id: Number(closureResult.insertId), status: 'active', expected_reopen_at: expectedReopenAt?.toISOString() ?? null, message: customerMessage }, cancelled_order_count: cancelledOrderCount, barista_clocked_out: true });
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  });

  app.post('/v1/barista/outlet/emergency-reopen', {
    preHandler: authenticateAdminRequest,
    config: { rateLimit: { max: 6, timeWindow: '15 minutes' } }
  }, async (request, reply) => {
    assertStaffAccess(request);
    const payload = attendanceActionSchema.parse(request.body);
    const storeId = await resolveAttendanceStoreId(request);
    const connection = await mysqlPool.getConnection();
    try {
      await connection.beginTransaction();
      const [baristas] = await connection.query<RowDataPacket[]>(
        `SELECT id, pin_hash FROM baristas
          WHERE id = :baristaId AND tenant_code = :tenantCode AND is_active = 1
          LIMIT 1 FOR UPDATE`,
        { baristaId: payload.barista_id, tenantCode: request.adminAuth.tenantCode }
      );
      const barista = baristas[0];
      if (!barista?.pin_hash || !(await verifyPassword(payload.pin, barista.pin_hash))) {
        throw new ApiError(401, 'invalid_barista_pin', 'The selected barista or PIN is not valid.');
      }
      const [closures] = await connection.query<RowDataPacket[]>(
        `SELECT id FROM outlet_emergency_closures
          WHERE tenant_id = :tenantId AND store_id = :storeId AND status = 'active'
          ORDER BY id DESC LIMIT 1 FOR UPDATE`,
        { tenantId: request.adminAuth.tenantId, storeId }
      );
      if (!closures[0]) {
        await connection.commit();
        return reply.send({ reopened: true, unchanged: true });
      }
      await connection.execute(
        `UPDATE outlet_emergency_closures
            SET status = 'reopened', reopened_at = UTC_TIMESTAMP(),
                reopened_by_barista_id = :baristaId,
                reopened_by_admin_user_id = :adminUserId
          WHERE id = :closureId AND status = 'active'`,
        { closureId: closures[0].id, baristaId: payload.barista_id, adminUserId: request.adminAuth.adminUserId }
      );
      await connection.execute(`UPDATE stores SET temporarily_closed = 0, updated_at = UTC_TIMESTAMP() WHERE id = :storeId`, { storeId });
      await connection.execute(
        `INSERT INTO barista_attendance (tenant_id, store_id, barista_id, recorded_by_admin_user_id, clocked_in_at)
         SELECT :tenantId, :storeId, :baristaId, :adminUserId, UTC_TIMESTAMP()
          WHERE NOT EXISTS (
            SELECT 1 FROM barista_attendance
             WHERE tenant_id = :tenantId AND store_id = :storeId AND barista_id = :baristaId AND clocked_out_at IS NULL
          )`,
        { tenantId: request.adminAuth.tenantId, storeId, baristaId: payload.barista_id, adminUserId: request.adminAuth.adminUserId }
      );
      await connection.execute(
        `INSERT INTO admin_audit_logs (admin_user_id, effective_roles_json, action_code, target_type, target_id, after_json, ip_address, user_agent, created_at)
         VALUES (:adminUserId, :roles, 'outlet_emergency_reopened', 'store', :storeId, :afterJson, :ipAddress, :userAgent, UTC_TIMESTAMP())`,
        { adminUserId: request.adminAuth.adminUserId, roles: JSON.stringify(request.adminAuth.roles), storeId, afterJson: JSON.stringify({ closure_id: Number(closures[0].id), barista_id: payload.barista_id }), ipAddress: request.ip, userAgent: request.headers['user-agent'] ?? null }
      );
      await connection.commit();
      return reply.send({ reopened: true, barista_clocked_in: true });
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  });

  app.get('/v1/admin/barista-guides', { preHandler: authenticateAdminRequest }, async (request) => {
    requireAnyAdminRole(request, ['super_admin', 'operations_admin']);
    const [rows] = await mysqlPool.query<RowDataPacket[]>(
      `SELECT g.*, mi.name AS menu_item_name FROM barista_sop_guides g
       LEFT JOIN menu_items mi ON mi.id = g.menu_item_id
       WHERE g.tenant_id = :tenantId ORDER BY g.guide_type, mi.name, g.sort_order, g.id`,
      { tenantId: request.adminAuth.tenantId }
    );
    return { guides: rows.map(guideResponse) };
  });

  app.get('/v1/barista/guides', { preHandler: authenticateAdminRequest }, async (request) => {
    assertStaffAccess(request);
    const query = z.object({ menu_item_id: z.coerce.number().int().positive().optional() }).parse(request.query);
    const [rows] = await mysqlPool.query<RowDataPacket[]>(
      `SELECT g.*, mi.name AS menu_item_name FROM barista_sop_guides g
       LEFT JOIN menu_items mi ON mi.id = g.menu_item_id
       WHERE g.tenant_id = :tenantId AND g.is_active = 1
         AND (:menuItemId IS NULL OR g.menu_item_id = :menuItemId)
       ORDER BY g.guide_type, g.sort_order, g.id`,
      { tenantId: request.adminAuth.tenantId, menuItemId: query.menu_item_id ?? null }
    );
    return { guides: rows.map(guideResponse) };
  });

  app.post('/v1/admin/barista-guides/uploads', { preHandler: authenticateAdminRequest, bodyLimit: 10 * 1024 * 1024 }, async (request) => {
    requireAnyAdminRole(request, ['super_admin', 'operations_admin']);
    const payload = imageUploadSchema.parse(request.body);
    const raw = Buffer.from(payload.data_url.includes('base64,') ? payload.data_url.split('base64,').pop() || '' : payload.data_url, 'base64');
    if (!raw.length || raw.length > 8 * 1024 * 1024) throw new ApiError(400, 'invalid_upload', 'Guide images must be between 1 byte and 8 MB.');
    let content: Buffer;
    try { content = await sharp(raw, { limitInputPixels: 32_000_000 }).rotate().resize({ width: 1600, height: 2200, fit: 'inside', withoutEnlargement: true }).webp({ quality: 84, effort: 4 }).toBuffer(); }
    catch { throw new ApiError(400, 'invalid_upload', 'Please upload a valid PNG, JPEG, or WebP image.'); }
    const assetPath = `/assets/barista-guides/${Date.now()}-${randomUUID()}.webp`;
    await saveMediaAsset({ assetPath, fileName: 'staff-guide.webp', mimeType: 'image/webp', content });
    return { image_url: assetPath };
  });

  app.post('/v1/admin/barista-guides', { preHandler: authenticateAdminRequest }, async (request, reply) => {
    requireAnyAdminRole(request, ['super_admin', 'operations_admin']);
    const payload = guideSchema.parse(request.body);
    if (payload.menu_item_id) {
      const [menuRows] = await mysqlPool.query<RowDataPacket[]>(`SELECT id FROM menu_items WHERE id = :menuItemId LIMIT 1`, { menuItemId: payload.menu_item_id });
      if (!menuRows.length) throw new ApiError(404, 'menu_item_not_found', 'The selected menu item was not found.');
    }
    const [result] = await mysqlPool.execute<ResultSetHeader>(
      `INSERT INTO barista_sop_guides (tenant_id, guide_type, menu_item_id, guide_title, image_url, sort_order, is_active, created_by_admin_user_id)
       VALUES (:tenantId, :guideType, :menuItemId, :guideTitle, :imageUrl, :sortOrder, :isActive, :adminUserId)`,
      { tenantId: request.adminAuth.tenantId, guideType: payload.guide_type, menuItemId: payload.menu_item_id ?? null, guideTitle: payload.guide_title ?? null, imageUrl: payload.image_url, sortOrder: payload.sort_order, isActive: payload.is_active ? 1 : 0, adminUserId: request.adminAuth.adminUserId }
    );
    return reply.code(201).send({ id: result.insertId });
  });

  app.delete('/v1/admin/barista-guides/:guideId', { preHandler: authenticateAdminRequest }, async (request, reply) => {
    requireAnyAdminRole(request, ['super_admin', 'operations_admin']);
    const guideId = z.coerce.number().int().positive().parse((request.params as { guideId: string }).guideId);
    const [result] = await mysqlPool.execute<ResultSetHeader>('DELETE FROM barista_sop_guides WHERE id = :guideId AND tenant_id = :tenantId', { guideId, tenantId: request.adminAuth.tenantId });
    if (!result.affectedRows) throw new ApiError(404, 'guide_not_found', 'The guide was not found.');
    return reply.code(204).send();
  });

  app.get('/v1/barista/marketing-drinks/catalog', { preHandler: authenticateAdminRequest }, async (request) => {
    assertStaffAccess(request);
    const storeId = await resolveAttendanceStoreId(request);
    const [rows] = await mysqlPool.query<RowDataPacket[]>(
      `SELECT item.id, item.name, item.image_url, item.base_price_rm
         FROM menu_items item
         JOIN menu_categories category ON category.id = item.category_id
         JOIN menu_item_tenants tenant_item
           ON tenant_item.menu_item_id = item.id AND tenant_item.tenant_id = :tenantId
         LEFT JOIN menu_item_store_availability availability
           ON availability.menu_item_id = item.id AND availability.store_id = :storeId
        WHERE item.is_active = 1 AND category.is_active = 1
          AND category.product_kind_code = 'drink'
          AND COALESCE(availability.is_available, 1) = 1
        ORDER BY category.sort_order, item.sort_order, item.name`,
      { tenantId: request.adminAuth.tenantId, storeId }
    );
    return { drinks: rows.map((row) => ({ id: Number(row.id), name: row.name, image_url: row.image_url, base_price_rm: Number(row.base_price_rm) })) };
  });

  app.get('/v1/barista/marketing-drinks', { preHandler: authenticateAdminRequest }, async (request) => {
    assertStaffAccess(request);
    const storeId = await resolveAttendanceStoreId(request);
    const [rows] = await mysqlPool.query<RowDataPacket[]>(
      `SELECT mdu.id, mdu.usage_ref, mdu.purpose_code, mdu.campaign_name,
              mdu.reason_note, mdu.status, mdu.posted_at, barista.name AS barista_name,
              item.menu_item_id, item.menu_item_name_snapshot, item.quantity
         FROM marketing_drink_usages mdu
         JOIN baristas barista ON barista.id = mdu.barista_id
         JOIN marketing_drink_usage_items item ON item.usage_id = mdu.id
        WHERE mdu.tenant_id = :tenantId AND mdu.store_id = :storeId
          AND DATE(CONVERT_TZ(mdu.posted_at, '+00:00', '+08:00')) = :today
        ORDER BY mdu.posted_at DESC, mdu.id DESC, item.id`,
      { tenantId: request.adminAuth.tenantId, storeId, today: malaysiaDate() }
    );
    const usages = new Map<number, Record<string, unknown>>();
    for (const row of rows) {
      const id = Number(row.id);
      const usage = usages.get(id) ?? {
        id, usage_ref: row.usage_ref, purpose_code: row.purpose_code,
        campaign_name: row.campaign_name, reason_note: row.reason_note,
        status: row.status, posted_at: new Date(row.posted_at).toISOString(),
        barista_name: row.barista_name, items: []
      };
      (usage.items as Array<Record<string, unknown>>).push({
        menu_item_id: Number(row.menu_item_id), name: row.menu_item_name_snapshot, quantity: Number(row.quantity)
      });
      usages.set(id, usage);
    }
    return { usages: [...usages.values()] };
  });

  app.post('/v1/barista/marketing-drinks', {
    preHandler: authenticateAdminRequest,
    config: { rateLimit: { max: 20, timeWindow: '15 minutes' } }
  }, async (request, reply) => {
    assertStaffAccess(request);
    const payload = marketingDrinkUsageSchema.parse(request.body);
    const storeId = await resolveAttendanceStoreId(request);
    const connection = await mysqlPool.getConnection();
    try {
      await connection.beginTransaction();
      const [existing] = await connection.query<RowDataPacket[]>(
        `SELECT id, usage_ref FROM marketing_drink_usages
          WHERE tenant_id = :tenantId AND idempotency_key = :idempotencyKey LIMIT 1 FOR UPDATE`,
        { tenantId: request.adminAuth.tenantId, idempotencyKey: payload.idempotency_key }
      );
      if (existing[0]) {
        await connection.commit();
        return reply.send({ id: Number(existing[0].id), usage_ref: existing[0].usage_ref, unchanged: true });
      }
      const [baristas] = await connection.query<RowDataPacket[]>(
        `SELECT b.id, b.name, b.pin_hash
           FROM baristas b
           JOIN barista_attendance attendance ON attendance.barista_id = b.id
          WHERE b.id = :baristaId AND b.tenant_code = :tenantCode AND b.is_active = 1
            AND attendance.tenant_id = :tenantId AND attendance.store_id = :storeId
            AND attendance.clocked_out_at IS NULL
          LIMIT 1 FOR UPDATE`,
        { baristaId: payload.barista_id, tenantCode: request.adminAuth.tenantCode, tenantId: request.adminAuth.tenantId, storeId }
      );
      const barista = baristas[0];
      if (!barista?.pin_hash || !(await verifyPassword(payload.pin, barista.pin_hash))) {
        throw new ApiError(401, 'invalid_barista_pin', 'The selected barista or PIN is not valid.');
      }
      const itemIds = payload.items.map((item) => item.menu_item_id);
      const itemPlaceholders = itemIds.map(() => '?').join(',');
      const [menuItems] = await connection.query<RowDataPacket[]>(
        `SELECT item.id, item.name, item.base_price_rm
           FROM menu_items item
           JOIN menu_categories category ON category.id = item.category_id
           JOIN menu_item_tenants tenant_item ON tenant_item.menu_item_id = item.id AND tenant_item.tenant_id = ?
           LEFT JOIN menu_item_store_availability availability ON availability.menu_item_id = item.id AND availability.store_id = ?
          WHERE item.id IN (${itemPlaceholders}) AND item.is_active = 1 AND category.is_active = 1
            AND category.product_kind_code = 'drink' AND COALESCE(availability.is_available, 1) = 1
          FOR UPDATE`,
        [request.adminAuth.tenantId, storeId, ...itemIds]
      );
      if (menuItems.length !== itemIds.length) throw new ApiError(409, 'marketing_drink_unavailable', 'One or more selected drinks are no longer available at this outlet.');
      const usageRef = `MKT-${malaysiaDate().replaceAll('-', '')}-${randomUUID().slice(0, 8).toUpperCase()}`;
      const [result] = await connection.execute<ResultSetHeader>(
        `INSERT INTO marketing_drink_usages
           (usage_ref, tenant_id, store_id, barista_id, recorded_by_admin_user_id,
            idempotency_key, purpose_code, campaign_name, reason_note, posted_at)
         VALUES (:usageRef, :tenantId, :storeId, :baristaId, :adminUserId,
                 :idempotencyKey, :purposeCode, :campaignName, :reasonNote, UTC_TIMESTAMP())`,
        { usageRef, tenantId: request.adminAuth.tenantId, storeId, baristaId: payload.barista_id,
          adminUserId: request.adminAuth.adminUserId, idempotencyKey: payload.idempotency_key,
          purposeCode: payload.purpose_code, campaignName: payload.campaign_name || null, reasonNote: payload.reason_note }
      );
      const usageId = Number(result.insertId);
      const menuById = new Map(menuItems.map((row) => [Number(row.id), row]));
      for (const item of payload.items) {
        const menu = menuById.get(item.menu_item_id)!;
        await connection.execute(
          `INSERT INTO marketing_drink_usage_items
             (usage_id, menu_item_id, menu_item_name_snapshot, quantity, unit_price_rm_snapshot)
           VALUES (:usageId, :menuItemId, :name, :quantity, :price)`,
          { usageId, menuItemId: item.menu_item_id, name: menu.name, quantity: item.quantity, price: menu.base_price_rm }
        );
      }
      const inventoryResult = await tryConsumeMarketingDrinkInventory(connection, {
        tenantId: request.adminAuth.tenantId, storeId, usageId,
        selections: payload.items.map((item) => ({ menuItemId: item.menu_item_id, quantity: item.quantity })),
        adminUserId: request.adminAuth.adminUserId
      });
      await connection.execute(
        `INSERT INTO admin_audit_logs
           (admin_user_id, effective_roles_json, action_code, target_type, target_id, after_json, ip_address, user_agent, created_at)
         VALUES (:adminUserId, :roles, 'marketing_drink_recorded', 'marketing_drink_usage', :usageId,
                 :afterJson, :ipAddress, :userAgent, UTC_TIMESTAMP())`,
        { adminUserId: request.adminAuth.adminUserId, roles: JSON.stringify(request.adminAuth.roles), usageId,
          afterJson: JSON.stringify({ usage_ref: usageRef, store_id: storeId, barista_id: payload.barista_id, purpose_code: payload.purpose_code, items: payload.items, inventory: inventoryResult }),
          ipAddress: request.ip, userAgent: request.headers['user-agent'] ?? null }
      );
      await connection.commit();
      return reply.code(201).send({
        id: usageId, usage_ref: usageRef, purpose_code: payload.purpose_code,
        campaign_name: payload.campaign_name || null, reason_note: payload.reason_note,
        barista_name: barista.name, posted_at: new Date().toISOString(),
        items: payload.items.map((item) => ({ name: menuById.get(item.menu_item_id)!.name, quantity: item.quantity }))
      });
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  });

  app.get('/v1/admin/marketing-drink-usages', { preHandler: authenticateAdminRequest }, async (request) => {
    requireAnyAdminRole(request, ['super_admin', 'operations_admin', 'marketing_admin']);
    const query = marketingReportQuerySchema.parse(request.query);
    const from = query.from ?? `${malaysiaDate().slice(0, 8)}01`;
    const to = query.to ?? malaysiaDate();
    if (from > to || new Date(`${to}T00:00:00Z`).getTime() - new Date(`${from}T00:00:00Z`).getTime() > 366 * 86400000) {
      throw new ApiError(400, 'invalid_report_range', 'Choose a report range of up to 366 days.');
    }
    const [rows] = await mysqlPool.query<RowDataPacket[]>(
      `SELECT mdu.id, mdu.usage_ref, mdu.store_id, store.name AS store_name,
              mdu.purpose_code, mdu.campaign_name, mdu.reason_note, mdu.status,
              mdu.posted_at, mdu.reversed_at, barista.name AS barista_name,
              item.menu_item_name_snapshot, item.quantity,
              COALESCE(inventory.total_cost_rm, 0) AS inventory_cost_rm
         FROM marketing_drink_usages mdu
         JOIN stores store ON store.id = mdu.store_id
         JOIN baristas barista ON barista.id = mdu.barista_id
         JOIN marketing_drink_usage_items item ON item.usage_id = mdu.id
         LEFT JOIN (
           SELECT usage_id, SUM(total_cost_rm) AS total_cost_rm
             FROM marketing_drink_inventory_lines GROUP BY usage_id
         ) inventory ON inventory.usage_id = mdu.id
        WHERE mdu.tenant_id = :tenantId
          AND DATE(CONVERT_TZ(mdu.posted_at, '+00:00', '+08:00')) BETWEEN :fromDate AND :toDate
          AND (:storeId IS NULL OR mdu.store_id = :storeId)
          AND (:purposeCode IS NULL OR mdu.purpose_code = :purposeCode)
        ORDER BY mdu.posted_at DESC, mdu.id DESC, item.id`,
      { tenantId: request.adminAuth.tenantId, fromDate: from, toDate: to, storeId: query.store_id ?? null, purposeCode: query.purpose_code ?? null }
    );
    return { usages: rows };
  });

  app.post('/v1/admin/marketing-drink-usages/:usageId/reverse', { preHandler: authenticateAdminRequest }, async (request, reply) => {
    requireAnyAdminRole(request, ['super_admin', 'operations_admin']);
    const usageId = z.coerce.number().int().positive().parse((request.params as { usageId: string }).usageId);
    const reason = z.object({ reason: z.string().trim().min(3).max(500) }).parse(request.body).reason;
    const connection = await mysqlPool.getConnection();
    try {
      await connection.beginTransaction();
      const [usages] = await connection.query<RowDataPacket[]>(
        `SELECT id, status FROM marketing_drink_usages WHERE id = :usageId AND tenant_id = :tenantId LIMIT 1 FOR UPDATE`,
        { usageId, tenantId: request.adminAuth.tenantId }
      );
      if (!usages[0]) throw new ApiError(404, 'marketing_usage_not_found', 'The complimentary usage record was not found.');
      if (usages[0].status !== 'posted') throw new ApiError(409, 'marketing_usage_not_reversible', 'This usage has already been reversed.');
      await reverseMarketingDrinkInventory(connection, { tenantId: request.adminAuth.tenantId, usageId, adminUserId: request.adminAuth.adminUserId });
      await connection.execute(
        `UPDATE marketing_drink_usages SET status = 'reversed', reversed_at = UTC_TIMESTAMP(),
                reversed_by_admin_user_id = :adminUserId, reversal_reason = :reason
          WHERE id = :usageId`,
        { usageId, adminUserId: request.adminAuth.adminUserId, reason }
      );
      await connection.execute(
        `INSERT INTO admin_audit_logs
           (admin_user_id, effective_roles_json, action_code, target_type, target_id, after_json, ip_address, user_agent, created_at)
         VALUES (:adminUserId, :roles, 'marketing_drink_reversed', 'marketing_drink_usage', :usageId,
                 :afterJson, :ipAddress, :userAgent, UTC_TIMESTAMP())`,
        { adminUserId: request.adminAuth.adminUserId, roles: JSON.stringify(request.adminAuth.roles), usageId,
          afterJson: JSON.stringify({ reason }), ipAddress: request.ip, userAgent: request.headers['user-agent'] ?? null }
      );
      await connection.commit();
      return reply.send({ reversed: true });
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  });
}

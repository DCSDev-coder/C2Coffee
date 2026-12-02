import type { PoolConnection, RowDataPacket } from 'mysql2/promise';
import { ApiError } from '../http/errors.js';

export const PAYMENT_NOTICE_METHODS = ['fpx', 'duitnow_qr', 'ewallet', 'card'] as const;
export type PaymentNoticeMethod = (typeof PAYMENT_NOTICE_METHODS)[number];

const VALID_METHODS = new Set<string>(PAYMENT_NOTICE_METHODS);

export function parsePaymentNoticeMethods(value: unknown): PaymentNoticeMethod[] {
  let raw = value;
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is PaymentNoticeMethod =>
    typeof item === 'string' && VALID_METHODS.has(item),
  );
}

/**
 * Returns payment method keys that are currently inside an active maintenance
 * window (`starts_at <= UTC_TIMESTAMP() < ends_at`) for the customer's tenant.
 */
export async function loadActiveMaintenancePaymentMethodsForUser(
  connection: PoolConnection,
  userId: number,
): Promise<Set<PaymentNoticeMethod>> {
  const [rows] = await connection.query<Array<RowDataPacket & { payment_methods_json: unknown }>>(
    `SELECT psn.payment_methods_json
     FROM payment_service_notices psn
     JOIN customer_tenant_memberships ctm
       ON ctm.tenant_id = psn.tenant_id AND ctm.user_id = :userId
     WHERE psn.status = 'active'
       AND psn.starts_at <= UTC_TIMESTAMP()
       AND psn.ends_at > UTC_TIMESTAMP()`,
    { userId },
  );

  const blocked = new Set<PaymentNoticeMethod>();
  for (const row of rows) {
    for (const method of parsePaymentNoticeMethods(row.payment_methods_json)) {
      blocked.add(method);
    }
  }
  return blocked;
}

export async function assertPaymentMethodNotUnderMaintenance(
  connection: PoolConnection,
  userId: number,
  paymentMethod: string,
): Promise<void> {
  const maintenanceMethods = await loadActiveMaintenancePaymentMethodsForUser(connection, userId);
  if (maintenanceMethods.has(paymentMethod as PaymentNoticeMethod)) {
    throw new ApiError(
      409,
      'payment_method_under_maintenance',
      'This payment method is currently under scheduled maintenance. Please choose another payment method.',
    );
  }
}

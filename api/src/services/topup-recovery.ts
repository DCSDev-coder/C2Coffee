import crypto from 'node:crypto';
import { getUtcConnection } from '../db/mysql.js';
import type { RowDataPacket } from 'mysql2/promise';

/** Serialize against settlement. Never erase the provider mapping or paid state. */
export async function detachTopUpForRetry(topupRef: string, userId: number, purchaseId: string) {
  const connection = await getUtcConnection();
  try {
    await connection.beginTransaction();
    const [rows] = await connection.execute<Array<RowDataPacket & { id: number; payment_id: number; status: string; payment_status: string }>>(
      `SELECT tt.id, p.id AS payment_id, tt.status, p.status AS payment_status
       FROM payments p JOIN token_topups tt ON tt.id = p.topup_id
       WHERE tt.topup_ref = :topupRef AND tt.user_id = :userId
         AND p.provider = 'chip' AND p.provider_bill_id = :purchaseId LIMIT 1 FOR UPDATE`,
      { topupRef, userId, purchaseId }
    );
    const row = rows[0];
    if (!row || row.status !== 'pending_payment' || !['pending', 'authorized'].includes(row.payment_status)) {
      await connection.commit();
      return false;
    }
    await connection.execute(
      `INSERT INTO payment_events (payment_id, provider_event_id, event_type, event_payload_hash, processed_at, process_result, created_at)
       VALUES (:paymentId, :eventId, 'chip_topup_recovery', :hash, UTC_TIMESTAMP(), 'watching', UTC_TIMESTAMP())`,
      { paymentId: row.payment_id, eventId: `chip:topup:recovery:${row.payment_id}`, hash: crypto.createHash('sha256').update(purchaseId).digest('hex') }
    );
    await connection.execute(`UPDATE payments SET status = 'cancelled', provider_checked_at = UTC_TIMESTAMP() WHERE id = :paymentId`, { paymentId: row.payment_id });
    await connection.execute(`UPDATE token_topups SET status = 'cancelled' WHERE id = :topupId`, { topupId: row.id });
    await connection.execute(
      `UPDATE token_wallet_cap_reservations SET status = 'released', release_reason = 'customer_retry_unresolved', released_at = UTC_TIMESTAMP()
       WHERE topup_id = :topupId AND status = 'active'`, { topupId: row.id }
    );
    await connection.commit();
    return true;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally { connection.release(); }
}

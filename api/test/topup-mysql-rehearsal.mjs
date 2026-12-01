// Explicit opt-in real-MySQL fixture rehearsal. Never starts the API server.
import assert from 'node:assert/strict';
import mysql from 'mysql2/promise';

const host = process.env.TOPUP_TEST_HOST;
if (!/^c2-topup-mysql-[a-f0-9]{8}$/.test(host ?? '') || !process.env.TOPUP_TEST_PASSWORD) {
  throw new Error('Requires the dedicated c2-topup-mysql-XXXXXXXX container and test password');
}
Object.assign(process.env, {
  NODE_ENV: 'test', PUBLIC_API_BASE_URL: 'https://example.test/v1',
  DB_HOST: 'localhost', DB_USER: 'test', DB_NAME: 'test',
  TOPUP_GATEWAY_ENABLED: 'false', TOPUP_GATEWAY_BASE_URL: 'https://chip.example.test/api/v1/',
  ACCESS_TOKEN_SECRET: 'test-access-secret-12345678901234567890',
  REFRESH_TOKEN_SECRET: 'test-refresh-secret-1234567890123456789', FCM_DELIVERY_ENABLED: 'false'
});
const pool = mysql.createPool({ host, user: 'root', password: process.env.TOPUP_TEST_PASSWORD,
  database: 'topup_recovery_test', namedPlaceholders: true, timezone: 'Z', connectionLimit: 8 });
const { mysqlPool } = await import('../dist/db/mysql.js');
const { env } = await import('../dist/config/env.js');
// The runtime keeps its production TLS connector. Only this test process routes
// calls to an isolated fixture database on the private test network.
mysqlPool.getConnection = pool.getConnection.bind(pool);
mysqlPool.query = pool.query.bind(pool);
mysqlPool.execute = pool.execute.bind(pool);
const { detachTopUpForRetry } = await import('../dist/services/topup-recovery.js');
const { settleChipTopUpPurchase } = await import('../dist/services/chip-topup-settlement.js');
const { runChipTopUpReconciliationSweep } = await import('../dist/services/chip-topup-reconciliation.js');
const one = async sql => (await pool.query(sql))[0][0];
const purchase = (id, status = 'paid') => ({ id: `purchase-${id}`, reference: `TOP-TEST-${id}`,
  brand_id: env.TOPUP_GATEWAY_BRAND_ID, status, purchase: { total: 2000, currency: 'MYR' } });
async function fixture(id, userId = id) {
  await pool.execute(`INSERT IGNORE INTO token_accounts VALUES (?,100,500,UTC_TIMESTAMP())`, [userId]);
  await pool.execute(`INSERT INTO token_topups VALUES (?,? ,?,20,20,'pending_payment',NULL,UTC_TIMESTAMP(),DATE_ADD(UTC_TIMESTAMP(), INTERVAL 15 MINUTE))`, [id,userId,`TOP-TEST-${id}`]);
  await pool.execute(`INSERT INTO payments VALUES (?,?,'chip',?,'pending',NULL,NULL,NULL,UTC_TIMESTAMP())`, [id,id,`purchase-${id}`]);
  await pool.execute(`INSERT INTO token_wallet_cap_reservations VALUES (?,?,?,20,'active',NULL,NULL,NULL,DATE_ADD(UTC_TIMESTAMP(), INTERVAL 15 MINUTE))`, [id,id,userId]);
}
let originalFetch = globalThis.fetch;
try {
  const [tables] = await pool.query('SHOW TABLES');
  assert.equal(tables.length, 0, 'Fixture database must be empty; script never clears existing data');
  const definitions = [
    `token_accounts (user_id BIGINT PRIMARY KEY, balance_available INT, balance_cap INT, updated_at DATETIME)`,
    `token_topups (id BIGINT PRIMARY KEY, user_id BIGINT, topup_ref VARCHAR(50) UNIQUE, token_amount INT, rm_amount DECIMAL(10,2), status VARCHAR(40), paid_at DATETIME, created_at DATETIME, expires_at DATETIME)`,
    `payments (id BIGINT PRIMARY KEY, topup_id BIGINT, provider VARCHAR(20), provider_bill_id VARCHAR(100) UNIQUE, status VARCHAR(40), paid_at DATETIME, failed_at DATETIME, provider_checked_at DATETIME, created_at DATETIME)`,
    `token_wallet_cap_reservations (id BIGINT PRIMARY KEY, topup_id BIGINT UNIQUE, user_id BIGINT, token_amount INT, status VARCHAR(40), release_reason VARCHAR(100), released_at DATETIME, consumed_at DATETIME, expires_at DATETIME)`,
    `payment_events (id BIGINT AUTO_INCREMENT PRIMARY KEY, payment_id BIGINT, provider_event_id VARCHAR(255) UNIQUE, event_type VARCHAR(100), event_payload_hash CHAR(64), processed_at DATETIME, process_result VARCHAR(100), created_at DATETIME, INDEX(payment_id))`,
    `notifications (id BIGINT AUTO_INCREMENT PRIMARY KEY, user_id BIGINT, type VARCHAR(100), title TEXT, body TEXT, data_json JSON, delivery_key VARCHAR(255) UNIQUE, sent_at DATETIME, read_at DATETIME, created_at DATETIME)`,
    `token_ledger (id BIGINT AUTO_INCREMENT PRIMARY KEY, user_id BIGINT, token_lot_id BIGINT, direction VARCHAR(20), source_type VARCHAR(50), source_id BIGINT, amount INT, balance_after INT, remarks TEXT, created_at DATETIME)`,
    `voucher_templates (id BIGINT PRIMARY KEY, tenant_id BIGINT, name VARCHAR(100), eligible_scope_json JSON, valid_until DATETIME, expires_in_days INT, total_quantity INT, limit_per_user INT, is_active INT)`,
    `customer_tenant_memberships (user_id BIGINT, tenant_id BIGINT, is_employee INT)`,
    `user_vouchers (id BIGINT PRIMARY KEY, user_id BIGINT, status VARCHAR(40), issued_by_type VARCHAR(30), issued_reason VARCHAR(255), revoked_at DATETIME)`
  ];
  for (const definition of definitions) await pool.query(`CREATE TABLE ${definition} ENGINE=InnoDB`);
  console.log('PASS: isolated InnoDB fixture created; API and scheduled jobs not started');

  await fixture(1);
  const retries = await Promise.allSettled(Array.from({length: 6}, () => detachTopUpForRetry('TOP-TEST-1',1,'purchase-1')));
  assert.ok(retries.every(r => r.status === 'fulfilled'), JSON.stringify(retries));
  assert.equal(retries.filter(r => r.value === true).length,1);
  assert.equal((await one('SELECT COUNT(*) n FROM payment_events WHERE payment_id=1')).n,1);
  assert.equal((await one('SELECT status FROM token_wallet_cap_reservations WHERE id=1')).status,'released');
  console.log('PASS: six simultaneous retries produce one watch and release capacity once');

  await fixture(2,1);
  await settleChipTopUpPurchase('purchase-2',purchase(2));
  assert.equal((await one('SELECT balance_available b FROM token_accounts WHERE user_id=1')).b,120);
  const late = await Promise.allSettled(Array.from({length: 4}, (_, i) => settleChipTopUpPurchase('purchase-1',purchase(1),{eventSource:`race-${i}`})));
  assert.ok(late.every(r => r.status === 'fulfilled'),JSON.stringify(late));
  assert.equal((await one('SELECT balance_available b FROM token_accounts WHERE user_id=1')).b,120);
  assert.equal((await one("SELECT COUNT(*) n FROM token_ledger WHERE user_id=1 AND direction='credit'")).n,1);
  assert.equal((await one("SELECT COUNT(*) n FROM notifications WHERE delivery_key='token_topup_review:1:late_payment'")).n,1);
  assert.equal((await one('SELECT status FROM token_topups WHERE id=1')).status,'refund_needs_review');
  console.log('PASS: replacement credits once; concurrent late callbacks create one review, no extra tokens');

  await settleChipTopUpPurchase('purchase-1',purchase(1,'refunded'));
  await settleChipTopUpPurchase('purchase-1',purchase(1,'refunded'));
  assert.equal((await one('SELECT balance_available b FROM token_accounts WHERE user_id=1')).b,120);
  assert.equal((await one('SELECT status FROM payments WHERE id=1')).status,'refunded');
  console.log('PASS: refunding original twice never debits replacement tokens');

  await fixture(3);
  // Hold real payment locks while another connection starts recovery.
  const blocker = await pool.getConnection();
  await blocker.beginTransaction();
  await blocker.query('SELECT * FROM payments WHERE id=3 FOR UPDATE');
  const waiting = detachTopUpForRetry('TOP-TEST-3',3,'purchase-3');
  await blocker.query("UPDATE payments SET status='paid' WHERE id=3");
  await blocker.query("UPDATE token_topups SET status='paid' WHERE id=3");
  await blocker.commit(); blocker.release();
  assert.equal(await waiting,false);
  assert.equal((await one('SELECT COUNT(*) n FROM payment_events WHERE payment_id=3')).n,0);
  console.log('PASS: paid transaction winning real locks prevents recovery overwriting paid state');

  await fixture(4);
  await detachTopUpForRetry('TOP-TEST-4',4,'purchase-4');
  await pool.query('UPDATE payments SET provider_checked_at=DATE_SUB(UTC_TIMESTAMP(),INTERVAL 2 MINUTE) WHERE id=4');
  env.TOPUP_GATEWAY_ENABLED=true; env.TOPUP_GATEWAY_PROVIDER='chip';
  globalThis.fetch=async url => {
    const id=Number(String(url).match(/purchase-(\d+)/)?.[1]);
    return new Response(JSON.stringify(purchase(id)),{status:200});
  };
  const sweep=await runChipTopUpReconciliationSweep(100);
  assert.equal(sweep.failed,0);
  assert.equal((await one('SELECT status FROM token_topups WHERE id=4')).status,'refund_needs_review');
  assert.equal((await one('SELECT balance_available b FROM token_accounts WHERE user_id=4')).b,100);
  console.log('PASS: real SQL reconciliation finds watched attempt after missed callback');
  console.log('ALL REAL MYSQL REHEARSAL CHECKS PASSED (CHIP responses simulated)');
} finally {
  globalThis.fetch=originalFetch;
  await pool.end();
}

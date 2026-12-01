import assert from 'node:assert/strict';
import test from 'node:test';
process.env.NODE_ENV = 'test';
process.env.PUBLIC_API_BASE_URL = 'https://example.test/v1';
process.env.DB_HOST = 'localhost';
process.env.DB_USER = 'test';
process.env.DB_NAME = 'test';
process.env.ACCESS_TOKEN_SECRET = 'test-access-secret-12345678901234567890';
process.env.REFRESH_TOKEN_SECRET = 'test-refresh-secret-1234567890123456789';
const { mysqlPool } = await import('../dist/db/mysql.js');
const { env } = await import('../dist/config/env.js');
const { detachTopUpForRetry } = await import('../dist/services/topup-recovery.js');
const { settleChipTopUpPurchase } = await import('../dist/services/chip-topup-settlement.js');

async function withConnection(row, run, fail = '') {
  const original = mysqlPool.getConnection;
  const writes = [];
  const state = { committed: false, rolledBack: false, released: false };
  mysqlPool.getConnection = async () => ({
    query: async () => [[]], beginTransaction: async () => {},
    execute: async (sql, params) => {
      if (sql.includes('SELECT p.id AS payment_id')) return [[row]];
      if (sql.includes('SELECT tt.id')) return [row ? [row] : []];
      if (sql.includes('SELECT id FROM payment_events')) return [sql.includes('event_type') ? [{ id: 9 }] : []];
      if (fail && sql.includes(fail)) throw new Error('simulated write failure');
      writes.push({ sql, params });
      return [{ affectedRows: 1, insertId: 1 }];
    },
    commit: async () => { state.committed = true; },
    rollback: async () => { state.rolledBack = true; },
    release: () => { state.released = true; }
  });
  try { await run(writes, state); } finally { mysqlPool.getConnection = original; }
}
const pending = { id: 1, payment_id: 2, status: 'pending_payment', payment_status: 'pending' };
test('retry atomically retains provider mapping, records watch, and releases capacity', async () => {
  await withConnection(pending, async (writes, state) => {
    assert.equal(await detachTopUpForRetry('TOP-test', 3, 'purchase'), true);
    assert.equal(state.committed, true);
    assert.ok(writes.some(w => w.sql.includes("'watching'")));
    assert.ok(writes.some(w => w.sql.includes("status = 'released'")));
    assert.ok(writes.every(w => !w.sql.includes('provider_bill_id = NULL')));
  });
});
test('settlement winning the race prevents retry from overwriting paid state', async () => {
  await withConnection({ ...pending, status: 'paid', payment_status: 'paid' }, async writes => {
    assert.equal(await detachTopUpForRetry('TOP-test', 3, 'purchase'), false);
    assert.equal(writes.length, 0);
  });
});
test('repeated retry is idempotent and cross-user lookup does not detach', async () => {
  for (const row of [{ ...pending, status: 'cancelled', payment_status: 'cancelled' }, null]) {
    await withConnection(row, async writes => {
      assert.equal(await detachTopUpForRetry('TOP-test', 3, 'purchase'), false);
      assert.equal(writes.length, 0);
    });
  }
});
test('write failure rolls back recovery and releases connection', async () => {
  await withConnection(pending, async (_, state) => {
    await assert.rejects(detachTopUpForRetry('TOP-test', 3, 'purchase'));
    assert.equal(state.rolledBack, true);
    assert.equal(state.committed, false);
    assert.equal(state.released, true);
  }, 'UPDATE token_topups');
});
test('late paid callback or scheduled reconciliation enters review without wallet credit', async () => {
  for (const eventSource of ['callback', 'scheduled_reconcile']) {
    await withConnection({ payment_id: 2, payment_status: 'cancelled', topup_id: 1, user_id: 3, topup_ref: 'TOP-test', rm_amount: '20.00' }, async writes => {
      const result = await settleChipTopUpPurchase('purchase', { id: 'purchase', brand_id: env.TOPUP_GATEWAY_BRAND_ID, status: 'paid', purchase: { total: 2000, currency: 'MYR' } }, { eventSource });
      assert.equal(result.needs_review, true);
      assert.equal(result.credited, false);
      assert.ok(writes.some(w => w.sql.includes('late_payment_review')));
      assert.ok(writes.every(w => !w.sql.includes('token_ledger') && !w.sql.includes('UPDATE token_accounts')));
    });
  }
});
test('duplicate late-paid event never credits or creates another notification', async () => {
  await withConnection({ payment_id: 2, payment_status: 'paid', topup_id: 1, user_id: 3, rm_amount: '20.00' }, async writes => {
    await settleChipTopUpPurchase('purchase', { id: 'purchase', brand_id: env.TOPUP_GATEWAY_BRAND_ID, status: 'paid', purchase: { total: 2000, currency: 'MYR' } });
    assert.equal(writes.length, 0);
  });
});

test('missed callback sweep selects watched attempts and sends authoritative paid state to settlement', async () => {
  const { runChipTopUpReconciliationSweep } = await import('../dist/services/chip-topup-reconciliation.js');
  const original = { query: mysqlPool.query, execute: mysqlPool.execute, fetch: globalThis.fetch,
    enabled: env.TOPUP_GATEWAY_ENABLED, provider: env.TOPUP_GATEWAY_PROVIDER };
  let selection = '';
  env.TOPUP_GATEWAY_ENABLED = true;
  env.TOPUP_GATEWAY_PROVIDER = 'chip';
  mysqlPool.query = async sql => { selection = sql; return [[{ payment_id: 2, provider_bill_id: 'purchase', expires_at: null }]]; };
  mysqlPool.execute = async () => [{ affectedRows: 1 }];
  globalThis.fetch = async () => new Response(JSON.stringify({ id: 'purchase', brand_id: env.TOPUP_GATEWAY_BRAND_ID, status: 'paid', purchase: { total: 2000, currency: 'MYR' } }), { status: 200 });
  try {
    await withConnection({ payment_id: 2, payment_status: 'cancelled', topup_id: 1, user_id: 3, topup_ref: 'TOP-test', rm_amount: '20.00' }, async writes => {
      const result = await runChipTopUpReconciliationSweep();
      assert.equal(result.settled, 1);
      assert.match(selection, /process_result = 'watching'/);
      assert.ok(writes.some(w => w.sql.includes('late_payment_review')));
      assert.ok(writes.every(w => !w.sql.includes('token_ledger')));
    });
  } finally {
    mysqlPool.query = original.query; mysqlPool.execute = original.execute; globalThis.fetch = original.fetch;
    env.TOPUP_GATEWAY_ENABLED = original.enabled; env.TOPUP_GATEWAY_PROVIDER = original.provider;
  }
});

test('Start New Payment route unlocks a replacement after CHIP cancel 400; unknown and unavailable states stay blocked', async () => {
  const { registerTopUpRoutes } = await import('../dist/http/routes/topups.js');
  const routes = new Map();
  const app = Object.fromEntries(['get', 'post'].map(method => [method, (path, options, handler) => routes.set(`${method} ${path}`, handler)]));
  await registerTopUpRoutes(app);
  const handler = routes.get('post /v1/topups/:topupRef/prepare-new-payment');
  const original = { query: mysqlPool.query, execute: mysqlPool.execute, fetch: globalThis.fetch,
    enabled: env.TOPUP_GATEWAY_ENABLED, provider: env.TOPUP_GATEWAY_PROVIDER };
  env.TOPUP_GATEWAY_ENABLED = true; env.TOPUP_GATEWAY_PROVIDER = 'chip';
  mysqlPool.query = async () => [[]]; // maintenance disabled
  try {
    for (const providerStatus of ['pending_execute', 'unknown', 'unavailable']) {
      let loads = 0;
      mysqlPool.execute = async () => [[{ id: 1, topup_ref: 'TOP-test', provider_bill_id: 'purchase',
        status: loads++ ? 'cancelled' : 'pending_payment' }]];
      let cancelCalls = 0;
      globalThis.fetch = async url => {
        if (String(url).includes('/cancel/')) { cancelCalls++; return new Response('{}', { status: 400 }); }
        return new Response(JSON.stringify({ id: 'purchase', status: providerStatus }), { status: providerStatus === 'unavailable' ? 503 : 200 });
      };
      await withConnection(pending, async writes => {
        const request = { auth: { userId: 3 }, params: { topupRef: 'TOP-test' }, log: { warn() {} } };
        if (providerStatus === 'pending_execute') {
          assert.deepEqual(await handler(request), { topup_ref: 'TOP-test', status: 'cancelled', can_start_new_topup: true });
          assert.equal(cancelCalls, 1);
          assert.ok(writes.some(w => w.sql.includes('chip_topup_recovery')));
        } else {
          await assert.rejects(handler(request));
          assert.equal(writes.length, 0);
        }
      });
    }
  } finally {
    mysqlPool.query = original.query; mysqlPool.execute = original.execute; globalThis.fetch = original.fetch;
    env.TOPUP_GATEWAY_ENABLED = original.enabled; env.TOPUP_GATEWAY_PROVIDER = original.provider;
  }
});

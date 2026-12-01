import assert from 'node:assert/strict';
import test from 'node:test';

process.env.NODE_ENV = 'test';
process.env.PUBLIC_API_BASE_URL = 'https://example.test/v1';
process.env.DB_HOST = 'localhost';
process.env.DB_USER = 'test';
process.env.DB_NAME = 'test';
process.env.ACCESS_TOKEN_SECRET = 'test-access-secret-12345678901234567890';
process.env.REFRESH_TOKEN_SECRET = 'test-refresh-secret-1234567890123456789';

const { registerAdminMobilePriceRoutes } = await import('../dist/http/routes/admin-mobile-prices.js');
const { mysqlPool } = await import('../dist/db/mysql.js');
const routes = new Map();
const app = Object.fromEntries(['get', 'post', 'put'].map(method => [method, (path, _options, handler) => routes.set(`${method} ${path}`, handler)]));
await registerAdminMobilePriceRoutes(app);
const handler = routes.get('post /v1/admin/mobile-price-schedules/batch');
const base = { name: 'Lunch', store_id: 3, days: [1], start_minute: 660, end_minute: 720,
  start_date: null, end_date: null, is_active: true };
const item = (id, rm, tokens) => ({ ...base, menu_item_id: id, price_rm: rm, price_tokens: tokens });
const request = schedules => ({ method: 'POST', adminAuth: { roles: ['super_admin'], tenantId: 1, adminUserId: 2 },
  body: { schedules }, ip: '127.0.0.1', headers: {} });
const reply = { code(status) { assert.equal(status, 201); return this; }, send(body) { return body; } };

function fakeConnection(conflictItem = null, failInsertItem = null) {
  const state = { pending: [], committed: [], rolledBack: false, released: false };
  const connection = {
    async beginTransaction() {},
    async query(sql, params) {
      if (sql.includes('FROM stores')) return [[{ id: 3 }]];
      if (sql.includes('FROM menu_item_tenants')) return [[{ menu_item_id: params.itemId }]];
      if (sql.includes('FROM mobile_price_schedules')) return [params.itemId === conflictItem ? [{ id: 10, weekday_mask: 1, start_minute: 660, end_minute: 720, start_date: null, end_date: null }] : []];
      throw new Error(`Unexpected query: ${sql}`);
    },
    async execute(sql, params) {
      if (sql.includes('INSERT INTO mobile_price_schedules')) {
        if (params.itemId === failInsertItem) throw new Error('simulated insert failure');
        state.pending.push({ id: state.pending.length + 101, item: params.itemId, rm: params.priceRm, tokens: params.priceTokens });
        return [{ insertId: state.pending.at(-1).id }];
      }
      if (sql.includes('INSERT INTO admin_audit_logs')) return [{ affectedRows: 1 }];
      throw new Error(`Unexpected execution: ${sql}`);
    },
    async commit() { state.committed = [...state.pending]; },
    async rollback() { state.rolledBack = true; state.pending = []; },
    release() { state.released = true; }
  };
  return { connection, state };
}

test('batch creates separate prices and commits all schedules together', async () => {
  const { connection, state } = fakeConnection();
  const original = mysqlPool.getConnection;
  mysqlPool.getConnection = async () => connection;
  try {
    const result = await handler(request([item(98, 8, 8), item(94, 6.5, 7)]), reply);
    assert.deepEqual(result.ids, [101, 102]);
    assert.deepEqual(state.committed.map(({ item: id, rm, tokens }) => [id, rm, tokens]), [[98,8,8],[94,6.5,7]]);
    assert.equal(state.released, true);
  } finally { mysqlPool.getConnection = original; }
});

test('overlap or insertion failure rolls back the complete batch', async () => {
  for (const [conflict, failure] of [[94, null], [null, 94]]) {
    const { connection, state } = fakeConnection(conflict, failure);
    const original = mysqlPool.getConnection;
    mysqlPool.getConnection = async () => connection;
    try {
      await assert.rejects(handler(request([item(98, 8, 8), item(94, 6, 7)]), reply));
      assert.equal(state.rolledBack, true);
      assert.deepEqual(state.committed, []);
      assert.equal(state.released, true);
    } finally { mysqlPool.getConnection = original; }
  }
});

test('batch rejects duplicate items and different outlets before opening a transaction', async () => {
  await assert.rejects(handler(request([item(98, 8, 8), item(98, 7, 7)]), reply));
  await assert.rejects(handler(request([item(98, 8, 8), { ...item(94, 6, 7), store_id: 4 }]), reply));
});

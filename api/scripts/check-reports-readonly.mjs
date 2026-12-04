// Run from api/ after npm run build. No server, jobs, or migrations are started.
import assert from 'node:assert/strict';
import { mysqlPool } from '../dist/db/mysql.js';
import { registerAdminOrdersRoutes } from '../dist/http/routes/admin-orders.js';
import { registerAdminMenuRoutes } from '../dist/http/routes/admin-menu.js';

const connection = await mysqlPool.getConnection();
const release = connection.release.bind(connection);
const handlers = new Map();
const wanted = new Set(['/v1/admin/finance/overview', '/v1/admin/finance/audit-ledger', '/v1/admin/reports/products']);
const app = new Proxy({}, { get: (_, method) => method === 'get'
  ? (path, options, handler) => { if (wanted.has(path)) handlers.set(path, handler); }
  : () => {} });
const cents = (value) => Math.round(Number(value || 0) * 100);
const moneyEqual = (actual, expected, label) => assert.ok(Math.abs(cents(actual) - cents(expected)) <= 1, `${label}: ${actual} != ${expected}`);
const sum = (rows, key) => rows.reduce((total, row) => total + Number(row[key] || 0), 0);

try {
  await connection.query('SET TRANSACTION READ ONLY');
  await connection.beginTransaction();
  const [tenants] = await connection.query("SELECT id, code FROM admin_tenants WHERE code = 'c2coffee'");
  assert.equal(tenants.length, 1);
  const tenant = tenants[0];
  const [stores] = await connection.query('SELECT id FROM stores WHERE tenant_id = ? ORDER BY id', [tenant.id]);
  assert.ok(stores.length);
  // Registration captures GET handlers only. Authentication is bypassed solely
  // in this local harness; tenant/role checks inside each handler still run.
  mysqlPool.query = connection.query.bind(connection);
  mysqlPool.getConnection = async () => connection;
  connection.release = () => {};
  await registerAdminOrdersRoutes(app);
  await registerAdminMenuRoutes(app);
  const adminAuth = { tenantId: tenant.id, tenantCode: tenant.code, roles: ['super_admin'], isBaristaOnly: false };
  const invoke = (path, query) => handlers.get(path)({ adminAuth, query }, { send: (value) => value });
  const cases = [
    ['all', {}],
    ['november', { month: '2026-11' }],
    ['november-range', { from_date: '2026-11-01', to_date: '2026-11-30' }],
    ['single-day', { from_date: '2026-11-30', to_date: '2026-11-30' }],
    ['empty-period', { from_date: '2000-01-01', to_date: '2000-01-02' }],
    ['outlet', { store_id: stores[0].id, month: '2026-11' }],
    ['outlet-range', { store_id: stores[0].id, from_date: '2026-11-01', to_date: '2026-11-30' }],
    ['no-outlet-records', { store_id: 2147483647, month: '2026-11' }]
  ];
  const snapshots = new Map();
  for (const [name, query] of cases) {
    const finance = await invoke('/v1/admin/finance/overview', query);
    const products = await invoke('/v1/admin/reports/products', query);
    const ledger = await invoke('/v1/admin/finance/audit-ledger', { ...query, limit: 100 });
    const s = finance.summary;
    assert.equal(finance.zeroTokenOrders.length, s.zeroChargeOrders, `${name} zero-token count`);
    moneyEqual(sum(finance.zeroTokenOrders, 'orderPriceReferenceRm'), s.zeroChargeOrderValueRm, `${name} zero-token price reference`);
    assert.ok(finance.zeroTokenOrders.every((row) => row.tokensCharged === 0 && row.amountChargedRm === 0 && Array.isArray(row.items)));
    assert.ok(finance.zeroTokenOrders.filter((row) => row.metadataSource === 'linked_voucher').every((row) => row.voucherRecordId && row.reasonType === 'voucher' && row.voucherDiscountTokens === null));
    moneyEqual(s.totalRevenueRm, s.directPaymentOrderValueRm + s.personalTokenOrderValueRm + s.allowanceOrderValueRm + s.zeroChargeOrderValueRm, `${name} funding split`);
    moneyEqual(s.salesExcludingAllowanceRm, s.directPaymentOrderValueRm + s.personalTokenOrderValueRm, `${name} customer subtotal`);
    moneyEqual(s.totalRefundAmountRm, sum(finance.refundBreakdown, 'amountRm'), `${name} refund total`);
    assert.equal(s.totalRefundTokens, sum(finance.refundBreakdown, 'tokenAmount'));
    moneyEqual(s.totalRevenueRm, sum(finance.monthlyRevenue, 'revenueRm'), `${name} monthly sales`);
    moneyEqual(s.totalRefundAmountRm, sum(finance.monthlyRevenue, 'refundRm'), `${name} monthly refunds`);
    for (const key of ['totalUnitsSold', 'customerUnitsSold', 'employeeUnitsSold']) {
      const rowKey = key === 'totalUnitsSold' ? 'quantitySold' : key;
      assert.equal(products.summary[key], sum(products.products, rowKey), `${name} ${key}`);
    }
    for (const [key, rowKey] of [['totalRevenueRm', 'revenueRm'], ['customerRevenueRm', 'customerRevenueRm'], ['employeeRevenueRm', 'employeeRevenueRm']]) {
      moneyEqual(products.summary[key], sum(products.products, rowKey), `${name} product ${key}`);
    }
    for (const row of products.products) {
      assert.equal(row.quantitySold, row.customerUnitsSold + row.employeeUnitsSold, `${name} item units`);
      moneyEqual(row.revenueRm, row.customerRevenueRm + row.employeeRevenueRm, `${name} item RM`);
    }
    assert.ok(Array.isArray(ledger.entries));
    snapshots.set(name, { finance, products });
    console.log(JSON.stringify({ case: name, sales: s.totalRevenueRm, noChargeValue: s.zeroChargeOrderValueRm, zeroTokenRows: finance.zeroTokenOrders.length, linkedVoucherRows: finance.zeroTokenOrders.filter((row) => row.metadataSource === 'linked_voucher').length, missingSourceRows: finance.zeroTokenOrders.filter((row) => row.reasonType === 'unrecorded').length, refunds: s.totalRefundAmountRm, refundRows: finance.refundBreakdown.length, productUnits: products.summary.totalUnitsSold, passed: true }));
  }
  for (const [month, range] of [['november', 'november-range'], ['outlet', 'outlet-range']]) {
    assert.deepEqual(snapshots.get(month).finance.summary, snapshots.get(range).finance.summary);
    assert.deepEqual(snapshots.get(month).products.products, snapshots.get(range).products.products);
  }
  for (const query of [{ from_date: '2026-11-01' }, { from_date: '2026-11-30', to_date: '2026-11-01' }, { month: '2026-13' }, { month: '2026-11', from_date: '2026-11-01', to_date: '2026-11-30' }]) {
    for (const path of wanted) await assert.rejects(() => invoke(path, query));
  }
  console.log('PASS: 8 filter scenarios, month/range equivalence, detail and summary totals, and invalid filter rejection. Read-only transaction rolled back.');
} finally {
  await connection.rollback();
  release();
  await mysqlPool.end();
}

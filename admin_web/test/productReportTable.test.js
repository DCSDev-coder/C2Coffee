import test from 'node:test';
import assert from 'node:assert/strict';
import { filterProductRows, totalProductRows, productPeriodRange } from '../src/utils/productReportTable.js';

const rows = [
  { name: 'Latte', category: 'Coffee', subcategory: 'Drinks', isActive: true, customerUnitsSold: 2, employeeUnitsSold: 1, quantitySold: 3, customerRevenueRm: 19.8, employeeRevenueRm: 9.9, revenueRm: 29.7 },
  { name: 'Mocha', category: 'Coffee', subcategory: 'Drinks', isActive: false, customerUnitsSold: 1, employeeUnitsSold: 0, quantitySold: 1, customerRevenueRm: 13.9, employeeRevenueRm: 0, revenueRm: 13.9 },
  { name: 'Cake', category: 'Dessert', subcategory: 'Food', isActive: true, quantitySold: 0 }
];
test('product filters compose without changing the source rows', () => {
  assert.deepEqual(filterProductRows(rows, { search: 'LAT', category: 'Coffee', subcategory: 'Drinks', status: 'active', sales: 'sold' }), [rows[0]]);
  assert.deepEqual(filterProductRows(rows, { status: 'inactive' }), [rows[1]]);
  assert.deepEqual(filterProductRows(rows, { sales: 'unsold' }), [rows[2]]);
  assert.deepEqual(filterProductRows(rows, { category: 'Coffee', subcategory: 'Food' }), []);
  assert.equal(rows.length, 3);
});
test('totals include every matching row, independently of pagination', () => {
  const filtered = filterProductRows(rows, { category: 'Coffee' });
  assert.deepEqual(totalProductRows(filtered), { customerUnitsSold: 3, employeeUnitsSold: 1, quantitySold: 4, customerRevenueRm: 33.7, employeeRevenueRm: 9.9, revenueRm: 43.6 });
  assert.equal(totalProductRows(filtered.slice(0, 1)).quantitySold, 3);
  assert.equal(totalProductRows([]).revenueRm, 0);
});
test('date shortcuts use Malaysia dates across UTC day and year boundaries', () => {
  const now = new Date('2026-12-31T18:00:00Z');
  assert.deepEqual(productPeriodRange('today', now), { fromDate: '2027-01-01', toDate: '2027-01-01' });
  assert.deepEqual(productPeriodRange('yesterday', now), { fromDate: '2026-12-31', toDate: '2026-12-31' });
  assert.deepEqual(productPeriodRange('this_week', now), { fromDate: '2026-12-27', toDate: '2027-01-01' });
  assert.deepEqual(productPeriodRange('this_month', now), { fromDate: '2027-01-01', toDate: '2027-01-01' });
  assert.equal(productPeriodRange('all', now), null);
});

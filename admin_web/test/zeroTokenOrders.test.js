import test from 'node:test';
import assert from 'node:assert/strict';
import { filterZeroTokenOrders, zeroTokenReasonLabel, voucherDiscountSummary, voucherDiscountValue } from '../src/utils/zeroTokenOrders.js';

const rows = [
  { orderRef: 'NEW', customer: 'Customer A', reasonType: 'voucher', metadataSource: 'order_snapshot', voucherName: 'Welcome to C2', voucherCode: 'VCH-1023', createdAt: '2026-12-03T00:00:00Z' },
  { orderRef: 'OLD', customer: 'Customer B', reasonType: 'voucher', metadataSource: 'linked_voucher', voucherName: 'Welcome to C2', voucherCode: 'VCH-1023', voucherIssueReason: 'Qualifying top-up 22', createdAt: '2026-11-11T00:00:00Z', items: [{ name: 'Latte', quantity: 1 }] },
  { orderRef: 'UNKNOWN', reasonType: 'unrecorded', metadataSource: 'unrecorded', createdAt: '2026-11-10T00:00:00Z' }
];
test('voucher details prioritise missing and legacy records without changing the input', () => {
  assert.deepEqual(filterZeroTokenOrders(rows).map((row) => row.orderRef), ['UNKNOWN', 'OLD', 'NEW']);
  assert.equal(rows[0].orderRef, 'NEW');
  assert.deepEqual(filterZeroTokenOrders(rows, 'linked'), [rows[1]]);
  assert.equal(filterZeroTokenOrders(rows, 'voucher').length, 2);
  assert.deepEqual(filterZeroTokenOrders(rows, 'unrecorded'), [rows[2]]);
});
test('search supports voucher code, top-up origin, products and empty results', () => {
  assert.equal(filterZeroTokenOrders(rows, '', 'vch-1023').length, 2);
  assert.deepEqual(filterZeroTokenOrders(rows, 'linked', 'top-up 22'), [rows[1]]);
  assert.deepEqual(filterZeroTokenOrders(rows, '', 'LATTE'), [rows[1]]);
  assert.deepEqual(filterZeroTokenOrders(rows, 'unrecorded', 'LATTE'), []);
  assert.deepEqual(filterZeroTokenOrders([], 'linked'), []);
});
test('unknown origins are not presented as confirmed vouchers', () => {
  assert.equal(zeroTokenReasonLabel(rows[2]), 'No recorded reason');
  assert.equal(zeroTokenReasonLabel(rows[1]), 'Voucher: Welcome to C2');
  assert.equal(zeroTokenReasonLabel({ reasonType: 'gift_card' }), 'Token gift card used');
});
test('discount total excludes missing and non-voucher amounts and tracks incomplete records', () => {
  assert.deepEqual(voucherDiscountSummary([
    { reasonType: 'voucher', voucherDiscountTokens: 12 },
    { reasonType: 'voucher', voucherDiscountTokens: null },
    { reasonType: 'gift_card', voucherDiscountTokens: 8 },
    { reasonType: 'voucher', voucherDiscountTokens: 13 }
  ]), { recordedTotal: 25, estimatedTotal: 0, recorded: 2, estimated: 0, missing: 2 });
  assert.deepEqual(voucherDiscountSummary([]), { recordedTotal: 0, estimatedTotal: 0, recorded: 0, estimated: 0, missing: 0 });
});
test('only eligible older single-drink vouchers use the saved order price as an estimate', () => {
  const old = { reasonType: 'voucher', metadataSource: 'linked_voucher', voucherMode: 'free_drink', orderPriceReferenceRm: 12.50, voucherDiscountTokens: null, items: [{ quantity: 1 }] };
  assert.deepEqual(voucherDiscountValue(old), { value: 12.5, source: 'estimated' });
  assert.deepEqual(voucherDiscountValue({ ...old, voucherDiscountTokens: 13 }), { value: 13, source: 'recorded' });
  assert.equal(voucherDiscountValue({ ...old, items: [{ quantity: 2 }] }).source, 'unknown');
  assert.equal(voucherDiscountValue({ ...old, giftCardTokens: 1 }).source, 'unknown');
  assert.equal(voucherDiscountValue({ ...old, orderPriceReferenceRm: null }).source, 'unknown');
  assert.deepEqual(voucherDiscountSummary([old, { ...old, voucherDiscountTokens: 13 }]), { recordedTotal: 13, estimatedTotal: 12.5, recorded: 1, estimated: 1, missing: 0 });
});

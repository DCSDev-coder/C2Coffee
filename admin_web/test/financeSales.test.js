import test from 'node:test';
import assert from 'node:assert/strict';
import { financeSalesAmounts, dailyFinanceSalesRm } from '../src/utils/financeSales.js';

test('November sales use token charges at RM1, not item-price equivalents', () => {
  const values = financeSalesAmounts({ directPaymentOrderValueRm: 4567.15, personalTokensUsed: 1431, allowanceTokensUsed: 3670, personalTokenOrderValueRm: 1854.63, allowanceOrderValueRm: 3942.41, zeroChargeOrderValueRm: 426.70, totalRevenueRm: 10790.89 });
  assert.deepEqual(values, { directRm: 4567.15, personalRm: 1431, allowanceRm: 3670, customerRm: 5998.15, totalRm: 9668.15, noChargeRm: 0 });
});
test('zero charges and missing data contribute no sales, regardless of item prices', () => {
  assert.equal(financeSalesAmounts({ totalRevenueRm: 482.3, zeroChargeOrderValueRm: 482.3 }).totalRm, 0);
  assert.equal(financeSalesAmounts().totalRm, 0);
});
test('daily totals combine direct money and all charged tokens without deducting reference-price refunds', () => {
  const days = [{ directRevenueRm: '10.15', tokensCharged: '13', grossRevenueRm: 27.9, refundRm: 13.9 }, { directRevenueRm: 20, tokensCharged: 7 }];
  assert.equal(dailyFinanceSalesRm(days[0]), 23.15);
  assert.equal(days.reduce((s, row) => s + dailyFinanceSalesRm(row), 0), 50.15);
  assert.equal(dailyFinanceSalesRm(), 0);
});

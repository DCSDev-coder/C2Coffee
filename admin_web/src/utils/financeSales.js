// Business rule: one C2 Credit token (personal or allowance) represents RM 1.
// Item-price references from the API are deliberately not used as sales here.
export function financeSalesAmounts(summary = {}) {
  const directRm = Number(summary.directPaymentOrderValueRm || 0);
  const personalRm = Number(summary.personalTokensUsed || 0);
  const allowanceRm = Number(summary.allowanceTokensUsed || 0);
  return {
    directRm,
    personalRm,
    allowanceRm,
    customerRm: (Math.round(directRm * 100) + personalRm * 100) / 100,
    totalRm: (Math.round(directRm * 100) + personalRm * 100 + allowanceRm * 100) / 100,
    noChargeRm: 0
  };
}

export function dailyFinanceSalesRm(day = {}) {
  return (Math.round(Number(day.directRevenueRm || 0) * 100) + Number(day.tokensCharged || 0) * 100) / 100;
}

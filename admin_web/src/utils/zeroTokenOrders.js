export function filterZeroTokenOrders(rows, reason = '', search = '') {
  const term = search.trim().toLowerCase();
  const priority = (row) => row.reasonType === 'unrecorded' ? 0 : row.metadataSource === 'linked_voucher' ? 1 : 2;
  return rows.filter((row) => (!reason || (reason === 'linked' ? row.metadataSource === 'linked_voucher' : row.reasonType === reason))
    && (!term || [row.orderRef, row.customer, row.storeName, row.voucherName, row.voucherCode, row.voucherIssueReason, ...(row.items || []).map((item) => item.name)].some((value) => String(value || '').toLowerCase().includes(term))))
    .sort((a, b) => priority(a) - priority(b)
      || new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
}

export function zeroTokenReasonLabel(row) {
  if (row.reasonType === 'voucher') return row.voucherName ? `Voucher: ${row.voucherName}` : 'Voucher applied';
  if (row.reasonType === 'gift_card') return 'Token gift card used';
  return 'No recorded reason';
}

export function voucherDiscountValue(row) {
  const recorded = Number(row.voucherDiscountTokens);
  if (row.reasonType === 'voucher' && row.voucherDiscountTokens != null && Number.isFinite(recorded) && recorded >= 0) return { value: recorded, source: 'recorded' };
  const price = Number(row.orderPriceReferenceRm);
  if (row.reasonType === 'voucher' && row.metadataSource === 'linked_voucher' && row.voucherMode === 'free_drink' && Number(row.giftCardTokens || 0) === 0 && row.items?.length === 1 && Number(row.items[0].quantity) === 1 && row.orderPriceReferenceRm != null && Number.isFinite(price) && price > 0) return { value: price, source: 'estimated' };
  return { value: null, source: 'unknown' };
}

export function voucherDiscountSummary(rows) {
  return rows.reduce((result, row) => {
    const discount = voucherDiscountValue(row);
    if (discount.source === 'recorded') { result.recordedTotal += discount.value; result.recorded += 1; }
    else if (discount.source === 'estimated') { result.estimatedTotal += discount.value; result.estimated += 1; }
    else result.missing += 1;
    return result;
  }, { recordedTotal: 0, estimatedTotal: 0, recorded: 0, estimated: 0, missing: 0 });
}

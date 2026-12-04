export function filterProductRows(products, { search = '', category = '', subcategory = '', status = '', sales = '' } = {}) {
  const term = search.trim().toLowerCase();
  return products.filter((row) => (
    (!term || [row.name, row.category, row.subcategory, row.productKind].some((value) => String(value ?? '').toLowerCase().includes(term)))
    && (!category || row.category === category)
    && (!subcategory || row.subcategory === subcategory)
    && (!status || Boolean(row.isActive) === (status === 'active'))
    && (!sales || (sales === 'sold' ? Number(row.quantitySold || 0) > 0 : Number(row.quantitySold || 0) === 0))
  ));
}

export function totalProductRows(rows) {
  const units = ['customerUnitsSold', 'employeeUnitsSold', 'quantitySold'];
  const money = ['customerRevenueRm', 'employeeRevenueRm', 'revenueRm'];
  const totals = Object.fromEntries([...units, ...money].map((key) => [key, 0]));
  for (const row of rows) {
    for (const key of units) totals[key] += Number(row[key] || 0);
    for (const key of money) totals[key] += Math.round(Number(row[key] || 0) * 100);
  }
  for (const key of money) totals[key] /= 100;
  return totals;
}

export function productPeriodRange(period, now = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Kuala_Lumpur', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now).map(({ type, value }) => [type, value]));
  const today = new Date(`${parts.year}-${parts.month}-${parts.day}T00:00:00Z`);
  const start = new Date(today);
  const end = new Date(today);
  if (period === 'yesterday') { start.setUTCDate(start.getUTCDate() - 1); end.setUTCDate(end.getUTCDate() - 1); }
  else if (period === 'this_week') start.setUTCDate(start.getUTCDate() - start.getUTCDay());
  else if (period === 'this_month') start.setUTCDate(1);
  else if (period === 'this_year') start.setUTCMonth(0, 1);
  else if (period !== 'today') return null;
  return { fromDate: start.toISOString().slice(0, 10), toDate: end.toISOString().slice(0, 10) };
}

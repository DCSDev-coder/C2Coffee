import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ChevronDown,
  ChevronUp,
  Download,
  RefreshCw,
  ReceiptText,
  ShoppingCart
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis
} from 'recharts';
import { exportReportSections } from '../utils/exportToCSV';
import { loadAdminFinanceAuditLedger, loadAdminFinanceOverview } from '../lib/adminApi';
import { formatPaymentLabel, formatReportMoney, formatReportTokens } from '../utils/reporting';
import OutletFilter from './OutletFilter';
import InfoTooltip from './InfoTooltip';
import { financeSalesAmounts, dailyFinanceSalesRm } from '../utils/financeSales';
import { filterZeroTokenOrders, zeroTokenReasonLabel, voucherDiscountSummary, voucherDiscountValue } from '../utils/zeroTokenOrders';

const REFRESH_INTERVAL_MS = 60_000;

const formatMonthLabel = (monthKey) => {
  if (!monthKey || !/^\d{4}-\d{2}$/.test(monthKey)) return 'All months';
  const [year, month] = monthKey.split('-').map(Number);
  return new Intl.DateTimeFormat('en-US', {
    month: 'long',
    year: 'numeric',
    timeZone: 'Asia/Kuala_Lumpur'
  }).format(new Date(Date.UTC(year, month - 1, 1)));
};

const EMPTY_OVERVIEW = {
  summary: {
    totalRevenueRm: 0,
    directPaymentOrderValueRm: 0,
    directOrders: 0,
    tokenOrders: 0,
    tokenOrderValueRm: 0,
    personalTokenOrders: 0,
    personalTokensUsed: 0,
    personalTokenOrderValueRm: 0,
    allowanceOrders: 0,
    allowanceTokensUsed: 0,
    allowanceOrderValueRm: 0,
    zeroChargeOrders: 0,
    zeroChargeOrderValueRm: 0,
    salesExcludingAllowanceRm: 0,
    totalTokensCharged: 0,
    totalRefundAmountRm: 0,
    totalRefundTokens: 0,
    netTokens: 0,
    netRevenueRm: 0,
    totalOrders: 0,
    qualifyingOrders: 0,
    activeOrders: 0,
    completedOrders: 0,
    refundedOrders: 0,
    averageOrderValueRm: 0
  },
  monthlyRevenue: [],
  dailySales: [],
  statusBreakdown: [],
  topUpMethodBreakdown: [],
  paymentMethodBreakdown: [],
  tokenMovementBreakdown: [],
  subsidySummary: { issuedTokens: 0, consumedTokens: 0, remainingIssuedTokens: 0, movementCount: 0 },
  recentTransactions: []
};

const topUpMethodLabel = (method) => {
  switch (method) {
    case 'fpx':
      return 'FPX Online Banking';
    case 'duitnow_qr':
      return 'DuitNow QR';
    case 'ewallet':
      return 'Online Payment';
    case 'touch_n_go':
      return 'Touch n Go online payment (legacy)';
    case 'card':
      return 'Credit or debit card';
    case 'bank_transfer':
      return 'Online banking (legacy)';
    case 'not_recorded':
      return 'Not recorded';
    default:
      return formatPaymentLabel(method);
  }
};

const StatCard = ({ title, value, subtitle, badge, icon: Icon, iconBg, info, onValueClick, expanded }) => {
  const displayBadge = badge || subtitle;
  const bg = iconBg || 'bg-[#2E5E58]/10 text-[#2E5E58]';
  return (
    <div className="bg-white p-3.5 sm:p-5 rounded-2xl border border-gray-200/80 shadow-xs flex flex-col justify-between min-w-0 card-reveal hover-lift cursor-default transition-all">
      <div className="flex items-center justify-between gap-1.5 sm:gap-2">
        <div className="flex items-center gap-1 min-w-0">
          <h2 className="text-gray-500 text-[10px] sm:text-[11px] font-bold uppercase tracking-wider whitespace-normal">{title}</h2>
          {info && <InfoTooltip content={info} title={title} placement="top" />}
        </div>
        <div className={`w-7 h-7 sm:w-8 sm:h-8 rounded-lg flex items-center justify-center shrink-0 ${bg}`}>
          <Icon size={15} strokeWidth={2.2} />
        </div>
      </div>
      <div className="mt-2.5 sm:mt-3 flex flex-col gap-1.5">
        <p className="text-xl sm:text-2xl font-extrabold text-gray-900 tracking-tight tabular-nums">{onValueClick ? <button type="button" onClick={onValueClick} aria-expanded={expanded} aria-controls="finance-refund-details" className="text-[#1F5A4D] underline underline-offset-4 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-4" aria-label="View refunds included in this total">{value}</button> : value}</p>
        {displayBadge && (
          <div className="flex">
            <span className="text-[9px] sm:text-[10px] font-semibold px-1.5 sm:px-2 py-0.5 rounded-md bg-gray-100 text-gray-600 whitespace-normal max-w-full">
              {displayBadge}
            </span>
          </div>
        )}
      </div>
    </div>
  );
};

function SortableHeader({ label, columnKey, currentKey, direction, onSort, info, className = "" }) {
  const isSorted = currentKey === columnKey;
  return (
    <th className={`px-6 py-4 font-bold text-[11px] text-gray-500 uppercase tracking-wider whitespace-nowrap ${className}`}>
      <div className={`flex items-center gap-1.5 ${className.includes('text-right') ? 'justify-end' : className.includes('text-center') ? 'justify-center' : ''}`}>
        <button
          type="button"
          onClick={() => onSort(columnKey)}
          className={`group inline-flex items-center gap-1.5 hover:text-[#1E433A] cursor-pointer focus:outline-none transition-colors select-none ${
            isSorted ? "text-[#1E433A] font-bold" : ""
          }`}
          title={`Sort by ${label} ${isSorted && direction === "asc" ? "(Descending)" : "(Ascending)"}`}
        >
          <span>{label}</span>
          <span className="inline-flex items-center">
            {isSorted ? (
              direction === "asc" ? (
                <ArrowUp size={13} className="text-[#1E433A]" strokeWidth={2.5} />
              ) : (
                <ArrowDown size={13} className="text-[#1E433A]" strokeWidth={2.5} />
              )
            ) : (
              <ArrowUpDown size={12} className="text-gray-300 group-hover:text-gray-500 transition-colors" />
            )}
          </span>
        </button>
        {info && <InfoTooltip content={info} title={label} />}
      </div>
    </th>
  );
}

const Finance = ({ setCurrentPage }) => {
  const [overview, setOverview] = useState(EMPTY_OVERVIEW);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [lastUpdatedAt, setLastUpdatedAt] = useState(null);
  const [selectedStoreId, setSelectedStoreId] = useState(null);
  const [selectedMonth, setSelectedMonth] = useState('');
  const [fromInput, setFromInput] = useState('');
  const [toInput, setToInput] = useState('');
  const [dateRange, setDateRange] = useState(null);
  const [transactionSortKey, setTransactionSortKey] = useState('dateTime');
  const [transactionSortDirection, setTransactionSortDirection] = useState('desc');
  const [auditEntries, setAuditEntries] = useState([]);
  const [showRefundBreakdown, setShowRefundBreakdown] = useState(false);
  const [showZeroTokenOrders, setShowZeroTokenOrders] = useState(false);
  const [zeroTokenReason, setZeroTokenReason] = useState('');
  const [zeroTokenSearch, setZeroTokenSearch] = useState('');
  const [refreshVersion, setRefreshVersion] = useState(0);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setOverview((previous) => ({ ...EMPTY_OVERVIEW, availableMonths: previous.availableMonths || [] }));
    setAuditEntries([]);

    const loadOverview = async () => {
      try {
        setError('');
        const nextOverview = await loadAdminFinanceOverview({ storeId: selectedStoreId, month: selectedMonth || null, ...dateRange });
        if (!active) return;
        setOverview((previous) => nextOverview ? { ...nextOverview, availableMonths: [...new Set([...(previous.availableMonths || []), ...(nextOverview.availableMonths || [])])].sort().reverse() } : EMPTY_OVERVIEW);
        setLastUpdatedAt(new Date());
      } catch (err) {
        if (!active) return;
        setError(err instanceof Error ? err.message : 'Unable to load finance data.');
      } finally {
        if (active) {
          setLoading(false);
        }
      }
    };

    void loadOverview();
    const timer = window.setInterval(() => {
      void loadOverview();
    }, REFRESH_INTERVAL_MS);

    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [selectedStoreId, selectedMonth, dateRange, refreshVersion]);

  useEffect(() => {
    let active = true;
    const loadLedger = () => loadAdminFinanceAuditLedger({ storeId: selectedStoreId, month: selectedMonth || null, ...dateRange, limit: 100 })
      .then((response) => {
        if (active) setAuditEntries(Array.isArray(response?.entries) ? response.entries : []);
      })
      .catch(() => {
        if (active) setAuditEntries([]);
      });
    void loadLedger();
    const timer = window.setInterval(() => void loadLedger(), REFRESH_INTERVAL_MS);
    return () => { active = false; window.clearInterval(timer); };
  }, [selectedStoreId, selectedMonth, dateRange, refreshVersion]);

  const summary = overview.summary || EMPTY_OVERVIEW.summary;
  const sales = financeSalesAmounts(summary);
  const hasZeroTokenDetails = Array.isArray(overview.zeroTokenOrders);
  const zeroTokenOrders = hasZeroTokenDetails ? overview.zeroTokenOrders : [];
  const visibleZeroTokenOrders = filterZeroTokenOrders(zeroTokenOrders, zeroTokenReason, zeroTokenSearch);
  const voucherDiscount = voucherDiscountSummary(visibleZeroTokenOrders);
  const unrecordedZeroTokenCount = zeroTokenOrders.filter((row) => row.reasonType === 'unrecorded').length;
  const linkedZeroTokenCount = zeroTokenOrders.filter((row) => row.metadataSource === 'linked_voucher').length;
  const refundBreakdown = Array.isArray(overview.refundBreakdown) ? overview.refundBreakdown : [];
  const hasRefundBreakdown = Array.isArray(overview.refundBreakdown);
  const hasZeroChargeBreakdown = summary.zeroChargeOrderValueRm != null && summary.zeroChargeOrders != null;
  const unallocatedSalesRm = Number(summary.totalTokensCharged || 0) - sales.personalRm - sales.allowanceRm;
  const monthlyRevenue = Array.isArray(overview.monthlyRevenue) ? overview.monthlyRevenue : [];
  const dailySales = Array.isArray(overview.dailySales) ? overview.dailySales : [];
  const topUpMethodBreakdown = Array.isArray(overview.topUpMethodBreakdown) ? overview.topUpMethodBreakdown : [];
  const paymentMethodBreakdown = Array.isArray(overview.paymentMethodBreakdown) ? overview.paymentMethodBreakdown : [];
  const tokenMovementBreakdown = Array.isArray(overview.tokenMovementBreakdown) ? overview.tokenMovementBreakdown : [];
  const subsidySummary = overview.subsidySummary || EMPTY_OVERVIEW.subsidySummary;
  const recentTransactions = useMemo(
    () => (Array.isArray(overview.recentTransactions) ? overview.recentTransactions : []),
    [overview.recentTransactions]
  );
  const totalPaidTopUps = topUpMethodBreakdown.reduce((total, entry) => total + Number(entry.count || 0), 0);
  const mostUsedTopUpMethod = topUpMethodBreakdown.find((entry) => entry.method !== 'not_recorded') || null;

  const exportRows = [
    ['Date', 'Time', 'Type', 'Description', 'Outlet', 'RM Amount', 'Token Amount', 'Status', 'Payment'],
    ...recentTransactions.map((transaction) => [
        `"${transaction.date}"`,
        `"${transaction.time}"`,
        `"${transaction.type}"`,
        `"${transaction.description}"`,
        `"${transaction.storeName || ''}"`,
        Number(transaction.amountRm || 0).toFixed(2),
        Number(transaction.amountTokens || 0).toFixed(0),
        `"${transaction.status}"`,
        `"${transaction.paymentMode || ''}"`
    ])
  ];

  const handleExport = () => {
    exportReportSections([
      {
        title: 'Finance summary',
        headers: ['Metric', 'Value'],
        rows: [
          ['Total sales at RM1 per token (RM)', sales.totalRm],
          ['Customer sales (RM)', sales.customerRm],
          ['Sales breakdown difference requiring review (RM)', unallocatedSalesRm],
          ['Zero-token orders (RM)', sales.noChargeRm],
          ['Zero-token orders (count)', summary.zeroChargeOrders || 0],
          ['Direct payment sales (RM)', summary.directPaymentOrderValueRm || 0],
          ['Direct customer orders', summary.directOrders || 0],
          ['Personal C2 Credit tokens used', summary.personalTokensUsed || 0],
          ['Personal C2 Credit orders', summary.personalTokenOrders || 0],
          ['Personal C2 Credit sales (RM)', sales.personalRm],
          ['Company allowance tokens used', summary.allowanceTokensUsed || 0],
          ['Company allowance orders', summary.allowanceOrders || 0],
          ['Company allowance sales (RM)', sales.allowanceRm],
          ['Order-price reference, not sales (RM)', summary.totalRevenueRm || 0],
          ['Refunded order-price reference, not money returned (RM)', summary.totalRefundAmountRm || 0],
          ['Report explanation', 'Sales = direct RM plus tokens charged at RM1 each. Zero-charge orders contribute RM0. Refund order prices are a separate reference and must not be subtracted from these sales. Top-ups are separate.'],
          ['Tokens charged', summary.totalTokensCharged || 0],
          ['Refund tokens', summary.totalRefundTokens || 0],
          ['Qualifying orders', summary.qualifyingOrders ?? summary.totalOrders ?? 0],
          ['Company allowance issued (ledger)', subsidySummary.issuedTokens || 0],
          ['Company allowance consumed (ledger)', subsidySummary.consumedTokens || 0],
          ['Recorded active allowance balance (current tenant-wide snapshot)', subsidySummary.recordedActiveBalanceTokens ?? 'Unavailable']
        ].map(([metric, value]) => [metric, typeof value === 'number' && metric.includes('(RM)') ? value.toFixed(2) : value])
      },
      { title: 'Recent transactions', headers: exportRows[0], rows: exportRows.slice(1) },
      {
        title: 'Monthly order-price references (not RM1-per-token sales)',
        headers: ['Month', 'Order-price reference RM', 'Refunded order-price reference RM', 'Order-price reference less refunds RM', 'Orders', 'Tokens charged'],
        rows: monthlyRevenue.map((entry) => [entry.month, entry.revenueRm, entry.refundRm, entry.netRm, entry.orders, entry.tokensCharged])
      },
      {
        title: 'Daily sales',
        headers: ['Date', 'Sales at RM1 per token RM', 'Direct payment sales RM', 'Credit sales at RM1 per token RM', 'Tokens charged', 'Refunded order-price reference RM', 'Recorded refund tokens', 'Orders'],
        rows: dailySales.map((entry) => [entry.date, dailyFinanceSalesRm(entry), entry.directRevenueRm, entry.tokensCharged, entry.tokensCharged, entry.refundRm, entry.refundTokens, entry.orders])
      },
      {
        title: 'Top-up methods',
        headers: ['Method', 'Count', 'Amount RM', 'Token amount'],
        rows: topUpMethodBreakdown.map((entry) => [entry.method, entry.count, entry.amountRm, entry.tokenAmount])
      },
      {
        title: 'Payment methods',
        headers: ['Method', 'Payment mode', 'Count', 'Amount RM'],
        rows: paymentMethodBreakdown.map((entry) => [entry.method, entry.paymentMode, entry.count, entry.amountRm])
      },
      {
        title: 'Token movement breakdown',
        headers: ['Source', 'Direction', 'Count', 'Token amount'],
        rows: tokenMovementBreakdown.map((entry) => [entry.sourceType, entry.direction, entry.count, entry.tokenAmount])
      }
    ], 'finance_overview.csv');
  };

  const selectedChartMonth = selectedMonth ? new Intl.DateTimeFormat('en-US', { month: 'short', year: 'numeric', timeZone: 'Asia/Kuala_Lumpur' }).format(new Date(`${selectedMonth}-01T00:00:00+08:00`)) : null;
  const revenueChartData = monthlyRevenue.filter((entry) => !selectedChartMonth || entry.month === selectedChartMonth).map((entry) => ({
    month: entry.month,
    tokensCharged: Number(entry.tokensCharged || 0),
    refundTokens: Number(entry.refundTokens || 0),
    netTokens: Number(entry.netTokens || 0),
    grossRevenueRm: Number(entry.revenueRm || 0),
    netRevenueRm: Number(entry.netRm || 0)
  }));
  const dailySalesChartData = dailySales.map((entry) => ({
    date: entry.date,
    salesRm: dailyFinanceSalesRm(entry),
    orders: Number(entry.orders || 0)
  }));
  const maxTokenValue = revenueChartData.reduce((max, entry) => Math.max(
    max,
    Number(entry.tokensCharged || 0),
    Number(entry.refundTokens || 0),
    Number(entry.netTokens || 0)
  ), 0);
  const tokenTickStep = Math.max(250, Math.ceil(Math.max(maxTokenValue, 1) / 4 / 250) * 250);
  const tokenAxisMax = Math.max(tokenTickStep, Math.ceil(maxTokenValue / tokenTickStep) * tokenTickStep);
  const tokenAxisTicks = Array.from(
    { length: Math.floor(tokenAxisMax / tokenTickStep) + 1 },
    (_, index) => index * tokenTickStep
  );

  const handleTransactionSort = (key) => {
    if (transactionSortKey === key) {
      setTransactionSortDirection((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setTransactionSortKey(key);
      setTransactionSortDirection('asc');
    }
  };

  const sortedTransactions = useMemo(() => {
    return [...recentTransactions].sort((a, b) => {
      let aVal, bVal;
      if (transactionSortKey === 'dateTime') {
        aVal = `${a.date || ''} ${a.time || ''}`;
        bVal = `${b.date || ''} ${b.time || ''}`;
      } else if (transactionSortKey === 'type') {
        aVal = (a.type || '').toLowerCase();
        bVal = (b.type || '').toLowerCase();
      } else if (transactionSortKey === 'description') {
        aVal = (a.description || '').toLowerCase();
        bVal = (b.description || '').toLowerCase();
      } else if (transactionSortKey === 'outlet') {
        aVal = (a.storeName || '').toLowerCase();
        bVal = (b.storeName || '').toLowerCase();
      } else if (transactionSortKey === 'tokens') {
        aVal = Number(a.amountTokens || 0);
        bVal = Number(b.amountTokens || 0);
      } else if (transactionSortKey === 'status') {
        aVal = (a.status || '').toLowerCase();
        bVal = (b.status || '').toLowerCase();
      } else if (transactionSortKey === 'payment') {
        aVal = (a.paymentMode || '').toLowerCase();
        bVal = (b.paymentMode || '').toLowerCase();
      }

      if (aVal === bVal) return 0;
      if (aVal === undefined || aVal === null || aVal === '') return 1;
      if (bVal === undefined || bVal === null || bVal === '') return -1;
      const res = aVal > bVal ? 1 : -1;
      return transactionSortDirection === 'asc' ? res : -res;
    });
  }, [recentTransactions, transactionSortKey, transactionSortDirection]);

  const [showAllTransactions, setShowAllTransactions] = useState(false);
  const topTransactions = showAllTransactions ? sortedTransactions : sortedTransactions.slice(0, 5);
  const [showAllAudit, setShowAllAudit] = useState(false);
  const visibleAuditEntries = showAllAudit ? auditEntries : auditEntries.slice(0, 5);

  const refreshOverview = () => setRefreshVersion((value) => value + 1);

  const availableMonths = Array.isArray(overview.availableMonths) ? overview.availableMonths : [];
  const scopeLabel = `${dateRange ? `${dateRange.fromDate} to ${dateRange.toDate}` : selectedMonth ? formatMonthLabel(selectedMonth) : 'All-time'} · ${selectedStoreId ? 'Selected outlet' : 'All outlets'}`;

  return (
    <div className="flex-1 overflow-x-hidden overflow-y-auto bg-[#F9FAFB]">
      <div className="p-4 sm:p-6 lg:p-8 w-full h-full flex flex-col space-y-6">
        <div className="shrink-0 flex flex-col lg:flex-row lg:items-start lg:justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="text-xl sm:text-2xl font-bold text-gray-900">Finance</h1>
              <span className="rounded-full bg-[#EEF6F3] px-2.5 py-0.5 text-[11px] font-semibold text-[#1F5A4D]">
                {scopeLabel}
              </span>
            </div>
            <p className="text-xs sm:text-sm text-gray-500 mt-1">
              Sales in RM, refunds, payment methods, and credit usage for the selected period.
            </p>
            <p className="text-xs text-gray-400 mt-2">
              {loading ? 'Refreshing live data...' : error ? `Unable to refresh report. ${error}` : `Last updated ${lastUpdatedAt?.toLocaleString('en-MY') || 'just now'}`}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <select
              aria-label="Filter finance by month"
              value={selectedMonth}
              onChange={(event) => { setSelectedMonth(event.target.value); setDateRange(null); setFromInput(''); setToInput(''); }}
              className="px-3 py-2 bg-white border border-gray-300 text-gray-700 text-sm font-semibold rounded-lg hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-[#2E5E58]/30 shadow-sm cursor-pointer"
            >
              <option value="">All months</option>
              {availableMonths.map((monthKey) => (
                <option key={monthKey} value={monthKey}>
                  {formatMonthLabel(monthKey)}
                </option>
              ))}
            </select>
            <label className="text-xs font-semibold text-gray-600">From <input aria-label="Finance start date" type="date" value={fromInput} onChange={(event) => setFromInput(event.target.value)} className="ml-1 rounded-lg border border-gray-300 p-2" /></label>
            <label className="text-xs font-semibold text-gray-600">To <input aria-label="Finance end date" type="date" value={toInput} onChange={(event) => setToInput(event.target.value)} className="ml-1 rounded-lg border border-gray-300 p-2" /></label>
            <button type="button" disabled={!fromInput || !toInput || fromInput > toInput} onClick={() => { setSelectedMonth(''); setDateRange({ fromDate: fromInput, toDate: toInput }); }} className="rounded-lg bg-[#1F3A34] px-3 py-2 text-sm font-semibold text-white disabled:opacity-40">Apply dates</button>
            <OutletFilter value={selectedStoreId} onChange={setSelectedStoreId} />
            <button
              type="button"
              onClick={() => void refreshOverview()}
              className="flex items-center gap-1.5 px-4 py-2 bg-white border border-gray-300 text-gray-700 text-sm font-bold rounded-lg hover:bg-gray-50 transition-colors cursor-pointer shadow-sm"
            >
              <RefreshCw size={16} /> Refresh
            </button>
          </div>
        </div>

        <section className="bg-white rounded-2xl border border-gray-200 shadow-sm overflow-hidden">
          <div className="p-5 border-b border-gray-200">
            <h2 className="text-lg font-bold text-gray-900">Sales summary</h2>
            <p className="mt-1 text-sm text-gray-500">1 token = RM 1 · Before refunds</p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm border-collapse">
              <thead className="bg-gray-100 text-gray-700">
                <tr>
                  <th scope="col" className="border-b border-r border-gray-200 p-3 text-left">Sales category</th>
                  <th scope="col" className="border-b border-r border-gray-200 p-3 text-right">Orders</th>
                  <th scope="col" className="border-b border-r border-gray-200 p-3 text-right whitespace-nowrap">Amount (RM)</th>
                </tr>
              </thead>
              <tbody>
                {[
                  { label: 'Direct payment sales', orders: summary.directOrders, amount: summary.directPaymentOrderValueRm, note: 'Orders paid through the counter, QR, online banking, or card.' },
                  { label: 'Personal C2 Credit sales', orders: summary.personalTokenOrders, amount: sales.personalRm },
                  { label: 'Customer sales subtotal', amount: sales.customerRm, subtotal: true },
                  { label: 'Company allowance sales', orders: summary.allowanceOrders, amount: sales.allowanceRm },
                  { label: 'Voucher redemptions / zero-token orders', orders: summary.zeroChargeOrders, amount: sales.noChargeRm, zeroToken: true },
                  { label: 'Total sales', orders: summary.qualifyingOrders ?? summary.totalOrders, amount: sales.totalRm, total: true },
                ].map((row) => (
                  <tr key={row.label} className={row.total ? 'bg-[#1F3A34] text-white font-bold' : row.subtotal ? 'bg-[#EEF6F3] text-[#1F3A34] font-semibold' : 'even:bg-gray-50 text-gray-700'}>
                    <th scope="row" className="border-b border-r border-gray-200 p-3 text-left font-semibold">{row.zeroToken ? <button type="button" onClick={() => setShowZeroTokenOrders((value) => !value)} aria-expanded={showZeroTokenOrders} aria-controls="finance-zero-token-orders" className="text-[#1F5A4D] underline underline-offset-4 cursor-pointer">{row.label}</button> : row.label}</th>
                    <td className="border-b border-r border-gray-200 p-3 text-right tabular-nums">{row.zeroToken ? <button type="button" aria-label="View zero-token orders" onClick={() => setShowZeroTokenOrders((value) => !value)} aria-expanded={showZeroTokenOrders} aria-controls="finance-zero-token-orders" className="text-[#1F5A4D] underline underline-offset-4 cursor-pointer">{row.orders == null ? 'Unavailable' : Number(row.orders).toLocaleString('en-US')}</button> : row.orders == null ? '—' : Number(row.orders).toLocaleString('en-US')}</td>
                    <td className="border-b border-r border-gray-200 p-3 text-right tabular-nums whitespace-nowrap">{row.amount == null ? 'Unavailable' : formatReportMoney(row.amount, { withPrefix: false })}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        {showZeroTokenOrders && (
          <section id="finance-zero-token-orders" aria-label="Voucher redemptions and zero-token order details" className="bg-white rounded-2xl border border-gray-200 shadow-sm overflow-hidden">
            <div className="p-5 border-b border-gray-200 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div><h2 className="text-lg font-bold text-gray-900">Voucher redemptions / zero-token orders</h2><p className="mt-1 text-xs text-gray-500">{scopeLabel} · {hasZeroTokenDetails ? `${zeroTokenOrders.length} orders` : 'Details unavailable'} · RM0 charged</p></div>
                <button type="button" disabled={!hasZeroTokenDetails || loading} className="text-sm font-semibold underline text-[#1F5A4D] disabled:opacity-40" onClick={() => exportReportSections([{
                  title: `Voucher and zero-token orders — ${scopeLabel}`,
                  headers: ['Order reference', 'Order date', 'Customer', 'Outlet', 'Status', 'Products', 'Voucher name', 'Voucher code', 'Voucher type', 'Voucher benefit', 'Voucher issue reason', 'Voucher issued at', 'Voucher record ID', 'Evidence source', 'Voucher discount RM', 'Discount source', 'Gift-card tokens', 'Tokens charged', 'RM charged', 'Item-price reference RM (not sales)'],
                  rows: visibleZeroTokenOrders.map((row) => [row.orderRef, row.createdAt, row.customer, row.storeName, row.status, (row.items || []).map((item) => `${item.quantity} x ${item.name}`).join('; '), row.voucherName, row.voucherCode, row.voucherType, row.voucherMode, row.voucherIssueReason, row.voucherIssuedAt, row.voucherRecordId, row.metadataSource, voucherDiscountValue(row).value, voucherDiscountValue(row).source, row.giftCardTokens, row.tokensCharged, row.amountChargedRm, row.orderPriceReferenceRm])
                }], 'voucher_zero_token_orders.csv')}>Export matching orders</button>
              </div>
              {hasZeroTokenDetails && <div className="flex flex-wrap items-center gap-2">
                {[
                  ['', `All (${zeroTokenOrders.length})`],
                  ['linked', `Older linked vouchers (${linkedZeroTokenCount})`],
                  ['voucher', `Voucher-linked (${zeroTokenOrders.filter((row) => row.reasonType === 'voucher').length})`],
                  ['unrecorded', `No recorded source (${unrecordedZeroTokenCount})`]
                ].map(([value, label]) => <button key={value} type="button" aria-pressed={zeroTokenReason === value} onClick={() => setZeroTokenReason(value)} className={`rounded-full border px-3 py-1.5 text-xs font-semibold ${zeroTokenReason === value ? 'bg-[#1F3A34] text-white border-[#1F3A34]' : 'bg-white text-gray-600 border-gray-200'}`}>{label}</button>)}
                <input aria-label="Search voucher or zero-token orders" placeholder="Search order, customer, voucher, or top-up…" value={zeroTokenSearch} onChange={(event) => setZeroTokenSearch(event.target.value)} className="rounded-lg border border-gray-300 p-2 text-xs min-w-[260px]" />
              </div>}
              {hasZeroTokenDetails && <p className="text-sm text-gray-700">Voucher discounts, including estimates: <strong>{formatReportMoney(voucherDiscount.recordedTotal + voucherDiscount.estimatedTotal)}</strong> · Recorded: {formatReportMoney(voucherDiscount.recordedTotal)} ({voucherDiscount.recorded} orders) · Estimated: {formatReportMoney(voucherDiscount.estimatedTotal)} ({voucherDiscount.estimated} orders).{voucherDiscount.missing > 0 && ` ${voucherDiscount.missing} orders have no usable discount value; total is incomplete.`}</p>}
              <details className="text-xs text-gray-500"><summary className="cursor-pointer font-semibold">About older voucher records</summary><p className="mt-2">Recorded discounts use tokens at RM1 each. For older linked free-drink vouchers on single-drink orders, the estimate uses the saved order price in RM. It is a price-based estimate, not a recovered token amount; linked voucher details may have changed since checkout. Other orders without a recorded amount are excluded.</p></details>
            </div>
            <div className="overflow-auto max-h-[520px]">
              <table className="w-full text-sm border-collapse">
                <thead className="bg-gray-100 sticky top-0"><tr>{['Order', 'Order date', 'Customer / outlet', 'Products', 'Voucher / benefit', 'Issued from', 'Record source', 'Voucher discount (RM)'].map((label) => <th scope="col" key={label} className="border border-gray-200 p-3 text-left whitespace-nowrap">{label}</th>)}</tr></thead>
                <tbody>{visibleZeroTokenOrders.map((row) => <tr key={row.orderRef} className={row.metadataSource === 'linked_voucher' || row.reasonType === 'unrecorded' ? 'bg-amber-50/60' : 'even:bg-gray-50'}>
                  <th scope="row" className="border border-gray-200 p-3 text-left"><p className="font-semibold whitespace-nowrap">{row.orderRef}</p><p className="text-xs text-gray-500 font-normal">{formatPaymentLabel(row.status)}</p></th>
                  <td className="border border-gray-200 p-3 whitespace-nowrap">{new Date(row.createdAt).toLocaleString('en-MY', { timeZone: 'Asia/Kuala_Lumpur' })}</td>
                  <td className="border border-gray-200 p-3"><p>{row.customer}</p><p className="text-xs text-gray-500">{row.storeName}</p></td>
                  <td className="border border-gray-200 p-3 min-w-[160px]">{(row.items || []).map((item, index) => <p key={index}>{item.quantity} × {item.name}</p>)}</td>
                  <td className="border border-gray-200 p-3 min-w-[180px]"><p className="font-semibold">{zeroTokenReasonLabel(row)}</p><p className="text-xs text-gray-500">{[row.voucherCode, row.voucherMode ? formatPaymentLabel(row.voucherMode) : ''].filter(Boolean).join(' · ')}</p>{row.reasonType === 'voucher' && <p className="text-xs text-gray-500">Tokens covered: {row.voucherDiscountTokens == null ? 'Not saved' : row.voucherDiscountTokens}</p>}{Number(row.giftCardTokens) > 0 && <p className="text-xs text-gray-500">Gift card: {row.giftCardTokens} tokens</p>}</td>
                  <td className="border border-gray-200 p-3 min-w-[160px]"><p>{row.voucherIssueReason || 'Not recorded'}</p>{row.voucherIssuedAt && <p className="text-xs text-gray-500">{new Date(row.voucherIssuedAt).toLocaleString('en-MY', { timeZone: 'Asia/Kuala_Lumpur' })}</p>}</td>
                  <td className="border border-gray-200 p-3"><p className="font-semibold">{row.metadataSource === 'order_snapshot' ? 'Checkout snapshot' : row.metadataSource === 'linked_voucher' ? 'Linked voucher record' : 'No recorded source'}</p>{row.voucherRecordId && <p className="text-xs text-gray-500">Voucher record #{row.voucherRecordId}</p>}</td>
                  <td className="border border-gray-200 p-3 text-right tabular-nums">{voucherDiscountValue(row).value == null ? 'Not available' : formatReportMoney(voucherDiscountValue(row).value, { withPrefix: false })}<p className="text-xs text-gray-500">{voucherDiscountValue(row).source === 'estimated' ? 'Estimated from order price' : voucherDiscountValue(row).source === 'recorded' ? 'Recorded' : 'Discount not recorded'}</p></td>
                </tr>)}
                  {!visibleZeroTokenOrders.length && <tr><td colSpan="8" className="p-5 text-center text-gray-500">{loading ? 'Loading orders…' : !hasZeroTokenDetails ? 'The connected API needs the voucher-order details update before this list is available.' : 'No orders match these filters.'}</td></tr>}
                </tbody>
                {hasZeroTokenDetails && <tfoot className="bg-[#EEF6F3] font-bold"><tr><th scope="row" colSpan="7" className="p-3 text-left">Discount total including estimates — {visibleZeroTokenOrders.length} matching orders{voucherDiscount.missing > 0 ? ' (incomplete)' : ''}</th><td className="p-3 text-right">{formatReportMoney(voucherDiscount.recordedTotal + voucherDiscount.estimatedTotal, { withPrefix: false })}</td></tr></tfoot>}
              </table>
            </div>
          </section>
        )}

        <div className="grid gap-4 sm:grid-cols-2">
          <StatCard title="Total orders" value={Number(summary.qualifyingOrders ?? summary.totalOrders ?? 0).toLocaleString('en-US')} subtitle={Number(summary.activeOrders || 0).toLocaleString('en-US') + ' active · ' + Number(summary.completedOrders || 0).toLocaleString('en-US') + ' completed'} icon={ShoppingCart} />
          <StatCard title="Refunded order prices · reference" onValueClick={() => setShowRefundBreakdown((value) => !value)} expanded={showRefundBreakdown} value={formatReportMoney(summary.totalRefundAmountRm)} subtitle={formatReportTokens(summary.totalRefundTokens) + ' recorded as returned'} icon={ReceiptText} info="Original item-price value of refunded orders. This differs from tokens valued at RM1 each and is not a deduction from the sales total above. Click for direct payment and credit-return details." />
        </div>

        {showRefundBreakdown && (
          <section id="finance-refund-details" className="bg-white rounded-2xl border border-gray-200 shadow-sm overflow-hidden" aria-label="Refund total breakdown">
            <div className="p-5 flex flex-wrap justify-between gap-3 border-b border-gray-200">
              <div>
                <h2 className="text-lg font-bold text-gray-900">Refunds included in this total</h2>
                <p className="text-xs text-gray-500 mt-1">{scopeLabel} · {hasRefundBreakdown ? `${refundBreakdown.length} records` : 'Details unavailable'}</p>
                <details className="text-xs text-gray-500 mt-2"><summary className="cursor-pointer font-semibold">About refund amounts</summary><p className="mt-2">RM values are original item-price references, not tokens at RM1 each. Original payment identifies personal credit or company subsidy. Subsidy restored is the whole-order ledger total across all refund dates; do not add it to the RM amount.</p></details>
              </div>
              <button type="button" disabled={!hasRefundBreakdown} className="text-sm font-semibold underline text-[#1F5A4D] disabled:opacity-40" onClick={() => exportReportSections([{
                title: 'Refunds included in finance total',
                headers: ['Refund reference', 'Order reference', 'Refund record date', 'Outlet', 'Payment mode', 'Original personal tokens', 'Original company subsidy tokens', 'Company subsidy restored for whole order (all dates)', 'Refunded order-price reference RM', 'Recorded refund tokens', 'Status', 'Reason'],
                rows: refundBreakdown.map((row) => [row.refundRef, row.orderRef, row.createdAt, row.storeName, row.paymentMode, row.originalPersonalTokens, row.originalSubsidyTokens, row.subsidyRestoredForOrder, row.amountRm, row.tokenAmount, row.status, row.reason])
              }], 'finance_refund_breakdown.csv')}>Export refund details</button>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm border-collapse">
                <thead className="bg-gray-100"><tr>{['Refund / order reference', 'Refund record date', 'Outlet', 'Original payment', 'Refunded order prices (RM reference)', 'Recorded refund tokens', 'Subsidy restored (whole order)', 'Status / reason'].map((label) => <th key={label} scope="col" className="border border-gray-200 p-3 text-left whitespace-nowrap">{label}</th>)}</tr></thead>
                <tbody>
                  {refundBreakdown.map((row) => <tr key={row.refundRef} className="even:bg-gray-50">
                    <td className="border border-gray-200 p-3"><p className="font-semibold">{row.refundRef}</p><p className="text-xs text-gray-500">{row.orderRef}</p></td>
                    <td className="border border-gray-200 p-3 whitespace-nowrap">{new Date(row.createdAt).toLocaleString('en-MY', { timeZone: 'Asia/Kuala_Lumpur' })}</td>
                    <td className="border border-gray-200 p-3">{row.storeName}</td>
                    <td className="border border-gray-200 p-3">{row.paymentMode === 'direct' ? 'Direct payment' : row.originalSubsidyTokens == null ? 'Credit source unavailable' : Number(row.originalSubsidyTokens) > 0 ? (Number(row.originalPersonalTokens) > 0 ? 'Personal C2 Credit + company subsidy' : 'Company subsidy') : Number(row.originalPersonalTokens) > 0 ? 'Personal C2 Credit' : 'No token charge'}<p className="text-xs text-gray-500">{row.paymentMode === 'token' && row.originalSubsidyTokens != null ? `${row.originalPersonalTokens} personal + ${row.originalSubsidyTokens} subsidy tokens charged originally` : ''}</p></td>
                    <td className="border border-gray-200 p-3 text-right tabular-nums">{formatReportMoney(row.amountRm, { withPrefix: false })}</td>
                    <td className="border border-gray-200 p-3 text-right tabular-nums">{Number(row.tokenAmount || 0).toLocaleString('en-US')}</td>
                    <td className="border border-gray-200 p-3 text-right tabular-nums">{row.subsidyRestoredForOrder == null ? 'Unavailable' : formatReportTokens(row.subsidyRestoredForOrder)}</td>
                    <td className="border border-gray-200 p-3"><p>{formatPaymentLabel(row.status)}</p><p className="text-xs text-gray-500">{row.reason}</p></td>
                  </tr>)}
                  {!refundBreakdown.length && <tr><td colSpan="8" className="p-5 text-center text-gray-500">{loading ? 'Loading refunds…' : !hasRefundBreakdown ? 'The connected API needs the Finance update before refund details can be displayed. The refund total above is still available.' : 'No refund records returned for this selection.'}</td></tr>}
                </tbody>
                {hasRefundBreakdown && <tfoot className="bg-[#EEF6F3] font-bold"><tr><th scope="row" colSpan="4" className="p-3 text-left">Total refunds shown</th><td className="p-3 text-right tabular-nums">{formatReportMoney(refundBreakdown.reduce((sum, row) => sum + Number(row.amountRm || 0), 0), { withPrefix: false })}</td><td className="p-3 text-right">{refundBreakdown.reduce((sum, row) => sum + Number(row.tokenAmount || 0), 0)}</td><td colSpan="2" /></tr></tfoot>}
              </table>
            </div>
          </section>
        )}

        <details className="rounded-xl border border-gray-200 bg-white p-4 text-xs text-gray-600 space-y-2">
          <summary className="cursor-pointer font-semibold text-[#1F5A4D]">How these numbers work</summary>
          <p>Personal C2 Credit and company allowance sales use the tokens charged at RM1 each. Customer sales = direct RM payments + personal C2 Credit. Total sales adds company allowance. Orders charged zero tokens contribute RM0.</p>
          <p>Sales are before refunds. The refund card shows the original order-price reference, not the actual RM1-per-token refund amount. Do not subtract that reference from sales.</p>
          <p>Item-price reference for all orders: {formatReportMoney(summary.totalRevenueRm)}. Of this, zero-charge orders have recorded prices of {formatReportMoney(summary.zeroChargeOrderValueRm)}; these prices are excluded from sales.</p>
          <p>C2 Credit top-ups are listed separately below. Adding top-ups to C2 Credit sales would count the same money twice. Orders paid with both personal credit and allowance appear in both order counts.</p>
          <p>The customer subtotal already includes the first two rows. Order counts may overlap when personal credit and subsidy are used together.</p>
        </details>
        {!loading && !hasZeroChargeBreakdown && <p role="status" className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">The connected API needs the Finance update to display orders with no credit charge. This category is unavailable, not zero.</p>}
        {hasZeroChargeBreakdown && Math.abs(unallocatedSalesRm) > 0.02 && (
          <div role="status" className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
            <p className="font-semibold">Sales breakdown needs checking: {formatReportMoney(unallocatedSalesRm)}</p>
            <p className="mt-1 text-xs">Total tokens charged differ from the personal and allowance token breakdown.</p>
          </div>
        )}

        <div className="grid gap-6 xl:grid-cols-2">
          <div className="bg-white rounded-2xl border border-gray-200 shadow-sm p-6">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-lg font-bold text-gray-900">Order payments by method</h3>
                <p className="mt-1 text-xs text-gray-500">Paid records · by payment date</p>
              </div>
              <InfoTooltip content="Manual Counter means a counter payment confirmed by staff; the label alone does not identify cash, card, or QR. Only records currently marked paid are included; records marked partially refunded or refunded are excluded. C2 Credit top-ups are listed separately." title="Order payments by method" />
            </div>
            {paymentMethodBreakdown.length > 0 ? (
              <div className="mt-5 space-y-3">
                {paymentMethodBreakdown.map((entry) => (
                  <div key={`${entry.paymentMode}-${entry.method}`} className="flex items-center justify-between rounded-xl border border-gray-100 bg-gray-50 px-4 py-3">
                    <div>
                      <p className="font-semibold text-gray-900">{topUpMethodLabel(entry.method)}</p>
                      <p className="text-xs text-gray-500">{formatPaymentLabel(entry.paymentMode)} · {Number(entry.count || 0).toLocaleString('en-US')} paid</p>
                    </div>
                    <p className="font-bold text-gray-900">{formatReportMoney(entry.amountRm)}</p>
                  </div>
                ))}
              </div>
            ) : <p className="mt-5 rounded-xl bg-gray-50 px-4 py-5 text-sm text-gray-500">No paid order settlements recorded yet.</p>}
          </div>

          <div className="bg-white rounded-2xl border border-gray-200 shadow-sm p-6">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-lg font-bold text-gray-900">Company allowance</h3>
                <p className="mt-1 text-xs text-gray-500">All outlets · balance is current</p>
              </div>
              <InfoTooltip content="Issued and debited cover tenant-wide ledger activity in the selected period. The active balance is a current snapshot, independent of the date and outlet filters. Allowance issuance, expiry, role changes and returns are not customer payments." title="Company allowance" />
            </div>
            <div className="mt-5 grid grid-cols-3 gap-3">
              <div className="rounded-xl bg-emerald-50 px-3 py-3"><p className="text-[11px] uppercase tracking-wide text-emerald-700">Issued</p><p className="mt-1 font-bold text-gray-900">{formatReportTokens(subsidySummary.issuedTokens)}</p></div>
              <div className="rounded-xl bg-amber-50 px-3 py-3"><p className="text-[11px] uppercase tracking-wide text-amber-700">Debited</p><p className="mt-1 font-bold text-gray-900">{formatReportTokens(subsidySummary.consumedTokens)}</p></div>
              <div className="rounded-xl bg-gray-50 px-3 py-3"><p className="text-[11px] uppercase tracking-wide text-gray-600">Recorded active balance</p><p className="mt-1 font-bold text-gray-900">{subsidySummary.recordedActiveBalanceTokens == null ? 'Unavailable' : formatReportTokens(subsidySummary.recordedActiveBalanceTokens)}</p></div>
            </div>
            <div className="mt-5 space-y-2">
              {tokenMovementBreakdown.filter((entry) => String(entry.sourceType || '').startsWith('employee_allowance')).map((entry) => (
                <div key={`${entry.sourceType}-${entry.direction}`} className="flex items-center justify-between text-sm">
                  <span className="text-gray-600">{formatPaymentLabel(entry.sourceType)} · {entry.direction}</span>
                  <span className="font-semibold text-gray-900">{formatReportTokens(entry.tokenAmount)}</span>
                </div>
              ))}
            </div>
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-gray-200 shadow-sm overflow-hidden">
          <div className="p-6 border-b border-gray-100 flex items-start justify-between gap-4">
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-lg font-bold text-gray-900">Audit ledger</h3>
                <InfoTooltip content="Append-only operational evidence across token movements, payments, and refunds." title="Audit ledger" />
              </div>
              <p className="mt-1 text-sm text-gray-500">Latest movements with customer, source, reference, outlet, payment channel, and status.</p>
            </div>
            <button type="button" onClick={() => exportReportSections([{
              title: 'Finance audit ledger',
              headers: ['Date & time', 'Type', 'Source', 'Description', 'Customer', 'Reference', 'Outlet', 'Payment method', 'Payment mode', 'RM', 'Tokens', 'Status'],
              rows: auditEntries.map((entry) => [entry.createdAt, entry.type, entry.source, entry.description, entry.customer, entry.reference, entry.storeName, entry.paymentMethod, entry.paymentMode, entry.amountRm, entry.amountTokens, entry.status])
            }], 'finance_audit_ledger.csv')} className="inline-flex items-center gap-2 rounded-lg border border-gray-200 px-3 py-2 text-xs font-semibold text-gray-700 hover:bg-gray-50">
              <Download size={14} /> Export
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm whitespace-nowrap">
              <thead className="bg-gray-50 border-b border-gray-200"><tr>
                {['Date & time', 'Type / source', 'Customer', 'Reference', 'Outlet', 'RM', 'Tokens', 'Status'].map((label) => <th key={label} className="px-5 py-3 text-[11px] font-bold uppercase tracking-wider text-gray-500">{label}</th>)}
              </tr></thead>
              <tbody className="divide-y divide-gray-50">
                {visibleAuditEntries.map((entry) => (
                  <tr key={entry.id} className="hover:bg-gray-50/50">
                    <td className="px-5 py-3 text-gray-600">{new Date(entry.createdAt).toLocaleString('en-MY')}</td>
                    <td className="px-5 py-3"><p className="font-semibold text-gray-900">{entry.type}</p><p className="text-xs text-gray-500">{formatPaymentLabel(entry.source)}</p></td>
                    <td className="px-5 py-3 text-gray-700">{entry.customer}</td>
                    <td className="px-5 py-3 text-gray-600">{entry.reference || '—'}</td>
                    <td className="px-5 py-3 text-gray-600">{entry.storeName || 'Tenant-wide'}</td>
                    <td className={`px-5 py-3 font-semibold ${Number(entry.amountRm) < 0 ? 'text-red-700' : 'text-gray-900'}`}>{Number(entry.amountRm) ? formatReportMoney(entry.amountRm) : '—'}</td>
                    <td className={`px-5 py-3 font-semibold ${Number(entry.amountTokens) < 0 ? 'text-red-700' : 'text-gray-900'}`}>{Number(entry.amountTokens) ? formatReportTokens(entry.amountTokens) : '—'}</td>
                    <td className="px-5 py-3 text-gray-600 capitalize">{String(entry.status || '').replaceAll('_', ' ')}</td>
                  </tr>
                ))}
                {!visibleAuditEntries.length && <tr><td colSpan="8" className="px-5 py-10 text-center text-gray-500">No audit movements available.</td></tr>}
              </tbody>
            </table>
          </div>
          {auditEntries.length > 5 && (
            <div className="p-4 border-t border-gray-100 flex flex-wrap items-center justify-between gap-2 bg-white">
              <span className="text-xs text-gray-500 font-medium">
                Showing top {visibleAuditEntries.length} of {auditEntries.length} entries
              </span>
              <button
                type="button"
                onClick={() => setShowAllAudit(!showAllAudit)}
                className="inline-flex items-center gap-1.5 text-xs font-bold text-[#2E5E58] hover:text-[#1F3A34] px-3 py-1.5 rounded-lg hover:bg-[#2E5E58]/10 transition-colors cursor-pointer border border-[#2E5E58]/20"
              >
                {showAllAudit ? (
                  <>Show top 5 only <ChevronUp size={14} /></>
                ) : (
                  <>Click for more ({auditEntries.length - 5} remaining) <ChevronDown size={14} /></>
                )}
              </button>
            </div>
          )}
        </div>

        <div className="bg-white rounded-2xl border border-gray-200 shadow-sm p-6">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-lg font-bold text-gray-900">Top-up Payment Methods</h3>
                <InfoTooltip content="Distribution of customer C2 Credit token reloads by payment gateway method." title="Top-up Methods" />
              </div>
              <p className="mt-1 text-sm text-gray-500">Paid token top-ups by the method selected at checkout.</p>
              {selectedStoreId && <p className="mt-1 text-xs font-medium text-amber-700">Top-ups are tenant-wide C2 Credit transactions. The outlet filter applies to orders and refunds, not this section.</p>}
            </div>
            <div className="rounded-full bg-[#EEF6F3] px-3 py-1 text-xs font-semibold text-[#1F5A4D]">
              {mostUsedTopUpMethod ? `Most used: ${topUpMethodLabel(mostUsedTopUpMethod.method)}` : 'No paid top-ups yet'}
            </div>
          </div>

          {topUpMethodBreakdown.length > 0 ? (
            <div className="mt-5 grid gap-3 lg:grid-cols-3">
              {topUpMethodBreakdown.map((entry) => {
                const count = Number(entry.count || 0);
                const share = totalPaidTopUps > 0 ? Math.round((count / totalPaidTopUps) * 100) : 0;
                const historical = entry.method === 'not_recorded';
                return (
                  <div key={entry.method} className="rounded-xl border border-gray-200 p-4">
                    <div className="flex items-start justify-between gap-3">
                      <p className="font-semibold text-gray-900">{topUpMethodLabel(entry.method)}</p>
                      <span className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${historical ? 'bg-gray-100 text-gray-600' : 'bg-[#E5F2ED] text-[#1F5A4D]'}`}>{share}%</span>
                    </div>
                    <p className="mt-3 text-2xl font-bold text-gray-900">{count.toLocaleString('en-US')}</p>
                    <p className="text-xs text-gray-500">paid top-ups</p>
                    <div className="mt-3 h-2 overflow-hidden rounded-full bg-gray-100">
                      <div className="h-full rounded-full bg-[#2E5E58]" style={{ width: `${share}%` }} />
                    </div>
                    <div className="mt-3 flex justify-between gap-3 text-xs text-gray-600">
                      <span>{formatReportMoney(entry.amountRm)}</span>
                      <span>{formatReportTokens(entry.tokenAmount)}</span>
                    </div>
                    {historical && <p className="mt-3 text-[11px] leading-relaxed text-gray-500">Older paid top-ups before method tracking.</p>}
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="mt-5 rounded-xl bg-gray-50 px-4 py-5 text-sm text-gray-500">No paid online token top-ups are available for this tenant yet.</p>
          )}
        </div>

        <div className="bg-white p-6 rounded-2xl border border-gray-200 shadow-sm flex flex-col min-h-[420px]">
          <div className="flex items-start justify-between gap-4 mb-5">
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-lg font-bold text-gray-900">Daily Sales</h3>
                <InfoTooltip content="Direct RM payments plus personal and allowance tokens charged at RM1 each, by order date. Zero-token orders add RM0. Refunds are kept separate because the refund RM field uses item-price references." title="Daily Sales" />
              </div>
              <p className="text-sm text-gray-500">Direct payments + credits at RM1 per token · Before refunds</p>
            </div>
            <div className="rounded-full bg-[#EEF6F3] px-3 py-1 text-xs font-semibold text-[#1F5A4D]">
              {dateRange ? `${dateRange.fromDate} to ${dateRange.toDate}` : selectedMonth ? formatMonthLabel(selectedMonth) : 'Last 14 days'}
            </div>
          </div>
          <div className="overflow-x-auto pb-2">
            <div className="h-[300px]" style={{ minWidth: `${Math.max(720, dailySalesChartData.length * 72)}px` }}>
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={dailySalesChartData} margin={{ top: 20, right: 18, left: 0, bottom: 5 }}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#E5E7EB" />
                  <XAxis dataKey="date" axisLine={{ stroke: '#E5E7EB' }} tickLine={false} tick={{ fontSize: 11, fill: '#6B7280', fontWeight: 600 }} dy={10} />
                  <YAxis axisLine={{ stroke: '#E5E7EB' }} tickLine={false} tick={{ fontSize: 11, fill: '#6B7280', fontWeight: 600 }} tickFormatter={(value) => `RM ${Number(value).toLocaleString('en-MY')}`} width={66} />
                  <Tooltip
                    cursor={{ fill: '#F3F4F6' }}
                    contentStyle={{ backgroundColor: '#1F3A34', borderRadius: '8px', border: 'none', color: '#fff', fontSize: '12px', fontWeight: 'bold' }}
                    formatter={(value, name) => [`RM ${Number(value).toFixed(2)}`, name]}
                  />
                  <Bar dataKey="salesRm" name="Sales at RM1 per token" fill="#2E5E58" radius={[4, 4, 0, 0]} barSize={18} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
          <div className="mt-4 grid grid-cols-3 gap-3 text-sm">
            <div className="rounded-xl border border-gray-200 px-4 py-3"><p className="text-xs uppercase tracking-[0.14em] text-gray-500">Sales</p><p className="mt-1 font-semibold text-gray-900">{formatReportMoney(dailySales.reduce((sum, entry) => sum + dailyFinanceSalesRm(entry), 0))}</p></div>
            <div className="rounded-xl border border-gray-200 px-4 py-3"><p className="text-xs uppercase tracking-[0.14em] text-gray-500">Credit used (RM)</p><p className="mt-1 font-semibold text-gray-900">{formatReportMoney(dailySales.reduce((sum, entry) => sum + Number(entry.tokensCharged || 0), 0))}</p></div>
            <div className="rounded-xl border border-gray-200 px-4 py-3"><p className="text-xs uppercase tracking-[0.14em] text-gray-500">Orders</p><p className="mt-1 font-semibold text-gray-900">{dailySales.reduce((sum, entry) => sum + Number(entry.orders || 0), 0).toLocaleString('en-MY')}</p></div>
          </div>
        </div>

        <div className="bg-white p-6 rounded-2xl border border-gray-200 shadow-sm flex flex-col min-h-[440px]">
          <div className="flex items-start justify-between gap-4 mb-5">
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-lg font-bold text-gray-900">Token Flow by Month</h3>
                <InfoTooltip content="Personal and allowance tokens charged, valued at RM1 each. Recorded refund tokens are shown separately; restored company subsidy is available in the refund details." title="Token Flow" />
              </div>
              <p className="text-sm text-gray-500">Personal + allowance tokens · 1 token = RM 1</p>
            </div>
            <div className="flex shrink-0 items-center gap-2 rounded-full bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-700">
              Token usage
            </div>
          </div>

          <div className="overflow-x-auto pb-2">
            <div className="h-[360px]" style={{ minWidth: `${Math.max(960, revenueChartData.length * 180)}px` }}>
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={revenueChartData} margin={{ top: 20, right: 28, left: 0, bottom: 5 }}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#E5E7EB" />
                  <XAxis dataKey="month" axisLine={{ stroke: '#E5E7EB' }} tickLine={false} tick={{ fontSize: 12, fill: '#6B7280', fontWeight: 600 }} dy={10} />
                  <YAxis
                    axisLine={{ stroke: '#E5E7EB' }}
                    tickLine={false}
                    tick={{ fontSize: 12, fill: '#6B7280', fontWeight: 600 }}
                    tickFormatter={(val) => Number(val).toLocaleString('en-US')}
                    tickCount={tokenAxisTicks.length}
                    ticks={tokenAxisTicks}
                    domain={[0, tokenAxisMax]}
                    allowDecimals={false}
                    width={68}
                  />
                  <Tooltip
                    cursor={{ fill: '#F3F4F6' }}
                    contentStyle={{ backgroundColor: '#1F3A34', borderRadius: '8px', border: 'none', color: '#fff', fontSize: '12px', fontWeight: 'bold' }}
                    itemStyle={{ color: '#fff' }}
                    formatter={(value, name) => [`${Number(value).toLocaleString('en-US')} tokens`, name]}
                  />
                  <Bar dataKey="tokensCharged" name="Tokens charged" fill="#1F3A34" radius={[4, 4, 0, 0]} barSize={22} />
                  {monthlyRevenue.some((entry) => Number(entry.refundTokens || 0) > 0) && (
                    <Bar dataKey="refundTokens" name="Refund tokens" fill="#E07A5F" radius={[4, 4, 0, 0]} barSize={22} />
                  )}
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="mt-4 grid grid-cols-3 gap-3 text-sm">
            <div className="rounded-xl border border-gray-200 px-4 py-3">
              <p className="text-xs uppercase tracking-[0.14em] text-gray-500">Total sales (RM)</p>
              <p className="mt-1 font-semibold text-gray-900">{formatReportMoney(sales.totalRm)}</p>
            </div>
            <div className="rounded-xl border border-gray-200 px-4 py-3">
              <p className="text-xs uppercase tracking-[0.14em] text-gray-500">Credit used (RM)</p>
              <p className="mt-1 font-semibold text-gray-900">{formatReportMoney(summary.totalTokensCharged)}</p>
            </div>
            <div className="rounded-xl border border-gray-200 px-4 py-3">
              <p className="text-xs uppercase tracking-[0.14em] text-gray-500">Recorded refund tokens</p>
              <p className="mt-1 font-semibold text-gray-900">
                {formatReportTokens(summary.totalRefundTokens)}
              </p>
            </div>
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-gray-200 overflow-hidden shadow-sm flex flex-col min-h-[420px]">
          <div className="p-5 border-b border-gray-100 flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 shrink-0">
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-lg font-bold text-gray-900">Recent Transactions</h3>
                <InfoTooltip content="Latest live transaction ledger across all payment channels and outlets." title="Recent Transactions" />
              </div>
              <p className="text-sm text-gray-500">Token-first transaction feed, with RM shown for reference.</p>
            </div>
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => setCurrentPage?.('AllTransactions')}
                className="flex items-center gap-1.5 px-4 py-2 bg-white border border-gray-300 text-gray-700 text-sm font-bold rounded-lg hover:bg-gray-50 transition-colors cursor-pointer shadow-sm"
              >
                View All
              </button>
              <button
                type="button"
                onClick={() => setCurrentPage?.('RevenueReport')}
                className="flex items-center gap-1.5 px-4 py-2 bg-[#1F3A34] text-white text-sm font-bold rounded-lg hover:bg-[#2E5E58] transition-colors cursor-pointer shadow-sm"
              >
                Order-price reference
              </button>
            </div>
          </div>

          <div className="overflow-x-auto flex-1">
            <table className="w-full text-left text-sm whitespace-nowrap">
              <thead className="bg-gray-50/80 backdrop-blur-xs border-b border-gray-200 sticky top-0 z-10">
                <tr>
                  <SortableHeader label="Date & Time" columnKey="dateTime" currentKey={transactionSortKey} direction={transactionSortDirection} onSort={handleTransactionSort} info="Date and timestamp of transaction." />
                  <SortableHeader label="Type" columnKey="type" currentKey={transactionSortKey} direction={transactionSortDirection} onSort={handleTransactionSort} info="Transaction category e.g. order payment or refund." />
                  <SortableHeader label="Description" columnKey="description" currentKey={transactionSortKey} direction={transactionSortDirection} onSort={handleTransactionSort} info="Item breakdown or reason details." />
                  <SortableHeader label="Outlet" columnKey="outlet" currentKey={transactionSortKey} direction={transactionSortDirection} onSort={handleTransactionSort} info="Store location where the transaction occurred." />
                  <SortableHeader label="Tokens" columnKey="tokens" currentKey={transactionSortKey} direction={transactionSortDirection} onSort={handleTransactionSort} info="Token amount charged or refunded." className="text-right" />
                  <SortableHeader label="Status" columnKey="status" currentKey={transactionSortKey} direction={transactionSortDirection} onSort={handleTransactionSort} info="Financial settlement status." />
                  <SortableHeader label="Payment" columnKey="payment" currentKey={transactionSortKey} direction={transactionSortDirection} onSort={handleTransactionSort} info="Channel or gateway used for settlement." />
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-50">
                {topTransactions.length > 0 ? topTransactions.map((transaction) => (
                  <tr key={transaction.id} className="hover:bg-gray-50/50 transition-colors">
                    <td className="px-6 py-4">
                      <div className="font-semibold text-gray-900">{transaction.date}</div>
                      <div className="text-xs text-gray-500 mt-0.5">{transaction.time}</div>
                    </td>
                    <td className="px-6 py-4 text-gray-600 font-medium">{transaction.type}</td>
                    <td className="px-6 py-4 text-gray-700 font-medium max-w-[360px] truncate">{transaction.description}</td>
                    <td className="px-6 py-4 text-gray-600 font-medium">{transaction.storeName || '-'}</td>
                    <td className={`px-6 py-4 text-right font-bold ${Number(transaction.amountTokens || 0) < 0 ? 'text-red-700' : 'text-gray-900'}`}>
                      <div>{formatReportTokens(transaction.amountTokens)}</div>
                      <div className="text-xs font-semibold text-gray-500">{formatReportMoney(transaction.amountRm)}</div>
                    </td>
                    <td className="px-6 py-4">
                      <span className={`px-2.5 py-1 rounded-md text-xs font-bold ${
                        Number(transaction.amountTokens || 0) < 0
                          ? 'bg-red-100 text-red-700'
                          : 'bg-green-100 text-green-700'
                      }`}>
                        {transaction.status}
                      </span>
                    </td>
                    <td className="px-6 py-4 text-gray-600 font-medium">{formatPaymentLabel(transaction.paymentMode)}</td>
                  </tr>
                )) : (
                  <tr>
                    <td colSpan="7" className="py-12 text-center text-gray-500">
                      No finance transactions available yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <div className="border-t border-gray-100 px-4 sm:px-6 py-4 flex flex-col sm:flex-row justify-between items-center gap-3 shrink-0 bg-white">
            <div className="flex items-center gap-2">
              <span className="text-xs text-gray-500 font-medium">
                Showing {topTransactions.length} of {sortedTransactions.length} transactions
              </span>
              {sortedTransactions.length > 5 && (
                <button
                  type="button"
                  onClick={() => setShowAllTransactions(!showAllTransactions)}
                  className="inline-flex md:hidden items-center gap-1 text-[11px] font-bold text-[#2E5E58] hover:text-[#1F3A34] px-2 py-0.5 rounded-md hover:bg-[#2E5E58]/10 transition-colors cursor-pointer border border-[#2E5E58]/20"
                >
                  {showAllTransactions ? "Show top 5" : `See more (${sortedTransactions.length - 5} remaining)`}
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={handleExport}
              className="flex items-center gap-1.5 px-4 py-2 bg-white border border-gray-300 text-gray-700 text-sm font-bold rounded-lg hover:bg-gray-50 transition-colors cursor-pointer shadow-sm w-full sm:w-auto justify-center"
            >
              <Download size={16} /> Export
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default Finance;

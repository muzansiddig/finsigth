import type { InvoiceRecord } from '../db/repository.js';
import { normalizeDigits } from './invoice-extraction.js';
import { roundMoney } from './invoice-validation.js';

export type VendorIntelligenceProfile = {
  vendorKey: string;
  displayName: string;
  aliases: string[];
  currency: string;
  invoiceCount: number;
  approvedCount: number;
  needsReviewCount: number;
  rejectedCount: number;
  totalApproved: number;
  totalPending: number;
  totalRejected: number;
  totalSpend: number;
  averageInvoiceAmount: number;
  minInvoiceAmount: number;
  maxInvoiceAmount: number;
  priceTrendPercent: number | null;
  disputeRate: number;
  overdueCount: number;
  lastInvoiceDate: string;
  invoiceIds: string[];
};

export type DuplicateCandidate = {
  id: string;
  invoiceId: string;
  duplicateOfInvoiceId: string;
  invoiceNumber: string;
  duplicateOfInvoiceNumber: string;
  supplier: string;
  duplicateOfSupplier: string;
  currency: string;
  amount: number;
  confidence: number;
  matchReason: string;
  reviewRequired: true;
};

export type AnomalyType =
  | 'vendor_price_deviation'
  | 'line_item_price_jump'
  | 'arithmetic_mismatch'
  | 'duplicate_risk';

export type AnomalySeverity = 'high' | 'medium' | 'low';

export type FinancialAnomalyAlert = {
  id: string;
  type: AnomalyType;
  severity: AnomalySeverity;
  invoiceId: string;
  invoiceNumber: string;
  supplier: string;
  currency: string;
  observedValue: number;
  baselineValue: number | null;
  deviationPercent: number | null;
  sampleSize: number | null;
  title: string;
  explanation: string;
  disclaimer: string;
  relatedInvoiceIds: string[];
};

export type MonthlySpendPoint = {
  month: string;
  spend: number;
  invoiceCount: number;
  momChangePercent: number | null;
  topSupplier: string | null;
};

export type CurrencySpendSummary = {
  currency: string;
  invoiceCount: number;
  approvedCount: number;
  needsReviewCount: number;
  rejectedCount: number;
  approvedSpend: number;
  pendingPayables: number;
  rejectedAmount: number;
  totalTax: number;
  monthlyTrend: MonthlySpendPoint[];
  payablesAging: {
    overdue: number;
    dueWithin30Days: number;
    dueLater: number;
    noDueDate: number;
  };
  topVendors: Array<{
    vendorKey: string;
    displayName: string;
    spend: number;
    sharePercent: number;
    invoiceCount: number;
  }>;
  keyInsights: string[];
};

export type FinancialIntelligenceOverview = {
  generatedAt: string;
  totalInvoices: number;
  currencies: string[];
  analytics: CurrencySpendSummary[];
  vendors: VendorIntelligenceProfile[];
  duplicates: DuplicateCandidate[];
  anomalies: FinancialAnomalyAlert[];
};

const NON_FRAUD_DISCLAIMER = 'Statistical deviation requires human review and does not prove fraud.';

const CORPORATE_SUFFIXES = new Set([
  'llc', 'ltd', 'limited', 'inc', 'incorporated', 'corp', 'corporation', 'co', 'company',
  'plc', 'gmbh', 'sa', 'sarl', 'trading', 'est', 'group',
  'شركه', 'موسسه', 'مؤسسه', 'ذمم', 'المحدوده', 'للتجاره', 'التجاريه', 'مجموعه',
]);

export function normalizeArabicAndLatinText(value: string): string {
  return normalizeDigits(value)
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeSupplierName(raw: string): string {
  const cleaned = normalizeArabicAndLatinText(raw);
  const tokens = cleaned.split(' ').filter(Boolean);
  const significant = tokens.filter((token) => !CORPORATE_SUFFIXES.has(token));
  return (significant.length > 0 ? significant : tokens).join(' ');
}

export function normalizeInvoiceNumberKey(raw: string): string {
  return normalizeDigits(raw)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');
}

function daysBetweenIsoDates(first: string, second: string): number {
  const a = Date.parse(`${first}T00:00:00.000Z`);
  const b = Date.parse(`${second}T00:00:00.000Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) return Number.POSITIVE_INFINITY;
  return Math.abs(a - b) / (1000 * 60 * 60 * 24);
}

function todayIso(now: Date): string {
  return now.toISOString().slice(0, 10);
}

function addDaysIso(now: Date, days: number): string {
  const copy = new Date(now.getTime() + days * 24 * 60 * 60 * 1000);
  return copy.toISOString().slice(0, 10);
}

function roundPercent(value: number): number {
  return Math.round((value + Number.EPSILON) * 10) / 10;
}

export function buildVendorProfiles(invoices: InvoiceRecord[], now = new Date()): VendorIntelligenceProfile[] {
  const groups = new Map<string, InvoiceRecord[]>();
  const today = todayIso(now);

  for (const invoice of invoices) {
    const vendorKey = normalizeSupplierName(invoice.supplier) || invoice.supplier.trim().toLowerCase();
    const compositeKey = `${vendorKey}::${invoice.currency}`;
    const list = groups.get(compositeKey) ?? [];
    list.push(invoice);
    groups.set(compositeKey, list);
  }

  const profiles: VendorIntelligenceProfile[] = [];

  for (const [compositeKey, group] of groups.entries()) {
    const [vendorKey, currency] = compositeKey.split('::');
    const sorted = [...group].sort((a, b) =>
      a.issueDate.localeCompare(b.issueDate) || a.createdAt.getTime() - b.createdAt.getTime(),
    );
    const aliases = [...new Set(sorted.map((item) => item.supplier.trim()))];
    const displayName = sorted[sorted.length - 1].supplier.trim();

    let approvedCount = 0;
    let needsReviewCount = 0;
    let rejectedCount = 0;
    let totalApproved = 0;
    let totalPending = 0;
    let totalRejected = 0;
    let overdueCount = 0;
    const activeAmounts: number[] = [];

    for (const item of sorted) {
      const amount = Number(item.total);
      if (item.status === 'approved') {
        approvedCount += 1;
        totalApproved += amount;
        activeAmounts.push(amount);
      } else if (item.status === 'rejected') {
        rejectedCount += 1;
        totalRejected += amount;
      } else {
        needsReviewCount += 1;
        totalPending += amount;
        activeAmounts.push(amount);
        if (item.dueDate && item.dueDate < today) {
          overdueCount += 1;
        }
      }
    }

    const allAmounts = sorted.map((item) => Number(item.total));
    const metricAmounts = activeAmounts.length > 0 ? activeAmounts : allAmounts;
    const totalSpend = roundMoney(totalApproved + totalPending);
    const averageInvoiceAmount = roundMoney(
      metricAmounts.reduce((sum, val) => sum + val, 0) / metricAmounts.length,
    );

    // Compare recent half (or latest invoice) against prior baseline in chronological order.
    let priceTrendPercent: number | null = null;
    const nonRejected = sorted.filter((item) => item.status !== 'rejected');
    if (nonRejected.length >= 2) {
      const splitIndex = Math.max(1, Math.floor(nonRejected.length / 2));
      const prior = nonRejected.slice(0, splitIndex);
      const recent = nonRejected.slice(splitIndex);
      const priorMean = prior.reduce((sum, item) => sum + Number(item.total), 0) / prior.length;
      const recentMean = recent.reduce((sum, item) => sum + Number(item.total), 0) / recent.length;
      if (priorMean > 0) {
        priceTrendPercent = roundPercent(((recentMean - priorMean) / priorMean) * 100);
      }
    }

    profiles.push({
      vendorKey,
      displayName,
      aliases,
      currency,
      invoiceCount: sorted.length,
      approvedCount,
      needsReviewCount,
      rejectedCount,
      totalApproved: roundMoney(totalApproved),
      totalPending: roundMoney(totalPending),
      totalRejected: roundMoney(totalRejected),
      totalSpend,
      averageInvoiceAmount,
      minInvoiceAmount: roundMoney(Math.min(...metricAmounts)),
      maxInvoiceAmount: roundMoney(Math.max(...metricAmounts)),
      priceTrendPercent,
      disputeRate: Math.round((rejectedCount / sorted.length) * 10000) / 10000,
      overdueCount,
      lastInvoiceDate: sorted[sorted.length - 1].issueDate,
      invoiceIds: sorted.map((item) => item.id),
    });
  }

  return profiles.sort((a, b) => b.totalSpend - a.totalSpend || a.displayName.localeCompare(b.displayName));
}

export function detectDuplicateCandidates(invoices: InvoiceRecord[]): DuplicateCandidate[] {
  const candidates: DuplicateCandidate[] = [];
  const seenPairs = new Set<string>();

  for (let i = 0; i < invoices.length; i += 1) {
    const left = invoices[i];
    const leftVendor = normalizeSupplierName(left.supplier);
    const leftNumber = normalizeInvoiceNumberKey(left.invoiceNumber);
    const leftTotal = roundMoney(Number(left.total));

    for (let j = i + 1; j < invoices.length; j += 1) {
      const right = invoices[j];
      const pairKey = [left.id, right.id].sort().join('::');
      if (seenPairs.has(pairKey)) continue;

      const rightVendor = normalizeSupplierName(right.supplier);
      const rightNumber = normalizeInvoiceNumberKey(right.invoiceNumber);
      const rightTotal = roundMoney(Number(right.total));

      let matchReason: string | null = null;
      let confidence = 0;

      if (leftVendor && leftVendor === rightVendor && leftNumber && leftNumber === rightNumber) {
        matchReason = 'Normalized supplier name and invoice number match across spelling or formatting differences.';
        confidence = 0.95;
      } else if (
        leftNumber &&
        leftNumber === rightNumber &&
        left.currency === right.currency &&
        Math.abs(leftTotal - rightTotal) <= 0.01
      ) {
        matchReason = 'Identical normalized invoice number, currency, and total amount.';
        confidence = 0.88;
      } else if (
        leftVendor &&
        leftVendor === rightVendor &&
        left.currency === right.currency &&
        Math.abs(leftTotal - rightTotal) <= 0.01 &&
        daysBetweenIsoDates(left.issueDate, right.issueDate) <= 7
      ) {
        matchReason = 'Same normalized vendor and identical total amount issued within 7 days.';
        confidence = 0.78;
      }

      if (matchReason) {
        seenPairs.add(pairKey);
        const newer = left.createdAt.getTime() >= right.createdAt.getTime() ? left : right;
        const older = newer === left ? right : left;
        candidates.push({
          id: `dup:${older.id}:${newer.id}`,
          invoiceId: newer.id,
          duplicateOfInvoiceId: older.id,
          invoiceNumber: newer.invoiceNumber,
          duplicateOfInvoiceNumber: older.invoiceNumber,
          supplier: newer.supplier,
          duplicateOfSupplier: older.supplier,
          currency: newer.currency,
          amount: roundMoney(Number(newer.total)),
          confidence,
          matchReason,
          reviewRequired: true,
        });
      }
    }
  }

  return candidates.sort((a, b) => b.confidence - a.confidence);
}

export function detectFinancialAnomalies(
  invoices: InvoiceRecord[],
  duplicates: DuplicateCandidate[] = detectDuplicateCandidates(invoices),
): FinancialAnomalyAlert[] {
  const alerts: FinancialAnomalyAlert[] = [];

  // 1. Vendor rolling total deviation (same normalized vendor & currency, >= 2 prior non-rejected invoices).
  const byVendorCurrency = new Map<string, InvoiceRecord[]>();
  for (const invoice of invoices) {
    if (invoice.status === 'rejected') continue;
    const key = `${normalizeSupplierName(invoice.supplier)}::${invoice.currency}`;
    const list = byVendorCurrency.get(key) ?? [];
    list.push(invoice);
    byVendorCurrency.set(key, list);
  }

  for (const group of byVendorCurrency.values()) {
    const chronological = [...group].sort((a, b) =>
      a.issueDate.localeCompare(b.issueDate) || a.createdAt.getTime() - b.createdAt.getTime(),
    );
    if (chronological.length < 3) continue;

    for (let index = 2; index < chronological.length; index += 1) {
      const current = chronological[index];
      const priorWindow = chronological.slice(Math.max(0, index - 6), index);
      const priorValues = priorWindow.map((item) => Number(item.total));
      const mean = priorValues.reduce((sum, value) => sum + value, 0) / priorValues.length;
      if (mean <= 0) continue;

      const observed = Number(current.total);
      const deviationPercent = roundPercent(((observed - mean) / mean) * 100);
      const variance = priorValues.reduce((sum, value) => sum + (value - mean) ** 2, 0) / priorValues.length;
      const stdDev = Math.sqrt(variance);
      const zScore = stdDev > 0 ? (observed - mean) / stdDev : Number.POSITIVE_INFINITY;

      if (deviationPercent >= 35 && (zScore >= 1.5 || deviationPercent >= 50)) {
        alerts.push({
          id: `anom:vendor-spike:${current.id}`,
          type: 'vendor_price_deviation',
          severity: deviationPercent >= 60 ? 'high' : 'medium',
          invoiceId: current.id,
          invoiceNumber: current.invoiceNumber,
          supplier: current.supplier,
          currency: current.currency,
          observedValue: roundMoney(observed),
          baselineValue: roundMoney(mean),
          deviationPercent,
          sampleSize: priorWindow.length,
          title: `Vendor total +${deviationPercent}% above rolling baseline`,
          explanation: `Invoice total (${roundMoney(observed).toFixed(2)} ${current.currency}) is ${deviationPercent}% higher than the average of the prior ${priorWindow.length} invoice(s) from ${current.supplier} (${roundMoney(mean).toFixed(2)} ${current.currency}).`,
          disclaimer: NON_FRAUD_DISCLAIMER,
          relatedInvoiceIds: priorWindow.map((item) => item.id),
        });
      }
    }
  }

  // 2. Line-item unit price jumps across recurring items from the same vendor & currency.
  const itemHistory = new Map<string, Array<{ invoice: InvoiceRecord; unitPrice: number; description: string }>>();
  const orderedInvoices = [...invoices]
    .filter((invoice) => invoice.status !== 'rejected')
    .sort((a, b) => a.issueDate.localeCompare(b.issueDate) || a.createdAt.getTime() - b.createdAt.getTime());

  for (const invoice of orderedInvoices) {
    const vendorKey = normalizeSupplierName(invoice.supplier);
    for (const item of invoice.lineItems) {
      const itemKey = `${vendorKey}::${invoice.currency}::${normalizeArabicAndLatinText(item.description)}`;
      const history = itemHistory.get(itemKey) ?? [];
      const unitPrice = Number(item.unitPrice);

      if (history.length >= 2 && unitPrice > 0) {
        const priorMean = history.reduce((sum, entry) => sum + entry.unitPrice, 0) / history.length;
        if (priorMean > 0) {
          const deviationPercent = roundPercent(((unitPrice - priorMean) / priorMean) * 100);
          if (deviationPercent >= 25) {
            alerts.push({
              id: `anom:item-jump:${invoice.id}:${normalizeArabicAndLatinText(item.description)}`,
              type: 'line_item_price_jump',
              severity: deviationPercent >= 50 ? 'high' : 'medium',
              invoiceId: invoice.id,
              invoiceNumber: invoice.invoiceNumber,
              supplier: invoice.supplier,
              currency: invoice.currency,
              observedValue: roundMoney(unitPrice),
              baselineValue: roundMoney(priorMean),
              deviationPercent,
              sampleSize: history.length,
              title: `Line-item unit price +${deviationPercent}%`,
              explanation: `Unit price for "${item.description}" (${roundMoney(unitPrice).toFixed(2)} ${invoice.currency}) increased ${deviationPercent}% over the prior ${history.length} bill(s) averaging ${roundMoney(priorMean).toFixed(2)} ${invoice.currency}.`,
              disclaimer: NON_FRAUD_DISCLAIMER,
              relatedInvoiceIds: history.map((entry) => entry.invoice.id),
            });
          }
        }
      }

      history.push({ invoice, unitPrice, description: item.description });
      itemHistory.set(itemKey, history);
    }
  }

  // 3. Internal arithmetic / unusually high tax contradictions.
  for (const invoice of invoices) {
    if (invoice.status === 'rejected') continue;
    const subtotal = Number(invoice.subtotal);
    const tax = Number(invoice.tax);
    const total = Number(invoice.total);
    const lineSubtotal = roundMoney(invoice.lineItems.reduce((sum, item) => sum + Number(item.amount), 0));

    if (Math.abs(lineSubtotal - subtotal) > 0.01 || Math.abs(subtotal + tax - total) > 0.01) {
      alerts.push({
        id: `anom:math:${invoice.id}`,
        type: 'arithmetic_mismatch',
        severity: 'high',
        invoiceId: invoice.id,
        invoiceNumber: invoice.invoiceNumber,
        supplier: invoice.supplier,
        currency: invoice.currency,
        observedValue: roundMoney(total),
        baselineValue: roundMoney(lineSubtotal + tax),
        deviationPercent: lineSubtotal + tax > 0
          ? roundPercent(((total - (lineSubtotal + tax)) / (lineSubtotal + tax)) * 100)
          : null,
        sampleSize: null,
        title: 'Invoice arithmetic contradiction',
        explanation: `Stored subtotal (${subtotal.toFixed(2)}), line items sum (${lineSubtotal.toFixed(2)}), tax (${tax.toFixed(2)}), and total (${total.toFixed(2)} ${invoice.currency}) do not reconcile.`,
        disclaimer: NON_FRAUD_DISCLAIMER,
        relatedInvoiceIds: [],
      });
    } else if (subtotal > 0 && tax / subtotal > 0.30) {
      const taxRate = roundPercent((tax / subtotal) * 100);
      alerts.push({
        id: `anom:tax-rate:${invoice.id}`,
        type: 'arithmetic_mismatch',
        severity: 'medium',
        invoiceId: invoice.id,
        invoiceNumber: invoice.invoiceNumber,
        supplier: invoice.supplier,
        currency: invoice.currency,
        observedValue: roundMoney(tax),
        baselineValue: roundMoney(subtotal),
        deviationPercent: taxRate,
        sampleSize: null,
        title: `Unusually high tax rate (${taxRate}%)`,
        explanation: `Tax (${tax.toFixed(2)} ${invoice.currency}) is ${taxRate}% of subtotal (${subtotal.toFixed(2)} ${invoice.currency}), exceeding the 30% review threshold.`,
        disclaimer: NON_FRAUD_DISCLAIMER,
        relatedInvoiceIds: [],
      });
    }
  }

  // 4. Fuzzy duplicate hints surfaced as review alerts.
  for (const duplicate of duplicates) {
    alerts.push({
      id: `anom:${duplicate.id}`,
      type: 'duplicate_risk',
      severity: duplicate.confidence >= 0.9 ? 'high' : 'medium',
      invoiceId: duplicate.invoiceId,
      invoiceNumber: duplicate.invoiceNumber,
      supplier: duplicate.supplier,
      currency: duplicate.currency,
      observedValue: duplicate.amount,
      baselineValue: duplicate.amount,
      deviationPercent: null,
      sampleSize: 2,
      title: `Possible duplicate of ${duplicate.duplicateOfInvoiceNumber}`,
      explanation: `${duplicate.matchReason} Compare ${duplicate.invoiceNumber} against ${duplicate.duplicateOfInvoiceNumber}.`,
      disclaimer: 'Duplicate hints never delete invoices automatically; verify both source documents before acting.',
      relatedInvoiceIds: [duplicate.duplicateOfInvoiceId],
    });
  }

  const severityRank: Record<AnomalySeverity, number> = { high: 3, medium: 2, low: 1 };
  return alerts.sort((a, b) => severityRank[b.severity] - severityRank[a.severity]);
}

export function buildFinancialAnalytics(invoices: InvoiceRecord[], now = new Date()): CurrencySpendSummary[] {
  const byCurrency = new Map<string, InvoiceRecord[]>();
  const today = todayIso(now);
  const in30Days = addDaysIso(now, 30);

  for (const invoice of invoices) {
    const list = byCurrency.get(invoice.currency) ?? [];
    list.push(invoice);
    byCurrency.set(invoice.currency, list);
  }

  const summaries: CurrencySpendSummary[] = [];

  for (const [currency, group] of byCurrency.entries()) {
    let approvedCount = 0;
    let needsReviewCount = 0;
    let rejectedCount = 0;
    let approvedSpend = 0;
    let pendingPayables = 0;
    let rejectedAmount = 0;
    let totalTax = 0;
    const payablesAging = {
      overdue: 0,
      dueWithin30Days: 0,
      dueLater: 0,
      noDueDate: 0,
    };

    const monthMap = new Map<string, { spend: number; count: number; bySupplier: Map<string, number> }>();
    const vendorSpendMap = new Map<string, { displayName: string; spend: number; invoiceCount: number }>();

    for (const invoice of group) {
      const total = Number(invoice.total);
      const tax = Number(invoice.tax);
      if (invoice.status === 'approved') {
        approvedCount += 1;
        approvedSpend += total;
        totalTax += tax;
      } else if (invoice.status === 'rejected') {
        rejectedCount += 1;
        rejectedAmount += total;
      } else {
        needsReviewCount += 1;
        pendingPayables += total;
        totalTax += tax;
        if (!invoice.dueDate) {
          payablesAging.noDueDate += total;
        } else if (invoice.dueDate < today) {
          payablesAging.overdue += total;
        } else if (invoice.dueDate <= in30Days) {
          payablesAging.dueWithin30Days += total;
        } else {
          payablesAging.dueLater += total;
        }
      }

      if (invoice.status !== 'rejected') {
        const month = invoice.issueDate.slice(0, 7);
        const bucket = monthMap.get(month) ?? { spend: 0, count: 0, bySupplier: new Map() };
        bucket.spend += total;
        bucket.count += 1;
        bucket.bySupplier.set(invoice.supplier, (bucket.bySupplier.get(invoice.supplier) ?? 0) + total);
        monthMap.set(month, bucket);

        const vendorKey = normalizeSupplierName(invoice.supplier) || invoice.supplier.trim().toLowerCase();
        const vendorEntry = vendorSpendMap.get(vendorKey) ?? {
          displayName: invoice.supplier.trim(),
          spend: 0,
          invoiceCount: 0,
        };
        vendorEntry.spend += total;
        vendorEntry.invoiceCount += 1;
        vendorSpendMap.set(vendorKey, vendorEntry);
      }
    }

    const sortedMonths = [...monthMap.entries()].sort(([a], [b]) => a.localeCompare(b));
    const monthlyTrend: MonthlySpendPoint[] = sortedMonths.map(([month, bucket], index) => {
      const prevSpend = index > 0 ? sortedMonths[index - 1][1].spend : 0;
      const momChangePercent = index > 0 && prevSpend > 0
        ? roundPercent(((bucket.spend - prevSpend) / prevSpend) * 100)
        : null;
      const topSupplierEntry = [...bucket.bySupplier.entries()].sort((a, b) => b[1] - a[1])[0];
      return {
        month,
        spend: roundMoney(bucket.spend),
        invoiceCount: bucket.count,
        momChangePercent,
        topSupplier: topSupplierEntry ? topSupplierEntry[0] : null,
      };
    });

    const activeTotalSpend = roundMoney(approvedSpend + pendingPayables);
    const topVendors = [...vendorSpendMap.entries()]
      .sort((a, b) => b[1].spend - a[1].spend)
      .slice(0, 5)
      .map(([vendorKey, entry]) => ({
        vendorKey,
        displayName: entry.displayName,
        spend: roundMoney(entry.spend),
        sharePercent: activeTotalSpend > 0 ? roundPercent((entry.spend / activeTotalSpend) * 100) : 0,
        invoiceCount: entry.invoiceCount,
      }));

    const keyInsights: string[] = [];
    if (monthlyTrend.length >= 2) {
      const latest = monthlyTrend[monthlyTrend.length - 1];
      if (latest.momChangePercent !== null) {
        const direction = latest.momChangePercent >= 0 ? 'increased' : 'decreased';
        keyInsights.push(
          `${currency} spend in ${latest.month} ${direction} by ${Math.abs(latest.momChangePercent)}% month-over-month${latest.topSupplier ? ` (largest contributor: ${latest.topSupplier})` : ''}.`,
        );
      }
    }
    if (topVendors.length > 0 && activeTotalSpend > 0) {
      keyInsights.push(
        `${topVendors[0].displayName} accounts for ${topVendors[0].sharePercent}% of active ${currency} spend across ${topVendors[0].invoiceCount} invoice(s).`,
      );
    }
    if (payablesAging.overdue > 0) {
      keyInsights.push(
        `${roundMoney(payablesAging.overdue).toFixed(2)} ${currency} in unapproved invoices is past its due date and requires review.`,
      );
    }

    summaries.push({
      currency,
      invoiceCount: group.length,
      approvedCount,
      needsReviewCount,
      rejectedCount,
      approvedSpend: roundMoney(approvedSpend),
      pendingPayables: roundMoney(pendingPayables),
      rejectedAmount: roundMoney(rejectedAmount),
      totalTax: roundMoney(totalTax),
      monthlyTrend,
      payablesAging: {
        overdue: roundMoney(payablesAging.overdue),
        dueWithin30Days: roundMoney(payablesAging.dueWithin30Days),
        dueLater: roundMoney(payablesAging.dueLater),
        noDueDate: roundMoney(payablesAging.noDueDate),
      },
      topVendors,
      keyInsights,
    });
  }

  return summaries.sort((a, b) => (b.approvedSpend + b.pendingPayables) - (a.approvedSpend + a.pendingPayables));
}

export function buildFinancialIntelligenceOverview(
  invoices: InvoiceRecord[],
  now = new Date(),
): FinancialIntelligenceOverview {
  const vendors = buildVendorProfiles(invoices, now);
  const duplicates = detectDuplicateCandidates(invoices);
  const anomalies = detectFinancialAnomalies(invoices, duplicates);
  const analytics = buildFinancialAnalytics(invoices, now);

  return {
    generatedAt: now.toISOString(),
    totalInvoices: invoices.length,
    currencies: analytics.map((summary) => summary.currency),
    analytics,
    vendors,
    duplicates,
    anomalies,
  };
}

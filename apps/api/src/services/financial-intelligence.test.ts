import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { InvoiceRecord } from '../db/repository.js';
import {
  buildFinancialAnalytics,
  buildFinancialIntelligenceOverview,
  buildVendorProfiles,
  detectDuplicateCandidates,
  detectFinancialAnomalies,
  normalizeSupplierName,
} from './financial-intelligence.js';

function makeInvoice(overrides: Partial<InvoiceRecord> & { id: string }): InvoiceRecord {
  return {
    invoiceNumber: `INV-${overrides.id}`,
    supplier: 'Northwind Trading LLC',
    issueDate: '2026-10-01',
    dueDate: '2026-10-30',
    currency: 'USD',
    subtotal: '100.00',
    tax: '15.00',
    total: '115.00',
    confidence: '0.9600',
    status: 'approved',
    createdAt: new Date('2026-10-01T10:00:00.000Z'),
    lineItems: [
      { description: 'Cloud Hosting', quantity: '1.0000', unitPrice: '100.00', amount: '100.00' },
    ],
    ...overrides,
  };
}

describe('financial intelligence engine', () => {
  it('normalizes Arabic and English supplier names across suffixes and character variants', () => {
    assert.equal(normalizeSupplierName('Northwind Trading LLC'), normalizeSupplierName('Northwind, Ltd.'));
    assert.equal(normalizeSupplierName('شركة النور للتجارة'), normalizeSupplierName('مؤسسة النور'));
    assert.equal(normalizeSupplierName('ألفا التقنية'), normalizeSupplierName('الفا التقنيه'));
  });

  it('builds currency-partitioned spend analytics without mixing currencies', () => {
    const invoices: InvoiceRecord[] = [
      makeInvoice({ id: '1', currency: 'USD', issueDate: '2026-09-10', total: '200.00', subtotal: '180.00', tax: '20.00', status: 'approved' }),
      makeInvoice({ id: '2', currency: 'USD', issueDate: '2026-10-10', dueDate: '2026-10-15', total: '300.00', subtotal: '270.00', tax: '30.00', status: 'needs_review' }),
      makeInvoice({ id: '3', currency: 'SAR', supplier: 'شركة النور للتجارة', issueDate: '2026-10-12', total: '1000.00', subtotal: '870.00', tax: '130.00', status: 'approved' }),
    ];

    const analytics = buildFinancialAnalytics(invoices, new Date('2026-10-20T00:00:00.000Z'));
    assert.equal(analytics.length, 2);

    const usd = analytics.find((entry) => entry.currency === 'USD');
    const sar = analytics.find((entry) => entry.currency === 'SAR');
    assert.ok(usd);
    assert.ok(sar);
    assert.equal(usd.approvedSpend, 200);
    assert.equal(usd.pendingPayables, 300);
    assert.equal(usd.payablesAging.overdue, 300);
    assert.equal(usd.monthlyTrend.length, 2);
    assert.equal(usd.monthlyTrend[1].momChangePercent, 50);
    assert.equal(sar.approvedSpend, 1000);
    assert.equal(sar.pendingPayables, 0);
  });

  it('merges vendor aliases and computes price trends and dispute rates', () => {
    const invoices: InvoiceRecord[] = [
      makeInvoice({ id: '1', supplier: 'شركة النور للتجارة', currency: 'SAR', issueDate: '2026-08-01', total: '500.00', status: 'approved' }),
      makeInvoice({ id: '2', supplier: 'مؤسسة النور', currency: 'SAR', issueDate: '2026-09-01', total: '600.00', status: 'approved' }),
      makeInvoice({ id: '3', supplier: 'شركة النور للتجارة', currency: 'SAR', issueDate: '2026-10-01', total: '600.00', status: 'rejected' }),
    ];

    const profiles = buildVendorProfiles(invoices, new Date('2026-10-15T00:00:00.000Z'));
    assert.equal(profiles.length, 1);
    assert.equal(profiles[0].aliases.length, 2);
    assert.equal(profiles[0].invoiceCount, 3);
    assert.equal(profiles[0].totalSpend, 1100);
    assert.equal(profiles[0].priceTrendPercent, 20);
    assert.equal(profiles[0].disputeRate, 0.3333);
  });

  it('detects fuzzy duplicates across invoice-number formatting and short date windows', () => {
    const invoices: InvoiceRecord[] = [
      makeInvoice({ id: 'a', supplier: 'Northwind Trading LLC', invoiceNumber: 'INV-2026-01', issueDate: '2026-10-01', total: '500.00', createdAt: new Date('2026-10-01T08:00:00Z') }),
      makeInvoice({ id: 'b', supplier: 'Northwind Ltd', invoiceNumber: 'INV 2026 01', issueDate: '2026-10-02', total: '500.00', createdAt: new Date('2026-10-02T08:00:00Z') }),
      makeInvoice({ id: 'c', supplier: 'Northwind Ltd', invoiceNumber: 'DIFF-99', issueDate: '2026-10-04', total: '500.00', createdAt: new Date('2026-10-04T08:00:00Z') }),
    ];

    const duplicates = detectDuplicateCandidates(invoices);
    assert.ok(duplicates.some((candidate) => candidate.confidence === 0.95 && candidate.reviewRequired === true));
    assert.ok(duplicates.some((candidate) => candidate.confidence === 0.78));
  });

  it('flags statistical vendor total spikes and line-item unit price jumps with explicit non-fraud disclaimer', () => {
    const invoices: InvoiceRecord[] = [
      makeInvoice({
        id: '1', issueDate: '2026-07-01', subtotal: '100.00', tax: '10.00', total: '110.00',
        lineItems: [{ description: 'Dedicated Server', quantity: '1.0000', unitPrice: '100.00', amount: '100.00' }],
      }),
      makeInvoice({
        id: '2', issueDate: '2026-08-01', subtotal: '105.00', tax: '10.50', total: '115.50',
        lineItems: [{ description: 'Dedicated Server', quantity: '1.0000', unitPrice: '105.00', amount: '105.00' }],
      }),
      makeInvoice({
        id: '3', issueDate: '2026-09-01', subtotal: '180.00', tax: '18.00', total: '198.00',
        lineItems: [{ description: 'Dedicated Server', quantity: '1.0000', unitPrice: '180.00', amount: '180.00' }],
      }),
    ];

    const anomalies = detectFinancialAnomalies(invoices);
    const vendorSpike = anomalies.find((alert) => alert.type === 'vendor_price_deviation');
    const itemJump = anomalies.find((alert) => alert.type === 'line_item_price_jump');

    assert.ok(vendorSpike);
    assert.equal(vendorSpike.invoiceId, '3');
    assert.equal(vendorSpike.severity, 'high');
    assert.ok((vendorSpike.deviationPercent ?? 0) > 60);
    assert.ok(vendorSpike.disclaimer.includes('does not prove fraud'));

    assert.ok(itemJump);
    assert.equal(itemJump.invoiceId, '3');
    assert.ok((itemJump.deviationPercent ?? 0) > 70);

    const overview = buildFinancialIntelligenceOverview(invoices, new Date('2026-10-01T00:00:00.000Z'));
    assert.equal(overview.totalInvoices, 3);
    assert.deepEqual(overview.currencies, ['USD']);
    assert.ok(overview.anomalies.length >= 2);
  });
});

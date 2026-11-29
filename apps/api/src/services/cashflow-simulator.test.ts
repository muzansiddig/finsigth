import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { InvoiceRecord } from '../db/repository.js';
import { buildCashFlowForecast, runWhatIfSimulation } from './cashflow-simulator.js';

function makeInvoice(overrides: Partial<InvoiceRecord> & { id: string }): InvoiceRecord {
  return {
    invoiceNumber: `INV-${overrides.id}`,
    supplier: 'Northwind Trading LLC',
    issueDate: '2026-09-01',
    dueDate: '2026-10-15',
    currency: 'USD',
    subtotal: '900.00',
    tax: '100.00',
    total: '1000.00',
    confidence: '0.9600',
    status: 'approved',
    createdAt: new Date('2026-09-01T10:00:00.000Z'),
    lineItems: [
      { description: 'Cloud Infrastructure', quantity: '1.0000', unitPrice: '900.00', amount: '900.00' },
    ],
    ...overrides,
  };
}

describe('predictive cash flow and what-if simulator', () => {
  it('computes currency-partitioned 30/60/90-day forecasts with ordered scenarios', () => {
    const invoices: InvoiceRecord[] = [
      makeInvoice({ id: '1', currency: 'USD', issueDate: '2026-08-05', total: '1000.00', status: 'approved' }),
      makeInvoice({ id: '2', currency: 'USD', issueDate: '2026-09-05', total: '1200.00', status: 'approved' }),
      makeInvoice({ id: '3', currency: 'USD', issueDate: '2026-10-01', dueDate: '2026-10-20', total: '800.00', status: 'needs_review' }),
      makeInvoice({ id: '4', currency: 'SAR', supplier: 'شركة النور', issueDate: '2026-10-01', dueDate: '2026-10-10', total: '5000.00', status: 'needs_review' }),
    ];

    const result = buildCashFlowForecast(invoices, new Date('2026-10-05T00:00:00.000Z'));
    assert.equal(result.forecasts.length, 2);

    const usd = result.forecasts.find((f) => f.currency === 'USD');
    assert.ok(usd);
    assert.equal(usd.knownDue30Days, 800);
    assert.equal(usd.historicalMonthlyAverage, 1000);
    const [opt, base, cons] = usd.scenarios;
    assert.equal(opt.scenario, 'optimistic');
    assert.equal(base.scenario, 'baseline');
    assert.equal(cons.scenario, 'conservative');
    assert.ok(opt.projected30Days <= base.projected30Days && base.projected30Days <= cons.projected30Days);
    assert.ok(base.projected90Days >= base.projected60Days && base.projected60Days >= base.projected30Days);
  });

  it('simulates vendor cost shocks, single-vendor targeting, and revenue impact deterministically', () => {
    const invoices: InvoiceRecord[] = [
      makeInvoice({ id: '1', supplier: 'Northwind Trading LLC', issueDate: '2026-09-01', total: '1000.00' }),
      makeInvoice({ id: '2', supplier: 'Contoso Logistics', issueDate: '2026-09-10', total: '500.00' }),
    ];

    const allShock = runWhatIfSimulation(invoices, {
      currency: 'USD',
      vendorCostChangePercent: 15,
      revenueBaselineMonthly: 3000,
      revenueChangePercent: -20,
      horizonMonths: 3,
    });
    assert.equal(allShock.baselineMonthlySpend, 1500);
    assert.equal(allShock.simulatedMonthlySpend, 1725);
    assert.equal(allShock.spendDelta, 675);
    assert.equal(allShock.spendDeltaPercent, 15);
    assert.ok(allShock.revenueImpact);
    assert.equal(allShock.revenueImpact.baselineHorizonRevenue, 9000);
    assert.equal(allShock.revenueImpact.simulatedHorizonRevenue, 7200);
    assert.equal(allShock.revenueImpact.netCashDelta, -2475);

    const singleVendorShock = runWhatIfSimulation(invoices, {
      currency: 'USD',
      vendorCostChangePercent: 20,
      targetVendorKey: 'Northwind LLC',
      revenueChangePercent: 0,
      horizonMonths: 2,
    });
    assert.equal(singleVendorShock.baselineMonthlySpend, 1500);
    assert.equal(singleVendorShock.simulatedMonthlySpend, 1700);
    assert.equal(singleVendorShock.affectedVendors.length, 1);
  });
});

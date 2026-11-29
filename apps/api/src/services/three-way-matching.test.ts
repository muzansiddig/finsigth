import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { InvoiceRecord } from '../db/repository.js';
import {
  buildFinancialEvidenceGraph,
  evaluateThreeWayMatching,
  type GoodsReceiptRecord,
  type PurchaseOrderRecord,
} from './three-way-matching.js';

const baseInvoice: InvoiceRecord = {
  id: 'inv-1',
  invoiceNumber: 'INV-100',
  supplier: 'شركة النور للتجارة',
  issueDate: '2026-10-05',
  dueDate: '2026-10-30',
  currency: 'SAR',
  subtotal: '1000.00',
  tax: '150.00',
  total: '1150.00',
  confidence: '0.9600',
  status: 'needs_review',
  createdAt: new Date('2026-10-05T10:00:00Z'),
  lineItems: [
    { description: 'خوادم سحابية', quantity: '2.0000', unitPrice: '500.00', amount: '1000.00' },
  ],
};

const basePo: PurchaseOrderRecord = {
  id: 'po-1',
  poNumber: 'PO-100',
  supplier: 'مؤسسة النور',
  issueDate: '2026-10-01',
  expectedDate: '2026-10-10',
  currency: 'SAR',
  subtotal: '1000.00',
  tax: '150.00',
  total: '1150.00',
  status: 'open',
  createdAt: new Date('2026-10-01T10:00:00Z'),
  lineItems: [
    { description: 'خوادم سحابية', quantity: '2.0000', unitPrice: '500.00', amount: '1000.00' },
  ],
};

const baseReceipt: GoodsReceiptRecord = {
  id: 'grn-1',
  purchaseOrderId: 'po-1',
  receiptNumber: 'GRN-100',
  supplier: 'مؤسسة النور',
  receivedDate: '2026-10-03',
  notes: 'Delivered in full',
  createdAt: new Date('2026-10-03T10:00:00Z'),
  items: [
    { description: 'خوادم سحابية', receivedQuantity: '2.0000' },
  ],
};

describe('three-way matching and relational evidence graph', () => {
  it('matches bilingual Arabic/English invoice, PO, and receipt when quantities, prices, and tax reconcile', () => {
    const [result] = evaluateThreeWayMatching([baseInvoice], [basePo], [baseReceipt]);
    assert.equal(result.status, 'matched');
    assert.equal(result.poNumber, 'PO-100');
    assert.deepEqual(result.receiptNumbers, ['GRN-100']);
    assert.equal(result.variances.length, 0);
  });

  it('detects over-billing against received quantity and unit-price variance against PO', () => {
    const partialReceipt: GoodsReceiptRecord = {
      ...baseReceipt,
      items: [{ description: 'خوادم سحابية', receivedQuantity: '1.0000' }],
    };
    const priceyInvoice: InvoiceRecord = {
      ...baseInvoice,
      subtotal: '1200.00',
      tax: '180.00',
      total: '1380.00',
      lineItems: [
        { description: 'خوادم سحابية', quantity: '2.0000', unitPrice: '600.00', amount: '1200.00' },
      ],
    };

    const [result] = evaluateThreeWayMatching([priceyInvoice], [basePo], [partialReceipt]);
    assert.equal(result.status, 'variance_detected');
    assert.ok(result.variances.some((v) => v.includes('exceeds received qty')));
    assert.ok(result.variances.some((v) => v.includes('differs from PO unit price')));
    assert.equal(result.totalVariance, 230);
  });

  it('builds a connected Financial Evidence Graph and supports focused node traversal', () => {
    const full = buildFinancialEvidenceGraph([baseInvoice], [basePo], [baseReceipt]);
    assert.equal(full.summary.vendors, 1);
    assert.equal(full.summary.invoices, 1);
    assert.equal(full.summary.purchaseOrders, 1);
    assert.equal(full.summary.goodsReceipts, 1);
    assert.ok(full.edges.some((e) => e.relation === 'matched_to_po'));
    assert.ok(full.edges.some((e) => e.relation === 'received_against_po'));

    const focused = buildFinancialEvidenceGraph([baseInvoice], [basePo], [baseReceipt], [], 'po:po-1');
    assert.ok(focused.nodes.some((n) => n.id === 'po:po-1'));
    assert.ok(focused.nodes.some((n) => n.id === 'invoice:inv-1'));
    assert.ok(focused.nodes.some((n) => n.id === 'grn:grn-1'));
  });
});

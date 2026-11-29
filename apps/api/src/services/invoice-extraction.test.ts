import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { extractInvoiceCandidate } from './invoice-extraction.js';
import { OpenAICompatibleExtractionProvider, RuleBasedExtractionProvider } from './extraction-provider.js';
import type { OcrResult, OcrToken } from './ocr-provider.js';

function ocr(text: string, tokens: OcrToken[] = [], width = 1000, height = 1400): OcrResult {
  return {
    provider: 'tesseract-local',
    engineVersion: '5.3.0',
    languages: 'eng+ara',
    pages: [{
      pageNumber: 2,
      width,
      height,
      text,
      tokens,
    }],
    text,
  };
}

describe('local invoice field extraction', () => {
  it('extracts labeled English fields, normalizes amounts, and retains source evidence', () => {
    const result = extractInvoiceCandidate(ocr([
      'Supplier: Northwind Trading',
      'Invoice Number: NW-2026-07',
      'Invoice Date: 2026-07-04',
      'Due Date: 2026-08-04',
      'Currency: USD',
      'Subtotal: $1,234.50',
      'Tax: $98.76',
      'Grand Total: $1,333.26',
    ].join('\n')));

    assert.equal(result.schemaVersion, 2);
    assert.equal(result.documentType, 'invoice');
    assert.equal(result.reviewRequired, true);
    assert.equal(result.fields.invoiceNumber.value, 'NW-2026-07');
    assert.equal(result.fields.supplier.value, 'Northwind Trading');
    assert.equal(result.fields.issueDate.value, '2026-07-04');
    assert.equal(result.fields.dueDate.value, '2026-08-04');
    assert.equal(result.fields.currency.value, 'USD');
    assert.equal(result.fields.subtotal.value, 1234.5);
    assert.equal(result.fields.tax.value, 98.76);
    assert.equal(result.fields.total.value, 1333.26);
    assert.equal(result.fields.total.pageNumber, 2);
    assert.equal(result.fields.total.evidence, 'Grand Total: $1,333.26');
  });

  it('recognizes Arabic labels and digits without guessing ambiguous dates', () => {
    const result = extractInvoiceCandidate(ocr([
      'رقم الفاتورة: ٧٢١',
      'تاريخ الفاتورة: 04/05/2026',
      'ضريبة القيمة المضافة: ١٢٫٥٠',
      'الإجمالي: ١٢٥٫٥٠ SAR',
    ].join('\n')));

    assert.equal(result.documentType, 'invoice');
    assert.equal(result.fields.invoiceNumber.value, '٧٢١');
    assert.equal(result.fields.issueDate.value, null);
    assert.equal(result.fields.tax.value, 12.5);
    assert.equal(result.fields.total.value, 125.5);
    assert.equal(result.fields.currency.value, 'SAR');
  });

  it('links extracted fields to OCR token bounding boxes and OCR-backed confidence', () => {
    const tokens: OcrToken[] = [
      { text: 'Grand', confidence: 0.96, box: { x: 100, y: 500, width: 60, height: 22 } },
      { text: 'Total:', confidence: 0.94, box: { x: 165, y: 500, width: 55, height: 22 } },
      { text: '$450.00', confidence: 0.92, box: { x: 230, y: 500, width: 80, height: 24 } },
    ];
    const result = extractInvoiceCandidate(ocr('Grand Total: $450.00', tokens));

    assert.equal(result.fields.total.value, 450);
    assert.equal(result.fields.total.confidenceSource, 'ocr');
    assert.equal(result.fields.total.confidence, 0.94);
    assert.deepEqual(result.fields.total.boundingBox, {
      x: 100,
      y: 500,
      width: 210,
      height: 24,
    });
  });

  it('extracts arithmetically verified English and Arabic line items and ignores invalid rows', () => {
    const result = extractInvoiceCandidate(ocr([
      'Invoice Number: INV-901',
      'Description | Qty | Unit Price | Amount',
      'Cloud hosting subscription 2 150.00 300.00',
      'خدمات استشارية | ٣ | ٥٠٠٫٠٠ | ١٥٠٠٫٠٠',
      'Broken arithmetic row 2 100.00 999.00',
      'Subtotal: 1800.00 SAR',
      'Total: 1800.00 SAR',
    ].join('\n')));

    assert.equal(result.lineItems.length, 2);
    assert.equal(result.lineItems[0].description, 'Cloud hosting subscription');
    assert.equal(result.lineItems[0].quantity, 2);
    assert.equal(result.lineItems[0].unitPrice, 150);
    assert.equal(result.lineItems[0].amount, 300);

    assert.equal(result.lineItems[1].description, 'خدمات استشارية');
    assert.equal(result.lineItems[1].quantity, 3);
    assert.equal(result.lineItems[1].unitPrice, 500);
    assert.equal(result.lineItems[1].amount, 1500);
  });

  it('classifies receipts and purchase orders when applicable', () => {
    const receipt = extractInvoiceCandidate(ocr('Payment Receipt\nTotal: 45.00 USD'));
    assert.equal(receipt.documentType, 'receipt');

    const po = extractInvoiceCandidate(ocr('Purchase Order\nTotal: 1200.00 SAR'));
    assert.equal(po.documentType, 'purchase_order');
  });

  it('returns unknown and null fields rather than fabricating invoice data', () => {
    const result = extractInvoiceCandidate(ocr('Thank you for your business'));

    assert.equal(result.documentType, 'unknown');
    assert.equal(result.fields.invoiceNumber.value, null);
    assert.equal(result.fields.total.value, null);
    assert.equal(result.fields.total.confidence, 0);
    assert.equal(result.fields.total.confidenceSource, 'none');
    assert.ok(result.notes.some((note) => note.includes('Line items')));
  });

  it('falls back safely to local rule extraction when an LLM provider returns invalid schema', async () => {
    const provider = new OpenAICompatibleExtractionProvider({
      endpoint: 'https://llm.invalid/v1/chat/completions',
      apiKey: 'test-key',
      model: 'test-model',
      fallback: new RuleBasedExtractionProvider(),
      request: async () => new Response(JSON.stringify({
        choices: [{ message: { content: '{"documentType":"evil_injected_type"}' } }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
    });

    const result = await provider.extract(ocr('Invoice Number: INV-77\nTotal: 200.00 USD'));
    assert.equal(result.extractorProvider, 'rule-based-local');
    assert.equal(result.fields.invoiceNumber.value, 'INV-77');
    assert.equal(result.fields.total.value, 200);
    assert.ok(result.notes.some((note) => note.includes('fell back')));
  });
});

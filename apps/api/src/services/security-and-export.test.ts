import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { InvoiceRecord } from '../db/repository.js';
import { DocumentProcessingQueue } from './document-queue.js';
import {
  exportInvoicesToCsv,
  neutralizeCsvCell,
  queryInvoices,
  SlidingWindowRateLimiter,
} from './security-and-export.js';
import { S3CompatibleStorageProvider } from './storage-provider.js';

const sampleInvoices: InvoiceRecord[] = [
  {
    id: '1',
    invoiceNumber: 'INV-01',
    supplier: '=HYPERLINK("http://evil.test","Click")',
    issueDate: '2026-09-01',
    dueDate: '2026-09-30',
    currency: 'USD',
    subtotal: '100.00',
    tax: '10.00',
    total: '110.00',
    confidence: '0.9600',
    status: 'approved',
    createdAt: new Date('2026-09-01T10:00:00Z'),
    lineItems: [{ description: 'Item A', quantity: '1.0000', unitPrice: '100.00', amount: '100.00' }],
  },
  {
    id: '2',
    invoiceNumber: 'INV-02',
    supplier: 'Northwind Trading',
    issueDate: '2026-10-01',
    dueDate: '2026-10-30',
    currency: 'SAR',
    subtotal: '200.00',
    tax: '30.00',
    total: '230.00',
    confidence: '0.9600',
    status: 'needs_review',
    createdAt: new Date('2026-10-01T10:00:00Z'),
    lineItems: [{ description: 'Item B', quantity: '1.0000', unitPrice: '200.00', amount: '200.00' }],
  },
];

describe('security, search, CSV export, storage, and async queue primitives', () => {
  it('enforces sliding-window rate limiting', () => {
    const limiter = new SlidingWindowRateLimiter(2, 60_000);
    assert.equal(limiter.check('login:127.0.0.1', 1000).allowed, true);
    assert.equal(limiter.check('login:127.0.0.1', 2000).allowed, true);
    const blocked = limiter.check('login:127.0.0.1', 3000);
    assert.equal(blocked.allowed, false);
    assert.ok(blocked.retryAfterSeconds >= 1);
    assert.equal(limiter.check('login:127.0.0.1', 62_000).allowed, true);
  });

  it('neutralizes CSV formula injection and exports only approved invoices by default', () => {
    assert.equal(neutralizeCsvCell('=SUM(A1:A2)'), "'=SUM(A1:A2)");
    assert.equal(neutralizeCsvCell('+cmd|"/C calc"!A0'), "\"'+cmd|\"\"/C calc\"\"!A0\"");
    assert.equal(neutralizeCsvCell('-1+1'), "'-1+1");
    assert.equal(neutralizeCsvCell('@SUM(1)'), "'@SUM(1)");

    const approvedCsv = exportInvoicesToCsv(sampleInvoices);
    assert.ok(approvedCsv.includes('INV-01'));
    assert.ok(!approvedCsv.includes('INV-02'));
    assert.ok(approvedCsv.includes("\"'=HYPERLINK("));
  });

  it('filters, searches, sorts, and paginates invoices server-side', () => {
    const result = queryInvoices(sampleInvoices, {
      q: 'northwind',
      currency: 'SAR',
      page: 1,
      pageSize: 10,
    });
    assert.equal(result.meta.total, 1);
    assert.equal(result.items[0].invoiceNumber, 'INV-02');
  });

  it('signs private S3-compatible requests with AWS SigV4', async () => {
    let seenAuthHeader = '';
    let seenUrl = '';
    const s3 = new S3CompatibleStorageProvider({
      endpoint: 'https://s3.private.test',
      bucket: 'finsight-docs',
      region: 'auto',
      accessKeyId: 'AKIAEXAMPLE',
      secretAccessKey: 'SECRETEXAMPLE',
      request: async (url, init) => {
        seenUrl = String(url);
        const headers = init?.headers as Record<string, string>;
        seenAuthHeader = headers.authorization ?? '';
        return new Response(null, { status: 200 });
      },
    });
    await s3.put({ key: 'doc-123', contents: Buffer.from('hello'), contentType: 'image/png' });
    assert.equal(seenUrl, 'https://s3.private.test/finsight-docs/doc-123');
    assert.ok(seenAuthHeader.startsWith('AWS4-HMAC-SHA256 Credential=AKIAEXAMPLE/'));
  });

  it('deduplicates async document jobs by idempotency key and retries transient failures', async () => {
    const queue = new DocumentProcessingQueue({ maxAttempts: 2, baseBackoffMs: 5 });
    let attempts = 0;

    const first = queue.enqueue({
      tenantId: 1,
      documentId: 'doc-1',
      idempotencyKey: 'idem-1',
      execute: async (_job, updateStage) => {
        attempts += 1;
        updateStage('ocr');
        if (attempts === 1) throw new Error('Transient OCR busy');
        updateStage('extracting');
      },
    });
    assert.equal(first.deduplicated, false);

    const dup = queue.enqueue({
      tenantId: 1,
      documentId: 'doc-1',
      idempotencyKey: 'idem-1',
      execute: async () => {},
    });
    assert.equal(dup.deduplicated, true);
    assert.equal(dup.job.id, first.job.id);

    await new Promise((resolve) => setTimeout(resolve, 60));
    const finished = queue.getJob(first.job.id, 1);
    assert.equal(finished?.status, 'completed');
    assert.equal(finished?.attempts, 2);
  });
});

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import request from 'supertest';
import { createApp } from './app.js';
import {
  DataConflictError,
  type Account,
  type DocumentExtractionRecord,
  type DocumentRecord,
  type FinSightStore,
  type InvoiceRecord,
} from './db/repository.js';
import { hashPassword } from './services/auth.js';
import type { InvoicePayload } from './services/invoice-validation.js';
import { extractInvoiceCandidate } from './services/invoice-extraction.js';
import type { InvoiceExtractionCandidate } from './services/invoice-extraction.js';
import type { OcrResult } from './services/ocr-provider.js';
import { SlidingWindowRateLimiter } from './services/security-and-export.js';
import type {
  GoodsReceiptPayload,
  GoodsReceiptRecord,
  PurchaseOrderPayload,
  PurchaseOrderRecord,
} from './services/three-way-matching.js';

const sessionSecret = 'test-only-session-secret-with-more-than-32-bytes';
const invoiceInput: InvoicePayload = {
  invoiceNumber: 'INV-TEST-1',
  supplier: 'Example Supplier',
  issueDate: '2026-10-01',
  dueDate: '2026-10-15',
  currency: 'USD',
  subtotal: 125,
  tax: 12.5,
  total: 137.5,
  lineItems: [{ description: 'Service', quantity: 1, unitPrice: 125, amount: 125 }],
};

class MemoryStore implements FinSightStore {
  private nextUserId = 1;
  private nextTenantId = 1;
  private nextExtractionId = 1;
  private readonly accounts = new Map<string, Account & { passwordHash: string; isActive: boolean }>();
  readonly documents = new Map<string, DocumentRecord>();
  readonly extractions = new Map<string, DocumentExtractionRecord>();
  readonly invoices = new Map<string, InvoiceRecord>();
  readonly events = new Map<string, Array<{ action: string; fromStatus: string | null; toStatus: string | null; reason: string | null; changes: Record<string, unknown>; createdAt: Date; userName: string }>>();

  async register(input: { email: string; fullName: string; organizationName: string; passwordHash: string }) {
    if (this.accounts.has(input.email)) throw new DataConflictError('An account with this email already exists.');
    const account = {
      id: this.nextUserId++,
      email: input.email,
      fullName: input.fullName,
      tenantId: this.nextTenantId++,
      role: 'admin' as const,
      passwordHash: input.passwordHash,
      isActive: true,
    };
    this.accounts.set(account.email, account);
    return { id: account.id, email: account.email, fullName: account.fullName, tenantId: account.tenantId, role: account.role };
  }

  async addAccount(input: { email: string; role: Account['role']; tenantId?: number }) {
    const account = {
      id: this.nextUserId++,
      email: input.email,
      fullName: input.email.split('@')[0] ?? 'Test user',
      tenantId: input.tenantId ?? this.nextTenantId++,
      role: input.role,
      passwordHash: await hashPassword('a secure test password'),
      isActive: true,
    };
    this.accounts.set(account.email, account);
    return account;
  }

  setAccount(email: string, changes: Partial<Pick<Account, 'role'>> & { isActive?: boolean }) {
    const account = this.accounts.get(email);
    if (account) this.accounts.set(email, { ...account, ...changes });
  }

  async findUserByEmail(email: string) {
    return this.accounts.get(email);
  }

  async findUserById(id: number, tenantId: number) {
    const account = [...this.accounts.values()].find((candidate) => candidate.id === id && candidate.tenantId === tenantId);
    if (!account) return undefined;
    return {
      id: account.id,
      email: account.email,
      fullName: account.fullName,
      tenantId: account.tenantId,
      role: account.role,
      isActive: account.isActive,
    };
  }

  async addDocument(input: Omit<DocumentRecord, 'createdAt'> & { userId: number }) {
    const document = { ...input, createdAt: new Date() };
    this.documents.set(document.id, document);
    return document;
  }

  async findDocument(id: string, tenantId: number) {
    const document = this.documents.get(id);
    return document?.tenantId === tenantId ? document : undefined;
  }

  async listDocuments(tenantId: number) {
    return [...this.documents.values()].filter((document) => document.tenantId === tenantId);
  }

  async beginDocumentOcr(input: { id: string; tenantId: number }) {
    const document = await this.findDocument(input.id, input.tenantId);
    if (!document || document.status === 'processing') return false;
    this.documents.set(input.id, { ...document, status: 'processing' });
    return true;
  }

  async saveDocumentExtraction(input: { id: string; tenantId: number; result: OcrResult; structuredData: InvoiceExtractionCandidate }) {
    const document = await this.findDocument(input.id, input.tenantId);
    if (!document || document.status !== 'processing') return undefined;
    this.documents.set(input.id, { ...document, status: 'needs_review' });
    const record: DocumentExtractionRecord = {
      id: this.nextExtractionId++,
      documentId: input.id,
      provider: input.result.provider,
      engineVersion: input.result.engineVersion,
      languages: input.result.languages,
      text: input.result.text,
      pages: input.result.pages,
      structuredData: input.structuredData,
      createdAt: new Date(),
    };
    this.extractions.set(input.id, record);
    return record;
  }

  async failDocumentOcr(input: { id: string; tenantId: number }) {
    const document = await this.findDocument(input.id, input.tenantId);
    if (document?.status === 'processing') {
      this.documents.set(input.id, { ...document, status: 'failed' });
    }
  }

  async findDocumentExtraction(documentId: string, tenantId: number) {
    const document = await this.findDocument(documentId, tenantId);
    return document ? this.extractions.get(documentId) : undefined;
  }

  async createInvoice(input: { tenantId: number; userId: number; invoice: InvoicePayload; confidence: number }) {
    if ([...this.invoices.values()].some((invoice) =>
      invoice.supplier === input.invoice.supplier &&
      invoice.invoiceNumber === input.invoice.invoiceNumber &&
      this.invoiceTenant.get(invoice.id) === input.tenantId,
    )) throw new DataConflictError('This supplier invoice number already exists.');
    const id = randomUUID();
    const invoice: InvoiceRecord = {
      id,
      invoiceNumber: input.invoice.invoiceNumber,
      supplier: input.invoice.supplier,
      issueDate: input.invoice.issueDate,
      dueDate: input.invoice.dueDate || null,
      currency: input.invoice.currency,
      subtotal: input.invoice.subtotal.toFixed(2),
      tax: input.invoice.tax.toFixed(2),
      total: input.invoice.total.toFixed(2),
      confidence: input.confidence.toFixed(4),
      status: 'needs_review',
      createdAt: new Date(),
      lineItems: input.invoice.lineItems.map((item) => ({
        description: item.description,
        quantity: item.quantity.toFixed(4),
        unitPrice: item.unitPrice.toFixed(2),
        amount: item.amount.toFixed(2),
      })),
    };
    this.invoices.set(id, invoice);
    this.invoiceTenant.set(id, input.tenantId);
    this.events.set(id, [{
      action: 'created',
      fromStatus: null,
      toStatus: 'needs_review',
      reason: null,
      changes: {},
      createdAt: new Date(),
      userName: 'Test user',
    }]);
    return invoice;
  }

  async updateInvoice(input: { id: string; tenantId: number; userId: number; invoice: InvoicePayload; confidence: number }) {
    const current = await this.findInvoice(input.id, input.tenantId);
    if (!current) return undefined;
    const updated: InvoiceRecord = {
      ...current,
      invoiceNumber: input.invoice.invoiceNumber,
      supplier: input.invoice.supplier,
      issueDate: input.invoice.issueDate,
      dueDate: input.invoice.dueDate || null,
      currency: input.invoice.currency,
      subtotal: input.invoice.subtotal.toFixed(2),
      tax: input.invoice.tax.toFixed(2),
      total: input.invoice.total.toFixed(2),
      confidence: input.confidence.toFixed(4),
      status: 'needs_review',
      lineItems: input.invoice.lineItems.map((item) => ({
        description: item.description,
        quantity: item.quantity.toFixed(4),
        unitPrice: item.unitPrice.toFixed(2),
        amount: item.amount.toFixed(2),
      })),
    };
    this.invoices.set(input.id, updated);
    this.events.get(input.id)?.unshift({
      action: 'fields_updated',
      fromStatus: current.status,
      toStatus: 'needs_review',
      reason: null,
      changes: { fields: ['invoiceNumber', 'supplier', 'lineItems'] },
      createdAt: new Date(),
      userName: 'Test user',
    });
    return updated;
  }

  async listInvoices(tenantId: number) {
    return [...this.invoices.values()].filter((invoice) => this.invoiceTenant.get(invoice.id) === tenantId);
  }

  async findInvoice(id: string, tenantId: number) {
    const invoice = this.invoices.get(id);
    return this.invoiceTenant.get(id) === tenantId ? invoice : undefined;
  }

  async transitionInvoice(input: { id: string; tenantId: number; userId: number; status: 'approved' | 'rejected' | 'needs_review'; reason: string }) {
    const invoice = await this.findInvoice(input.id, input.tenantId);
    if (!invoice) return undefined;
    const allowed = invoice.status === 'needs_review'
      ? input.status === 'approved' || input.status === 'rejected'
      : invoice.status === 'rejected' && input.status === 'needs_review';
    if (!allowed) throw new DataConflictError(`Cannot transition invoice from ${invoice.status} to ${input.status}.`);
    const updated = { ...invoice, status: input.status };
    this.invoices.set(invoice.id, updated);
    this.events.get(invoice.id)?.unshift({
      action: 'status_changed',
      fromStatus: invoice.status,
      toStatus: input.status,
      reason: input.reason,
      changes: {},
      createdAt: new Date(),
      userName: 'Test user',
    });
    return updated;
  }

  async listReviewHistory(invoiceId: string, tenantId: number) {
    return (await this.findInvoice(invoiceId, tenantId)) ? this.events.get(invoiceId) ?? [] : [];
  }

  readonly purchaseOrders = new Map<string, PurchaseOrderRecord>();
  readonly poTenant = new Map<string, number>();
  readonly goodsReceipts = new Map<string, GoodsReceiptRecord>();
  readonly grnTenant = new Map<string, number>();

  async createPurchaseOrder(input: { tenantId: number; userId: number; po: PurchaseOrderPayload }) {
    if ([...this.purchaseOrders.values()].some((po) =>
      po.poNumber === input.po.poNumber && this.poTenant.get(po.id) === input.tenantId,
    )) throw new DataConflictError('A purchase order with this number already exists.');
    const id = randomUUID();
    const record: PurchaseOrderRecord = {
      id,
      poNumber: input.po.poNumber,
      supplier: input.po.supplier,
      issueDate: input.po.issueDate,
      expectedDate: input.po.expectedDate || null,
      currency: input.po.currency,
      subtotal: input.po.subtotal.toFixed(2),
      tax: input.po.tax.toFixed(2),
      total: input.po.total.toFixed(2),
      status: 'open',
      createdAt: new Date(),
      lineItems: input.po.lineItems.map((item) => ({
        description: item.description,
        quantity: item.quantity.toFixed(4),
        unitPrice: item.unitPrice.toFixed(2),
        amount: item.amount.toFixed(2),
      })),
    };
    this.purchaseOrders.set(id, record);
    this.poTenant.set(id, input.tenantId);
    return record;
  }

  async listPurchaseOrders(tenantId: number) {
    return [...this.purchaseOrders.values()].filter((po) => this.poTenant.get(po.id) === tenantId);
  }

  async createGoodsReceipt(input: { tenantId: number; userId: number; receipt: GoodsReceiptPayload }) {
    if ([...this.goodsReceipts.values()].some((grn) =>
      grn.receiptNumber === input.receipt.receiptNumber && this.grnTenant.get(grn.id) === input.tenantId,
    )) throw new DataConflictError('A goods receipt with this number already exists.');
    let verifiedPoId: string | null = null;
    if (input.receipt.purchaseOrderId) {
      if (this.poTenant.get(input.receipt.purchaseOrderId) !== input.tenantId) {
        throw new DataConflictError('Referenced purchase order was not found in your organization.');
      }
      verifiedPoId = input.receipt.purchaseOrderId;
    }
    const id = randomUUID();
    const record: GoodsReceiptRecord = {
      id,
      purchaseOrderId: verifiedPoId,
      receiptNumber: input.receipt.receiptNumber,
      supplier: input.receipt.supplier,
      receivedDate: input.receipt.receivedDate,
      notes: input.receipt.notes ?? null,
      createdAt: new Date(),
      items: input.receipt.items.map((item) => ({
        description: item.description,
        receivedQuantity: item.receivedQuantity.toFixed(4),
      })),
    };
    this.goodsReceipts.set(id, record);
    this.grnTenant.set(id, input.tenantId);
    return record;
  }

  async listGoodsReceipts(tenantId: number) {
    return [...this.goodsReceipts.values()].filter((grn) => this.grnTenant.get(grn.id) === tenantId);
  }

  readonly invoiceTenant = new Map<string, number>();
}

let uploadDirectory: string;
let store: MemoryStore;
let app: ReturnType<typeof createApp>;

before(async () => {
  uploadDirectory = await mkdtemp(join(tmpdir(), 'finsight-upload-test-'));
});

beforeEach(() => {
  store = new MemoryStore();
  app = createApp({ uploadDirectory, store, sessionSecret });
});

after(async () => {
  await rm(uploadDirectory, { recursive: true, force: true });
});

async function register(email: string, client: ReturnType<typeof request.agent> = request.agent(app)) {
  const response = await client.post('/api/auth/register').send({
    email,
    fullName: 'FinSight Reviewer',
    organizationName: 'Example Organization',
    password: 'correct horse battery staple',
  });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  return client;
}

describe('authentication and tenant authorization', () => {
  it('registers a private tenant and returns an HttpOnly strict session cookie', async () => {
    const client = request.agent(app);
    const response = await client.post('/api/auth/register').send({
      email: 'owner@example.test',
      fullName: 'Finance Owner',
      organizationName: 'Private Team',
      password: 'a-long-enough-password',
    });

    assert.equal(response.status, 201);
    assert.equal(response.body.data.role, 'admin');
    assert.match(response.headers['set-cookie'][0], /HttpOnly/);
    assert.match(response.headers['set-cookie'][0], /SameSite=Strict/);
    const current = await client.get('/api/auth/me');
    assert.equal(current.body.data.tenantId, response.body.data.tenantId);
    assert.equal(current.body.data.fullName, 'Finance Owner');
  });

  it('rejects weak registrations, duplicate emails, and invalid login credentials', async () => {
    const weak = await request(app).post('/api/auth/register').send({
      email: 'weak@example.test',
      fullName: 'Weak Password',
      organizationName: 'Example Team',
      password: 'short',
    });
    assert.equal(weak.status, 400);

    await register('owner@example.test');
    const duplicate = await request(app).post('/api/auth/register').send({
      email: 'owner@example.test',
      fullName: 'Duplicate',
      organizationName: 'Another Team',
      password: 'correct horse battery staple',
    });
    assert.equal(duplicate.status, 409);

    const invalidLogin = await request(app).post('/api/auth/login').send({
      email: 'owner@example.test',
      password: 'incorrect password',
    });
    assert.equal(invalidLogin.status, 401);
  });

  it('requires a session on private endpoints and clears the session on logout', async () => {
    assert.equal((await request(app).get('/api/invoices')).status, 401);
    const client = await register('owner@example.test');
    assert.equal((await client.post('/api/auth/logout')).status, 200);
    assert.equal((await client.get('/api/invoices')).status, 401);
  });

  it('rejects untrusted browser origins', async () => {
    const response = await request(app).get('/api/health').set('Origin', 'https://attacker.example');
    assert.equal(response.status, 403);
  });
});

describe('private document storage', () => {
  it('runs OCR only for authorized tenant documents and persists page-level evidence', async () => {
    const expectedResult: OcrResult = {
      provider: 'tesseract-local',
      engineVersion: '5.3.0',
      languages: 'eng+ara',
      pages: [{
        pageNumber: 1,
        text: 'Invoice Number: INV-42\nSupplier: Example Supply\nInvoice Date: 2026-10-01\nCurrency: USD\nSubtotal: 100.00\nTax: 25.00\nGrand Total: 125.00',
        tokens: [{
          text: 'INV-42',
          confidence: 0.91,
          box: { x: 24, y: 35, width: 55, height: 14 },
        }],
      }],
      text: 'Invoice Number: INV-42\nSupplier: Example Supply\nInvoice Date: 2026-10-01\nCurrency: USD\nSubtotal: 100.00\nTax: 25.00\nGrand Total: 125.00',
    };
    app = createApp({
      uploadDirectory,
      store,
      sessionSecret,
      ocrProvider: { extract: async () => expectedResult },
    });
    const owner = await register('owner@example.test');
    const uploaded = await owner.post('/api/documents')
      .attach('file', Buffer.from('%PDF-1.7\nFinSight test document\n%%EOF'), {
        filename: 'invoice.pdf',
        contentType: 'application/pdf',
      });
    const documentId = uploaded.body.data.id as string;

    assert.equal((await owner.post(`/api/documents/${documentId}/ocr`)).status, 200);
    assert.deepEqual((await owner.get(`/api/documents/${documentId}/extraction`)).body.data.text, expectedResult.text);
    assert.equal((await owner.get(`/api/documents/${documentId}/extraction`)).body.data.structuredData.fields.total.value, 125);
    assert.equal((await store.findDocument(documentId, 1))?.status, 'needs_review');
    assert.deepEqual((await store.findDocumentExtraction(documentId, 1))?.pages, expectedResult.pages);
    assert.equal((await store.findDocumentExtraction(documentId, 1))?.structuredData.fields.invoiceNumber.value, 'INV-42');

    const otherTenant = await register('other@example.test');
    assert.equal((await otherTenant.post(`/api/documents/${documentId}/ocr`)).status, 404);
    assert.equal((await otherTenant.get(`/api/documents/${documentId}/extraction`)).status, 404);

    const viewer = await store.addAccount({ email: 'viewer@example.test', role: 'viewer' });
    const viewerClient = request.agent(app);
    await viewerClient.post('/api/auth/login').send({
      email: viewer.email,
      password: 'a secure test password',
    });
    assert.equal((await viewerClient.post(`/api/documents/${documentId}/ocr`)).status, 403);
  });

  it('stores the file and metadata for the authenticated tenant and authorizes every download', async () => {
    const owner = await register('owner@example.test');
    const uploaded = await owner.post('/api/documents')
      .attach('file', Buffer.from('%PDF-1.7\nFinSight test document\n%%EOF'), {
        filename: '..\\private\\invoice.pdf',
        contentType: 'application/pdf',
      });
    assert.equal(uploaded.status, 201);
    assert.equal(uploaded.body.data.originalName, 'invoice.pdf');
    assert.match(uploaded.body.data.id, /^[0-9a-f-]{36}$/i);

    const listing = await owner.get('/api/documents');
    assert.equal(listing.body.data.length, 1);
    assert.equal(listing.body.data[0].originalName, 'invoice.pdf');

    const download = await owner.get(uploaded.body.data.downloadUrl);
    assert.equal(download.status, 200);
    assert.match(download.headers['content-type'], /application\/pdf/);
    assert.equal(download.headers['content-disposition'], 'attachment');
    assert.deepEqual(download.body, Buffer.from('%PDF-1.7\nFinSight test document\n%%EOF'));

    const otherTenant = await register('other@example.test');
    assert.equal((await otherTenant.get(uploaded.body.data.downloadUrl)).status, 404);
  });

  it('rejects mismatched signatures, unsupported types, missing files, and unauthenticated uploads', async () => {
    const unauthenticated = await request(app).post('/api/documents')
      .attach('file', Buffer.from('%PDF-1.7'), { filename: 'invoice.pdf', contentType: 'application/pdf' });
    assert.equal(unauthenticated.status, 401);

    const owner = await register('owner@example.test');
    const mismatch = await owner.post('/api/documents')
      .attach('file', Buffer.from('not a PDF'), { filename: 'invoice.pdf', contentType: 'application/pdf' });
    assert.equal(mismatch.status, 400);

    const unsupported = await owner.post('/api/documents')
      .attach('file', Buffer.from('plain text'), { filename: 'invoice.txt', contentType: 'text/plain' });
    assert.equal(unsupported.status, 415);
    assert.equal((await owner.post('/api/documents')).status, 400);
    assert.equal((await owner.get('/api/documents/00000000-0000-4000-8000-000000000000/file')).status, 404);
  });

  it('denies uploads to viewer-role sessions', async () => {
    const viewer = await store.addAccount({ email: 'viewer@example.test', role: 'viewer' });
    const client = request.agent(app);
    await client.post('/api/auth/login').send({ email: viewer.email, password: 'a secure test password' });
    const response = await client.post('/api/documents')
      .attach('file', Buffer.from('%PDF-1.7\n'), { filename: 'invoice.pdf', contentType: 'application/pdf' });
    assert.equal(response.status, 403);
  });

  it('uses current database roles and revokes access for disabled accounts', async () => {
    const owner = await register('owner@example.test');
    store.setAccount('owner@example.test', { role: 'viewer' });
    assert.equal((await owner.get('/api/auth/me')).body.data.role, 'viewer');
    assert.equal((await owner.post('/api/invoices').send(invoiceInput)).status, 403);

    store.setAccount('owner@example.test', { isActive: false });
    assert.equal((await owner.get('/api/invoices')).status, 401);
  });
});

describe('persisted invoice review workflow', () => {
  it('validates, persists, transitions, and records append-only review history', async () => {
    const owner = await register('owner@example.test');
    const created = await owner.post('/api/invoices').send(invoiceInput);
    assert.equal(created.status, 201);
    assert.equal(created.body.data.status, 'needs_review');
    assert.equal(created.body.data.lineItems.length, 1);
    const invoiceId = created.body.data.id;
    const updated = await owner.put(`/api/invoices/${invoiceId}`).send({
      ...invoiceInput,
      supplier: 'Updated Supplier',
    });
    assert.equal(updated.status, 200);
    assert.equal(updated.body.data.supplier, 'Updated Supplier');

    const list = await owner.get('/api/invoices');
    assert.equal(list.body.data.length, 1);
    assert.equal(list.body.data[0].supplier, 'Updated Supplier');

    const missingReason = await owner.patch(`/api/invoices/${invoiceId}/status`).send({ status: 'approved', reason: '' });
    assert.equal(missingReason.status, 400);

    const approved = await owner.patch(`/api/invoices/${invoiceId}/status`).send({
      status: 'approved',
      reason: 'Amounts checked against source document.',
    });
    assert.equal(approved.status, 200);
    assert.equal(approved.body.data.status, 'approved');

    const invalidTransition = await owner.patch(`/api/invoices/${invoiceId}/status`).send({
      status: 'rejected',
      reason: 'Attempt a second decision.',
    });
    assert.equal(invalidTransition.status, 409);

    const history = await owner.get(`/api/invoices/${invoiceId}/history`);
    assert.deepEqual(history.body.data.map((event: { action: string }) => event.action), ['status_changed', 'fields_updated', 'created']);
    assert.equal(history.body.data[0].toStatus, 'approved');
    assert.equal(history.body.data[0].reason, 'Amounts checked against source document.');
  });

  it('keeps invoice visibility scoped to the authenticated tenant', async () => {
    const owner = await register('owner@example.test');
    const invoice = await owner.post('/api/invoices').send(invoiceInput);
    assert.equal(invoice.status, 201);
    const otherTenant = await register('other@example.test');
    assert.deepEqual((await otherTenant.get('/api/invoices')).body.data, []);
    assert.equal((await otherTenant.get(`/api/invoices/${invoice.body.data.id}/history`)).status, 404);
    assert.equal((await otherTenant.patch(`/api/invoices/${invoice.body.data.id}/status`).send({
      status: 'approved',
      reason: 'Cross-tenant attempt.',
    })).status, 404);
  });

  it('allows a rejected invoice to be explicitly returned to review', async () => {
    const owner = await register('owner@example.test');
    const created = await owner.post('/api/invoices').send({
      ...invoiceInput,
      invoiceNumber: 'INV-RETURN-1',
    });
    const invoiceId = created.body.data.id;
    const rejected = await owner.patch(`/api/invoices/${invoiceId}/status`).send({
      status: 'rejected',
      reason: 'Supplier details do not match.',
    });
    assert.equal(rejected.body.data.status, 'rejected');

    const returned = await owner.patch(`/api/invoices/${invoiceId}/status`).send({
      status: 'needs_review',
      reason: 'Corrected supplier details received.',
    });
    assert.equal(returned.body.data.status, 'needs_review');
  });

  it('rejects invalid invoice data and duplicate supplier invoice numbers', async () => {
    const owner = await register('owner@example.test');
    const invalid = await owner.post('/api/invoices').send({ ...invoiceInput, total: -1 });
    assert.equal(invalid.status, 400);

    assert.equal((await owner.post('/api/invoices').send(invoiceInput)).status, 201);
    const duplicate = await owner.post('/api/invoices').send(invoiceInput);
    assert.equal(duplicate.status, 409);
  });
});

describe('financial intelligence and evidence preview endpoints', () => {
  it('enforces authentication and tenant isolation on intelligence endpoints and detects price spikes', async () => {
    assert.equal((await request(app).get('/api/intelligence/overview')).status, 401);
    assert.equal((await request(app).get('/api/intelligence/vendors')).status, 401);
    assert.equal((await request(app).get('/api/intelligence/anomalies')).status, 401);

    const tenantA = await register('intel-a@example.test');
    const tenantB = await register('intel-b@example.test');

    await tenantA.post('/api/invoices').send({
      ...invoiceInput,
      invoiceNumber: 'NW-01',
      supplier: 'Northwind Trading LLC',
      issueDate: '2026-07-01',
      dueDate: '2026-07-15',
      subtotal: 100,
      tax: 10,
      total: 110,
      lineItems: [{ description: 'Cloud Server', quantity: 1, unitPrice: 100, amount: 100 }],
    });
    await tenantA.post('/api/invoices').send({
      ...invoiceInput,
      invoiceNumber: 'NW-02',
      supplier: 'Northwind Ltd',
      issueDate: '2026-08-01',
      dueDate: '2026-08-15',
      subtotal: 100,
      tax: 10,
      total: 110,
      lineItems: [{ description: 'Cloud Server', quantity: 1, unitPrice: 100, amount: 100 }],
    });
    const spiked = await tenantA.post('/api/invoices').send({
      ...invoiceInput,
      invoiceNumber: 'NW-03',
      supplier: 'Northwind Trading LLC',
      issueDate: '2026-09-01',
      dueDate: '2026-09-15',
      subtotal: 180,
      tax: 18,
      total: 198,
      lineItems: [{ description: 'Cloud Server', quantity: 1, unitPrice: 180, amount: 180 }],
    });
    assert.equal(spiked.status, 201);
    assert.ok(Array.isArray(spiked.body.intelligenceHints));
    assert.ok(spiked.body.intelligenceHints.some((hint: { type: string }) => hint.type === 'vendor_price_deviation'));

    const overviewA = await tenantA.get('/api/intelligence/overview');
    assert.equal(overviewA.status, 200);
    assert.equal(overviewA.body.data.totalInvoices, 3);
    assert.equal(overviewA.body.data.vendors.length, 1);
    assert.ok(overviewA.body.data.anomalies.some((alert: { type: string }) => alert.type === 'vendor_price_deviation'));

    const vendorsA = await tenantA.get('/api/intelligence/vendors');
    assert.equal(vendorsA.status, 200);
    assert.equal(vendorsA.body.data[0].aliases.length, 2);

    const anomaliesA = await tenantA.get('/api/intelligence/anomalies');
    assert.equal(anomaliesA.status, 200);
    assert.ok(anomaliesA.body.data.anomalies.length >= 1);

    // Tenant B must see zero records or anomalies from Tenant A.
    const overviewB = await tenantB.get('/api/intelligence/overview');
    assert.equal(overviewB.status, 200);
    assert.equal(overviewB.body.data.totalInvoices, 0);
    assert.deepEqual(overviewB.body.data.vendors, []);
    assert.deepEqual(overviewB.body.data.anomalies, []);
  });

  it('serves inline preview only for images when requested while keeping attachment default and tenant scope', async () => {
    const owner = await register('preview-owner@example.test');
    const other = await register('preview-other@example.test');
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
    const uploaded = await owner
      .post('/api/documents')
      .attach('file', pngBytes, { filename: 'invoice.png', contentType: 'image/png' });
    assert.equal(uploaded.status, 201);

    const inline = await owner.get(`/api/documents/${uploaded.body.data.id}/file?inline=1`);
    assert.equal(inline.status, 200);
    assert.equal(inline.headers['content-disposition'], 'inline');
    assert.equal(inline.headers['x-content-type-options'], 'nosniff');

    const download = await owner.get(`/api/documents/${uploaded.body.data.id}/file`);
    assert.equal(download.status, 200);
    assert.equal(download.headers['content-disposition'], 'attachment');

    const crossTenant = await other.get(`/api/documents/${uploaded.body.data.id}/file?inline=1`);
    assert.equal(crossTenant.status, 404);
  });

  it('enforces auth, validation, and strict tenant isolation on AI Analyst, Forecast, and What-If Simulator routes', async () => {
    assert.equal((await request(app).post('/api/analyst/query').send({ question: 'Spend summary' })).status, 401);
    assert.equal((await request(app).get('/api/intelligence/forecast')).status, 401);
    assert.equal((await request(app).post('/api/intelligence/simulate').send({ vendorCostChangePercent: 15 })).status, 401);

    const tenantA = await register('analyst-a@example.test');
    const tenantB = await register('analyst-b@example.test');

    const badQuestion = await tenantA.post('/api/analyst/query').send({ question: 'x' });
    assert.equal(badQuestion.status, 400);

    const badSim = await tenantA.post('/api/intelligence/simulate').send({ vendorCostChangePercent: 999 });
    assert.equal(badSim.status, 400);

    await tenantA.post('/api/invoices').send({
      ...invoiceInput,
      invoiceNumber: 'AN-01',
      supplier: 'شركة النور للتجارة',
      currency: 'SAR',
      subtotal: 1000,
      tax: 150,
      total: 1150,
      lineItems: [{ description: 'استضافة سحابية', quantity: 1, unitPrice: 1000, amount: 1000 }],
    });

    const analystA = await tenantA.post('/api/analyst/query').send({ question: 'ما ملخص المصروفات؟' });
    assert.equal(analystA.status, 200);
    assert.equal(analystA.body.data.language, 'ar');
    assert.equal(analystA.body.data.citations.length, 1);
    assert.equal(analystA.body.data.citations[0].invoiceNumber, 'AN-01');

    const forecastA = await tenantA.get('/api/intelligence/forecast');
    assert.equal(forecastA.status, 200);
    assert.equal(forecastA.body.data.forecasts.length, 1);
    assert.equal(forecastA.body.data.forecasts[0].currency, 'SAR');

    const simA = await tenantA.post('/api/intelligence/simulate').send({
      currency: 'SAR',
      vendorCostChangePercent: 15,
      horizonMonths: 2,
    });
    assert.equal(simA.status, 200);
    assert.equal(simA.body.data.baselineHorizonSpend, 2300);
    assert.equal(simA.body.data.simulatedHorizonSpend, 2645);

    // Tenant B receives zero citations, zero forecasts, and zero simulated spend from Tenant A.
    const analystB = await tenantB.post('/api/analyst/query').send({ question: 'Spend summary?' });
    assert.equal(analystB.status, 200);
    assert.deepEqual(analystB.body.data.citations, []);

    const forecastB = await tenantB.get('/api/intelligence/forecast');
    assert.equal(forecastB.status, 200);
    assert.deepEqual(forecastB.body.data.forecasts, []);
  });

  it('supports three-way matching, evidence graph, safe CSV export, pagination, async jobs, and auth rate limiting', async () => {
    const owner = await register('ops-owner@example.test');
    const other = await register('ops-other@example.test');

    // Create PO, Goods Receipt, and matching Invoice for tenant A.
    const poRes = await owner.post('/api/purchase-orders').send({
      poNumber: 'PO-2026-1',
      supplier: 'Northwind Trading LLC',
      issueDate: '2026-10-01',
      currency: 'USD',
      subtotal: 125,
      tax: 12.5,
      total: 137.5,
      lineItems: [{ description: 'Service', quantity: 1, unitPrice: 125, amount: 125 }],
    });
    assert.equal(poRes.status, 201);

    const grnRes = await owner.post('/api/goods-receipts').send({
      receiptNumber: 'GRN-2026-1',
      purchaseOrderId: poRes.body.data.id,
      supplier: 'Northwind Trading LLC',
      receivedDate: '2026-10-02',
      items: [{ description: 'Service', receivedQuantity: 1 }],
    });
    assert.equal(grnRes.status, 201);

    // Cross-tenant GRN linking to Tenant A's PO must be rejected.
    const crossGrn = await other.post('/api/goods-receipts').send({
      receiptNumber: 'GRN-EVIL-1',
      purchaseOrderId: poRes.body.data.id,
      supplier: 'Northwind Trading LLC',
      receivedDate: '2026-10-02',
      items: [{ description: 'Service', receivedQuantity: 1 }],
    });
    assert.equal(crossGrn.status, 409);

    const invRes = await owner.post('/api/invoices').send({
      ...invoiceInput,
      invoiceNumber: 'INV-MATCH-1',
      supplier: '=Northwind Trading LLC',
    });
    assert.equal(invRes.status, 201);

    const matchRes = await owner.get('/api/matching/three-way');
    assert.equal(matchRes.status, 200);
    assert.equal(matchRes.body.data.length, 1);
    assert.equal(matchRes.body.data[0].status, 'matched');

    const graphRes = await owner.get('/api/graph/evidence');
    assert.equal(graphRes.status, 200);
    assert.equal(graphRes.body.data.summary.purchaseOrders, 1);
    assert.equal(graphRes.body.data.summary.goodsReceipts, 1);
    assert.equal(graphRes.body.data.summary.invoices, 1);

    // Tenant B sees empty matching & graph.
    assert.deepEqual((await other.get('/api/matching/three-way')).body.data, []);
    assert.equal((await other.get('/api/graph/evidence')).body.data.summary.invoices, 0);

    // Approve invoice & verify formula-safe CSV export defaults to approved records.
    await owner.patch(`/api/invoices/${invRes.body.data.id}/status`).send({
      status: 'approved',
      reason: 'Verified three-way match.',
    });
    const csvRes = await owner.get('/api/invoices/export.csv');
    assert.equal(csvRes.status, 200);
    assert.match(csvRes.headers['content-type'], /text\/csv/);
    assert.ok(csvRes.text.includes('INV-MATCH-1'));
    assert.ok(csvRes.text.includes("'=Northwind Trading LLC"));

    // Search & pagination metadata on GET /api/invoices.
    const filtered = await owner.get('/api/invoices?q=MATCH&status=approved&page=1&pageSize=5');
    assert.equal(filtered.status, 200);
    assert.equal(filtered.body.meta.total, 1);

    // Async document job with idempotency key deduplication.
    const ocrApp = createApp({
      uploadDirectory,
      store,
      sessionSecret,
      authRateLimiter: new SlidingWindowRateLimiter(2, 60_000),
      ocrProvider: {
        async extract() {
          return {
            provider: 'tesseract-local',
            engineVersion: '5.3.0',
            languages: 'eng+ara',
            pages: [{ pageNumber: 1, text: 'Invoice Number: JOB-1\nTotal: 50.00 USD', tokens: [] }],
            text: 'Invoice Number: JOB-1\nTotal: 50.00 USD',
          };
        },
      },
    });
    const ocrClient = await register('job-owner@example.test', request.agent(ocrApp));
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
    const uploaded = await ocrClient
      .post('/api/documents')
      .attach('file', pngBytes, { filename: 'job.png', contentType: 'image/png' });
    assert.equal(uploaded.status, 201);

    const job1 = await ocrClient
      .post(`/api/documents/${uploaded.body.data.id}/jobs`)
      .set('Idempotency-Key', 'unique-job-1');
    assert.equal(job1.status, 202);
    assert.equal(job1.body.deduplicated, false);

    const jobDup = await ocrClient
      .post(`/api/documents/${uploaded.body.data.id}/jobs`)
      .set('Idempotency-Key', 'unique-job-1');
    assert.equal(jobDup.status, 200);
    assert.equal(jobDup.body.deduplicated, true);
    assert.equal(jobDup.body.data.id, job1.body.data.id);

    await new Promise((resolve) => setTimeout(resolve, 60));
    const jobsList = await ocrClient.get(`/api/documents/${uploaded.body.data.id}/jobs`);
    assert.equal(jobsList.status, 200);
    assert.equal(jobsList.body.data[0].status, 'completed');

    // Rate limiting on login (limit=2 on ocrApp).
    await request(ocrApp).post('/api/auth/login').send({ email: 'a@b.test', password: 'wrong' });
    await request(ocrApp).post('/api/auth/login').send({ email: 'a@b.test', password: 'wrong' });
    const throttled = await request(ocrApp).post('/api/auth/login').send({ email: 'a@b.test', password: 'wrong' });
    assert.equal(throttled.status, 429);
    assert.ok(throttled.headers['retry-after']);
  });
});

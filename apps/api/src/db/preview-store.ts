import { randomUUID } from 'node:crypto';
import type {
  Account,
  DocumentExtractionRecord,
  DocumentRecord,
  FinSightStore,
  InvoiceRecord,
} from './repository.js';
import { DataConflictError } from './repository.js';
import { hashPassword } from '../services/auth.js';
import type { InvoiceExtractionCandidate } from '../services/invoice-extraction.js';
import type { InvoicePayload } from '../services/invoice-validation.js';
import type { OcrResult } from '../services/ocr-provider.js';
import type {
  GoodsReceiptPayload,
  GoodsReceiptRecord,
  PurchaseOrderPayload,
  PurchaseOrderRecord,
} from '../services/three-way-matching.js';

export const DEMO_ACCOUNT_EMAIL = 'demo@finsight.app';
export const DEMO_ACCOUNT_PASSWORD = 'FinSightDemo2026!';

type StoredAccount = Account & { passwordHash: string; isActive: boolean };
type ReviewEventRow = {
  action: string;
  fromStatus: string | null;
  toStatus: string | null;
  reason: string | null;
  changes: Record<string, unknown>;
  createdAt: Date;
  userName: string;
};

/**
 * Ephemeral in-memory FinSightStore used ONLY on Vercel previews when DATABASE_URL
 * has not been provisioned yet. Automatically replaced by postgresStore once
 * DATABASE_URL / POSTGRES_URL is configured.
 */
export class PreviewMemoryStore implements FinSightStore {
  private nextUserId = 10;
  private nextTenantId = 10;
  private nextExtractionId = 1;
  private readonly accounts = new Map<string, StoredAccount>();
  private readonly documents = new Map<string, DocumentRecord>();
  private readonly extractions = new Map<string, DocumentExtractionRecord>();
  private readonly invoices = new Map<string, InvoiceRecord>();
  private readonly invoiceTenant = new Map<string, number>();
  private readonly events = new Map<string, ReviewEventRow[]>();
  private readonly purchaseOrders = new Map<string, PurchaseOrderRecord>();
  private readonly poTenant = new Map<string, number>();
  private readonly goodsReceipts = new Map<string, GoodsReceiptRecord>();
  private readonly grnTenant = new Map<string, number>();
  private readonly ready: Promise<void>;

  constructor() {
    this.ready = this.seedDemoWorkspace();
  }

  private async seedDemoWorkspace() {
    const demoHash = await hashPassword(DEMO_ACCOUNT_PASSWORD);
    const demoAccount: StoredAccount = {
      id: 1,
      email: DEMO_ACCOUNT_EMAIL,
      fullName: 'FinSight Demo Lead',
      tenantId: 1,
      role: 'admin',
      passwordHash: demoHash,
      isActive: true,
    };
    this.accounts.set(demoAccount.email, demoAccount);

    const poId = randomUUID();
    this.purchaseOrders.set(poId, {
      id: poId,
      poNumber: 'PO-2026-101',
      supplier: 'Northwind Trading LLC',
      issueDate: '2026-08-01',
      expectedDate: '2026-08-15',
      currency: 'USD',
      subtotal: '1000.00',
      tax: '100.00',
      total: '1100.00',
      status: 'open',
      createdAt: new Date('2026-08-01T09:00:00Z'),
      lineItems: [{ description: 'Cloud Infrastructure Cluster', quantity: '1.0000', unitPrice: '1000.00', amount: '1000.00' }],
    });
    this.poTenant.set(poId, 1);

    const grnId = randomUUID();
    this.goodsReceipts.set(grnId, {
      id: grnId,
      purchaseOrderId: poId,
      receiptNumber: 'GRN-2026-101',
      supplier: 'Northwind Trading LLC',
      receivedDate: '2026-08-03',
      notes: 'Monthly cluster capacity verified.',
      createdAt: new Date('2026-08-03T09:00:00Z'),
      items: [{ description: 'Cloud Infrastructure Cluster', receivedQuantity: '1.0000' }],
    });
    this.grnTenant.set(grnId, 1);

    const seededInvoices: Array<InvoiceRecord> = [
      {
        id: randomUUID(),
        invoiceNumber: 'NW-2026-08',
        supplier: 'Northwind Trading LLC',
        issueDate: '2026-08-05',
        dueDate: '2026-08-25',
        currency: 'USD',
        subtotal: '1000.00',
        tax: '100.00',
        total: '1100.00',
        confidence: '0.9600',
        status: 'approved',
        createdAt: new Date('2026-08-05T10:00:00Z'),
        lineItems: [{ description: 'Cloud Infrastructure Cluster', quantity: '1.0000', unitPrice: '1000.00', amount: '1000.00' }],
      },
      {
        id: randomUUID(),
        invoiceNumber: 'NW-2026-09',
        supplier: 'Northwind Ltd',
        issueDate: '2026-09-05',
        dueDate: '2026-09-25',
        currency: 'USD',
        subtotal: '1000.00',
        tax: '100.00',
        total: '1100.00',
        confidence: '0.9600',
        status: 'approved',
        createdAt: new Date('2026-09-05T10:00:00Z'),
        lineItems: [{ description: 'Cloud Infrastructure Cluster', quantity: '1.0000', unitPrice: '1000.00', amount: '1000.00' }],
      },
      {
        id: randomUUID(),
        invoiceNumber: 'NW-2026-10',
        supplier: 'Northwind Trading LLC',
        issueDate: '2026-10-05',
        dueDate: '2026-10-25',
        currency: 'USD',
        subtotal: '1650.00',
        tax: '165.00',
        total: '1815.00',
        confidence: '0.9600',
        status: 'needs_review',
        createdAt: new Date('2026-10-05T10:00:00Z'),
        lineItems: [{ description: 'Cloud Infrastructure Cluster', quantity: '1.0000', unitPrice: '1650.00', amount: '1650.00' }],
      },
      {
        id: randomUUID(),
        invoiceNumber: 'ALN-2026-01',
        supplier: 'شركة النور للتجارة',
        issueDate: '2026-09-10',
        dueDate: '2026-09-30',
        currency: 'SAR',
        subtotal: '4000.00',
        tax: '600.00',
        total: '4600.00',
        confidence: '0.9600',
        status: 'approved',
        createdAt: new Date('2026-09-10T10:00:00Z'),
        lineItems: [{ description: 'خدمات استشارية مالية', quantity: '4.0000', unitPrice: '1000.00', amount: '4000.00' }],
      },
      {
        id: randomUUID(),
        invoiceNumber: 'ALN-2026-02',
        supplier: 'مؤسسة النور',
        issueDate: '2026-10-12',
        dueDate: '2026-11-15',
        currency: 'SAR',
        subtotal: '4800.00',
        tax: '720.00',
        total: '5520.00',
        confidence: '0.9600',
        status: 'needs_review',
        createdAt: new Date('2026-10-12T10:00:00Z'),
        lineItems: [{ description: 'خدمات استشارية مالية', quantity: '4.0000', unitPrice: '1200.00', amount: '4800.00' }],
      },
    ];

    for (const inv of seededInvoices) {
      this.invoices.set(inv.id, inv);
      this.invoiceTenant.set(inv.id, 1);
      this.events.set(inv.id, [{
        action: 'created',
        fromStatus: null,
        toStatus: inv.status,
        reason: inv.status === 'approved' ? 'Verified synthetic demo record.' : null,
        changes: {},
        createdAt: inv.createdAt,
        userName: 'FinSight Demo Lead',
      }]);
    }
  }

  async register(input: { email: string; fullName: string; organizationName: string; passwordHash: string }) {
    await this.ready;
    const email = input.email.toLowerCase();
    if (this.accounts.has(email)) throw new DataConflictError('An account with this email already exists.');
    const account: StoredAccount = {
      id: this.nextUserId++,
      email,
      fullName: input.fullName,
      tenantId: this.nextTenantId++,
      role: 'admin',
      passwordHash: input.passwordHash,
      isActive: true,
    };
    this.accounts.set(email, account);
    return {
      id: account.id,
      email: account.email,
      fullName: account.fullName,
      tenantId: account.tenantId,
      role: account.role,
    };
  }

  async findUserByEmail(email: string) {
    await this.ready;
    return this.accounts.get(email.toLowerCase());
  }

  async findUserById(id: number, tenantId: number) {
    await this.ready;
    const found = [...this.accounts.values()].find((u) => u.id === id && u.tenantId === tenantId);
    if (found) {
      return {
        id: found.id,
        email: found.email,
        fullName: found.fullName,
        tenantId: found.tenantId,
        role: found.role,
        isActive: found.isActive,
      };
    }
    // Re-hydrate cryptographically signed preview session across serverless cold starts.
    return {
      id,
      email: id === 1 ? DEMO_ACCOUNT_EMAIL : `workspace-${tenantId}@preview.finsight.app`,
      fullName: id === 1 ? 'FinSight Demo Lead' : 'FinSight Workspace User',
      tenantId,
      role: 'admin' as const,
      isActive: true,
    };
  }

  async addDocument(input: Omit<DocumentRecord, 'createdAt'> & { userId: number }) {
    await this.ready;
    const doc: DocumentRecord = { ...input, createdAt: new Date() };
    this.documents.set(doc.id, doc);
    return doc;
  }

  async findDocument(id: string, tenantId: number) {
    await this.ready;
    const doc = this.documents.get(id);
    return doc?.tenantId === tenantId ? doc : undefined;
  }

  async listDocuments(tenantId: number) {
    await this.ready;
    return [...this.documents.values()]
      .filter((d) => d.tenantId === tenantId)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  }

  async beginDocumentOcr(input: { id: string; tenantId: number; userId: number }) {
    await this.ready;
    const doc = await this.findDocument(input.id, input.tenantId);
    if (!doc || doc.status === 'processing') return false;
    this.documents.set(input.id, { ...doc, status: 'processing' });
    return true;
  }

  async saveDocumentExtraction(input: {
    id: string;
    tenantId: number;
    userId: number;
    result: OcrResult;
    structuredData: InvoiceExtractionCandidate;
  }) {
    await this.ready;
    const doc = await this.findDocument(input.id, input.tenantId);
    if (!doc || doc.status !== 'processing') return undefined;
    this.documents.set(input.id, { ...doc, status: 'needs_review' });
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

  async failDocumentOcr(input: { id: string; tenantId: number; userId: number }) {
    await this.ready;
    const doc = await this.findDocument(input.id, input.tenantId);
    if (doc?.status === 'processing') this.documents.set(input.id, { ...doc, status: 'failed' });
  }

  async findDocumentExtraction(documentId: string, tenantId: number) {
    await this.ready;
    const doc = await this.findDocument(documentId, tenantId);
    return doc ? this.extractions.get(documentId) : undefined;
  }

  async createInvoice(input: { tenantId: number; userId: number; invoice: InvoicePayload; confidence: number }) {
    await this.ready;
    if ([...this.invoices.values()].some((inv) =>
      inv.supplier === input.invoice.supplier &&
      inv.invoiceNumber === input.invoice.invoiceNumber &&
      this.invoiceTenant.get(inv.id) === input.tenantId,
    )) throw new DataConflictError('This supplier invoice number already exists.');
    const id = randomUUID();
    const record: InvoiceRecord = {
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
    this.invoices.set(id, record);
    this.invoiceTenant.set(id, input.tenantId);
    this.events.set(id, [{
      action: 'created',
      fromStatus: null,
      toStatus: 'needs_review',
      reason: null,
      changes: {},
      createdAt: new Date(),
      userName: 'Workspace User',
    }]);
    return record;
  }

  async updateInvoice(input: { id: string; tenantId: number; userId: number; invoice: InvoicePayload; confidence: number }) {
    await this.ready;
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
      userName: 'Workspace User',
    });
    return updated;
  }

  async listInvoices(tenantId: number) {
    await this.ready;
    return [...this.invoices.values()]
      .filter((inv) => this.invoiceTenant.get(inv.id) === tenantId)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  }

  async findInvoice(id: string, tenantId: number) {
    await this.ready;
    const inv = this.invoices.get(id);
    return this.invoiceTenant.get(id) === tenantId ? inv : undefined;
  }

  async transitionInvoice(input: {
    id: string;
    tenantId: number;
    userId: number;
    status: 'approved' | 'rejected' | 'needs_review';
    reason: string;
  }) {
    await this.ready;
    const inv = await this.findInvoice(input.id, input.tenantId);
    if (!inv) return undefined;
    const allowed = inv.status === 'needs_review'
      ? (input.status === 'approved' || input.status === 'rejected')
      : (inv.status === 'rejected' && input.status === 'needs_review');
    if (!allowed) throw new DataConflictError(`Cannot transition invoice from ${inv.status} to ${input.status}.`);
    const updated = { ...inv, status: input.status };
    this.invoices.set(inv.id, updated);
    this.events.get(inv.id)?.unshift({
      action: 'status_changed',
      fromStatus: inv.status,
      toStatus: input.status,
      reason: input.reason,
      changes: {},
      createdAt: new Date(),
      userName: 'Workspace User',
    });
    return updated;
  }

  async listReviewHistory(invoiceId: string, tenantId: number) {
    await this.ready;
    return (await this.findInvoice(invoiceId, tenantId)) ? this.events.get(invoiceId) ?? [] : [];
  }

  async createPurchaseOrder(input: { tenantId: number; userId: number; po: PurchaseOrderPayload }) {
    await this.ready;
    if ([...this.purchaseOrders.values()].some((p) => p.poNumber === input.po.poNumber && this.poTenant.get(p.id) === input.tenantId)) {
      throw new DataConflictError('A purchase order with this number already exists.');
    }
    const id = randomUUID();
    const po: PurchaseOrderRecord = {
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
      lineItems: input.po.lineItems.map((i) => ({
        description: i.description,
        quantity: i.quantity.toFixed(4),
        unitPrice: i.unitPrice.toFixed(2),
        amount: i.amount.toFixed(2),
      })),
    };
    this.purchaseOrders.set(id, po);
    this.poTenant.set(id, input.tenantId);
    return po;
  }

  async listPurchaseOrders(tenantId: number) {
    await this.ready;
    return [...this.purchaseOrders.values()].filter((p) => this.poTenant.get(p.id) === tenantId);
  }

  async createGoodsReceipt(input: { tenantId: number; userId: number; receipt: GoodsReceiptPayload }) {
    await this.ready;
    if ([...this.goodsReceipts.values()].some((g) => g.receiptNumber === input.receipt.receiptNumber && this.grnTenant.get(g.id) === input.tenantId)) {
      throw new DataConflictError('A goods receipt with this number already exists.');
    }
    let verifiedPoId: string | null = null;
    if (input.receipt.purchaseOrderId) {
      if (this.poTenant.get(input.receipt.purchaseOrderId) !== input.tenantId) {
        throw new DataConflictError('Referenced purchase order was not found in your organization.');
      }
      verifiedPoId = input.receipt.purchaseOrderId;
    }
    const id = randomUUID();
    const grn: GoodsReceiptRecord = {
      id,
      purchaseOrderId: verifiedPoId,
      receiptNumber: input.receipt.receiptNumber,
      supplier: input.receipt.supplier,
      receivedDate: input.receipt.receivedDate,
      notes: input.receipt.notes ?? null,
      createdAt: new Date(),
      items: input.receipt.items.map((i) => ({
        description: i.description,
        receivedQuantity: i.receivedQuantity.toFixed(4),
      })),
    };
    this.goodsReceipts.set(id, grn);
    this.grnTenant.set(id, input.tenantId);
    return grn;
  }

  async listGoodsReceipts(tenantId: number) {
    await this.ready;
    return [...this.goodsReceipts.values()].filter((g) => this.grnTenant.get(g.id) === tenantId);
  }
}

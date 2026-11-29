import type { InvoiceRecord } from '../db/repository.js';

export class SlidingWindowRateLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly maxRequests: number,
    private readonly windowMs: number,
  ) {}

  check(key: string, now = Date.now()): { allowed: boolean; remaining: number; retryAfterSeconds: number } {
    const cutoff = now - this.windowMs;
    const recent = (this.hits.get(key) ?? []).filter((timestamp) => timestamp > cutoff);
    if (recent.length >= this.maxRequests) {
      const oldest = recent[0] ?? now;
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + this.windowMs - now) / 1000));
      this.hits.set(key, recent);
      return { allowed: false, remaining: 0, retryAfterSeconds };
    }
    recent.push(now);
    this.hits.set(key, recent);
    return {
      allowed: true,
      remaining: Math.max(0, this.maxRequests - recent.length),
      retryAfterSeconds: 0,
    };
  }

  reset() {
    this.hits.clear();
  }
}

export type InvoiceQueryOptions = {
  q?: string;
  status?: string;
  currency?: string;
  supplier?: string;
  sortBy?: 'createdAt' | 'issueDate' | 'total' | 'supplier';
  sortDir?: 'asc' | 'desc';
  page?: number;
  pageSize?: number;
};

export function queryInvoices(invoices: InvoiceRecord[], options: InvoiceQueryOptions) {
  const q = options.q?.trim().toLowerCase() ?? '';
  const status = options.status?.trim().toLowerCase() ?? '';
  const currency = options.currency?.trim().toUpperCase() ?? '';
  const supplier = options.supplier?.trim().toLowerCase() ?? '';

  let filtered = invoices.filter((invoice) => {
    if (status && status !== 'all' && invoice.status !== status) return false;
    if (currency && invoice.currency !== currency) return false;
    if (supplier && !invoice.supplier.toLowerCase().includes(supplier)) return false;
    if (q) {
      const haystack = `${invoice.invoiceNumber} ${invoice.supplier} ${invoice.currency} ${invoice.lineItems.map((i) => i.description).join(' ')}`.toLowerCase();
      if (!haystack.includes(q)) return false;
    }
    return true;
  });

  const sortBy = options.sortBy ?? 'createdAt';
  const dir = options.sortDir === 'asc' ? 1 : -1;
  filtered = [...filtered].sort((a, b) => {
    switch (sortBy) {
      case 'issueDate':
        return a.issueDate.localeCompare(b.issueDate) * dir;
      case 'total':
        return (Number(a.total) - Number(b.total)) * dir;
      case 'supplier':
        return a.supplier.localeCompare(b.supplier) * dir;
      case 'createdAt':
      default:
        return (a.createdAt.getTime() - b.createdAt.getTime()) * dir;
    }
  });

  const total = filtered.length;
  const pageSize = Math.min(100, Math.max(1, Math.trunc(options.pageSize ?? (total || 50))));
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(totalPages, Math.max(1, Math.trunc(options.page ?? 1)));
  const start = (page - 1) * pageSize;
  const items = filtered.slice(start, start + pageSize);

  return {
    items,
    meta: { total, page, pageSize, totalPages },
  };
}

const FORMULA_PREFIX = /^[=+\-@\t\r]/;

/**
 * Neutralizes spreadsheet formula injection (CWE-1236) and safely quotes RFC 4180 CSV cells.
 */
export function neutralizeCsvCell(value: unknown): string {
  const raw = value === null || value === undefined ? '' : String(value);
  const safe = FORMULA_PREFIX.test(raw) ? `'${raw}` : raw;
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export function exportInvoicesToCsv(
  invoices: InvoiceRecord[],
  statusFilter: 'approved' | 'needs_review' | 'rejected' | 'all' = 'approved',
): string {
  const rows = statusFilter === 'all'
    ? invoices
    : invoices.filter((invoice) => invoice.status === statusFilter);

  const header = [
    'Invoice ID',
    'Invoice Number',
    'Supplier',
    'Issue Date',
    'Due Date',
    'Currency',
    'Subtotal',
    'Tax',
    'Total',
    'Status',
    'Line Items Count',
  ];

  const lines = [
    header.map(neutralizeCsvCell).join(','),
    ...rows.map((inv) => [
      inv.id,
      inv.invoiceNumber,
      inv.supplier,
      inv.issueDate,
      inv.dueDate ?? '',
      inv.currency,
      inv.subtotal,
      inv.tax,
      inv.total,
      inv.status,
      inv.lineItems.length,
    ].map(neutralizeCsvCell).join(',')),
  ];

  return `${lines.join('\r\n')}\r\n`;
}

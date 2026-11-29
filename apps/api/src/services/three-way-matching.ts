import { z } from 'zod';
import type { InvoiceRecord } from '../db/repository.js';
import {
  detectFinancialAnomalies,
  normalizeArabicAndLatinText,
  normalizeSupplierName,
  type FinancialAnomalyAlert,
} from './financial-intelligence.js';
import { lineItemSchema, roundMoney } from './invoice-validation.js';

const isoDateSchema = z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/);
const moneySchema = z.coerce.number().finite().min(0).max(9_999_999_999.99);

export const purchaseOrderInputSchema = z.object({
  poNumber: z.string().trim().min(1).max(100),
  supplier: z.string().trim().min(1).max(200),
  issueDate: isoDateSchema,
  expectedDate: isoDateSchema.optional().or(z.literal('')),
  currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/),
  subtotal: moneySchema,
  tax: moneySchema,
  total: moneySchema,
  lineItems: z.array(lineItemSchema).min(1).max(500),
});

export const goodsReceiptInputSchema = z.object({
  receiptNumber: z.string().trim().min(1).max(100),
  purchaseOrderId: z.string().uuid().optional().or(z.literal('')),
  supplier: z.string().trim().min(1).max(200),
  receivedDate: isoDateSchema,
  notes: z.string().trim().max(1000).optional(),
  items: z.array(z.object({
    description: z.string().trim().min(1).max(500),
    receivedQuantity: z.coerce.number().finite().min(0).max(99_999_999.9999),
  })).min(1).max(500),
});

export type PurchaseOrderPayload = z.infer<typeof purchaseOrderInputSchema>;
export type GoodsReceiptPayload = z.infer<typeof goodsReceiptInputSchema>;

export type PurchaseOrderRecord = {
  id: string;
  poNumber: string;
  supplier: string;
  issueDate: string;
  expectedDate: string | null;
  currency: string;
  subtotal: string;
  tax: string;
  total: string;
  status: 'open' | 'partially_received' | 'closed' | 'cancelled';
  createdAt: Date;
  lineItems: Array<{ description: string; quantity: string; unitPrice: string; amount: string }>;
};

export type GoodsReceiptRecord = {
  id: string;
  purchaseOrderId: string | null;
  receiptNumber: string;
  supplier: string;
  receivedDate: string;
  notes: string | null;
  createdAt: Date;
  items: Array<{ description: string; receivedQuantity: string }>;
};

export type ThreeWayLineVariance = {
  description: string;
  billedQuantity: number;
  orderedQuantity: number | null;
  receivedQuantity: number | null;
  billedUnitPrice: number;
  orderedUnitPrice: number | null;
  quantityVariance: number | null;
  priceVariance: number | null;
  issues: string[];
};

export type ThreeWayMatchStatus = 'matched' | 'variance_detected' | 'incomplete_documents';

export type ThreeWayMatchResult = {
  invoiceId: string;
  invoiceNumber: string;
  supplier: string;
  currency: string;
  invoiceTotal: number;
  purchaseOrderId: string | null;
  poNumber: string | null;
  poTotal: number | null;
  goodsReceiptIds: string[];
  receiptNumbers: string[];
  status: ThreeWayMatchStatus;
  taxVariance: number | null;
  totalVariance: number | null;
  variances: string[];
  lineComparisons: ThreeWayLineVariance[];
};

export type EvidenceGraphNodeType = 'vendor' | 'invoice' | 'purchase_order' | 'goods_receipt' | 'anomaly';

export type EvidenceGraphNode = {
  id: string;
  type: EvidenceGraphNodeType;
  label: string;
  subtitle: string;
  status?: string;
  entityId: string;
};

export type EvidenceGraphEdge = {
  id: string;
  source: string;
  target: string;
  relation: 'billed_by' | 'ordered_from' | 'matched_to_po' | 'received_against_po' | 'flagged_with_anomaly' | 'possible_duplicate_of';
  label: string;
};

export type FinancialEvidenceGraph = {
  summary: {
    vendors: number;
    invoices: number;
    purchaseOrders: number;
    goodsReceipts: number;
    anomalies: number;
    edges: number;
  };
  nodes: EvidenceGraphNode[];
  edges: EvidenceGraphEdge[];
};

function findBestPurchaseOrder(invoice: InvoiceRecord, purchaseOrders: PurchaseOrderRecord[]): PurchaseOrderRecord | null {
  const invVendor = normalizeSupplierName(invoice.supplier);
  const candidates = purchaseOrders.filter(
    (po) => po.status !== 'cancelled' && po.currency === invoice.currency && normalizeSupplierName(po.supplier) === invVendor,
  );
  if (candidates.length === 0) return null;

  const invDescriptions = new Set(invoice.lineItems.map((i) => normalizeArabicAndLatinText(i.description)));
  const invTotal = Number(invoice.total);

  let best: PurchaseOrderRecord = candidates[0];
  let bestScore = Number.NEGATIVE_INFINITY;

  for (const po of candidates) {
    const overlap = po.lineItems.filter((item) => invDescriptions.has(normalizeArabicAndLatinText(item.description))).length;
    const totalDiff = Math.abs(Number(po.total) - invTotal);
    const score = overlap * 1000 - totalDiff;
    if (score > bestScore) {
      bestScore = score;
      best = po;
    }
  }
  return best;
}

export function evaluateThreeWayMatching(
  invoices: InvoiceRecord[],
  purchaseOrders: PurchaseOrderRecord[],
  goodsReceipts: GoodsReceiptRecord[],
): ThreeWayMatchResult[] {
  return invoices.map((invoice) => {
    const po = findBestPurchaseOrder(invoice, purchaseOrders);
    const invVendor = normalizeSupplierName(invoice.supplier);
    const linkedReceipts = po
      ? goodsReceipts.filter(
        (grn) => grn.purchaseOrderId === po.id || (!grn.purchaseOrderId && normalizeSupplierName(grn.supplier) === invVendor),
      )
      : goodsReceipts.filter((grn) => normalizeSupplierName(grn.supplier) === invVendor);

    const variances: string[] = [];
    const lineComparisons: ThreeWayLineVariance[] = [];

    if (!po) {
      variances.push('No matching Purchase Order found for this vendor and currency.');
    }
    if (linkedReceipts.length === 0) {
      variances.push('No matching Goods Receipt (proof of delivery/service) found.');
    }

    const poItemsByDesc = new Map(
      (po?.lineItems ?? []).map((item) => [normalizeArabicAndLatinText(item.description), item]),
    );
    const receivedQtyByDesc = new Map<string, number>();
    for (const grn of linkedReceipts) {
      for (const item of grn.items) {
        const key = normalizeArabicAndLatinText(item.description);
        receivedQtyByDesc.set(key, (receivedQtyByDesc.get(key) ?? 0) + Number(item.receivedQuantity));
      }
    }

    for (const invItem of invoice.lineItems) {
      const descKey = normalizeArabicAndLatinText(invItem.description);
      const poItem = poItemsByDesc.get(descKey);
      const receivedQty = receivedQtyByDesc.has(descKey) ? receivedQtyByDesc.get(descKey)! : null;
      const billedQty = Number(invItem.quantity);
      const billedUnitPrice = Number(invItem.unitPrice);
      const orderedQty = poItem ? Number(poItem.quantity) : null;
      const orderedUnitPrice = poItem ? Number(poItem.unitPrice) : null;
      const itemIssues: string[] = [];

      if (po && !poItem) {
        itemIssues.push(`Item "${invItem.description}" is not listed on PO ${po.poNumber}.`);
      }
      if (orderedQty !== null && Math.abs(billedQty - orderedQty) > 0.0001) {
        itemIssues.push(`Billed qty (${billedQty}) differs from PO ordered qty (${orderedQty}).`);
      }
      if (receivedQty !== null && billedQty - receivedQty > 0.0001) {
        itemIssues.push(`Billed qty (${billedQty}) exceeds received qty (${receivedQty}).`);
      }
      if (orderedUnitPrice !== null && Math.abs(billedUnitPrice - orderedUnitPrice) > 0.01) {
        itemIssues.push(`Billed unit price (${billedUnitPrice.toFixed(2)}) differs from PO unit price (${orderedUnitPrice.toFixed(2)}).`);
      }

      variances.push(...itemIssues);
      lineComparisons.push({
        description: invItem.description,
        billedQuantity: billedQty,
        orderedQuantity: orderedQty,
        receivedQuantity: receivedQty,
        billedUnitPrice,
        orderedUnitPrice,
        quantityVariance: receivedQty !== null
          ? roundMoney(billedQty - receivedQty)
          : orderedQty !== null
            ? roundMoney(billedQty - orderedQty)
            : null,
        priceVariance: orderedUnitPrice !== null ? roundMoney(billedUnitPrice - orderedUnitPrice) : null,
        issues: itemIssues,
      });
    }

    const invoiceTotal = roundMoney(Number(invoice.total));
    const poTotal = po ? roundMoney(Number(po.total)) : null;
    const taxVariance = po ? roundMoney(Number(invoice.tax) - Number(po.tax)) : null;
    const totalVariance = poTotal !== null ? roundMoney(invoiceTotal - poTotal) : null;

    if (taxVariance !== null && Math.abs(taxVariance) > 0.01) {
      variances.push(`Invoice tax differs from PO ${po?.poNumber} by ${taxVariance > 0 ? '+' : ''}${taxVariance.toFixed(2)} ${invoice.currency}.`);
    }
    if (totalVariance !== null && Math.abs(totalVariance) > 0.01) {
      variances.push(`Invoice total differs from PO ${po?.poNumber} by ${totalVariance > 0 ? '+' : ''}${totalVariance.toFixed(2)} ${invoice.currency}.`);
    }

    const hasRealVariance = lineComparisons.some((c) => c.issues.length > 0) ||
      (taxVariance !== null && Math.abs(taxVariance) > 0.01) ||
      (totalVariance !== null && Math.abs(totalVariance) > 0.01);

    const status: ThreeWayMatchStatus = hasRealVariance
      ? 'variance_detected'
      : po && linkedReceipts.length > 0
        ? 'matched'
        : 'incomplete_documents';

    return {
      invoiceId: invoice.id,
      invoiceNumber: invoice.invoiceNumber,
      supplier: invoice.supplier,
      currency: invoice.currency,
      invoiceTotal,
      purchaseOrderId: po?.id ?? null,
      poNumber: po?.poNumber ?? null,
      poTotal,
      goodsReceiptIds: linkedReceipts.map((g) => g.id),
      receiptNumbers: linkedReceipts.map((g) => g.receiptNumber),
      status,
      taxVariance,
      totalVariance,
      variances,
      lineComparisons,
    };
  });
}

export function buildFinancialEvidenceGraph(
  invoices: InvoiceRecord[],
  purchaseOrders: PurchaseOrderRecord[],
  goodsReceipts: GoodsReceiptRecord[],
  anomalies: FinancialAnomalyAlert[] = detectFinancialAnomalies(invoices),
  focusNodeId?: string,
): FinancialEvidenceGraph {
  const nodesMap = new Map<string, EvidenceGraphNode>();
  const edgesMap = new Map<string, EvidenceGraphEdge>();

  const ensureVendorNode = (rawSupplier: string) => {
    const key = normalizeSupplierName(rawSupplier) || rawSupplier.trim().toLowerCase();
    const id = `vendor:${key}`;
    if (!nodesMap.has(id)) {
      nodesMap.set(id, {
        id,
        type: 'vendor',
        label: rawSupplier.trim(),
        subtitle: 'Normalized vendor entity',
        entityId: key,
      });
    }
    return id;
  };

  for (const po of purchaseOrders) {
    const vendorNodeId = ensureVendorNode(po.supplier);
    const poNodeId = `po:${po.id}`;
    nodesMap.set(poNodeId, {
      id: poNodeId,
      type: 'purchase_order',
      label: po.poNumber,
      subtitle: `${Number(po.total).toLocaleString()} ${po.currency} · ${po.issueDate}`,
      status: po.status,
      entityId: po.id,
    });
    edgesMap.set(`${poNodeId}->${vendorNodeId}`, {
      id: `${poNodeId}->${vendorNodeId}`,
      source: poNodeId,
      target: vendorNodeId,
      relation: 'ordered_from',
      label: 'Ordered from',
    });
  }

  for (const grn of goodsReceipts) {
    const grnNodeId = `grn:${grn.id}`;
    nodesMap.set(grnNodeId, {
      id: grnNodeId,
      type: 'goods_receipt',
      label: grn.receiptNumber,
      subtitle: `Received ${grn.receivedDate} · ${grn.items.length} item(s)`,
      entityId: grn.id,
    });
    if (grn.purchaseOrderId && nodesMap.has(`po:${grn.purchaseOrderId}`)) {
      const edgeId = `${grnNodeId}->po:${grn.purchaseOrderId}`;
      edgesMap.set(edgeId, {
        id: edgeId,
        source: grnNodeId,
        target: `po:${grn.purchaseOrderId}`,
        relation: 'received_against_po',
        label: 'Received against PO',
      });
    } else {
      const vendorNodeId = ensureVendorNode(grn.supplier);
      const edgeId = `${grnNodeId}->${vendorNodeId}`;
      edgesMap.set(edgeId, {
        id: edgeId,
        source: grnNodeId,
        target: vendorNodeId,
        relation: 'received_against_po',
        label: 'Delivery from vendor',
      });
    }
  }

  const matches = evaluateThreeWayMatching(invoices, purchaseOrders, goodsReceipts);
  const matchByInvoice = new Map(matches.map((m) => [m.invoiceId, m]));

  for (const invoice of invoices) {
    const vendorNodeId = ensureVendorNode(invoice.supplier);
    const invNodeId = `invoice:${invoice.id}`;
    nodesMap.set(invNodeId, {
      id: invNodeId,
      type: 'invoice',
      label: invoice.invoiceNumber,
      subtitle: `${Number(invoice.total).toLocaleString()} ${invoice.currency} · ${invoice.issueDate}`,
      status: invoice.status,
      entityId: invoice.id,
    });
    edgesMap.set(`${invNodeId}->${vendorNodeId}`, {
      id: `${invNodeId}->${vendorNodeId}`,
      source: invNodeId,
      target: vendorNodeId,
      relation: 'billed_by',
      label: 'Billed by',
    });

    const match = matchByInvoice.get(invoice.id);
    if (match?.purchaseOrderId && nodesMap.has(`po:${match.purchaseOrderId}`)) {
      const edgeId = `${invNodeId}->po:${match.purchaseOrderId}`;
      edgesMap.set(edgeId, {
        id: edgeId,
        source: invNodeId,
        target: `po:${match.purchaseOrderId}`,
        relation: 'matched_to_po',
        label: match.status === 'matched' ? '3-way matched' : 'Matched with variance',
      });
    }
  }

  for (const alert of anomalies) {
    const anomNodeId = `anomaly:${alert.id}`;
    nodesMap.set(anomNodeId, {
      id: anomNodeId,
      type: 'anomaly',
      label: alert.title,
      subtitle: `${alert.severity.toUpperCase()} · ${alert.supplier}`,
      status: alert.severity,
      entityId: alert.invoiceId,
    });
    const invNodeId = `invoice:${alert.invoiceId}`;
    if (nodesMap.has(invNodeId)) {
      edgesMap.set(`${anomNodeId}->${invNodeId}`, {
        id: `${anomNodeId}->${invNodeId}`,
        source: anomNodeId,
        target: invNodeId,
        relation: 'flagged_with_anomaly',
        label: alert.type.replace(/_/g, ' '),
      });
    }
    if (alert.type === 'duplicate_risk') {
      for (const relatedId of alert.relatedInvoiceIds) {
        const relatedNodeId = `invoice:${relatedId}`;
        if (nodesMap.has(invNodeId) && nodesMap.has(relatedNodeId)) {
          const edgeId = `${invNodeId}~>${relatedNodeId}`;
          edgesMap.set(edgeId, {
            id: edgeId,
            source: invNodeId,
            target: relatedNodeId,
            relation: 'possible_duplicate_of',
            label: 'Possible duplicate of',
          });
        }
      }
    }
  }

  let nodes = [...nodesMap.values()];
  let edges = [...edgesMap.values()];

  if (focusNodeId && nodesMap.has(focusNodeId)) {
    const connected = new Set<string>([focusNodeId]);
    for (const edge of edges) {
      if (edge.source === focusNodeId) connected.add(edge.target);
      if (edge.target === focusNodeId) connected.add(edge.source);
    }
    edges = edges.filter((edge) => connected.has(edge.source) && connected.has(edge.target));
    nodes = nodes.filter((node) => connected.has(node.id));
  }

  return {
    summary: {
      vendors: nodes.filter((n) => n.type === 'vendor').length,
      invoices: nodes.filter((n) => n.type === 'invoice').length,
      purchaseOrders: nodes.filter((n) => n.type === 'purchase_order').length,
      goodsReceipts: nodes.filter((n) => n.type === 'goods_receipt').length,
      anomalies: nodes.filter((n) => n.type === 'anomaly').length,
      edges: edges.length,
    },
    nodes,
    edges,
  };
}

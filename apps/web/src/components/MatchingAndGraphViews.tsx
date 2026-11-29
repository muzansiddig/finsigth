import { useCallback, useEffect, useState, type FormEvent } from 'react';

type PurchaseOrderSummary = {
  id: string;
  poNumber: string;
  supplier: string;
  issueDate: string;
  currency: string;
  total: string;
  status: string;
};

type ThreeWayMatchResult = {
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
  status: 'matched' | 'variance_detected' | 'incomplete_documents';
  taxVariance: number | null;
  totalVariance: number | null;
  variances: string[];
  lineComparisons: Array<{
    description: string;
    billedQuantity: number;
    orderedQuantity: number | null;
    receivedQuantity: number | null;
    billedUnitPrice: number;
    orderedUnitPrice: number | null;
    issues: string[];
  }>;
};

type EvidenceGraph = {
  summary: {
    vendors: number;
    invoices: number;
    purchaseOrders: number;
    goodsReceipts: number;
    anomalies: number;
    edges: number;
  };
  nodes: Array<{
    id: string;
    type: 'vendor' | 'invoice' | 'purchase_order' | 'goods_receipt' | 'anomaly';
    label: string;
    subtitle: string;
    status?: string;
    entityId: string;
  }>;
  edges: Array<{
    id: string;
    source: string;
    target: string;
    relation: string;
    label: string;
  }>;
};

export function MatchingAndGraphView({
  apiUrl,
  canWrite,
  onInspectInvoice,
}: {
  apiUrl: (path: string) => string;
  canWrite: boolean;
  onInspectInvoice: (invoiceId: string) => void;
}) {
  const [matches, setMatches] = useState<ThreeWayMatchResult[]>([]);
  const [pos, setPos] = useState<PurchaseOrderSummary[]>([]);
  const [graph, setGraph] = useState<EvidenceGraph | null>(null);
  const [focusNode, setFocusNode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const [poForm, setPoForm] = useState({
    poNumber: '',
    supplier: '',
    issueDate: new Date().toISOString().slice(0, 10),
    currency: 'USD',
    description: '',
    quantity: 1,
    unitPrice: 0,
    tax: 0,
  });

  const [grnForm, setGrnForm] = useState({
    receiptNumber: '',
    purchaseOrderId: '',
    supplier: '',
    receivedDate: new Date().toISOString().slice(0, 10),
    description: '',
    receivedQuantity: 1,
  });

  const loadData = useCallback(async (focus = focusNode) => {
    setBusy(true);
    setError('');
    try {
      const [matchRes, poRes, graphRes] = await Promise.all([
        fetch(apiUrl('/api/matching/three-way'), { credentials: 'include' }),
        fetch(apiUrl('/api/purchase-orders'), { credentials: 'include' }),
        fetch(apiUrl(`/api/graph/evidence${focus ? `?focus=${encodeURIComponent(focus)}` : ''}`), { credentials: 'include' }),
      ]);
      if (matchRes.ok) setMatches((await matchRes.json()).data as ThreeWayMatchResult[]);
      if (poRes.ok) setPos((await poRes.json()).data as PurchaseOrderSummary[]);
      if (graphRes.ok) setGraph((await graphRes.json()).data as EvidenceGraph);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load matching & evidence graph data.');
    } finally {
      setBusy(false);
    }
  }, [apiUrl, focusNode]);

  useEffect(() => {
    void loadData(focusNode);
  }, [loadData, focusNode]);

  const createPo = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError('');
    const amount = Math.round(poForm.quantity * poForm.unitPrice * 100) / 100;
    const total = Math.round((amount + poForm.tax) * 100) / 100;
    try {
      const response = await fetch(apiUrl('/api/purchase-orders'), {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          poNumber: poForm.poNumber,
          supplier: poForm.supplier,
          issueDate: poForm.issueDate,
          currency: poForm.currency,
          subtotal: amount,
          tax: poForm.tax,
          total,
          lineItems: [{
            description: poForm.description,
            quantity: poForm.quantity,
            unitPrice: poForm.unitPrice,
            amount,
          }],
        }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.message ?? 'Could not save Purchase Order.');
      setPoForm({ ...poForm, poNumber: '', description: '' });
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save Purchase Order.');
    }
  };

  const createGrn = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError('');
    try {
      const response = await fetch(apiUrl('/api/goods-receipts'), {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          receiptNumber: grnForm.receiptNumber,
          purchaseOrderId: grnForm.purchaseOrderId || undefined,
          supplier: grnForm.supplier,
          receivedDate: grnForm.receivedDate,
          items: [{
            description: grnForm.description,
            receivedQuantity: grnForm.receivedQuantity,
          }],
        }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.message ?? 'Could not save Goods Receipt.');
      setGrnForm({ ...grnForm, receiptNumber: '', description: '' });
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save Goods Receipt.');
    }
  };

  const nodeById = new Map((graph?.nodes ?? []).map((n) => [n.id, n]));

  return (
    <div className="intel-stack">
      {error && <div className="alert error-alert" role="alert">{error}</div>}

      {canWrite && (
        <section className="panel">
          <div className="section-title">
            <div>
              <span className="section-kicker">THREE-WAY MATCHING RECORDS</span>
              <h2>Register Purchase Orders &amp; Goods Receipts</h2>
            </div>
            <span className="file-limit">Invoice ↔ PO ↔ Receipt</span>
          </div>

          <div className="intel-two-col">
            <form className="mini-record-form" onSubmit={createPo}>
              <h3>New Purchase Order</h3>
              <div className="mini-grid">
                <label>PO Number<input required value={poForm.poNumber} onChange={(e) => setPoForm({ ...poForm, poNumber: e.target.value })} placeholder="PO-2026-01" /></label>
                <label>Supplier<input required value={poForm.supplier} onChange={(e) => setPoForm({ ...poForm, supplier: e.target.value })} placeholder="Northwind Trading" /></label>
                <label>Issue Date<input required type="date" value={poForm.issueDate} onChange={(e) => setPoForm({ ...poForm, issueDate: e.target.value })} /></label>
                <label>Currency<input required maxLength={3} value={poForm.currency} onChange={(e) => setPoForm({ ...poForm, currency: e.target.value.toUpperCase() })} /></label>
                <label>Item Description<input required value={poForm.description} onChange={(e) => setPoForm({ ...poForm, description: e.target.value })} placeholder="Cloud Server" /></label>
                <label>Qty<input required type="number" min={0} step="any" value={poForm.quantity} onChange={(e) => setPoForm({ ...poForm, quantity: Number(e.target.value) })} /></label>
                <label>Unit Price<input required type="number" min={0} step="0.01" value={poForm.unitPrice} onChange={(e) => setPoForm({ ...poForm, unitPrice: Number(e.target.value) })} /></label>
                <label>Tax<input required type="number" min={0} step="0.01" value={poForm.tax} onChange={(e) => setPoForm({ ...poForm, tax: Number(e.target.value) })} /></label>
              </div>
              <button className="primary-btn compact" type="submit">Save Purchase Order</button>
            </form>

            <form className="mini-record-form" onSubmit={createGrn}>
              <h3>New Goods Receipt (Proof of Delivery)</h3>
              <div className="mini-grid">
                <label>Receipt Number<input required value={grnForm.receiptNumber} onChange={(e) => setGrnForm({ ...grnForm, receiptNumber: e.target.value })} placeholder="GRN-2026-01" /></label>
                <label>
                  Linked PO
                  <select value={grnForm.purchaseOrderId} onChange={(e) => {
                    const chosen = pos.find((p) => p.id === e.target.value);
                    setGrnForm({
                      ...grnForm,
                      purchaseOrderId: e.target.value,
                      supplier: chosen ? chosen.supplier : grnForm.supplier,
                    });
                  }}>
                    <option value="">Select PO (optional)</option>
                    {pos.map((po) => <option key={po.id} value={po.id}>{po.poNumber} · {po.supplier}</option>)}
                  </select>
                </label>
                <label>Supplier<input required value={grnForm.supplier} onChange={(e) => setGrnForm({ ...grnForm, supplier: e.target.value })} /></label>
                <label>Received Date<input required type="date" value={grnForm.receivedDate} onChange={(e) => setGrnForm({ ...grnForm, receivedDate: e.target.value })} /></label>
                <label>Item Description<input required value={grnForm.description} onChange={(e) => setGrnForm({ ...grnForm, description: e.target.value })} placeholder="Cloud Server" /></label>
                <label>Received Qty<input required type="number" min={0} step="any" value={grnForm.receivedQuantity} onChange={(e) => setGrnForm({ ...grnForm, receivedQuantity: Number(e.target.value) })} /></label>
              </div>
              <button className="primary-btn compact" type="submit">Save Goods Receipt</button>
            </form>
          </div>
        </section>
      )}

      <section className="panel">
        <div className="section-title">
          <div>
            <span className="section-kicker">THREE-WAY MATCHING MATRIX</span>
            <h2>Quantity, Unit Price &amp; Tax Reconciliation</h2>
          </div>
          <span className="queue-count">{matches.length}</span>
        </div>

        {busy && matches.length === 0 ? (
          <p className="muted">Evaluating three-way matches…</p>
        ) : matches.length === 0 ? (
          <p className="muted">Save invoices, purchase orders, and goods receipts to verify three-way matching.</p>
        ) : (
          <div className="anomaly-list">
            {matches.map((match) => (
              <article key={match.invoiceId} className={`match-card match-${match.status}`}>
                <div className="anomaly-card-head">
                  <div>
                    <strong>{match.invoiceNumber}</strong> · {match.supplier}
                    <small className="match-links">
                      {' · '}PO: {match.poNumber ?? 'Missing'} · Receipts: {match.receiptNumbers.length > 0 ? match.receiptNumbers.join(', ') : 'Missing'}
                    </small>
                  </div>
                  <span className={`badge ${match.status === 'matched' ? 'approved' : match.status === 'variance_detected' ? 'rejected' : 'needs_review'}`}>
                    {match.status.replace(/_/g, ' ')}
                  </span>
                </div>

                {match.variances.length > 0 && (
                  <ul className="match-variance-list">
                    {match.variances.map((v) => <li key={v}>{v}</li>)}
                  </ul>
                )}

                <div className="match-lines">
                  {match.lineComparisons.map((line, idx) => (
                    <div key={`${line.description}-${idx}`} className="match-line-row">
                      <span><strong>{line.description}</strong></span>
                      <span>Billed: {line.billedQuantity} @ {line.billedUnitPrice.toFixed(2)}</span>
                      <span>Ordered: {line.orderedQuantity ?? '—'} @ {line.orderedUnitPrice !== null ? line.orderedUnitPrice.toFixed(2) : '—'}</span>
                      <span>Received: {line.receivedQuantity ?? '—'}</span>
                    </div>
                  ))}
                </div>

                <div className="anomaly-foot">
                  <small>
                    Invoice total: {match.invoiceTotal.toFixed(2)} {match.currency}
                    {match.poTotal !== null ? ` · PO total: ${match.poTotal.toFixed(2)} ${match.currency}` : ''}
                  </small>
                  <button type="button" className="ghost-btn" onClick={() => onInspectInvoice(match.invoiceId)}>
                    Inspect invoice
                  </button>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      <section className="panel">
        <div className="section-title">
          <div>
            <span className="section-kicker">FINANCIAL EVIDENCE GRAPH (POSTGRESQL)</span>
            <h2>Cross-Document Entity Relationships</h2>
          </div>
          {focusNode && (
            <button type="button" className="ghost-btn" onClick={() => setFocusNode('')}>
              Show full graph
            </button>
          )}
        </div>

        {graph && (
          <>
            <div className="graph-summary-strip">
              <span>Vendors: <strong>{graph.summary.vendors}</strong></span>
              <span>Invoices: <strong>{graph.summary.invoices}</strong></span>
              <span>POs: <strong>{graph.summary.purchaseOrders}</strong></span>
              <span>Receipts: <strong>{graph.summary.goodsReceipts}</strong></span>
              <span>Anomalies: <strong>{graph.summary.anomalies}</strong></span>
              <span>Links: <strong>{graph.summary.edges}</strong></span>
            </div>

            {graph.nodes.length === 0 ? (
              <p className="muted">No relational nodes yet. Add invoices or purchase orders to populate the evidence graph.</p>
            ) : (
              <div className="intel-two-col">
                <div className="intel-subcard">
                  <h3>Entities (click any node to trace links)</h3>
                  <div className="graph-node-list">
                    {graph.nodes.map((node) => (
                      <button
                        key={node.id}
                        type="button"
                        className={`graph-node-chip type-${node.type} ${focusNode === node.id ? 'active' : ''}`}
                        onClick={() => setFocusNode(focusNode === node.id ? '' : node.id)}
                      >
                        <span className="node-type-tag">{node.type.replace('_', ' ')}</span>
                        <strong>{node.label}</strong>
                        <small>{node.subtitle}</small>
                      </button>
                    ))}
                  </div>
                </div>

                <div className="intel-subcard">
                  <h3>Verified Relationships ({graph.edges.length})</h3>
                  <div className="graph-edge-list">
                    {graph.edges.length === 0 ? (
                      <p className="muted">No links connected to this selection.</p>
                    ) : graph.edges.map((edge) => (
                      <div key={edge.id} className="graph-edge-row">
                        <strong>{nodeById.get(edge.source)?.label ?? edge.source}</strong>
                        <span className="edge-arrow">→ {edge.label} →</span>
                        <strong>{nodeById.get(edge.target)?.label ?? edge.target}</strong>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
}

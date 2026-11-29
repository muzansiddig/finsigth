export type VendorIntelligenceProfile = {
  vendorKey: string;
  displayName: string;
  aliases: string[];
  currency: string;
  invoiceCount: number;
  approvedCount: number;
  needsReviewCount: number;
  rejectedCount: number;
  totalApproved: number;
  totalPending: number;
  totalRejected: number;
  totalSpend: number;
  averageInvoiceAmount: number;
  minInvoiceAmount: number;
  maxInvoiceAmount: number;
  priceTrendPercent: number | null;
  disputeRate: number;
  overdueCount: number;
  lastInvoiceDate: string;
  invoiceIds: string[];
};

export type DuplicateCandidate = {
  id: string;
  invoiceId: string;
  duplicateOfInvoiceId: string;
  invoiceNumber: string;
  duplicateOfInvoiceNumber: string;
  supplier: string;
  duplicateOfSupplier: string;
  currency: string;
  amount: number;
  confidence: number;
  matchReason: string;
  reviewRequired: true;
};

export type FinancialAnomalyAlert = {
  id: string;
  type: 'vendor_price_deviation' | 'line_item_price_jump' | 'arithmetic_mismatch' | 'duplicate_risk';
  severity: 'high' | 'medium' | 'low';
  invoiceId: string;
  invoiceNumber: string;
  supplier: string;
  currency: string;
  observedValue: number;
  baselineValue: number | null;
  deviationPercent: number | null;
  sampleSize: number | null;
  title: string;
  explanation: string;
  disclaimer: string;
  relatedInvoiceIds: string[];
};

export type CurrencySpendSummary = {
  currency: string;
  invoiceCount: number;
  approvedCount: number;
  needsReviewCount: number;
  rejectedCount: number;
  approvedSpend: number;
  pendingPayables: number;
  rejectedAmount: number;
  totalTax: number;
  monthlyTrend: Array<{
    month: string;
    spend: number;
    invoiceCount: number;
    momChangePercent: number | null;
    topSupplier: string | null;
  }>;
  payablesAging: {
    overdue: number;
    dueWithin30Days: number;
    dueLater: number;
    noDueDate: number;
  };
  topVendors: Array<{
    vendorKey: string;
    displayName: string;
    spend: number;
    sharePercent: number;
    invoiceCount: number;
  }>;
  keyInsights: string[];
};

export type FinancialIntelligenceOverview = {
  generatedAt: string;
  totalInvoices: number;
  currencies: string[];
  analytics: CurrencySpendSummary[];
  vendors: VendorIntelligenceProfile[];
  duplicates: DuplicateCandidate[];
  anomalies: FinancialAnomalyAlert[];
};

const formatMoney = (value: number, currency: string) =>
  `${value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${currency}`;

export function FinancialAnalyticsView({
  overview,
  loading,
}: {
  overview: FinancialIntelligenceOverview | null;
  loading: boolean;
}) {
  if (loading && !overview) {
    return <section className="panel"><p className="muted">Computing financial analytics…</p></section>;
  }
  if (!overview || overview.analytics.length === 0) {
    return (
      <section className="panel">
        <span className="section-kicker">FINANCIAL COMMAND CENTER</span>
        <h2>Spend &amp; Payables Intelligence</h2>
        <p className="muted">Save invoices to unlock currency-partitioned spend analytics, monthly trends, and payables aging.</p>
      </section>
    );
  }

  return (
    <div className="intel-stack">
      {overview.analytics.map((summary) => {
        const maxMonthSpend = Math.max(...summary.monthlyTrend.map((m) => m.spend), 1);
        return (
          <section key={summary.currency} className="panel intel-currency-panel">
            <div className="section-title">
              <div>
                <span className="section-kicker">SPEND INTELLIGENCE · {summary.currency}</span>
                <h2>{summary.currency} Financial Summary ({summary.invoiceCount} invoices)</h2>
              </div>
              <span className="file-limit">Partitioned by currency · No implicit FX conversion</span>
            </div>

            <div className="intel-kpi-grid">
              <div className="intel-kpi">
                <span>Approved spend</span>
                <strong>{formatMoney(summary.approvedSpend, summary.currency)}</strong>
                <small>{summary.approvedCount} approved</small>
              </div>
              <div className="intel-kpi">
                <span>Pending payables</span>
                <strong>{formatMoney(summary.pendingPayables, summary.currency)}</strong>
                <small>{summary.needsReviewCount} awaiting review</small>
              </div>
              <div className="intel-kpi">
                <span>Total tax tracked</span>
                <strong>{formatMoney(summary.totalTax, summary.currency)}</strong>
                <small>Active invoices</small>
              </div>
              <div className="intel-kpi">
                <span>Overdue unapproved</span>
                <strong className={summary.payablesAging.overdue > 0 ? 'danger-text' : ''}>
                  {formatMoney(summary.payablesAging.overdue, summary.currency)}
                </strong>
                <small>Due in 30d: {formatMoney(summary.payablesAging.dueWithin30Days, summary.currency)}</small>
              </div>
            </div>

            {summary.keyInsights.length > 0 && (
              <div className="intel-insights">
                <span className="section-kicker">EVIDENCE-BACKED INSIGHTS</span>
                <ul>
                  {summary.keyInsights.map((insight) => <li key={insight}>{insight}</li>)}
                </ul>
              </div>
            )}

            <div className="intel-two-col">
              <div className="intel-subcard">
                <h3>Monthly spend trend</h3>
                <div className="trend-bars">
                  {summary.monthlyTrend.map((point) => (
                    <div key={point.month} className="trend-row">
                      <span className="trend-month">{point.month}</span>
                      <div className="trend-track">
                        <span style={{ width: `${Math.max(4, (point.spend / maxMonthSpend) * 100)}%` }} />
                      </div>
                      <span className="trend-val">
                        {formatMoney(point.spend, summary.currency)}
                        {point.momChangePercent !== null && (
                          <small className={point.momChangePercent > 0 ? 'trend-up' : 'trend-down'}>
                            {point.momChangePercent > 0 ? `+${point.momChangePercent}%` : `${point.momChangePercent}%`}
                          </small>
                        )}
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              <div className="intel-subcard">
                <h3>Top vendors ({summary.currency})</h3>
                <div className="top-vendor-list">
                  {summary.topVendors.map((vendor) => (
                    <div key={vendor.vendorKey} className="top-vendor-row">
                      <div>
                        <strong>{vendor.displayName}</strong>
                        <small>{vendor.invoiceCount} invoice(s)</small>
                      </div>
                      <div className="top-vendor-right">
                        <strong>{formatMoney(vendor.spend, summary.currency)}</strong>
                        <small>{vendor.sharePercent}% share</small>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </section>
        );
      })}
    </div>
  );
}

export function VendorIntelligenceView({
  overview,
  onInspectInvoice,
}: {
  overview: FinancialIntelligenceOverview | null;
  onInspectInvoice: (invoiceId: string) => void;
}) {
  const vendors = overview?.vendors ?? [];

  return (
    <section className="panel">
      <div className="section-title">
        <div>
          <span className="section-kicker">VENDOR INTELLIGENCE</span>
          <h2>Normalized bilingual vendor profiles &amp; price trends</h2>
        </div>
        <span className="queue-count">{vendors.length}</span>
      </div>

      {vendors.length === 0 ? (
        <p className="muted">No vendor profiles yet. Save invoices to build vendor spending histories and price trends.</p>
      ) : (
        <div className="vendor-grid">
          {vendors.map((vendor) => (
            <article key={`${vendor.vendorKey}-${vendor.currency}`} className="vendor-card">
              <div className="vendor-card-head">
                <div>
                  <h3>{vendor.displayName}</h3>
                  <small>
                    {vendor.invoiceCount} invoice(s) · Last billed {vendor.lastInvoiceDate}
                  </small>
                </div>
                {vendor.priceTrendPercent !== null && (
                  <span className={`badge ${vendor.priceTrendPercent >= 20 ? 'rejected' : vendor.priceTrendPercent <= 0 ? 'approved' : 'needs_review'}`}>
                    {vendor.priceTrendPercent > 0 ? `+${vendor.priceTrendPercent}%` : `${vendor.priceTrendPercent}%`} trend
                  </span>
                )}
              </div>

              {vendor.aliases.length > 1 && (
                <div className="alias-row">
                  <small>Merged spellings:</small>
                  {vendor.aliases.map((alias) => <span key={alias} className="alias-chip">{alias}</span>)}
                </div>
              )}

              <div className="vendor-metrics">
                <div><span>Total active spend</span><strong>{formatMoney(vendor.totalSpend, vendor.currency)}</strong></div>
                <div><span>Average invoice</span><strong>{formatMoney(vendor.averageInvoiceAmount, vendor.currency)}</strong></div>
                <div><span>Range (min – max)</span><strong>{vendor.minInvoiceAmount.toLocaleString()} – {vendor.maxInvoiceAmount.toLocaleString()} {vendor.currency}</strong></div>
                <div><span>Dispute / rejection</span><strong>{Math.round(vendor.disputeRate * 100)}% ({vendor.rejectedCount})</strong></div>
              </div>

              <div className="vendor-card-foot">
                <small>
                  Approved: {vendor.approvedCount} · Review: {vendor.needsReviewCount}
                  {vendor.overdueCount > 0 ? ` · Overdue: ${vendor.overdueCount}` : ''}
                </small>
                {vendor.invoiceIds[vendor.invoiceIds.length - 1] && (
                  <button
                    type="button"
                    className="text-btn"
                    onClick={() => onInspectInvoice(vendor.invoiceIds[vendor.invoiceIds.length - 1])}
                  >
                    Inspect latest →
                  </button>
                )}
              </div>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}

export function AnomalyDetectionView({
  overview,
  onInspectInvoice,
}: {
  overview: FinancialIntelligenceOverview | null;
  onInspectInvoice: (invoiceId: string) => void;
}) {
  const anomalies = overview?.anomalies ?? [];

  return (
    <section className="panel">
      <div className="section-title">
        <div>
          <span className="section-kicker">STATISTICAL ANOMALY &amp; DUPLICATE DETECTION</span>
          <h2>Review signals grounded in historical baselines</h2>
        </div>
        <span className="queue-count">{anomalies.length}</span>
      </div>

      {anomalies.length === 0 ? (
        <p className="muted">No statistical price deviations, arithmetic contradictions, or fuzzy duplicates detected across current invoices.</p>
      ) : (
        <div className="anomaly-list">
          {anomalies.map((alert) => (
            <article key={alert.id} className={`anomaly-card severity-${alert.severity}`}>
              <div className="anomaly-card-head">
                <div>
                  <span className={`severity-pill ${alert.severity}`}>{alert.severity} deviation</span>
                  <span className="anomaly-type-label">{alert.type.replace(/_/g, ' ')}</span>
                </div>
                {alert.deviationPercent !== null && (
                  <strong className="anomaly-delta">
                    {alert.deviationPercent > 0 ? `+${alert.deviationPercent}%` : `${alert.deviationPercent}%`}
                  </strong>
                )}
              </div>

              <h3>{alert.title}</h3>
              <p className="anomaly-explanation">{alert.explanation}</p>

              <div className="anomaly-meta">
                <span><strong>{alert.supplier}</strong> · {alert.invoiceNumber}</span>
                {alert.baselineValue !== null && (
                  <span>
                    Observed: <strong>{formatMoney(alert.observedValue, alert.currency)}</strong> · Baseline: <strong>{formatMoney(alert.baselineValue, alert.currency)}</strong>
                    {alert.sampleSize ? ` (n=${alert.sampleSize})` : ''}
                  </span>
                )}
              </div>

              <div className="anomaly-foot">
                <small>{alert.disclaimer}</small>
                <button type="button" className="ghost-btn" onClick={() => onInspectInvoice(alert.invoiceId)}>
                  Inspect invoice
                </button>
              </div>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}

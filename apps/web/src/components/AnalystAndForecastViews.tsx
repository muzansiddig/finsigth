import { useEffect, useState, type FormEvent } from 'react';
import type { VendorIntelligenceProfile } from './IntelligenceViews';

export type AnalystAnswer = {
  language: 'ar' | 'en';
  toolUsed: string;
  answer: string;
  metrics: Array<{ label: string; value: string; currency?: string }>;
  citations: Array<{
    invoiceId: string;
    invoiceNumber: string;
    supplier: string;
    amount: number;
    currency: string;
    status: string;
    issueDate: string;
  }>;
  chart: {
    title: string;
    currency: string;
    series: Array<{ label: string; value: number }>;
  } | null;
  methodology: string;
  limitations: string[];
  synthesizedBy: string;
};

export type CashFlowForecastResponse = {
  generatedAt: string;
  forecasts: Array<{
    currency: string;
    historicalMonths: number;
    historicalMonthlyAverage: number;
    knownDue30Days: number;
    knownDue60Days: number;
    knownDue90Days: number;
    overdueUnapproved: number;
    scenarios: Array<{
      scenario: 'optimistic' | 'baseline' | 'conservative';
      multiplier: number;
      projected30Days: number;
      projected60Days: number;
      projected90Days: number;
    }>;
    assumptions: string[];
    limitations: string[];
  }>;
};

export type WhatIfSimulationResult = {
  currency: string;
  horizonMonths: number;
  targetVendor: string | null;
  baselineMonthlySpend: number;
  simulatedMonthlySpend: number;
  baselineHorizonSpend: number;
  simulatedHorizonSpend: number;
  spendDelta: number;
  spendDeltaPercent: number;
  revenueImpact: {
    baselineHorizonRevenue: number;
    simulatedHorizonRevenue: number;
    baselineNetCash: number;
    simulatedNetCash: number;
    netCashDelta: number;
  } | null;
  affectedVendors: Array<{
    vendorKey: string;
    displayName: string;
    baselineMonthly: number;
    simulatedMonthly: number;
    monthlyDelta: number;
  }>;
  assumptions: string[];
  limitations: string[];
};

const QUICK_PROMPTS = [
  'Why did spend increase recently?',
  'Which vendor increased prices the most?',
  'What payables are due within 30 days?',
  'Which invoices need review or have anomalies?',
  'لماذا ارتفعت المصروفات؟',
  'ما المورد الذي زادت أسعاره؟',
  'ما الالتزامات المتوقع دفعها خلال 30 يوماً؟',
  'ما أكبر فرص خفض التكاليف؟',
];

const formatMoney = (value: number, currency: string) =>
  `${value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${currency}`;

export function AiFinancialAnalystView({
  apiUrl,
  onInspectInvoice,
}: {
  apiUrl: (path: string) => string;
  onInspectInvoice: (invoiceId: string) => void;
}) {
  const [question, setQuestion] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [thread, setThread] = useState<Array<{ question: string; response: AnalystAnswer }>>([]);

  const submitQuestion = async (promptText: string) => {
    const trimmed = promptText.trim();
    if (trimmed.length < 2) return;
    setBusy(true);
    setError('');
    try {
      const response = await fetch(apiUrl('/api/analyst/query'), {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question: trimmed }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.message ?? 'Could not run financial analysis.');
      setThread((prev) => [{ question: trimmed, response: payload.data as AnalystAnswer }, ...prev]);
      setQuestion('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not run financial analysis.');
    } finally {
      setBusy(false);
    }
  };

  const handleFormSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void submitQuestion(question);
  };

  return (
    <section className="panel analyst-panel">
      <div className="section-title">
        <div>
          <span className="section-kicker">AI FINANCIAL ANALYST · TOOL-GUARDED</span>
          <h2>Ask questions in English or Arabic backed by deterministic metrics</h2>
        </div>
        <span className="file-limit">Read-only · Zero invented numbers</span>
      </div>

      <form className="analyst-form" onSubmit={handleFormSubmit}>
        <input
          value={question}
          maxLength={500}
          placeholder="Ask about spend drivers, vendor price hikes, 30-day payables, anomalies, or cost savings…"
          onChange={(event) => setQuestion(event.target.value)}
          disabled={busy}
        />
        <button className="primary-btn" type="submit" disabled={busy || question.trim().length < 2}>
          {busy ? 'Analyzing…' : 'Ask analyst'}
        </button>
      </form>

      <div className="quick-prompts">
        {QUICK_PROMPTS.map((prompt) => (
          <button
            key={prompt}
            type="button"
            className="prompt-chip"
            disabled={busy}
            onClick={() => void submitQuestion(prompt)}
          >
            {prompt}
          </button>
        ))}
      </div>

      {error && <div className="alert error-alert" role="alert">{error}</div>}

      {thread.length === 0 ? (
        <p className="muted">
          Choose a quick prompt above or type your own question. Every answer cites exact computed numbers, source invoices, methodology, and data boundaries.
        </p>
      ) : (
        <div className="analyst-thread">
          {thread.map((item, idx) => {
            const { response } = item;
            const maxVal = response.chart
              ? Math.max(...response.chart.series.map((s) => s.value), 1)
              : 1;
            return (
              <article key={`${item.question}-${idx}`} className="analyst-card" dir={response.language === 'ar' ? 'rtl' : 'ltr'}>
                <div className="analyst-q-row">
                  <strong>{item.question}</strong>
                  <span className="tool-pill" dir="ltr">{response.toolUsed}</span>
                </div>

                <p className="analyst-answer">{response.answer}</p>

                {response.metrics.length > 0 && (
                  <div className="analyst-metrics" dir="ltr">
                    {response.metrics.map((metric) => (
                      <div key={metric.label} className="analyst-metric-chip">
                        <span>{metric.label}</span>
                        <strong>{metric.value}</strong>
                      </div>
                    ))}
                  </div>
                )}

                {response.chart && response.chart.series.length > 0 && (
                  <div className="intel-subcard analyst-chart" dir="ltr">
                    <h3>{response.chart.title}</h3>
                    <div className="trend-bars">
                      {response.chart.series.map((bar) => (
                        <div key={bar.label} className="trend-row">
                          <span className="trend-month">{bar.label}</span>
                          <div className="trend-track">
                            <span style={{ width: `${Math.max(4, (bar.value / maxVal) * 100)}%` }} />
                          </div>
                          <span className="trend-val">{formatMoney(bar.value, response.chart!.currency)}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {response.citations.length > 0 && (
                  <div className="analyst-citations" dir="ltr">
                    <span className="section-kicker">SOURCE INVOICES</span>
                    <div className="citation-list">
                      {response.citations.map((cite) => (
                        <button
                          key={cite.invoiceId}
                          type="button"
                          className="citation-btn"
                          onClick={() => onInspectInvoice(cite.invoiceId)}
                        >
                          <strong>{cite.invoiceNumber}</strong> · {cite.supplier} · {formatMoney(cite.amount, cite.currency)}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                <details className="analyst-details" dir="ltr">
                  <summary>Methodology &amp; data limitations</summary>
                  <p>{response.methodology}</p>
                  <ul>
                    {response.limitations.map((limit) => <li key={limit}>{limit}</li>)}
                  </ul>
                </details>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}

export function ForecastAndSimulatorView({
  apiUrl,
  currencies,
  vendors,
}: {
  apiUrl: (path: string) => string;
  currencies: string[];
  vendors: VendorIntelligenceProfile[];
}) {
  const [forecast, setForecast] = useState<CashFlowForecastResponse | null>(null);
  const [loadingForecast, setLoadingForecast] = useState(false);
  const [currency, setCurrency] = useState(currencies[0] ?? 'USD');
  const [vendorCostChangePercent, setVendorCostChangePercent] = useState(15);
  const [targetVendorKey, setTargetVendorKey] = useState('');
  const [revenueBaselineMonthly, setRevenueBaselineMonthly] = useState('');
  const [revenueChangePercent, setRevenueChangePercent] = useState(-20);
  const [horizonMonths, setHorizonMonths] = useState(3);
  const [simResult, setSimResult] = useState<WhatIfSimulationResult | null>(null);
  const [simLoading, setSimLoading] = useState(false);
  const [simError, setSimError] = useState('');

  useEffect(() => {
    if (currencies.length > 0 && !currencies.includes(currency)) {
      setCurrency(currencies[0]);
    }
  }, [currencies, currency]);

  useEffect(() => {
    const loadForecast = async () => {
      setLoadingForecast(true);
      try {
        const response = await fetch(apiUrl('/api/intelligence/forecast'), { credentials: 'include' });
        if (!response.ok) return;
        const payload = await response.json();
        setForecast(payload.data as CashFlowForecastResponse);
      } finally {
        setLoadingForecast(false);
      }
    };
    void loadForecast();
  }, [apiUrl, currencies.length]);

  const runSimulation = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSimLoading(true);
    setSimError('');
    try {
      const response = await fetch(apiUrl('/api/intelligence/simulate'), {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          currency,
          vendorCostChangePercent,
          targetVendorKey: targetVendorKey || undefined,
          revenueBaselineMonthly: revenueBaselineMonthly.trim() ? Number(revenueBaselineMonthly) : undefined,
          revenueChangePercent,
          horizonMonths,
        }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.message ?? 'Could not run simulation.');
      setSimResult(payload.data as WhatIfSimulationResult);
    } catch (err) {
      setSimError(err instanceof Error ? err.message : 'Could not run simulation.');
    } finally {
      setSimLoading(false);
    }
  };

  const currencyVendors = vendors.filter((v) => v.currency === currency);

  return (
    <div className="intel-stack">
      <section className="panel">
        <div className="section-title">
          <div>
            <span className="section-kicker">PREDICTIVE CASH FLOW</span>
            <h2>30 / 60 / 90-day scenario projections</h2>
          </div>
          <span className="file-limit">Optimistic (-10%) · Baseline · Conservative (+15%)</span>
        </div>

        {loadingForecast && !forecast ? (
          <p className="muted">Computing cash-flow projections…</p>
        ) : !forecast || forecast.forecasts.length === 0 ? (
          <p className="muted">Save invoices to generate multi-scenario payables and cash-flow forecasts.</p>
        ) : (
          <div className="intel-stack">
            {forecast.forecasts.map((item) => (
              <div key={item.currency} className="intel-subcard">
                <div className="section-title">
                  <div>
                    <span className="section-kicker">{item.currency} FORECAST</span>
                    <h3>
                      Historical avg: {formatMoney(item.historicalMonthlyAverage, item.currency)}/mo
                      {' · '}Known due ≤30d: {formatMoney(item.knownDue30Days, item.currency)}
                    </h3>
                  </div>
                  <small className="muted">{item.historicalMonths} month(s) sample</small>
                </div>

                <div className="scenario-grid">
                  {item.scenarios.map((scenario) => (
                    <div key={scenario.scenario} className={`scenario-card scenario-${scenario.scenario}`}>
                      <span className="section-kicker">{scenario.scenario}</span>
                      <div><small>30 days</small><strong>{formatMoney(scenario.projected30Days, item.currency)}</strong></div>
                      <div><small>60 days</small><strong>{formatMoney(scenario.projected60Days, item.currency)}</strong></div>
                      <div><small>90 days</small><strong>{formatMoney(scenario.projected90Days, item.currency)}</strong></div>
                    </div>
                  ))}
                </div>

                <details className="analyst-details">
                  <summary>Assumptions &amp; forecast limitations</summary>
                  <ul>
                    {item.assumptions.map((text) => <li key={text}>{text}</li>)}
                    {item.limitations.map((text) => <li key={text}>{text}</li>)}
                  </ul>
                </details>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="panel">
        <div className="section-title">
          <div>
            <span className="section-kicker">WHAT-IF FINANCIAL SIMULATOR</span>
            <h2>Stress-test vendor cost shocks &amp; revenue scenarios</h2>
          </div>
          <span className="file-limit">Deterministic sensitivity model</span>
        </div>

        <form className="sim-form" onSubmit={runSimulation}>
          <label>
            Currency
            <select value={currency} onChange={(e) => { setCurrency(e.target.value); setTargetVendorKey(''); }}>
              {(currencies.length > 0 ? currencies : ['USD']).map((code) => (
                <option key={code} value={code}>{code}</option>
              ))}
            </select>
          </label>
          <label>
            Scope (all or single vendor)
            <select value={targetVendorKey} onChange={(e) => setTargetVendorKey(e.target.value)}>
              <option value="">All vendors in {currency}</option>
              {currencyVendors.map((v) => (
                <option key={v.vendorKey} value={v.vendorKey}>{v.displayName}</option>
              ))}
            </select>
          </label>
          <label>
            Vendor cost shock (%)
            <input type="number" min={-50} max={200} step={1} value={vendorCostChangePercent} onChange={(e) => setVendorCostChangePercent(Number(e.target.value))} />
          </label>
          <label>
            Horizon (months)
            <input type="number" min={1} max={12} step={1} value={horizonMonths} onChange={(e) => setHorizonMonths(Number(e.target.value))} />
          </label>
          <label>
            Monthly revenue (optional)
            <input type="number" min={0} step={100} placeholder="e.g. 25000" value={revenueBaselineMonthly} onChange={(e) => setRevenueBaselineMonthly(e.target.value)} />
          </label>
          <label>
            Revenue change (%)
            <input type="number" min={-90} max={200} step={1} value={revenueChangePercent} onChange={(e) => setRevenueChangePercent(Number(e.target.value))} />
          </label>
          <div className="sim-submit-wrap">
            <button className="primary-btn" type="submit" disabled={simLoading}>
              {simLoading ? 'Simulating…' : 'Run What-If simulation'}
            </button>
          </div>
        </form>

        {simError && <div className="alert error-alert" role="alert">{simError}</div>}

        {simResult && (
          <div className="sim-results">
            <div className="intel-kpi-grid">
              <div className="intel-kpi">
                <span>Baseline {simResult.horizonMonths}-mo spend</span>
                <strong>{formatMoney(simResult.baselineHorizonSpend, simResult.currency)}</strong>
                <small>{formatMoney(simResult.baselineMonthlySpend, simResult.currency)}/mo</small>
              </div>
              <div className="intel-kpi">
                <span>Simulated {simResult.horizonMonths}-mo spend</span>
                <strong>{formatMoney(simResult.simulatedHorizonSpend, simResult.currency)}</strong>
                <small>{formatMoney(simResult.simulatedMonthlySpend, simResult.currency)}/mo</small>
              </div>
              <div className="intel-kpi">
                <span>Spend delta</span>
                <strong className={simResult.spendDelta > 0 ? 'danger-text' : ''}>
                  {simResult.spendDelta >= 0 ? '+' : ''}{formatMoney(simResult.spendDelta, simResult.currency)}
                </strong>
                <small>{simResult.spendDeltaPercent >= 0 ? '+' : ''}{simResult.spendDeltaPercent}% impact</small>
              </div>
              {simResult.revenueImpact && (
                <div className="intel-kpi">
                  <span>Simulated net cash ({simResult.horizonMonths}m)</span>
                  <strong className={simResult.revenueImpact.simulatedNetCash < 0 ? 'danger-text' : ''}>
                    {formatMoney(simResult.revenueImpact.simulatedNetCash, simResult.currency)}
                  </strong>
                  <small>Delta: {simResult.revenueImpact.netCashDelta >= 0 ? '+' : ''}{formatMoney(simResult.revenueImpact.netCashDelta, simResult.currency)}</small>
                </div>
              )}
            </div>

            <details className="analyst-details" open>
              <summary>Simulation assumptions</summary>
              <ul>
                {simResult.assumptions.map((text) => <li key={text}>{text}</li>)}
                {simResult.limitations.map((text) => <li key={text}>{text}</li>)}
              </ul>
            </details>
          </div>
        )}
      </section>
    </div>
  );
}

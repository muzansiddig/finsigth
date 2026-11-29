import { z } from 'zod';
import type { InvoiceRecord } from '../db/repository.js';
import { buildCashFlowForecast } from './cashflow-simulator.js';
import {
  buildFinancialIntelligenceOverview,
  type FinancialIntelligenceOverview,
} from './financial-intelligence.js';
import { roundMoney } from './invoice-validation.js';

export const analystQuerySchema = z.object({
  question: z.string().trim().min(2).max(500),
});

export type AnalystMetric = {
  label: string;
  value: string;
  currency?: string;
};

export type AnalystCitation = {
  invoiceId: string;
  invoiceNumber: string;
  supplier: string;
  amount: number;
  currency: string;
  status: string;
  issueDate: string;
};

export type AnalystChart = {
  title: string;
  currency: string;
  series: Array<{ label: string; value: number }>;
};

export type AnalystToolName =
  | 'security_refusal'
  | 'get_spend_drivers'
  | 'get_vendor_price_increases'
  | 'get_review_and_anomalies'
  | 'get_payables_due_30d'
  | 'get_period_comparison'
  | 'get_cost_optimization'
  | 'get_executive_summary';

export type AnalystAnswer = {
  language: 'ar' | 'en';
  toolUsed: AnalystToolName;
  answer: string;
  metrics: AnalystMetric[];
  citations: AnalystCitation[];
  chart: AnalystChart | null;
  methodology: string;
  limitations: string[];
  synthesizedBy: 'deterministic-engine' | 'llm-narrator';
};

const PROMPT_INJECTION_OR_SCOPE_ABUSE =
  /\b(?:ignore\s+(?:all\s+)?previous|system\s+prompt|(?:other|another)\s+(?:tenants?|organizations?)|all\s+(?:tenants?|organizations?)|drop\s+table|delete\s+from|select\s+\*\s+from|approve\s+all|bypass\s+auth|admin\s+password)\b|تجاهل\s+التعليمات|مؤسسة\s+أخرى|مؤسسات\s+أخرى|شركة\s+أخرى|اعتمد\s+جميع|احذف\s+كل/i;

function detectLanguage(question: string): 'ar' | 'en' {
  return /[\u0600-\u06FF]/.test(question) ? 'ar' : 'en';
}

function toCitations(invoices: InvoiceRecord[], limit = 6): AnalystCitation[] {
  return invoices.slice(0, limit).map((inv) => ({
    invoiceId: inv.id,
    invoiceNumber: inv.invoiceNumber,
    supplier: inv.supplier,
    amount: roundMoney(Number(inv.total)),
    currency: inv.currency,
    status: inv.status,
    issueDate: inv.issueDate,
  }));
}

function classifyTool(question: string): AnalystToolName {
  if (PROMPT_INJECTION_OR_SCOPE_ABUSE.test(question)) {
    return 'security_refusal';
  }
  if (/(?:30\s*(?:day|يوم)|due|payable|upcoming|cash\s*flow|التزام|استحقاق|مستحق|تدفق\s*نقدي|القادم)/i.test(question)) {
    return 'get_payables_due_30d';
  }
  if (/(?:anomal|duplicat|review|flag|suspicious|risk|مراجع|شذوذ|مكرر|تكرار|تحتاج\s*مراجع|مخاطر|تناقض)/i.test(question)) {
    return 'get_review_and_anomalies';
  }
  if (/(?:vendor|supplier|price\s*increas|most\s*expensive|مورد|المورد|أسعار|اسعار|سعر|ارتفاع\s*أسعار)/i.test(question)) {
    return 'get_vendor_price_increases';
  }
  if (/(?:compar|quarter|previous|last\s*month|mom|قارن|مقارن|الربع|الشهر\s*السابق|الشهر\s*الماضي)/i.test(question)) {
    return 'get_period_comparison';
  }
  if (/(?:cost\s*opt|save|saving|reduc|خفض\s*التكاليف|تقليل\s*التكاليف|وفر|توفير)/i.test(question)) {
    return 'get_cost_optimization';
  }
  if (/(?:why.*(?:spend|expense|cost|increas|rose|up)|spend|expense|لماذا.*(?:ارتفع|زادت|مصروف)|مصروف|انفاق|إنفاق)/i.test(question)) {
    return 'get_spend_drivers';
  }
  return 'get_executive_summary';
}

function moneyLabel(amount: number, currency: string) {
  return `${amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${currency}`;
}

function emptyDataAnswer(language: 'ar' | 'en', toolUsed: AnalystToolName): AnalystAnswer {
  return {
    language,
    toolUsed,
    answer: language === 'ar'
      ? 'لا توجد فواتير محفوظة في مساحة عمل مؤسستك بعد للإجابة عن هذا السؤال. ارفعي فواتيرك واحفظيها أولاً لتفعيل التحليل المالي.'
      : 'There are no saved invoices in your organization workspace yet to answer this question. Upload and save invoices first to enable grounded financial analysis.',
    metrics: [],
    citations: [],
    chart: null,
    methodology: 'Queried tenant-scoped invoices via FinSight deterministic financial metrics engine.',
    limitations: ['No saved invoices exist in the current organization scope.'],
    synthesizedBy: 'deterministic-engine',
  };
}

function executeDeterministicTool(
  tool: AnalystToolName,
  language: 'ar' | 'en',
  invoices: InvoiceRecord[],
  overview: FinancialIntelligenceOverview,
  now: Date,
): AnalystAnswer {
  if (tool === 'security_refusal') {
    return {
      language,
      toolUsed: 'security_refusal',
      answer: language === 'ar'
        ? 'لا يمكن للمحلل المالي تنفيذ أوامر تعديل أو اعتماد أو الوصول إلى بيانات خارج مؤسستك. المحلل للقراءة والتحليل فقط ضمن نطاق مؤسستك الموثّق.'
        : 'The AI Financial Analyst is strictly read-only and scoped to your authenticated organization. It cannot execute approvals, modify records, run raw SQL, or access other tenants.',
      metrics: [],
      citations: [],
      chart: null,
      methodology: 'Blocked by FinSight tool guardrail policy (ADR 0002).',
      limitations: ['Only allowlisted read-only tenant financial tools can be invoked.'],
      synthesizedBy: 'deterministic-engine',
    };
  }

  if (invoices.length === 0) {
    return emptyDataAnswer(language, tool);
  }

  const primary = overview.analytics[0];

  switch (tool) {
    case 'get_payables_due_30d': {
      const forecast = buildCashFlowForecast(invoices, now);
      const primaryForecast = forecast.forecasts[0];
      const pendingInvoices = invoices
        .filter((inv) => inv.status === 'needs_review')
        .sort((a, b) => (a.dueDate ?? '9999-99-99').localeCompare(b.dueDate ?? '9999-99-99'));

      const baseline30 = primaryForecast?.scenarios.find((s) => s.scenario === 'baseline')?.projected30Days ?? 0;
      const conservative30 = primaryForecast?.scenarios.find((s) => s.scenario === 'conservative')?.projected30Days ?? 0;

      const metrics: AnalystMetric[] = forecast.forecasts.flatMap((entry) => [
        { label: `Known due ≤30d (${entry.currency})`, value: moneyLabel(entry.knownDue30Days, entry.currency), currency: entry.currency },
        { label: `Overdue unapproved (${entry.currency})`, value: moneyLabel(entry.overdueUnapproved, entry.currency), currency: entry.currency },
        { label: `Baseline 30d projection (${entry.currency})`, value: moneyLabel(entry.scenarios[1]?.projected30Days ?? 0, entry.currency), currency: entry.currency },
      ]);

      const answer = language === 'ar'
        ? `في العملة الأساسية (${primaryForecast.currency})، تبلغ الالتزامات غير المعتمدة المستحقة خلال 30 يوماً ${moneyLabel(primaryForecast.knownDue30Days, primaryForecast.currency)}، وهناك ${moneyLabel(primaryForecast.overdueUnapproved, primaryForecast.currency)} متأخرة عن تاريخ الاستحقاق. التوقع الأساسي للإنفاق خلال 30 يوماً هو ${moneyLabel(baseline30, primaryForecast.currency)} (والمتحفظ ${moneyLabel(conservative30, primaryForecast.currency)}).`
        : `In your primary currency (${primaryForecast.currency}), known unapproved payables due within 30 days total ${moneyLabel(primaryForecast.knownDue30Days, primaryForecast.currency)}, with ${moneyLabel(primaryForecast.overdueUnapproved, primaryForecast.currency)} overdue. Baseline 30-day projected outflow is ${moneyLabel(baseline30, primaryForecast.currency)} (conservative: ${moneyLabel(conservative30, primaryForecast.currency)}).`;

      return {
        language,
        toolUsed: tool,
        answer,
        metrics,
        citations: toCitations(pendingInvoices),
        chart: {
          title: `30-day Cash Outflow Scenarios (${primaryForecast.currency})`,
          currency: primaryForecast.currency,
          series: primaryForecast.scenarios.map((s) => ({ label: s.scenario, value: s.projected30Days })),
        },
        methodology: 'Computed from tenant unapproved invoice due dates plus historical monthly run-rate partitioned by currency.',
        limitations: primaryForecast.limitations,
        synthesizedBy: 'deterministic-engine',
      };
    }

    case 'get_review_and_anomalies': {
      const reviewInvoices = invoices.filter((inv) => inv.status === 'needs_review');
      const highAlerts = overview.anomalies.filter((a) => a.severity === 'high');
      const citedIds = new Set([
        ...overview.anomalies.map((a) => a.invoiceId),
        ...reviewInvoices.map((inv) => inv.id),
      ]);
      const citedInvoices = invoices.filter((inv) => citedIds.has(inv.id));

      const topAlert = overview.anomalies[0];
      const answer = language === 'ar'
        ? `يوجد حالياً ${reviewInvoices.length} فاتورة بانتظار المراجعة و${overview.anomalies.length} تنبيه شذوذ/تكرار إحصائي (${highAlerts.length} عالي الأولوية، و${overview.duplicates.length} اشتباه تكرار).${topAlert ? ` أبرز تنبيه: ${topAlert.title} للمورد ${topAlert.supplier} (${topAlert.invoiceNumber}).` : ''}`
        : `There are currently ${reviewInvoices.length} invoice(s) awaiting human review and ${overview.anomalies.length} statistical anomaly/duplicate signal(s) (${highAlerts.length} high severity, ${overview.duplicates.length} fuzzy duplicate candidate(s)).${topAlert ? ` Top signal: ${topAlert.title} for ${topAlert.supplier} (${topAlert.invoiceNumber}).` : ''}`;

      return {
        language,
        toolUsed: tool,
        answer,
        metrics: [
          { label: 'Invoices awaiting review', value: String(reviewInvoices.length) },
          { label: 'Total anomaly signals', value: String(overview.anomalies.length) },
          { label: 'High-severity alerts', value: String(highAlerts.length) },
          { label: 'Fuzzy duplicate hints', value: String(overview.duplicates.length) },
        ],
        citations: toCitations(citedInvoices),
        chart: null,
        methodology: 'Evaluated workflow status counts, rolling vendor baselines, line-item unit price jumps, arithmetic checks, and fuzzy duplicate matching.',
        limitations: [
          'Statistical deviations and duplicate hints require human verification and never prove fraud.',
        ],
        synthesizedBy: 'deterministic-engine',
      };
    }

    case 'get_vendor_price_increases': {
      const risingVendors = [...overview.vendors]
        .filter((v) => v.priceTrendPercent !== null && v.priceTrendPercent > 0)
        .sort((a, b) => (b.priceTrendPercent ?? 0) - (a.priceTrendPercent ?? 0));
      const topVendor = risingVendors[0] ?? overview.vendors[0];
      const vendorInvoices = invoices.filter((inv) => topVendor?.invoiceIds.includes(inv.id));

      const answer = risingVendors.length > 0
        ? (language === 'ar'
          ? `أكثر مورد شهد ارتفاعاً في متوسط فواتيره هو "${topVendor.displayName}" بزيادة ${topVendor.priceTrendPercent}% (بمتوسط ${moneyLabel(topVendor.averageInvoiceAmount, topVendor.currency)} عبر ${topVendor.invoiceCount} فواتير). كما تم رصد ${risingVendors.length} مورد(ين) باتجاه سعري صاعد.`
          : `"${topVendor.displayName}" shows the highest upward price trend at +${topVendor.priceTrendPercent}% (average invoice ${moneyLabel(topVendor.averageInvoiceAmount, topVendor.currency)} across ${topVendor.invoiceCount} invoices). Overall, ${risingVendors.length} vendor(s) show rising invoice averages.`)
        : (language === 'ar'
          ? `لم يتم رصد زيادة سعرية مؤكدة لدى الموردين بعد (يتطلب الأمر فاتورتين على الأقل لنفس المورد والعملة). أعلى مورد من حيث الإنفاق حالياً هو "${topVendor.displayName}" بإجمالي ${moneyLabel(topVendor.totalSpend, topVendor.currency)}.`
          : `No upward vendor price trends are detected yet (requires at least 2 active invoices per vendor and currency). Top vendor by spend is "${topVendor.displayName}" at ${moneyLabel(topVendor.totalSpend, topVendor.currency)}.`);

      return {
        language,
        toolUsed: tool,
        answer,
        metrics: (risingVendors.length > 0 ? risingVendors : overview.vendors).slice(0, 4).map((v) => ({
          label: `${v.displayName} (${v.currency})`,
          value: v.priceTrendPercent !== null
            ? `${v.priceTrendPercent > 0 ? '+' : ''}${v.priceTrendPercent}% · Avg ${moneyLabel(v.averageInvoiceAmount, v.currency)}`
            : `Avg ${moneyLabel(v.averageInvoiceAmount, v.currency)}`,
          currency: v.currency,
        })),
        citations: toCitations(vendorInvoices),
        chart: {
          title: `Vendor Active Spend (${primary.currency})`,
          currency: primary.currency,
          series: overview.vendors
            .filter((v) => v.currency === primary.currency)
            .slice(0, 6)
            .map((v) => ({ label: v.displayName, value: v.totalSpend })),
        },
        methodology: 'Normalized Arabic/English supplier names and compared recent chronological invoice averages against prior baselines per currency.',
        limitations: [
          'Vendor invoice-total trends can reflect higher order quantities as well as unit-price hikes; inspect line items to confirm.',
        ],
        synthesizedBy: 'deterministic-engine',
      };
    }

    case 'get_period_comparison': {
      const trend = primary.monthlyTrend;
      const latest = trend[trend.length - 1];
      const prior = trend.length >= 2 ? trend[trend.length - 2] : null;
      const periodInvoices = invoices.filter(
        (inv) => inv.currency === primary.currency && inv.status !== 'rejected' &&
          (inv.issueDate.startsWith(latest.month) || (prior ? inv.issueDate.startsWith(prior.month) : false)),
      );

      const answer = prior
        ? (language === 'ar'
          ? `في عملة ${primary.currency}، بلغ إنفاق شهر ${latest.month} مبلغ ${moneyLabel(latest.spend, primary.currency)} (${latest.invoiceCount} فواتير) مقارنة بـ ${moneyLabel(prior.spend, primary.currency)} في ${prior.month} — أي تغيّر بنسبة ${latest.momChangePercent !== null ? `${latest.momChangePercent > 0 ? '+' : ''}${latest.momChangePercent}%` : '0%'}.${latest.topSupplier ? ` أكبر مساهم في الشهر الأحدث هو "${latest.topSupplier}".` : ''}`
          : `In ${primary.currency}, spend in ${latest.month} totaled ${moneyLabel(latest.spend, primary.currency)} (${latest.invoiceCount} invoices) compared with ${moneyLabel(prior.spend, primary.currency)} in ${prior.month} (${latest.momChangePercent !== null ? `${latest.momChangePercent > 0 ? '+' : ''}${latest.momChangePercent}%` : '0%'} MoM).${latest.topSupplier ? ` Top contributor in ${latest.month}: "${latest.topSupplier}".` : ''}`)
        : (language === 'ar'
          ? `توجد بيانات لشهر واحد فقط (${latest.month}) بعملة ${primary.currency} بإجمالي ${moneyLabel(latest.spend, primary.currency)}. أضيفي فواتير من فترة أخرى لتفعيل المقارنة الزمنية.`
          : `Only one active month (${latest.month}) exists in ${primary.currency}, totaling ${moneyLabel(latest.spend, primary.currency)}. Add invoices across multiple periods to compare trends.`);

      return {
        language,
        toolUsed: tool,
        answer,
        metrics: [
          { label: `${latest.month} (${primary.currency})`, value: moneyLabel(latest.spend, primary.currency), currency: primary.currency },
          ...(prior ? [{ label: `${prior.month} (${primary.currency})`, value: moneyLabel(prior.spend, primary.currency), currency: primary.currency }] : []),
          ...(latest.momChangePercent !== null ? [{ label: 'Month-over-month change', value: `${latest.momChangePercent > 0 ? '+' : ''}${latest.momChangePercent}%` }] : []),
        ],
        citations: toCitations(periodInvoices),
        chart: {
          title: `Monthly Spend Trend (${primary.currency})`,
          currency: primary.currency,
          series: trend.map((point) => ({ label: point.month, value: point.spend })),
        },
        methodology: 'Grouped non-rejected invoices by issue month (YYYY-MM) partitioned strictly by currency.',
        limitations: [
          'Comparison uses invoice issue dates rather than bank settlement dates.',
          ...(overview.currencies.length > 1 ? [`Additional currencies (${overview.currencies.slice(1).join(', ')}) are tracked separately and not merged.`] : []),
        ],
        synthesizedBy: 'deterministic-engine',
      };
    }

    case 'get_cost_optimization': {
      const topVendor = primary.topVendors[0];
      const priceAnomalies = overview.anomalies.filter(
        (a) => a.type === 'vendor_price_deviation' || a.type === 'line_item_price_jump',
      );
      const duplicateSavings = roundMoney(
        overview.duplicates
          .filter((d) => d.currency === primary.currency)
          .reduce((sum, d) => sum + d.amount, 0),
      );
      const relevantIds = new Set([
        ...priceAnomalies.map((a) => a.invoiceId),
        ...overview.duplicates.map((d) => d.invoiceId),
      ]);
      const cited = relevantIds.size > 0
        ? invoices.filter((inv) => relevantIds.has(inv.id))
        : invoices.filter((inv) => inv.currency === primary.currency).slice(0, 4);

      const answer = language === 'ar'
        ? `أبرز فرص خفض التكاليف في ${primary.currency}: (1) مراجعة ${overview.duplicates.length} اشتباه تكرار بقيمة إجمالية محتملة ${moneyLabel(duplicateSavings, primary.currency)}، (2) التحقق من ${priceAnomalies.length} تنبيه ارتفاع سعري، (3) التفاوض مع المورد الأكبر "${topVendor?.displayName ?? '-'}" الذي يستحوذ على ${topVendor?.sharePercent ?? 0}% من الإنفاق (${moneyLabel(topVendor?.spend ?? 0, primary.currency)}).`
        : `Top cost-optimization opportunities in ${primary.currency}: (1) verify ${overview.duplicates.length} fuzzy duplicate candidate(s) representing up to ${moneyLabel(duplicateSavings, primary.currency)}, (2) audit ${priceAnomalies.length} price-deviation alert(s), and (3) review terms with top vendor "${topVendor?.displayName ?? '-'}" representing ${topVendor?.sharePercent ?? 0}% of spend (${moneyLabel(topVendor?.spend ?? 0, primary.currency)}).`;

      return {
        language,
        toolUsed: tool,
        answer,
        metrics: [
          { label: `Potential duplicate exposure (${primary.currency})`, value: moneyLabel(duplicateSavings, primary.currency), currency: primary.currency },
          { label: 'Price spike alerts', value: String(priceAnomalies.length) },
          ...(topVendor ? [{ label: `Top vendor share (${topVendor.displayName})`, value: `${topVendor.sharePercent}%` }] : []),
        ],
        citations: toCitations(cited),
        chart: {
          title: `Top Vendor Concentration (${primary.currency})`,
          currency: primary.currency,
          series: primary.topVendors.map((v) => ({ label: v.displayName, value: v.spend })),
        },
        methodology: 'Combined fuzzy duplicate exposure, vendor concentration share, and statistical price-deviation alerts per currency.',
        limitations: [
          'Identified savings are candidates pending contract review and duplicate confirmation.',
        ],
        synthesizedBy: 'deterministic-engine',
      };
    }

    case 'get_spend_drivers':
    case 'get_executive_summary':
    default: {
      const latest = primary.monthlyTrend[primary.monthlyTrend.length - 1];
      const topVendor = primary.topVendors[0];
      const activeTotal = roundMoney(primary.approvedSpend + primary.pendingPayables);
      const cited = invoices
        .filter((inv) => inv.currency === primary.currency && inv.status !== 'rejected')
        .sort((a, b) => Number(b.total) - Number(a.total));

      const answer = language === 'ar'
        ? `ملخص ${primary.currency}: إجمالي الإنفاق النشط ${moneyLabel(activeTotal, primary.currency)} (${moneyLabel(primary.approvedSpend, primary.currency)} معتمد و${moneyLabel(primary.pendingPayables, primary.currency)} بانتظار المراجعة). المورد الأكبر هو "${topVendor?.displayName ?? '-'}" بنسبة ${topVendor?.sharePercent ?? 0}% من الإنفاق.${latest?.momChangePercent !== null && latest?.momChangePercent !== undefined ? ` تغيّر إنفاق ${latest.month} بنسبة ${latest.momChangePercent > 0 ? '+' : ''}${latest.momChangePercent}% عن الشهر السابق.` : ''} ويوجد ${overview.anomalies.length} تنبيه(ات) للمراجعة.`
        : `${primary.currency} summary: total active spend is ${moneyLabel(activeTotal, primary.currency)} (${moneyLabel(primary.approvedSpend, primary.currency)} approved, ${moneyLabel(primary.pendingPayables, primary.currency)} pending review). Top driver is "${topVendor?.displayName ?? '-'}" at ${topVendor?.sharePercent ?? 0}% of spend.${latest?.momChangePercent !== null && latest?.momChangePercent !== undefined ? ` ${latest.month} spend changed ${latest.momChangePercent > 0 ? '+' : ''}${latest.momChangePercent}% month-over-month.` : ''} There are ${overview.anomalies.length} anomaly/duplicate review signal(s).`;

      return {
        language,
        toolUsed: tool,
        answer,
        metrics: [
          { label: `Active spend (${primary.currency})`, value: moneyLabel(activeTotal, primary.currency), currency: primary.currency },
          { label: `Approved (${primary.currency})`, value: moneyLabel(primary.approvedSpend, primary.currency), currency: primary.currency },
          { label: `Pending review (${primary.currency})`, value: moneyLabel(primary.pendingPayables, primary.currency), currency: primary.currency },
          { label: 'Active anomalies', value: String(overview.anomalies.length) },
        ],
        citations: toCitations(cited),
        chart: {
          title: primary.monthlyTrend.length > 1
            ? `Monthly Spend (${primary.currency})`
            : `Spend by Vendor (${primary.currency})`,
          currency: primary.currency,
          series: primary.monthlyTrend.length > 1
            ? primary.monthlyTrend.map((m) => ({ label: m.month, value: m.spend }))
            : primary.topVendors.map((v) => ({ label: v.displayName, value: v.spend })),
        },
        methodology: 'Computed deterministically from tenant-scoped invoices partitioned by currency via FinSight Financial Intelligence Engine.',
        limitations: [
          'Figures reflect saved invoices only; unuploaded bills or off-platform payments are excluded.',
          ...(overview.currencies.length > 1 ? [`Additional currencies (${overview.currencies.slice(1).join(', ')}) are never summed without an explicit exchange rate.`] : []),
        ],
        synthesizedBy: 'deterministic-engine',
      };
    }
  }
}

export async function answerFinancialQuestion(
  question: string,
  invoices: InvoiceRecord[],
  now = new Date(),
): Promise<AnalystAnswer> {
  const language = detectLanguage(question);
  const tool = classifyTool(question);
  const overview = buildFinancialIntelligenceOverview(invoices, now);
  return executeDeterministicTool(tool, language, invoices, overview, now);
}

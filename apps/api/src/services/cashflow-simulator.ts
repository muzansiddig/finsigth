import { z } from 'zod';
import type { InvoiceRecord } from '../db/repository.js';
import {
  buildFinancialAnalytics,
  buildVendorProfiles,
  normalizeSupplierName,
} from './financial-intelligence.js';
import { roundMoney } from './invoice-validation.js';

export type ForecastScenarioProjection = {
  scenario: 'optimistic' | 'baseline' | 'conservative';
  multiplier: number;
  projected30Days: number;
  projected60Days: number;
  projected90Days: number;
};

export type CurrencyCashFlowForecast = {
  currency: string;
  historicalMonths: number;
  historicalMonthlyAverage: number;
  knownDue30Days: number;
  knownDue60Days: number;
  knownDue90Days: number;
  overdueUnapproved: number;
  scenarios: ForecastScenarioProjection[];
  assumptions: string[];
  limitations: string[];
};

export type CashFlowForecastResponse = {
  generatedAt: string;
  forecasts: CurrencyCashFlowForecast[];
};

export const whatIfSimulationInputSchema = z.object({
  currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/).optional(),
  vendorCostChangePercent: z.coerce.number().finite().min(-50).max(200).default(15),
  targetVendorKey: z.string().trim().max(200).optional(),
  revenueBaselineMonthly: z.coerce.number().finite().min(0).max(9_999_999_999).optional(),
  revenueChangePercent: z.coerce.number().finite().min(-90).max(200).default(0),
  horizonMonths: z.coerce.number().int().min(1).max(12).default(3),
});

export type WhatIfSimulationInput = z.infer<typeof whatIfSimulationInputSchema>;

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

function isoDateOffset(now: Date, days: number): string {
  return new Date(now.getTime() + days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function roundPercent(value: number): number {
  return Math.round((value + Number.EPSILON) * 10) / 10;
}

export function buildCashFlowForecast(
  invoices: InvoiceRecord[],
  now = new Date(),
): CashFlowForecastResponse {
  const analytics = buildFinancialAnalytics(invoices, now);
  const today = isoDateOffset(now, 0);
  const day30 = isoDateOffset(now, 30);
  const day60 = isoDateOffset(now, 60);
  const day90 = isoDateOffset(now, 90);

  const forecasts: CurrencyCashFlowForecast[] = analytics.map((summary) => {
    const currencyInvoices = invoices.filter((inv) => inv.currency === summary.currency && inv.status !== 'rejected');
    const historicalMonths = Math.max(summary.monthlyTrend.length, 1);
    const totalHistoricalSpend = summary.monthlyTrend.reduce((sum, month) => sum + month.spend, 0);
    const historicalMonthlyAverage = roundMoney(totalHistoricalSpend / historicalMonths);

    let knownDue30Days = 0;
    let knownDue60Days = 0;
    let knownDue90Days = 0;
    let overdueUnapproved = 0;

    for (const invoice of currencyInvoices) {
      if (invoice.status !== 'needs_review' || !invoice.dueDate) continue;
      const amount = Number(invoice.total);
      if (invoice.dueDate < today) {
        overdueUnapproved += amount;
      } else if (invoice.dueDate <= day30) {
        knownDue30Days += amount;
        knownDue60Days += amount;
        knownDue90Days += amount;
      } else if (invoice.dueDate <= day60) {
        knownDue60Days += amount;
        knownDue90Days += amount;
      } else if (invoice.dueDate <= day90) {
        knownDue90Days += amount;
      }
    }

    // For each horizon, use max(known committed payables, historical run-rate * scenario multiplier) + overdue obligations.
    const scenarioConfigs: Array<{ scenario: ForecastScenarioProjection['scenario']; multiplier: number }> = [
      { scenario: 'optimistic', multiplier: 0.9 },
      { scenario: 'baseline', multiplier: 1.0 },
      { scenario: 'conservative', multiplier: 1.15 },
    ];

    const scenarios: ForecastScenarioProjection[] = scenarioConfigs.map(({ scenario, multiplier }) => ({
      scenario,
      multiplier,
      projected30Days: roundMoney(overdueUnapproved + Math.max(knownDue30Days, historicalMonthlyAverage * multiplier)),
      projected60Days: roundMoney(overdueUnapproved + Math.max(knownDue60Days, historicalMonthlyAverage * 2 * multiplier)),
      projected90Days: roundMoney(overdueUnapproved + Math.max(knownDue90Days, historicalMonthlyAverage * 3 * multiplier)),
    }));

    return {
      currency: summary.currency,
      historicalMonths: summary.monthlyTrend.length,
      historicalMonthlyAverage,
      knownDue30Days: roundMoney(knownDue30Days),
      knownDue60Days: roundMoney(knownDue60Days),
      knownDue90Days: roundMoney(knownDue90Days),
      overdueUnapproved: roundMoney(overdueUnapproved),
      scenarios,
      assumptions: [
        `Recurring spend run-rate is based on the average of ${summary.monthlyTrend.length} historical month(s) (${historicalMonthlyAverage.toFixed(2)} ${summary.currency}/month).`,
        'Optimistic applies -10% recurring variance; Baseline applies 0%; Conservative applies +15%.',
        'Overdue unapproved invoices are included in all short-term cash obligation projections.',
      ],
      limitations: [
        summary.monthlyTrend.length < 3
          ? 'Limited historical sample (< 3 months): projections carry wider uncertainty.'
          : 'Projections assume no unrecorded off-invoice contracts or sudden currency changes.',
        'Rejected invoices are excluded; mixed currencies are never combined.',
      ],
    };
  });

  return {
    generatedAt: now.toISOString(),
    forecasts,
  };
}

export function runWhatIfSimulation(
  invoices: InvoiceRecord[],
  rawInput: WhatIfSimulationInput,
  now = new Date(),
): WhatIfSimulationResult {
  const analytics = buildFinancialAnalytics(invoices, now);
  const chosenSummary = rawInput.currency
    ? analytics.find((summary) => summary.currency === rawInput.currency)
    : analytics[0];

  const currency = chosenSummary?.currency ?? rawInput.currency ?? 'USD';
  const historicalMonths = Math.max(chosenSummary?.monthlyTrend.length ?? 1, 1);

  const vendors = buildVendorProfiles(
    invoices.filter((inv) => inv.currency === currency),
    now,
  );

  const normalizedTarget = rawInput.targetVendorKey
    ? normalizeSupplierName(rawInput.targetVendorKey)
    : null;

  const costFactor = 1 + rawInput.vendorCostChangePercent / 100;
  let baselineMonthlySpend = 0;
  let simulatedMonthlySpend = 0;
  let matchedVendorDisplay: string | null = null;

  const affectedVendors: WhatIfSimulationResult['affectedVendors'] = [];

  for (const vendor of vendors) {
    const monthly = roundMoney(vendor.totalSpend / historicalMonths);
    baselineMonthlySpend += monthly;
    const isTargeted = !normalizedTarget || vendor.vendorKey === normalizedTarget;
    if (isTargeted && normalizedTarget) {
      matchedVendorDisplay = vendor.displayName;
    }
    const simulatedMonthly = isTargeted ? roundMoney(monthly * costFactor) : monthly;
    simulatedMonthlySpend += simulatedMonthly;

    if (isTargeted && monthly > 0) {
      affectedVendors.push({
        vendorKey: vendor.vendorKey,
        displayName: vendor.displayName,
        baselineMonthly: monthly,
        simulatedMonthly,
        monthlyDelta: roundMoney(simulatedMonthly - monthly),
      });
    }
  }

  baselineMonthlySpend = roundMoney(baselineMonthlySpend);
  simulatedMonthlySpend = roundMoney(simulatedMonthlySpend);

  const baselineHorizonSpend = roundMoney(baselineMonthlySpend * rawInput.horizonMonths);
  const simulatedHorizonSpend = roundMoney(simulatedMonthlySpend * rawInput.horizonMonths);
  const spendDelta = roundMoney(simulatedHorizonSpend - baselineHorizonSpend);
  const spendDeltaPercent = baselineHorizonSpend > 0
    ? roundPercent((spendDelta / baselineHorizonSpend) * 100)
    : 0;

  let revenueImpact: WhatIfSimulationResult['revenueImpact'] = null;
  if (rawInput.revenueBaselineMonthly !== undefined && rawInput.revenueBaselineMonthly > 0) {
    const baselineHorizonRevenue = roundMoney(rawInput.revenueBaselineMonthly * rawInput.horizonMonths);
    const simulatedHorizonRevenue = roundMoney(
      baselineHorizonRevenue * (1 + rawInput.revenueChangePercent / 100),
    );
    const baselineNetCash = roundMoney(baselineHorizonRevenue - baselineHorizonSpend);
    const simulatedNetCash = roundMoney(simulatedHorizonRevenue - simulatedHorizonSpend);
    revenueImpact = {
      baselineHorizonRevenue,
      simulatedHorizonRevenue,
      baselineNetCash,
      simulatedNetCash,
      netCashDelta: roundMoney(simulatedNetCash - baselineNetCash),
    };
  }

  return {
    currency,
    horizonMonths: rawInput.horizonMonths,
    targetVendor: matchedVendorDisplay ?? (rawInput.targetVendorKey || null),
    baselineMonthlySpend,
    simulatedMonthlySpend,
    baselineHorizonSpend,
    simulatedHorizonSpend,
    spendDelta,
    spendDeltaPercent,
    revenueImpact,
    affectedVendors: affectedVendors.sort((a, b) => Math.abs(b.monthlyDelta) - Math.abs(a.monthlyDelta)).slice(0, 8),
    assumptions: [
      `Monthly baseline derived from ${chosenSummary?.monthlyTrend.length ?? 0} active month(s) in ${currency}.`,
      `Applied ${rawInput.vendorCostChangePercent >= 0 ? '+' : ''}${rawInput.vendorCostChangePercent}% cost shock to ${matchedVendorDisplay ? `vendor "${matchedVendorDisplay}"` : 'all active vendors'} over ${rawInput.horizonMonths} month(s).`,
      ...(rawInput.revenueBaselineMonthly
        ? [`Modeled ${rawInput.revenueChangePercent >= 0 ? '+' : ''}${rawInput.revenueChangePercent}% revenue change against ${rawInput.revenueBaselineMonthly.toFixed(2)} ${currency}/month baseline.`]
        : []),
    ],
    limitations: [
      'Deterministic linear sensitivity simulation; does not model contractual volume tiers or tax-bracket shifts.',
      'Scoped strictly to one currency at a time without implicit FX conversion.',
    ],
  };
}

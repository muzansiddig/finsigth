import { z } from 'zod';
import type { OcrBoundingBox, OcrPage, OcrResult, OcrToken } from './ocr-provider.js';

export const boundingBoxSchema = z.object({
  x: z.number().int().nonnegative(),
  y: z.number().int().nonnegative(),
  width: z.number().int().nonnegative(),
  height: z.number().int().nonnegative(),
});

export type ConfidenceSource = 'ocr' | 'heuristic' | 'model' | 'none';

export type ExtractedField<T> = {
  value: T | null;
  confidence: number;
  confidenceSource: ConfidenceSource;
  evidence: string | null;
  pageNumber: number | null;
  boundingBox: OcrBoundingBox | null;
};

export type ExtractedLineItem = {
  description: string;
  quantity: number;
  unitPrice: number;
  amount: number;
  confidence: number;
  confidenceSource: ConfidenceSource;
  evidence: string;
  pageNumber: number;
  boundingBox: OcrBoundingBox | null;
};

export type DocumentKind = 'invoice' | 'receipt' | 'purchase_order' | 'unknown';

export type InvoiceExtractionCandidate = {
  schemaVersion: 2;
  extractorProvider: string;
  extractorVersion: string;
  documentType: DocumentKind;
  reviewRequired: true;
  fields: {
    invoiceNumber: ExtractedField<string>;
    supplier: ExtractedField<string>;
    issueDate: ExtractedField<string>;
    dueDate: ExtractedField<string>;
    currency: ExtractedField<string>;
    subtotal: ExtractedField<number>;
    tax: ExtractedField<number>;
    total: ExtractedField<number>;
  };
  lineItems: ExtractedLineItem[];
  notes: string[];
};

function extractedFieldSchema<T extends z.ZodTypeAny>(valueSchema: T) {
  return z.object({
    value: valueSchema.nullable(),
    confidence: z.number().min(0).max(1),
    confidenceSource: z.enum(['ocr', 'heuristic', 'model', 'none']),
    evidence: z.string().nullable(),
    pageNumber: z.number().int().positive().nullable(),
    boundingBox: boundingBoxSchema.nullable(),
  });
}

export const extractedLineItemSchema = z.object({
  description: z.string().trim().min(1).max(500),
  quantity: z.number().finite().positive().max(99_999_999.9999),
  unitPrice: z.number().finite().min(0).max(9_999_999_999.99),
  amount: z.number().finite().min(0).max(9_999_999_999.99),
  confidence: z.number().min(0).max(1),
  confidenceSource: z.enum(['ocr', 'heuristic', 'model', 'none']),
  evidence: z.string().min(1),
  pageNumber: z.number().int().positive(),
  boundingBox: boundingBoxSchema.nullable(),
});

export const invoiceExtractionCandidateSchema = z.object({
  schemaVersion: z.literal(2),
  extractorProvider: z.string().min(1),
  extractorVersion: z.string().min(1),
  documentType: z.enum(['invoice', 'receipt', 'purchase_order', 'unknown']),
  reviewRequired: z.literal(true),
  fields: z.object({
    invoiceNumber: extractedFieldSchema(z.string().trim().min(1).max(100)),
    supplier: extractedFieldSchema(z.string().trim().min(1).max(200)),
    issueDate: extractedFieldSchema(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)),
    dueDate: extractedFieldSchema(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)),
    currency: extractedFieldSchema(z.string().regex(/^[A-Z]{3}$/)),
    subtotal: extractedFieldSchema(z.number().finite().min(0)),
    tax: extractedFieldSchema(z.number().finite().min(0)),
    total: extractedFieldSchema(z.number().finite().min(0)),
  }),
  lineItems: z.array(extractedLineItemSchema).max(500),
  notes: z.array(z.string()),
});

type SourceLine = {
  text: string;
  pageNumber: number;
  page: OcrPage;
};

type TokenMatchEvidence = {
  boundingBox: OcrBoundingBox | null;
  confidence: number;
  confidenceSource: ConfidenceSource;
};

const HEURISTIC_CONFIDENCE = 0.75;

const LABELS = {
  invoiceNumber: [
    'invoice\\s*(?:number|no\\.?|#)', 'bill\\s*(?:number|no\\.?|#)', 'رقم\\s*الفاتورة',
  ],
  supplier: [
    'supplier', 'vendor', 'billed\\s*by', 'seller', 'المورد', 'البائع', 'اسم\\s*المورد',
  ],
  issueDate: [
    'invoice\\s*date', 'issue\\s*date', 'date\\s*issued', 'تاريخ\\s*الفاتورة', 'تاريخ\\s*الإصدار',
  ],
  dueDate: [
    'due\\s*date', 'payment\\s*due', 'تاريخ\\s*الاستحقاق',
  ],
  subtotal: [
    'sub\\s*total', 'subtotal', 'net\\s*amount', 'المجموع\\s*الفرعي',
  ],
  tax: [
    'tax', 'vat', 'gst', 'ضريبة(?:\\s*القيمة\\s*المضافة)?',
  ],
  total: [
    'grand\\s*total', 'amount\\s*due', 'total\\s*(?:due|amount)?', 'الإجمالي', 'المجموع\\s*الكلي', 'المبلغ\\s*المستحق',
  ],
} satisfies Record<string, string[]>;

const SUMMARY_OR_HEADER_EXCLUSION = new RegExp(
  `^(?:${[
    ...Object.values(LABELS).flat(),
    'description', 'item', 'qty', 'quantity', 'unit\\s*price', 'amount', 'currency',
    'الوصف', 'البند', 'الكمية', 'السعر', 'العملة', 'discount', 'الخصم',
    'purchase\\s*order', 'أمر\\s*شراء', 'receipt', 'إيصال', 'balance\\s*due',
  ].join('|')})\\b`,
  'i',
);

const RECEIPT_PATTERN = /\b(?:receipt|sales\s+receipt|payment\s+receipt)\b|إيصال|سند\s*قبض/i;
const PURCHASE_ORDER_PATTERN = /\b(?:purchase\s+order|p\.?o\.?\s*(?:number|no\.?|#))\b|أمر\s*شراء/i;

function sourceLines(result: OcrResult): SourceLine[] {
  return result.pages.flatMap((page) => page.text
    .split(/\r?\n/)
    .map((text) => ({ text: text.trim(), pageNumber: page.pageNumber, page }))
    .filter((line) => line.text.length > 0));
}

function normalizeTokenText(value: string) {
  return normalizeDigits(value)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');
}

function unionBoxes(tokens: OcrToken[]): OcrBoundingBox | null {
  if (tokens.length === 0) return null;
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = 0;
  let maxY = 0;
  for (const token of tokens) {
    minX = Math.min(minX, token.box.x);
    minY = Math.min(minY, token.box.y);
    maxX = Math.max(maxX, token.box.x + token.box.width);
    maxY = Math.max(maxY, token.box.y + token.box.height);
  }
  return {
    x: Math.max(0, Math.round(minX)),
    y: Math.max(0, Math.round(minY)),
    width: Math.max(0, Math.round(maxX - minX)),
    height: Math.max(0, Math.round(maxY - minY)),
  };
}

export function locateEvidenceInPage(page: OcrPage, snippet: string): TokenMatchEvidence {
  if (!page.tokens.length) {
    return {
      boundingBox: null,
      confidence: HEURISTIC_CONFIDENCE,
      confidenceSource: 'heuristic',
    };
  }

  const targetWords = snippet
    .split(/\s+/)
    .map(normalizeTokenText)
    .filter(Boolean);

  if (targetWords.length === 0) {
    return {
      boundingBox: null,
      confidence: HEURISTIC_CONFIDENCE,
      confidenceSource: 'heuristic',
    };
  }

  const normalizedTokens = page.tokens.map((token) => ({
    token,
    norm: normalizeTokenText(token.text),
  })).filter((entry) => entry.norm.length > 0);

  let bestWindow: OcrToken[] = [];
  let bestScore = 0;

  for (let start = 0; start < normalizedTokens.length; start += 1) {
    if (normalizedTokens[start].norm !== targetWords[0] &&
      !normalizedTokens[start].norm.includes(targetWords[0]) &&
      !targetWords[0].includes(normalizedTokens[start].norm)) {
      continue;
    }

    const matched: OcrToken[] = [];
    let wordIndex = 0;
    const maxSpan = Math.min(normalizedTokens.length, start + targetWords.length + 4);
    for (let cursor = start; cursor < maxSpan && wordIndex < targetWords.length; cursor += 1) {
      const candidate = normalizedTokens[cursor];
      const expected = targetWords[wordIndex];
      if (candidate.norm === expected || candidate.norm.includes(expected) || expected.includes(candidate.norm)) {
        matched.push(candidate.token);
        wordIndex += 1;
      }
    }

    const coverage = wordIndex / targetWords.length;
    if (coverage > bestScore) {
      bestScore = coverage;
      bestWindow = matched;
      if (coverage === 1) break;
    }
  }

  if (bestWindow.length === 0 || bestScore < 0.5) {
    return {
      boundingBox: null,
      confidence: HEURISTIC_CONFIDENCE,
      confidenceSource: 'heuristic',
    };
  }

  const averageConfidence = bestWindow.reduce((sum, token) => sum + token.confidence, 0) / bestWindow.length;
  return {
    boundingBox: unionBoxes(bestWindow),
    confidence: Math.round((averageConfidence + Number.EPSILON) * 10000) / 10000,
    confidenceSource: 'ocr',
  };
}

function findLabeledLine(lines: SourceLine[], labels: string[]): { line: SourceLine; value: string } | null {
  const expression = new RegExp(`^\\s*(?:${labels.join('|')})\\s*(?:[:#\\-]\\s*|\\s+)(.+?)\\s*$`, 'i');
  for (const line of lines) {
    const match = line.text.match(expression);
    if (match?.[1]) return { line, value: match[1].trim() };
  }
  return null;
}

export function emptyField<T>(): ExtractedField<T> {
  return {
    value: null,
    confidence: 0,
    confidenceSource: 'none',
    evidence: null,
    pageNumber: null,
    boundingBox: null,
  };
}

function fieldFromMatch<T>(
  match: { line: SourceLine; value: string } | null,
  parse: (value: string) => T | null,
): ExtractedField<T> {
  if (!match) return emptyField();
  const value = parse(match.value);
  if (value === null) return emptyField();
  const located = locateEvidenceInPage(match.line.page, match.line.text);
  return {
    value,
    confidence: located.confidence,
    confidenceSource: located.confidenceSource,
    evidence: match.line.text,
    pageNumber: match.line.pageNumber,
    boundingBox: located.boundingBox,
  };
}

export function normalizeDigits(value: string) {
  return value.replace(/٫/g, '.').replace(/٬/g, ',')
    .replace(/[٠-٩]/g, (digit) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit)))
    .replace(/[۰-۹]/g, (digit) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)));
}

function parseDate(value: string): string | null {
  const normalized = normalizeDigits(value);
  const iso = normalized.match(/\b(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})\b/);
  if (iso) return validDate(Number(iso[1]), Number(iso[2]), Number(iso[3]));

  const dayFirst = normalized.match(/\b(\d{1,2})[/. -](\d{1,2})[/. -](\d{4})\b/);
  if (dayFirst) {
    const first = Number(dayFirst[1]);
    const second = Number(dayFirst[2]);
    if (first <= 12 && second <= 12) return null;
    return first > 12
      ? validDate(Number(dayFirst[3]), second, first)
      : validDate(Number(dayFirst[3]), first, second);
  }

  const monthNames: Record<string, number> = {
    jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4,
    may: 5, jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8, sep: 9,
    september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
  };
  const named = normalized.match(/\b(\d{1,2})\s+([a-z]+)\s+(\d{4})\b/i);
  if (!named) return null;
  const month = monthNames[named[2].toLowerCase()];
  return month ? validDate(Number(named[3]), month, Number(named[1])) : null;
}

function validDate(year: number, month: number, day: number): string | null {
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return date.toISOString().slice(0, 10);
}

export function parseAmount(value: string): number | null {
  const normalized = normalizeDigits(value);
  const token = normalized.match(/-?\d[\d\s,.\u00a0]*\d|-?\d/);
  if (!token) return null;
  const number = token[0].replace(/[\s\u00a0]/g, '');
  const comma = number.lastIndexOf(',');
  const dot = number.lastIndexOf('.');
  let decimal: string;
  if (comma >= 0 && dot >= 0) {
    const decimalSeparator = comma > dot ? ',' : '.';
    decimal = number.replace(/[,.](?=.*[,.])/g, '').replace(decimalSeparator, '.');
  } else if (comma >= 0 || dot >= 0) {
    const separator = comma >= 0 ? ',' : '.';
    const parts = number.split(separator);
    decimal = parts.length === 2 && parts[1].length > 0 && parts[1].length <= 2
      ? `${parts[0]}.${parts[1]}`
      : parts.join('');
  } else {
    decimal = number;
  }
  const parsed = Number(decimal);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.round((parsed + Number.EPSILON) * 100) / 100 : null;
}

function parseQuantity(value: string): number | null {
  const normalized = normalizeDigits(value).replace(/,/g, '');
  const parsed = Number(normalized);
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 99_999_999.9999) return null;
  return Math.round((parsed + Number.EPSILON) * 10000) / 10000;
}

function parseCurrency(lines: SourceLine[]): { line: SourceLine; value: string } | null {
  const patterns: Array<[RegExp, string]> = [
    [/\bUSD\b|US\s*\$/, 'USD'],
    [/\bSAR\b|ر\.?\s*س\.?|ريال\s*سعودي/, 'SAR'],
    [/\bAED\b|د\.?\s*إ\.?/, 'AED'],
    [/\bEGP\b|ج\.?\s*م\.?/, 'EGP'],
    [/\bKWD\b/, 'KWD'],
    [/\bQAR\b/, 'QAR'],
    [/\bEUR\b|€/, 'EUR'],
    [/\bGBP\b|£/, 'GBP'],
    [/\bJPY\b|¥/, 'JPY'],
    [/\bCAD\b/, 'CAD'],
    [/\bAUD\b/, 'AUD'],
    [/\bINR\b|₹/, 'INR'],
  ];
  for (const line of lines) {
    for (const [expression, value] of patterns) {
      if (expression.test(line.text)) return { line, value };
    }
  }
  return null;
}

function matchAsField<T>(
  match: { line: SourceLine; value: string } | null,
  value: T | null,
): ExtractedField<T> {
  if (!match || value === null) return emptyField();
  const located = locateEvidenceInPage(match.line.page, match.line.text);
  return {
    value,
    confidence: located.confidence,
    confidenceSource: located.confidenceSource,
    evidence: match.line.text,
    pageNumber: match.line.pageNumber,
    boundingBox: located.boundingBox,
  };
}

function parseLineItemCandidate(line: SourceLine): ExtractedLineItem | null {
  if (SUMMARY_OR_HEADER_EXCLUSION.test(line.text)) return null;
  const normalized = normalizeDigits(line.text);

  // Strip optional currency tags/symbols so tabular amounts parse cleanly.
  const cleaned = normalized
    .replace(/\b(?:USD|SAR|AED|EGP|EUR|GBP|CAD|AUD|INR|KWD|QAR)\b/gi, '')
    .replace(/ر\.?\s*س\.?|د\.?\s*إ\.?|[$€£¥₹]/g, '')
    .replace(/\s*[|│]\s*/g, '  ')
    .trim();

  // Pattern: "<description> <qty> [x|×] <unitPrice> <amount>"
  const rowMatch = cleaned.match(
    /^(.+?)\s+(\d+(?:\.\d+)?)\s*(?:[x×*]\s*|\s+)(\d[\d,]*(?:\.\d{1,2})?)\s+(\d[\d,]*(?:\.\d{1,2})?)\s*$/i,
  );
  if (!rowMatch) return null;

  const description = rowMatch[1].replace(/^[\d.)\-\s]+(?=\p{L})/u, '').replace(/[-|:]+$/, '').trim();
  if (description.length < 2 || !/\p{L}/u.test(description)) return null;

  const quantity = parseQuantity(rowMatch[2]);
  const unitPrice = parseAmount(rowMatch[3]);
  const amount = parseAmount(rowMatch[4]);
  if (quantity === null || unitPrice === null || amount === null) return null;

  // Deterministic arithmetic check prevents false-positive extraction from arbitrary numeric text.
  if (Math.abs(quantity * unitPrice - amount) > 0.02) return null;

  const located = locateEvidenceInPage(line.page, line.text);
  return {
    description: description.slice(0, 500),
    quantity,
    unitPrice,
    amount,
    confidence: located.confidence,
    confidenceSource: located.confidenceSource,
    evidence: line.text,
    pageNumber: line.pageNumber,
    boundingBox: located.boundingBox,
  };
}

function classifyDocumentType(
  fullText: string,
  fields: InvoiceExtractionCandidate['fields'],
  lineItems: ExtractedLineItem[],
): DocumentKind {
  const hasFinancialEvidence = fields.invoiceNumber.value !== null || fields.total.value !== null || lineItems.length > 0;
  if (!hasFinancialEvidence) return 'unknown';

  if (PURCHASE_ORDER_PATTERN.test(fullText) && fields.invoiceNumber.value === null) {
    return 'purchase_order';
  }
  if (RECEIPT_PATTERN.test(fullText) && fields.invoiceNumber.value === null) {
    return 'receipt';
  }
  return 'invoice';
}

export function extractInvoiceCandidate(result: OcrResult): InvoiceExtractionCandidate {
  const lines = sourceLines(result);
  const invoiceNumberMatch = findLabeledLine(lines, LABELS.invoiceNumber);
  const supplierMatch = findLabeledLine(lines, LABELS.supplier);
  const issueDateMatch = findLabeledLine(lines, LABELS.issueDate);
  const dueDateMatch = findLabeledLine(lines, LABELS.dueDate);
  const subtotalMatch = findLabeledLine(lines, LABELS.subtotal);
  const taxMatch = findLabeledLine(lines, LABELS.tax);
  const totalMatch = findLabeledLine(lines, LABELS.total);
  const currencyMatch = parseCurrency(lines);

  const fields: InvoiceExtractionCandidate['fields'] = {
    invoiceNumber: fieldFromMatch(invoiceNumberMatch, (value) => value.replace(/\s{2,}/g, ' ').slice(0, 100) || null),
    supplier: fieldFromMatch(supplierMatch, (value) => value.slice(0, 200) || null),
    issueDate: fieldFromMatch(issueDateMatch, parseDate),
    dueDate: fieldFromMatch(dueDateMatch, parseDate),
    currency: matchAsField(currencyMatch, currencyMatch?.value ?? null),
    subtotal: fieldFromMatch(subtotalMatch, parseAmount),
    tax: fieldFromMatch(taxMatch, parseAmount),
    total: fieldFromMatch(totalMatch, parseAmount),
  };

  const lineItems = lines
    .map(parseLineItemCandidate)
    .filter((item): item is ExtractedLineItem => item !== null)
    .slice(0, 500);

  const documentType = classifyDocumentType(result.text, fields, lineItems);
  const hasOcrConfidence = Object.values(fields).some((field) => field.confidenceSource === 'ocr') ||
    lineItems.some((item) => item.confidenceSource === 'ocr');

  const notes = [
    hasOcrConfidence
      ? 'Candidate confidence reflects matched OCR token confidences and still requires human verification.'
      : 'Candidate fields use local rule matching without token-level OCR coordinates and require human verification.',
    lineItems.length > 0
      ? `Extracted ${lineItems.length} arithmetically verified line item(s); verify descriptions and prices against the source document.`
      : 'Line items were not detected automatically; enter or verify them manually.',
  ];

  return {
    schemaVersion: 2,
    extractorProvider: 'rule-based-local',
    extractorVersion: '2.0.0',
    documentType,
    reviewRequired: true,
    fields,
    lineItems,
    notes,
  };
}

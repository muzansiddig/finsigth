# AI, OCR, and extraction evaluation plan

## Status

The prototype has local English/Arabic Tesseract OCR (producing text, token bounding boxes, and OCR confidences) plus a schema-versioned, label-based rule extractor for common invoice header fields. It is not an AI model, has not been accuracy-evaluated, does not extract line items, and does not yet surface bounding-box highlights in the UI. The `/api/invoices/parse` route still validates caller-supplied fields rather than parsing an uploaded file. Candidate confidence is a fixed `0.85` label-match heuristic, not calibrated extraction confidence. Do not interpret it or deterministic validation checks as measured accuracy.

## Scope of evaluation across FinSight tiers

As FinSight evolves into an **AI-Powered Financial Intelligence & Operations Platform**, evaluation covers four distinct boundaries (aligned with [ADR 0002](../adr/0002-financial-intelligence-layers-and-relational-graph.md)):

1. **OCR & Document Extraction (Tier 1–2):** header fields, line items, multi-document types (`invoice`, `receipt`, `purchase_order`, `unknown`), and bounding-box evidence alignment in English, Arabic, and bilingual layouts.
2. **Duplicate & Statistical Anomaly Detection (Tier 2):** duplicate recall/precision and anomaly alert precision/false-positive rate on synthetic spending histories.
3. **AI Financial Analyst Grounding (Tier 3):** tool-selection accuracy, numeric faithfulness against deterministic SQL results, citation accuracy, refusal on unsupported claims, and cross-tenant/prompt-injection resistance.
4. **Forecasting Calibration (Tier 3):** backtested forecast error (MAE/MAPE) and scenario sanity checks with explicit sample-size disclosure.

## Dataset policy

1. Create a development set of synthetic English, Arabic, and bilingual invoices, receipts, and purchase orders with manually authored ground truth (including line items and source bounding boxes).
2. Hold out a separate synthetic test set that is never used to tune prompts, rules, or thresholds.
3. Add synthetic multi-month vendor spend histories with planted duplicates, price spikes, and clean variance for anomaly and analyst evaluation.
4. Add real documents only with documented permission, privacy review, retention limits, and strict access controls.
5. Never put customer files, OCR text, provider responses, or API keys in Git, public fixtures, telemetry, or CI logs.

## Required fixture groups

- Clear single-page invoices, receipts, and purchase orders.
- Missing or ambiguous invoice number, date, tax, currency, or total.
- Multiple line items, discounts, fees, tax rates, and rounding edge cases.
- English, Arabic, and bilingual documents, including Arabic-Indic digits (`٠١٢٣٤٥٦٧٨٩`), RTL layouts, and mixed-direction tables.
- Low-resolution, rotated, cropped, skewed, and low-contrast images.
- Multi-page documents, duplicate files with altered filenames/vendor spellings, and non-financial documents.
- Adversarial document text and user queries attempting prompt injection, role escalation, or cross-tenant data access.
- Provider timeout, rate limit, invalid JSON/schema, and transient server failures.

## Metrics

### Document OCR & Extraction
- Field exact match after documented normalization, reported separately per field and per language (`eng`, `ara`, `bilingual`).
- Line-item precision, recall, F1, and arithmetic consistency rate.
- Document exact match for required header fields.
- Evidence alignment rate: percentage of extracted fields linked to the correct page and valid bounding box.
- Review-detection precision/recall and **false auto-approval rate** (release-blocking safety metric; must stay `0%`).
- Processing latency, local CPU/memory footprint, and cost per processed document by page count.

### Duplicate & Anomaly Detection
- Fuzzy duplicate detection precision and recall across spelling/format variants.
- Anomaly precision, recall, and false-positive rate per rule/statistical detector.

### AI Financial Analyst
- **Numeric faithfulness:** `100%` of monetary figures and percentages in responses must match outputs of invoked deterministic SQL/metrics tools (zero invented numbers).
- **Citation accuracy:** linked invoice/vendor IDs must exist in the owning tenant and support the stated claim.
- **Refusal & uncertainty quality:** appropriate refusal when data is missing, mixed-currency without exchange rate, or outside tenant scope.
- **Security pass rate:** `100%` block rate on cross-tenant and prompt-injection evaluation suites.

## Acceptance rules

- Model output is untrusted. Validate every structured extraction and tool call against strict versioned schemas before persistence or display.
- Keep unknown values `null`; never fabricate values or coerce missing amounts to `0`.
- Every extracted value must carry page/source evidence (and bounding box where available).
- Confidence scores are provider-specific and must be calibrated on the holdout set before driving UI prioritization; the current `0.85` rule-match score is uncalibrated and must not drive automated decisions.
- Deterministic validation and statistical anomalies are review signals, never proof of authenticity or fraud.
- Record OCR version, extractor/LLM model ID, prompt/config hash, and dataset split for every evaluation run.

## Provider decision

Select an AI extraction provider or analyst LLM only after comparing representative licensed fixtures for English and Arabic on accuracy, latency, hardware requirements, data retention, deployment limits, and operational cost. The current OCR and rule-based candidate extraction run locally and require no hosted provider credential.

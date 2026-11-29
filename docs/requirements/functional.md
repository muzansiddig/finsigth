# Functional requirements

This document distinguishes implemented prototype behavior from planned product requirements across Release 1 (Tier 1 Foundation) and subsequent Financial Intelligence & Operations phases (Tier 2 & Tier 3). A checked box means verified in the current repository, not production readiness.

## Current prototype

- [x] **F-01 Invoice arithmetic:** validate required invoice fields and line-item arithmetic; flag subtotal and total inconsistencies for human review.
- [x] **F-02 Document intake:** accept one PDF, JPEG, PNG, or WebP file up to 12 MiB and reject unsupported types or mismatched file signatures.
- [x] **F-03 Private local document retrieval:** assign a random ID and require an authenticated tenant match before downloading from local API storage.
- [x] **F-04 Review workspace:** enter, edit, validate, and review persisted invoice fields and line items.
- [x] **F-05 Persistent records:** save document metadata, invoice values, review changes, statuses, and audit events in PostgreSQL transactions.
- [x] **F-06 Core authentication and tenant isolation:** authenticate users and scope invoice/document reads and writes to their organization; invitations, revocation, and abuse controls remain release work.
- [x] **F-07 Local bilingual OCR & rule candidate hints:** run local English/Arabic Tesseract OCR (persisting page text, token bounding boxes, and OCR confidence) and generate uncalibrated label-based header suggestions with page/line snippets.

---

## Release 1 requirements (Tier 1 — Core Foundation)

### Documents

- **FR-DOC-01:** An authorized user can upload a supported invoice or receipt. Invalid, empty, or oversized files are rejected with a clear error and are not queued for processing.
- **FR-DOC-02:** The system stores original documents in private object storage and metadata in PostgreSQL. Responses never expose a filesystem path or accept a caller-supplied storage key.
- **FR-DOC-03:** Authorized users can search, filter, sort, paginate, preview, download, export, and delete documents they are permitted to access.
- **FR-DOC-04:** The system distinguishes `invoice`, `receipt`, `purchase_order`, and `unknown` document types. Missing values remain `null`; they are never silently converted to zero.
- **FR-DOC-05:** Repeated upload requests with the same idempotency key do not create duplicate processing jobs.

### Processing and review

- **FR-PIPE-01:** Processing records explicit upload, OCR, extraction, validation, and review states with timestamps and a correlation ID.
- **FR-PIPE-02:** OCR and extraction providers are replaceable adapters. Provider failure is visible and does not produce success-shaped data.
- **FR-PIPE-03:** Extracted header fields and line items retain source evidence (page number, source text, and bounding-box coordinates where available), an extractor/model version, and calibrated confidence where supported.
- **FR-PIPE-04:** Deterministic financial checks produce warnings; they do not claim that a document is authentic or fraud-free.
- **FR-REV-01:** A reviewer can inspect the source document side by side with extracted fields, click any extracted value to highlight its bounding box on the original page, edit fields, and see why a field requires attention.
- **FR-REV-02:** Approval is a separate human decision from validation. Corrections and approval decisions are append-only audit events.
- **FR-REV-03:** Concurrent edits are detected; stale writes are rejected rather than overwriting another reviewer's changes.

### Access and baseline reporting

- **FR-AUTH-01:** Roles are enforced in the API, not only hidden in the UI. Admin manages members/policies; reviewers review and approve; viewers have read-only access.
- **FR-AUTH-02:** A user cannot enumerate, view, download, edit, approve, or delete another organization's resources.
- **FR-REPORT-01:** Descriptive reporting groups monetary totals by currency. Different currencies are never summed without an explicit, sourced exchange-rate conversion.
- **FR-REPORT-02:** CSV export includes approved records by default and neutralizes formula-leading untrusted values.
- **FR-RET-01:** Deletion and retention behavior is explicit and covers both database metadata and stored objects.

---

## Tier 2 requirements — Financial Intelligence

### Vendor Intelligence

- **FR-VEND-01:** Suppliers are normalized into tenant-scoped vendor profiles with bilingual Arabic/English alias support and optional tax identifiers.
- **FR-VEND-02:** Each vendor profile surfaces total paid/payable (partitioned by currency), average invoice amount, price history over time, late-invoice frequency, dispute/rejection rate, and recurring document error rate.
- **FR-VEND-03:** A Vendor Comparison view compares vendors supplying similar categories or line items, showing price deltas and trend direction linked to source invoices.

### Duplicate & Anomaly Detection

- **FR-ANOM-01:** Fuzzy duplicate detection flags potential duplicate invoices across differing file formats, spelling variations (Arabic/English), or invoice-number formatting differences. Duplicates produce review hints and are never deleted automatically.
- **FR-ANOM-02:** Statistical anomaly rules flag significant vendor price deviations, abnormal invoice totals relative to rolling history, sudden department/category spend spikes, and internal tax/date/line-item contradictions.
- **FR-ANOM-03:** Every anomaly alert displays its statistical baseline, deviation magnitude, plain-language explanation, linked source invoices, and an explicit note that statistical deviation requires human review and does not prove fraud.

### Spend & Budget Analytics

- **FR-SPEND-01:** Financial Command Center and Spend Analytics track spend by vendor, category, and department, budget vs. actual utilization, payables aging, and time-series trends — strictly partitioned by currency.
- **FR-SPEND-02:** Analytical insights (e.g., primary drivers of a monthly spend increase) always cite the exact invoice records and entities behind the calculation.

---

## Tier 3 requirements — Intelligent Financial Operations

### AI Financial Analyst

- **FR-AI-01:** Authorized users can ask natural-language financial questions in Arabic or English against their organization's verified data.
- **FR-AI-02:** All numeric answers are computed by deterministic, tenant-scoped SQL/metrics tools invoked via allowlisted tool calling; the LLM formats explanations and never calculates or invents numbers.
- **FR-AI-03:** Every response includes computed figures, clickable links to relevant invoices/documents, charts where appropriate, a summary of how the answer was derived, and explicit boundaries on what the data cannot prove.

### Forecasting, Simulation, Matching & Evidence Graph

- **FR-FORE-01:** Predictive cash-flow views estimate upcoming payables and recurring spend under optimistic, baseline, and conservative scenarios, exposing all assumptions and historical windows.
- **FR-SIM-01:** A What-If Financial Simulator recalculates spend, budget impact, or cash obligations under user-configured percentage shocks (e.g., vendor cost increases or revenue drops).
- **FR-MATCH-01:** Three-Way Matching links invoices with purchase orders and goods/service receipts, highlighting quantity, unit-price, and tax variances at the line-item level.
- **FR-GRAPH-01:** The Audit & Evidence Center allows users to inspect relational links across vendors, invoices, purchase orders, receipts, payments, anomalies, and review decisions stored in PostgreSQL.
- **FR-WORK-01:** Smart approval workflows route invoices automatically to appropriate reviewers based on configurable department, amount, vendor, or anomaly rules while keeping all approval decisions human and auditable.

---

## Explicitly out of scope

Autonomous payment execution, direct bank-transfer initiation, full general-ledger accounting replacement, definitive legal fraud certification, and unauthenticated public uploads of real financial documents.

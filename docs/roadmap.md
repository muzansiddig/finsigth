# Delivery roadmap and product backlog

**Product direction:** FinSight is evolving from a local invoice-review prototype into an **AI-Powered Financial Intelligence & Operations Platform** — *the intelligence layer between financial documents and business decisions*.

**Core differentiators:**
- **Arabic-first Financial Intelligence:** bilingual Arabic/English document understanding, RTL-safe extraction, Arabic-Indic numeral normalization, and multi-currency discipline.
- **Evidence-based AI:** every extracted field, anomaly alert, and analytical conclusion links directly to verifiable document coordinates, source records, or deterministic metrics.
- **Cross-document Intelligence:** invoices, vendors, line items, purchase orders, receipts, payments, and decisions connect in a PostgreSQL-backed Financial Evidence Graph.

> **Important boundary:** The current repository is a local development prototype, not a public financial-document service. Do not enable a public upload demo or process real sensitive documents until the P0 security, storage, and async-processing blockers are closed.

---

## Implementation status (current repository)

- **Implemented foundation (Tier 1 core):** PostgreSQL persistence and Drizzle migrations; signed HttpOnly sessions; `admin`/`reviewer`/`viewer` roles; tenant-scoped invoice/document routes and authorized downloads; file type/signature/size checks; server-side invoice & line-item arithmetic validation; editing, status transitions, and append-only review/audit events; unit, HTTP, and opt-in PostgreSQL integration tests.
- **Implemented partial (Document Intelligence baseline):** local FastAPI/Tesseract OCR service (`eng+ara`) returning page text plus token-level bounding boxes and OCR confidences; persisted `document_extractions`; conservative label-based rule extraction for common English/Arabic invoice header fields with line snippets and page numbers. Line items are not inferred, token bounding boxes are not yet highlighted in the UI, and confidence is an uncalibrated `0.85` heuristic — not an AI model.
- **Not yet implemented:** private S3-compatible object storage, malware scanning, retention/deletion, auth abuse controls (invitations, verification, rate limits), durable async queue/workers, replaceable AI extraction + line items, normalized vendor profiles, fuzzy duplicate & statistical anomaly detection, spend/budget analytics, AI Financial Analyst, three-way matching, forecasting/what-if simulation, and relational evidence graph.

---

## Product evolution overview

| Phase | Scope | Tier | Priority |
| --- | --- | --- | --- |
| **Phase 0** | Secure document foundation, private storage, and durable async pipeline | Tier 1 — Invoice Management | **P0** |
| **Phase 1** | Document Intelligence v2 (replaceable AI extractor, line items, click-to-source bounding boxes) | Tier 2 — Financial Intelligence | **P0** |
| **Phase 2** | Financial Data Engine & Vendor Intelligence (normalized vendors, price history, comparison, fuzzy duplicates) | Tier 2 — Financial Intelligence | **P0** |
| **Phase 3** | Spend & Budget Analytics + Statistical Anomaly Detection | Tier 2 — Financial Intelligence | **P1** |
| **Phase 4** | AI Financial Analyst (tool-guarded SQL/metrics Q&A with citations) | Tier 3 — Intelligent Operations | **P1** |
| **Phase 5** | Predictive Cash Flow & What-If Financial Simulator | Tier 3 — Intelligent Operations | **P1** |
| **Phase 6** | Financial Evidence Graph & Three-Way Matching (Invoice ↔ PO ↔ Receipt ↔ Payment) | Tier 3 — Intelligent Operations | **P2** |
| **Phase 7** | Smart Approval Workflows, Evaluation Harness, CI Hardening & Gated Deployment | Cross-cutting / Tier 3 | **P1–P2** |

---

## Tier 1 — Core Invoice Management & Secure Foundation

### [P0] Complete authentication hardening, roles, and tenant isolation *(core implemented)*

**Issue:** Close remaining organization-scoped auth and abuse-control gaps.

**Acceptance criteria**
- API identifies user and organization strictly from verified session claims; request payloads and model outputs cannot override either.
- `admin`, `reviewer`, and `viewer` permissions are enforced server-side with full role/object authorization matrix tests (including BOLA/IDOR cases).
- Add signup/login rate limiting, member invitations or email verification, session revocation, and MFA/step-up design for sensitive approvals.
- Cross-tenant read, download, edit, and delete attempts return non-enumerating denials.

### [P0] Complete document & invoice persistence and query APIs *(core implemented)*

**Issue:** Extend PostgreSQL persistence for scalable document and invoice operations.

**Acceptance criteria**
- List/detail routes support server-side pagination, filtering, sorting, and search while enforcing tenant scope.
- Concurrent edits are detected (optimistic locking/version checks) so stale writes cannot silently overwrite another reviewer's changes.
- Integration tests run against isolated PostgreSQL and verify transactions, rollback, constraints, and tenant isolation.

### [P0] Replace local upload storage with private S3-compatible object storage

**Issue:** Move from local API disk to private, encrypted object storage with scanning and retention.

**Acceptance criteria**
- No public object URLs; API authorizes every preview and download per tenant.
- File size, page count, magic-byte signature, content hash, malware scan, and retention/deletion policies are enforced.
- Metadata and storage key writes are recoverable (transactional outbox or failure cleanup); delete removes both metadata and stored object according to policy.
- Tests cover malicious/mismatched files, cleanup on failure, and unauthorized download attempts.

### [P0] Add durable asynchronous document processing

**Issue:** Replace synchronous single-slot OCR (`Semaphore(1)`) with a durable queue and worker lifecycle.

**Acceptance criteria**
- Processing states and timestamps track `uploaded`, `queued`, `ocr`, `extracting`, `validating`, `needs_review`, and `failed`.
- Idempotency keys and content hashes prevent duplicate processing jobs; retries are bounded with exponential backoff and jitter.
- Worker restarts recover or explicitly fail in-flight jobs; terminal failures are surfaced cleanly in the UI.
- Tests cover duplicate delivery, timeouts, retries, dead-letter visibility, and restart recovery.

---

## Tier 2 — Financial Intelligence

### [P0] Build Document Intelligence v2 (replaceable AI extractor, line items, and source bounding boxes)

**Issue:** Upgrade from label-matching header rules to evidence-linked, provider-independent document understanding across English and Arabic financial documents.

**Acceptance criteria**
- Versioned extraction contract supports `invoice`, `receipt`, `purchase_order`, and `unknown`; missing values stay `null` (never coerced to `0`).
- Replaceable extractor interface supports local rules and layout-aware LLM/Document AI adapters behind strict schema validation (prompt-injection resistant).
- Line items (description, quantity, unit price, tax, line total) are extracted and checked deterministically against header totals.
- Every extracted field links to its page number and OCR bounding box (`x, y, width, height`) already produced by the OCR service, enabling click-to-highlight inspection on the side-by-side document viewer.
- Confidence scores are backed by OCR/provider calibration policies; extraction never auto-creates or auto-approves invoices.

### [P0] Build Vendor Intelligence & Vendor Comparison Engine

**Issue:** Promote `supplier` from free text into normalized, tenant-scoped vendor intelligence profiles.

**Acceptance criteria**
- Add `vendors` and `vendor_aliases` tables supporting bilingual Arabic/English name normalization and tax-ID matching without breaking existing invoice records.
- Vendor profile API and workspace display total paid/payable (partitioned by currency), average invoice value, historical unit-price trends, late-invoice rate, disputed/rejected count, and recurring extraction/data error rate.
- Vendor Comparison Engine compares multiple vendors supplying similar categories/items, highlighting price deltas and trend direction with links to underlying invoices.

### [P1] Build Fuzzy Duplicate & Statistical Anomaly Detection

**Issue:** Detect duplicate bills and unusual financial patterns using deterministic rules and statistical baselines (not LLM prompts alone).

**Acceptance criteria**
- Fuzzy duplicate detection flags likely duplicates across different file formats, slightly varying Arabic/English vendor spellings, invoice-number formatting differences, or identical `(vendor, amount, date window)` signatures — producing review hints, never auto-deleting.
- Statistical anomaly engine flags:
  - Vendor unit-price or invoice-total deviation above rolling historical baseline (e.g., percentage deviation / z-score over last *N* approved invoices).
  - Sudden department or category spend spikes.
  - Internal contradictions (tax rate mismatch, date anomalies, line-item discrepancies).
- Every alert includes the exact baseline window, computed deviation, human-readable explanation, links to source invoices, and explicit non-fraud disclaimer ("deviation requires review; does not prove fraud").

### [P1] Build Financial Command Center & Spend/Budget Analytics

**Issue:** Transform approved financial records into decision-ready spend, budget, and payables analytics.

**Acceptance criteria**
- Executive Financial Command Center and Spend Analytics cover: Spend Intelligence (by vendor, category, department), Payables Aging & Upcoming Obligations, Budget Monitoring vs. actuals, Financial Trends over time, and Cost Optimization candidates.
- Every monetary summary is strictly partitioned by currency; mixed currencies are never summed without an explicit, sourced exchange rate.
- Summary narratives tie every stated percentage or variance back to the underlying invoice IDs and department/vendor breakdowns.
- Safe CSV/report exports default to approved rows and neutralize CSV formula injection (`=`, `+`, `-`, `@`).

---

## Tier 3 — Intelligent Financial Operations

### [P1] Build the AI Financial Analyst (tool-guarded Q&A)

**Issue:** Provide a conversational financial analyst grounded exclusively in verified tenant data.

**Acceptance criteria**
- Users can ask natural-language questions in Arabic or English (e.g., spend drivers, budget consumption, vendor price increases, overdue/review-needed invoices, quarter-over-quarter comparisons, 30-day payables).
- Architecture enforces [ADR 0002](adr/0002-financial-intelligence-layers-and-relational-graph.md): the LLM translates intent into allowlisted, read-only, tenant-scoped metric/SQL tool calls and formats explanations; **the LLM never computes monetary totals or executes unrestricted SQL**.
- Every answer returns: concise explanation, exact figures used, clickable links to source invoices/documents, chart payloads where helpful, methodology summary, and explicit statement of what the data cannot prove.
- Authorization and prompt-injection tests verify zero cross-tenant leakage or unauthorized tool execution.

### [P1] Build Predictive Cash Flow & What-If Financial Simulator

**Issue:** Enable forward-looking payables/expense forecasting and scenario planning.

**Acceptance criteria**
- Predictive cash-flow module projects upcoming obligations and recurring spend across optimistic, baseline, and conservative scenarios using historical payables and due dates.
- What-If Simulator models parameter shocks (e.g., "+15% vendor cost increase", "-20% revenue", or department budget caps) with deterministic recalculation.
- UI clearly displays all model assumptions, historical sample size, currency scope, and forecast limitations.

### [P2] Build Financial Evidence Graph & Three-Way Matching

**Issue:** Link documents and decisions into an explorable PostgreSQL-backed relational graph and automate three-way matching.

**Acceptance criteria**
- Add `purchase_orders`, `purchase_order_items`, `goods_receipts`, `payments`, and `financial_entity_links` in PostgreSQL (deferring Neo4j unless measured traversal bottlenecks require it).
- Three-Way Matching compares Invoice ↔ Purchase Order ↔ Goods Receipt across quantity, unit price, and tax, surfacing exact line-level variances for review.
- Audit & Evidence Center allows reviewers to traverse relationships from any anomaly or invoice to connected vendor profiles, POs, payments, and historical review decisions.

### [P2] Build Smart Financial Approval Workflows

**Issue:** Automate policy-based review routing while preserving strict human accountability.

**Acceptance criteria**
- Configurable tenant policies route invoices to appropriate reviewers/approvers based on department, amount threshold, vendor risk, or active anomaly alerts.
- Multi-step approval chains record every assignment, escalation, and decision with reasons in the append-only audit log.

---

## Cross-cutting Quality, Evaluation & Deployment Milestones

### [P1] Build Bilingual OCR, Extraction & AI Analyst Evaluation Harness

**Issue:** Measure regressions objectively on fixed synthetic English and Arabic holdout datasets before choosing models or shipping changes.

**Acceptance criteria**
- Reproducible development and holdout fixtures cover English, Arabic, bilingual, RTL, Arabic-Indic digits, multi-page tables, line items, duplicates, and prompt-injection cases.
- Harness reports field exact match, line-item F1/exact match, bounding-box evidence alignment, review precision/recall, false auto-approval rate (must remain `0%`), anomaly false-positive rate, AI Analyst numeric grounding rate, latency, and cost — separated by language.
- CI fails on configured regression thresholds and never commits real customer documents.

### [P2] Harden CI, Security Checks & Observability

**Issue:** Expand automated quality gates and production telemetry.

**Acceptance criteria**
- Pull requests run linting, TypeScript checks, unit/HTTP tests, PostgreSQL integration tests, Playwright UI flows, dependency audits, and secret scanning.
- OpenTelemetry tracing and structured logs correlate upload → worker → OCR → extraction → review stages while redacting document contents, PII, and secrets.

### [P2] Deploy Gated Preview & Production Smoke Tests

**Issue:** Deploy a gated preview only after P0 security, storage, and abuse controls pass verification.

**Acceptance criteria**
- Hosting limits, private object storage, database backups, retention policy, and privacy terms are documented.
- Public preview uses synthetic data only and restricts uploads; real financial data is excluded.
- Post-deployment smoke checks verify health, auth, tenant isolation, upload, worker status, and rollback procedures.

---

## Related engineering docs

- Architecture & domain blueprint: [`docs/architecture.md`](architecture.md)
- Architectural decisions: [`docs/adr/0001-modular-monolith-and-provider-boundaries.md`](adr/0001-modular-monolith-and-provider-boundaries.md), [`docs/adr/0002-financial-intelligence-layers-and-relational-graph.md`](adr/0002-financial-intelligence-layers-and-relational-graph.md)
- Functional requirements: [`docs/requirements/functional.md`](requirements/functional.md)
- QA acceptance matrix: [`docs/testing/test-plan.md`](testing/test-plan.md)
- AI & OCR evaluation plan: [`docs/ai/evaluation.md`](ai/evaluation.md)
- Security threat model & release blockers: [`docs/security/threat-model.md`](security/threat-model.md)

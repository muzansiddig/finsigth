# Architecture and implementation status

## Product positioning

**FinSight** is evolving from an invoice-review prototype into an **AI-Powered Financial Intelligence & Operations Platform** — *the intelligence layer between financial documents and business decisions*.

Its architecture is guided by three core differentiators:

1. **Arabic-first Financial Intelligence:** first-class support for Arabic, English, and bilingual financial documents, including RTL layouts, Arabic-Indic digits, and regional currencies/taxes.
2. **Evidence-based AI:** every extracted field, anomaly alert, and analytical answer links back to verifiable source evidence (document page, OCR bounding box, invoice IDs, or deterministic SQL queries).
3. **Cross-document Intelligence:** documents are not treated as isolated files; invoices, vendors, line items, purchase orders, receipts, payments, and review decisions form an interconnected, queryable relational graph.

> **Current status:** Only the prototype foundation described under *Current prototype* is implemented in this repository. The intelligence modules, async workers, private object storage, and AI analyst described under *Target platform architecture* are planned roadmap stages and are not yet built.

---

## Current prototype

```mermaid
flowchart LR
  Browser["React + Vite review UI"] -->|HTTP / JSON and multipart| API["Express API"]
  API --> Auth["Signed session and tenant/role checks"]
  Auth --> Validate["Zod schema + deterministic checks"]
  Auth --> OCR["Local FastAPI / Tesseract OCR (eng+ara)"]
  OCR --> RuleExtract["Label-based header extractor"]
  Auth --> PostgreSQL[("PostgreSQL (Drizzle)")]
  Auth --> LocalDisk["Private local upload directory"]
```

The browser uses the Vite `/api` proxy in development. Invoice rows, fractional line items, document metadata, OCR page/token payloads (including word bounding boxes and OCR confidences), review history, and audit events are persisted through Drizzle transactions. Authenticated routes resolve tenant scope from a signed HttpOnly session; file downloads authorize the document against that tenant before reading local storage.

Current prototype limits:
- Local disk is used instead of private encrypted object storage.
- OCR runs synchronously behind a single processing slot (`Semaphore(1)`) rather than a durable queue.
- Extraction uses deterministic label-matching rules for header fields only (fixed `0.85` heuristic score; no AI extraction, no line-item inference, and OCR bounding boxes are not yet surfaced in the UI).
- Suppliers are stored as free text on `invoices` rather than normalized `vendors` entities.
- Session auth lacks invitations/email verification, MFA, revocation, and rate limits. The prototype is not ready for public financial-data deployment.

---

## Target platform architecture

FinSight stays a **Modular Monolith + independent background workers**, not a fleet of microservices (see [ADR 0001](adr/0001-modular-monolith-and-provider-boundaries.md) and [ADR 0002](adr/0002-financial-intelligence-layers-and-relational-graph.md)).

```mermaid
flowchart TB
  UI["React + TypeScript Workspace"] --> Auth["API Gateway / Auth + Tenant & Role Guard"]

  subgraph Core["Modular Monolith API (Node.js + Express + Drizzle)"]
    DocMod["Document & Review Module"]
    VendorMod["Vendor & Transaction Intelligence"]
    AnalyticsMod["Financial Metrics & Spend Engine"]
    AnomalyMod["Duplicate, Matching & Anomaly Engine"]
    ForecastMod["Forecasting & What-If Simulator"]
    AnalystMod["AI Financial Analyst (Tool-Guarded)"]
    WorkflowMod["Workflow, Approvals & Audit Center"]
  end

  Auth --> Core

  subgraph Async["Background Workers"]
    Queue["Durable Job Queue (Redis / BullMQ)"]
    DocWorker["Document Pipeline Worker"]
    IntelWorker["Analytics & Anomaly Worker"]
    Queue --> DocWorker
    Queue --> IntelWorker
  end

  subgraph Providers["Replaceable Adapters"]
    OCRAdapter["OCR Adapter (Tesseract / Document AI)"]
    ExtractAdapter["Extraction Adapter (Rules + Layout-Aware LLM)"]
    LLMAdapter["Analyst LLM Adapter (Read-Only Tool Calling)"]
  end

  Core --> DB[("PostgreSQL (Transactional + Relational Evidence Graph)")]
  Core --> Storage["Private S3-Compatible Object Storage"]
  Core --> Queue

  DocWorker --> Storage
  DocWorker --> OCRAdapter
  OCRAdapter --> ExtractAdapter
  ExtractAdapter --> Validation["Schema + Deterministic Financial Validation"]
  Validation --> DB

  IntelWorker --> DB
  AnalystMod --> AnalyticsMod
  AnalystMod --> LLMAdapter
```

### Internal platform modules

| # | Module | Responsibility | Target tier |
| --- | --- | --- | --- |
| 01 | **Financial Command Center** | Executive overview of payables, spend KPIs, alerts, and review backlog (partitioned by currency). | Tier 2 |
| 02 | **Document Intelligence** | Upload, private storage, bilingual OCR, replaceable extraction adapters, line items, and click-to-source bounding boxes. | Tier 1 → Tier 2 |
| 03 | **Transaction Intelligence** | Normalized transactions, fuzzy duplicate detection, and three-way matching (Invoice ↔ PO ↔ Receipt). | Tier 2 → Tier 3 |
| 04 | **Vendor Intelligence** | Normalized vendor profiles, price history, error/dispute rates, and multi-vendor price comparison. | Tier 2 |
| 05 | **Spend & Budget Analytics** | Department/category spend, budget monitoring, payables aging, and cost-optimization insights. | Tier 2 |
| 06 | **Anomaly Detection** | Statistical and rule-based detection of price spikes, spend deviations, duplicates, and data contradictions. | Tier 2 |
| 07 | **Forecasting & Simulation** | Cash-flow/expense projections (base, optimistic, conservative) and what-if scenario modeling. | Tier 3 |
| 08 | **AI Financial Analyst** | Natural-language Q&A backed strictly by deterministic SQL/metrics tools, returning figures, citations, and data limits. | Tier 3 |
| 09 | **Workflow & Approvals** | Policy-based routing by department/amount/risk, human review states, and separation of validation vs. approval. | Tier 1 → Tier 3 |
| 10 | **Audit & Evidence Center** | Append-only decision history, extraction versions, and explorable relational evidence links across documents. | Tier 1 → Tier 3 |

---

## Strict separation of concerns

Financial intelligence features must **never** be collapsed into a single autonomous agent. FinSight enforces six distinct boundaries:

1. **Extraction:** OCR + layout-aware extraction adapters produce schema-validated candidate fields with page/bounding-box evidence. Outputs are untrusted data.
2. **Deterministic validation:** Pure arithmetic, date, currency, tax, and schema rules flag inconsistencies. Validation never implies authenticity or approval.
3. **Statistical & analytical computation:** PostgreSQL aggregations and deterministic/statistical routines compute spend metrics, vendor benchmarks, duplicate similarity, and anomaly scores.
4. **Forecasting & simulation:** Explicit time-series and scenario models publish their assumptions, horizon, and uncertainty bounds.
5. **AI explanation & synthesis:** LLMs parse natural-language questions, call allowlisted read-only tenant-scoped metric tools, and explain computed results with citations. **LLMs never compute or fabricate financial numbers.**
6. **Human decision & approval:** Only authenticated, authorized users approve invoices, resolve anomalies, or alter financial records; every decision is recorded in an append-only audit log.

---

## Data flow and invariants

1. Authenticate and authorize every request server-side; tenant scope always comes from the verified session, never from request payloads or model outputs.
2. Validate file size, MIME allowlist, and magic bytes; compute a content hash and enforce idempotency keys on uploads.
3. Persist original files in private object storage and metadata/job records transactionally (or via a recoverable outbox).
4. Run OCR and extraction asynchronously in isolated workers. Store raw OCR tokens/bounding boxes and versioned structured extractions strictly under the owning tenant.
5. Validate extracted payloads against a versioned schema and deterministic rules. Unknown or unreadable values remain `null`; missing amounts are never coerced to `0`.
6. Surface uncertain fields, anomalies, and duplicate hints with source evidence (page, bounding box, related document IDs) for human review. Validation and anomaly scores never auto-approve or auto-delete records.
7. Partition all monetary aggregations by currency; never sum mixed currencies without an explicit, sourced exchange rate.
8. Record every field edit, status change, anomaly dismissal, and approval as an append-only audit event. Reprocessing creates a new extraction version without mutating prior history.

---

## Data model: current and planned evolution

### Implemented (`apps/api/src/db/schema.ts`)
- `tenants`, `users`: organization isolation and `admin` / `reviewer` / `viewer` roles.
- `invoices`, `invoice_items`: tenant-scoped headers, fractional line items, status, and unique `(tenant_id, supplier, invoice_number)` constraint.
- `uploaded_documents`, `document_extractions`: file metadata plus persisted OCR text, token bounding boxes (`pages`), and versioned `structured_data`.
- `review_history`, `audit_logs`: append-only change and decision history via API transactions.

### Planned relational extensions (PostgreSQL-first)
- **Processing & Storage (P0):** `processing_jobs` (idempotency keys, retries, stage timestamps, worker lease), `content_hash`, and private storage metadata/retention fields.
- **Vendor & Spend Intelligence (P0/P1):** `vendors` (normalized Arabic/English names, tax IDs, aliases), `vendor_aliases`, `departments`, `categories`, and `budgets`.
- **Anomalies & Matching (P1):** `anomaly_alerts` (rule/statistical type, deviation metric, explanation, evidence pointers, resolution status) and `duplicate_candidates`.
- **Cross-Document Evidence Graph (P2):** `purchase_orders`, `purchase_order_items`, `goods_receipts`, `payments`, and `financial_entity_links` — modeling the Financial Knowledge Graph directly in PostgreSQL with indexed relational joins before evaluating any dedicated graph store.

---

## Operational dependencies for a real deployment

- PostgreSQL 16+ with encrypted storage, backups, and tested Drizzle migrations.
- Private S3-compatible object storage with encryption at rest, private ACLs, retention/deletion lifecycle, and malware scanning.
- Durable background queue (Redis + BullMQ or PostgreSQL-backed durable worker) with bounded exponential backoff, jitter, and dead-letter visibility.
- Hardened session/auth lifecycle (invitations/verification, rate limits, revocation, MFA/step-up for high-value approvals, key rotation).
- Replaceable OCR and AI extraction providers selected only after benchmark evaluation on English and Arabic holdout fixtures (see [docs/ai/evaluation.md](ai/evaluation.md)).
- Observability (OpenTelemetry tracing/metrics + structured logs) that strictly redacts document text, PII, and credentials.

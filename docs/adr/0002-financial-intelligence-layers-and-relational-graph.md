# ADR 0002: Separate financial computation from AI synthesis and build the evidence graph in PostgreSQL

- Status: Accepted
- Date: 2026-11-29
- Extends: [ADR 0001: Start with a modular monolith and provider boundaries](0001-modular-monolith-and-provider-boundaries.md)

## Context

FinSight is expanding from an invoice-review prototype into an **AI-Powered Financial Intelligence & Operations Platform** covering bilingual document understanding, vendor intelligence, anomaly detection, spend analytics, forecasting, an AI financial analyst, and cross-document relationships (invoices, vendors, purchase orders, receipts, payments, and review decisions).

Two common failure modes derail platforms at this stage:

1. **Collapsing computation into a single LLM agent:** letting an LLM calculate totals, detect anomalies solely via prompts, or generate unverified SQL leads to silent arithmetic hallucinations, unexplainable alerts, and tenant-isolation risks.
2. **Premature infrastructure proliferation:** introducing microservices, a separate graph database (such as Neo4j), or heavy ML pipelines before validating relational data models and core workflows adds operational fragility without commensurate product value.

## Decision

1. **Enforce strict functional layer separation:**
   - **Extraction layer:** OCR and layout-aware extraction adapters return versioned, schema-validated candidates linked to page and bounding-box evidence. Outputs are treated as untrusted input.
   - **Deterministic validation layer:** pure code validates arithmetic, dates, currencies, tax consistency, and required fields.
   - **Financial metrics & anomaly layer:** PostgreSQL queries and deterministic/statistical routines (rolling vendor averages, z-score/percentage deviations, fuzzy duplicate matching, budget variance) compute all monetary metrics and anomaly signals. Statistical anomalies are surfaced as review signals, never as proof of fraud.
   - **Forecasting & simulation layer:** dedicated deterministic/statistical projection services run cash-flow scenarios and what-if simulations with explicit assumptions and uncertainty bounds.
   - **AI Financial Analyst layer:** LLMs interpret natural-language questions, invoke allowlisted, read-only, tenant-scoped metric/query tools, and synthesize explanations with citations to source records. **The LLM must never compute financial aggregates itself or execute arbitrary raw SQL.**
   - **Human decision layer:** authenticated, role-authorized users remain solely responsible for approvals, anomaly resolution, and record changes.

2. **Model the Financial Evidence Graph in PostgreSQL first:**
   - Represent cross-document relationships (`vendors`, `invoices`, `invoice_items`, `purchase_orders`, `goods_receipts`, `payments`, `anomaly_alerts`, `review_history`, and typed `financial_entity_links`) as normalized, tenant-scoped relational tables in PostgreSQL with composite indexes.
   - Defer dedicated graph databases (e.g., Neo4j) until multi-hop traversal volume or query latency demonstrates a measured bottleneck that PostgreSQL recursive CTEs and indexed joins cannot meet.

3. **Keep a Modular Monolith + specialized workers:**
   - Retain the Express + TypeScript + Drizzle modular monolith for domain orchestration and authorization.
   - Offload slow OCR, AI extraction, batch anomaly scoring, and scheduled analytics to durable background workers (Redis + BullMQ or PostgreSQL-backed jobs).
   - Introduce optional Python statistical/forecasting workers only when pure SQL/TypeScript routines are insufficient for measured use cases.

## Consequences

- **Auditability and trust:** every metric, anomaly, and AI analyst response is reproducible from deterministic queries and linked to underlying invoices, bounding boxes, and audit events.
- **Security:** tenant isolation stays enforced inside parameterized repository/tool functions rather than relying on prompt instructions.
- **Velocity:** the team can ship Vendor Intelligence, Duplicate/Anomaly Detection, Spend Analytics, and Cross-Document Links on the existing PostgreSQL stack without operating extra databases or distributed service meshes.
- **Trade-offs:** every new analytical capability exposed to the AI Financial Analyst requires an explicit, typed, tenant-scoped tool contract and unit/authorization tests.

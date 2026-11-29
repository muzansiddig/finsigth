<div align="center">

# FinSight

### AI-Powered Financial Intelligence & Operations Platform
*The intelligence layer between financial documents and business decisions*

[![Node.js](https://img.shields.io/badge/Node.js-20%2B-43853D?logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![React](https://img.shields.io/badge/React-18-149ECA?logo=react&logoColor=white)](https://react.dev/)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16-4169E1?logo=postgresql&logoColor=white)](https://www.postgresql.org/)
[![Live on Vercel](https://img.shields.io/badge/Vercel-Live%20Frontend-000000?logo=vercel&logoColor=white)](https://finsight-inky-nu.vercel.app)

**Live Frontend Preview:** [https://finsight-inky-nu.vercel.app](https://finsight-inky-nu.vercel.app)

![FinSight interface preview](docs/preview.svg)

</div>

## About the Project

**FinSight** is being built as an **Arabic-first, evidence-based Financial Intelligence & Operations Platform** that transforms financial documents into structured, cross-linked operational insight — moving across three progressive tiers:

1. **Tier 1 — Core Invoice Management (current prototype base):** upload financial documents, run local bilingual OCR (English & Arabic), suggest header fields, validate arithmetic, review manually, and record every decision in an audit log.
2. **Tier 2 — Financial Intelligence (next P0–P1 phases):** layout-aware AI extraction with line items and click-to-source bounding boxes, normalized **Vendor Intelligence & Comparison**, fuzzy duplicate & statistical **Anomaly Detection**, and currency-partitioned **Spend & Budget Analytics**.
3. **Tier 3 — Intelligent Financial Operations (planned P1–P2 phases):** a tool-guarded **AI Financial Analyst** (SQL/metrics compute answers; LLM explains with citations), **Predictive Cash Flow & What-If Simulation**, **Three-Way Matching**, and a PostgreSQL-backed **Financial Evidence Graph**.

### Core Differentiators
- **Arabic-first Financial Intelligence:** native handling of Arabic, English, and bilingual invoices, RTL layouts, Arabic-Indic numerals, and regional currencies/taxes.
- **Evidence-based AI:** every extracted field, anomaly signal, and analytical answer traces back to verifiable source coordinates, invoices, or deterministic queries.
- **Cross-document Intelligence:** connects invoices, vendors, line items, purchase orders, receipts, payments, and human decisions into an auditable relational graph.

> **Current status: local development prototype, not a production service.** Today's codebase implements Tier 1 core invoice persistence, signed HttpOnly sessions, roles, tenant isolation, local English/Arabic Tesseract OCR, and simple label-based header suggestions. AI extraction, line-item inference, vendor intelligence, anomaly detection, private cloud object storage, and async workers are **planned roadmap stages** — not yet implemented. Candidate suggestions are not AI-evaluated and are never auto-approved. Do not upload real sensitive financial documents to the development build.

## Contents

- [Current Features](#current-features)
- [How Document Extraction Works](#how-document-extraction-works)
- [Technology Stack](#technology-stack)
- [Requirements](#requirements)
- [Running on Windows](#running-on-windows)
- [Database and Migrations](#database-and-migrations)
- [Testing and Build](#testing-and-build)
- [API Endpoints](#api-endpoints)
- [Environment Configuration](#environment-configuration)
- [Project Structure](#project-structure)
- [Security and Privacy](#security-and-privacy)
- [Limitations and Roadmap](#limitations-and-roadmap)
- [Troubleshooting](#troubleshooting)
- [Contributing and License](#contributing-and-license)
- [Engineering Documentation](#engineering-documentation)

## Current Features

- Create a dedicated workspace for an organization; the first user in the organization becomes an administrator.
- Sign in using a signed session stored in an `HttpOnly` cookie with `SameSite=Strict`.
- Administrator (`admin`), reviewer (`reviewer`), and viewer (`viewer`) roles enforced server-side by the API.
- Tenant isolation for invoice records, document metadata, and authorized file downloads.
- Server-side validation of invoice fields, dates, line-item arithmetic, tax, and grand total.
- PostgreSQL persistence for invoices, line items, document metadata, OCR extractions, review history, and audit logs.
- Append-only history of edits and status transitions, including the reason for approval or rejection.
- Upload PDF, JPEG, PNG, and WebP files up to 12 MiB with magic-byte file-signature checks.
- Local OCR using Tesseract for English and Arabic (`eng+ara`), supporting PDFs up to 20 pages and persisting text, token bounding boxes, and OCR confidences.
- Rule-based invoice header field suggestions with source text snippets and page numbers.
- Web interface for reviewing invoices, line items, OCR results, and workflow status.
- Unit and HTTP tests, plus opt-in PostgreSQL integration tests.

## How Document Extraction Works

1. The user uploads a document through the interface.
2. The API validates the file type, size, and signature, then saves it to a dedicated local directory.
3. The API sends the file to the local OCR service running in Docker; document contents are not sent to a cloud OCR service.
4. The OCR result — page text, word coordinates (bounding boxes), and token confidence scores — is saved in PostgreSQL.
5. Local rules attempt to match known English and Arabic labels (such as invoice number, supplier, dates, currency, subtotal, tax, and total).
6. The interface displays suggested fields with their supporting snippets and page numbers. The reviewer transfers values into the invoice form, then reviews and edits them manually.
7. Running OCR never automatically creates or approves an invoice record.

**Current extraction limitations:** There is not yet an AI extraction model or confidence calibration. The current `0.85` confidence score is a fixed label-match heuristic, not measured accuracy. Rules may miss unfamiliar formats or complex RTL layouts, line items are not yet extracted automatically, and OCR bounding boxes are persisted but not yet highlighted visually in the review viewer. Always verify financial values against the original document.

## Technology Stack

| Component | Technology |
| --- | --- |
| Frontend | React 18, TypeScript, Vite |
| API | Node.js, Express, TypeScript (Modular Monolith) |
| Input validation | Zod |
| Database | PostgreSQL 16, Drizzle ORM |
| OCR | Python, FastAPI, Tesseract (`eng+ara`), Poppler |
| Testing | Node.js Test Runner, Supertest |
| Local services | Docker Compose |

## Requirements

- Windows 10/11 or a compatible environment.
- Node.js 20+ and npm.
- Docker Desktop with Docker Compose.
- Internet connectivity is required initially to install dependencies and build the OCR Docker image; once built, local OCR runs offline.

## Running on Windows

### 1. Extract the archive or clone the project

If you downloaded a ZIP archive, extract it and open PowerShell in the project folder. Alternatively, clone the repository:

```powershell
git clone https://github.com/muzansiddig/finsigth.git
Set-Location finsigth
```

### 2. Install dependencies

```powershell
npm install
npm --prefix apps/api install
npm --prefix apps/web install
```

### 3. Configure the environment file

```powershell
Copy-Item .env.example apps/api/.env
```

Open `apps/api/.env` and replace `SESSION_SECRET` with a unique random value:

```powershell
node -p "require('node:crypto').randomBytes(32).toString('base64url')"
```

Do not share secrets, place real financial documents in development data, or commit `.env` files to Git.

### 4. Start PostgreSQL and OCR

```powershell
docker compose up -d postgres ocr
docker compose ps
```

Wait until both services report `healthy`. Default local ports:

- PostgreSQL: `127.0.0.1:55432`
- OCR: `127.0.0.1:58000`

The default Compose credentials are for local development only and must never be used in deployment.

### 5. Run migrations

Verify that `DATABASE_URL` in `apps/api/.env` points to port `55432`, then run:

```powershell
npm --prefix apps/api run db:migrate
```

### 6. Run the application

```powershell
npm run dev
```

- Frontend: <http://localhost:5173>
- API: <http://localhost:3001>
- API health check: <http://localhost:3001/api/health>
- Database connection check: <http://localhost:3001/api/db/health>

Create an organization workspace from the login screen to get started. Seeing the login screen when no session exists is expected behavior.

To stop the local services:

```powershell
docker compose stop postgres ocr
```

PostgreSQL data persists in the `postgres_data` Docker volume. Do not run `docker compose down -v` unless you intend to permanently erase development data.

## Database and Migrations

The Drizzle schema lives in `apps/api/src/db/schema.ts`, and committed SQL migrations live in `apps/api/drizzle`.

Generate a migration after changing the schema:

```powershell
npm --prefix apps/api run db:generate
```

Apply migrations:

```powershell
npm --prefix apps/api run db:migrate
```

Production deployment requires a properly secured `DATABASE_URL` — never reuse development Compose credentials.

## Testing and Build

Run unit and API tests:

```powershell
npm test
```

Run PostgreSQL integration tests against a disposable local test database:

```powershell
docker exec finsight-postgres createdb -U postgres finsight_test
$env:DATABASE_URL = "postgresql://postgres:postgres@127.0.0.1:55432/finsight_test"
$env:RUN_DB_INTEGRATION_TESTS = "1"
npm test
Remove-Item Env:RUN_DB_INTEGRATION_TESTS
docker exec finsight-postgres dropdb -U postgres finsight_test
```

> Always use a disposable test database and never point integration tests at real data; the suite creates and deletes temporary records.

Build both API and web bundles for production:

```powershell
npm run build
```

GitHub Actions CI runs production builds, PostgreSQL integration tests against a disposable service container, and production dependency audits.

## API Endpoints

Private endpoints require an authenticated session via the `finsight_session` cookie. Organization scope is resolved exclusively from the verified session and can never be overridden by request payloads.

| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/api/health` | API health check |
| `GET` | `/api/db/health` | PostgreSQL connection check |
| `POST` | `/api/auth/register` | Create an organization and its first administrator account |
| `POST` | `/api/auth/login` | Log in |
| `POST` | `/api/auth/logout` | Log out |
| `GET` | `/api/auth/me` | Current authenticated account information |
| `POST` | `/api/invoices/parse` | Validate submitted invoice fields; does not read a file |
| `GET` / `POST` | `/api/invoices` | List organization invoices / create an invoice for review |
| `PUT` | `/api/invoices/:id` | Update an invoice and return it to review |
| `PATCH` | `/api/invoices/:id/status` | Change invoice status with an audit reason |
| `GET` | `/api/invoices/:id/history` | View invoice review history |
| `GET` / `POST` | `/api/documents` | List document metadata / upload a document |
| `GET` | `/api/documents/:id/file` | Tenant-authorized document download |
| `POST` | `/api/documents/:id/ocr` | Run local OCR and save candidate header fields |
| `GET` | `/api/documents/:id/extraction` | Read OCR results, candidate fields, and source evidence |

Full schemas and response codes are documented in the [OpenAPI contract](docs/api/openapi.yaml).

## Environment Configuration

Copy `.env.example` to `apps/api/.env`. Never commit secrets to the repository.

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | PostgreSQL connection string (`55432` for local Compose) |
| `SESSION_SECRET` | Session-signing key; generate a strong random value |
| `PORT` | API port; default `3001` |
| `NODE_ENV` | Environment mode (`development` locally, `production` for deployment) |
| `UPLOAD_DIR` | Local file directory; default `uploads` |
| `WEB_ORIGIN` | Allowed web origin; default `http://localhost:5173` |
| `VITE_API_URL` | Optional API origin; Vite proxies `/api` automatically in development when empty |
| `OCR_SERVICE_URL` | Local OCR service URL; default `http://127.0.0.1:58000` |

## Project Structure

```text
apps/
  api/
    drizzle/          # PostgreSQL SQL migrations
    src/
      db/             # Drizzle schema and repository layer
      services/       # Auth, invoice validation, OCR provider, field extraction
  web/
    src/              # React workspace UI and styles
services/
  ocr/                # Local Python/FastAPI/Tesseract OCR service
docs/
  adr/                # Architecture Decision Records (ADR 0001, ADR 0002)
  ai/                 # OCR, extraction, anomaly, and AI analyst evaluation plan
  api/                # OpenAPI specification
  requirements/       # Functional and non-functional requirements
  security/           # Threat model and release blockers
  testing/            # QA test plan
  architecture.md     # Current prototype vs. target platform architecture
  roadmap.md          # Tiered P0–P2 delivery roadmap
docker-compose.yml    # Local PostgreSQL and OCR services
```

## Security and Privacy

- Uploaded files are currently stored on local API disk rather than encrypted private object storage.
- Local OCR runs inside Docker and does not transmit document contents to external cloud services.
- Malware scanning, upload quotas, retention/deletion rules, email verification/invitations, MFA, and auth rate limiting are not yet implemented.
- OCR outputs and future AI suggestions are untrusted data and must be reviewed by a human before financial use.
- Do not expose this prototype to the public internet or upload real financial documents until the blockers in the [Threat Model](docs/security/threat-model.md) are resolved.

## Limitations and Roadmap

FinSight is being built incrementally without over-engineering (Modular Monolith + background workers + PostgreSQL-first intelligence):

1. **P0 — Secure Foundation & Async Pipeline:** private S3-compatible object storage, malware scanning, retention/deletion, auth rate limiting/invitations, pagination/filtering, and durable background workers.
2. **P0 — Document Intelligence v2:** replaceable AI extraction adapters, line-item extraction, calibrated confidence policies, and click-to-source OCR bounding-box highlighting in the UI.
3. **P0 — Vendor Intelligence:** normalized bilingual vendor profiles, price history tracking, and multi-vendor price comparison.
4. **P1 — Spend Analytics & Anomaly Detection:** currency-partitioned spend/budget dashboards, fuzzy duplicate detection, and statistical price/spend anomaly alerts with verifiable baselines.
5. **P1 — AI Financial Analyst & Forecasting:** tool-guarded natural-language financial Q&A backed strictly by deterministic SQL/metrics (never LLM arithmetic), plus predictive cash flow and what-if simulation.
6. **P2 — Financial Evidence Graph, Three-Way Matching & Smart Workflows:** PostgreSQL-backed links across invoices, POs, receipts, payments, and policy-based approval routing, backed by an English/Arabic evaluation harness.

Full milestones, tier mapping, and acceptance criteria are maintained in the [Delivery Roadmap](docs/roadmap.md).

## Troubleshooting

### Login failure or `401` response
Verify that sign-in succeeded and the session cookie has not expired. Receiving `401` from `/api/auth/me` before signing in is expected.

### API `500` error or database connection failure
1. Check that PostgreSQL is running: `docker compose ps`.
2. Confirm `DATABASE_URL` in `apps/api/.env` matches the Compose port (`55432` by default).
3. Run migrations: `npm --prefix apps/api run db:migrate`.
4. Check `GET /api/db/health`.

### OCR failure or `503` response
Ensure the `ocr` container in Docker Compose reports `healthy` and `OCR_SERVICE_URL` points to `http://127.0.0.1:58000`. The OCR container must be built with Tesseract (`eng+ara`) and Poppler installed.

### Dependency install or Docker build errors
Internet access is needed during initial `npm install` and OCR image builds. Verify Docker Desktop and network settings, then retry. Once built, local OCR does not require cloud access.

## Contributing and License

Review the architecture, ADRs, threat model, and evaluation docs before adding an extraction provider or modifying document workflows. Add tests for migrations, authorization, and financial invariants, and never commit real customer files or secrets to fixtures, tests, or logs.

This repository does not currently include an open-source license; do not assume redistribution or commercial rights until an explicit license is added.

## Engineering Documentation

- [Architecture and Platform Blueprint](docs/architecture.md)
- [Delivery Roadmap (Tiers 1–3, P0–P2)](docs/roadmap.md)
- [ADR 0001: Modular Monolith & Provider Boundaries](docs/adr/0001-modular-monolith-and-provider-boundaries.md)
- [ADR 0002: Financial Intelligence Layers & PostgreSQL Evidence Graph](docs/adr/0002-financial-intelligence-layers-and-relational-graph.md)
- [Functional Requirements](docs/requirements/functional.md)
- [Non-Functional Requirements](docs/requirements/non-functional.md)
- [OpenAPI Contract](docs/api/openapi.yaml)
- [Test Plan](docs/testing/test-plan.md)
- [AI, OCR & Extraction Evaluation Plan](docs/ai/evaluation.md)
- [Threat Model and Release Blockers](docs/security/threat-model.md)
- [GitHub Actions CI](.github/workflows/ci.yml)

# Veridex

[![CI](https://github.com/DevaanshKathuria/Veridex/actions/workflows/ci.yml/badge.svg)](https://github.com/DevaanshKathuria/Veridex/actions/workflows/ci.yml)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.0-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Python](https://img.shields.io/badge/Python-3.11-3776AB?logo=python&logoColor=white)](https://python.org)
[![FastAPI](https://img.shields.io/badge/FastAPI-0.110-009688?logo=fastapi&logoColor=white)](https://fastapi.tiangolo.com)
[![MongoDB](https://img.shields.io/badge/MongoDB-7-47A248?logo=mongodb&logoColor=white)](https://mongodb.com)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

**Real-time AI fact-verification platform.** Paste text, upload a PDF or transcript, or submit an article URL — Veridex extracts atomic factual claims, retrieves evidence via hybrid BM25 + dense vector search, reranks with a cross-encoder, evaluates stance and numerical/temporal consistency, and streams calibrated per-claim verdicts to the browser over Server-Sent Events (SSE).

---

## Demo

![Veridex live analysis demo](docs/screenshots/demo.gif)

<table>
  <tr>
    <td><img src="docs/screenshots/analyze-streaming.png" alt="Claims streaming in real time" width="400"/></td>
    <td><img src="docs/screenshots/analysis-complete.png" alt="Completed analysis with credibility score" width="400"/></td>
  </tr>
  <tr>
    <td align="center"><em>Claims streaming live via SSE</em></td>
    <td align="center"><em>Credibility gauge, verdicts, manipulation tactics</em></td>
  </tr>
</table>

---

## Table of Contents

- [Demo](#demo)
- [How It Works](#how-it-works)
- [Architecture](#architecture)
- [Tech Stack](#tech-stack)
- [Evaluation](#evaluation)
- [Sample Analysis Output](#sample-analysis-output)
- [Quick Start](#quick-start)
- [Free Deployment](#free-deployment)
- [Environment Variables](#environment-variables)
- [API Reference](#api-reference)
- [Project Structure](#project-structure)
- [Design Decisions](#design-decisions)

---

## How It Works

```
Input text  →  Atomic claim extraction  →  Hybrid retrieval  →  Reranking  →  LLM + NLI judgment  →  Credibility score
              (configured LLM + spaCy)      (Pinecone + ES)    (cross-encoder)  (calibrated)         (weighted formula)
```

Ingestion and verification run asynchronously in BullMQ workers. As each stage completes, the worker posts events to the API's internal event endpoint, and the API streams them over an authenticated HTTP Server-Sent Events (`GET /api/events/stream`) connection so the browser updates live.

**Hybrid retrieval:** Dense vector search finds semantically similar evidence but blurs exact entities and numbers. BM25 keyword search catches precise anchors but misses paraphrases. Reciprocal Rank Fusion (`k=60`) combines both ranked lists without tunable score weights, and `cross-encoder/ms-marco-MiniLM-L-6-v2` re-scores the top 20 fused candidates jointly.

---

## Architecture

```mermaid
graph TB
  Client["Next.js Client :3000"] -->|HTTP + SSE| API["Express API :4000"]
  API -->|HTTP| ML["FastAPI ML :8000"]
  API -->|BullMQ jobs| Worker["BullMQ Worker"]
  Worker -->|HTTP| ML
  Worker -->|Internal HTTP events| API
  API --- MongoDB[("MongoDB")]
  API --- Redis[("Redis")]
  Worker --- MongoDB
  Worker --- Redis
  ML --- Pinecone[("Pinecone\nvector store")]
  ML --- Elasticsearch[("Elasticsearch :9200\nBM25 index")]
  ML --- Redis
```

**Service boundaries:**

| Service | Language | Responsibility |
|---|---|---|
| `api` | Node.js 20 + Express 5 | Auth, routing, job enqueueing, SSE gateway |
| `worker` | Node.js 20 + BullMQ | Async ingestion & verification execution, dead-letter handling |
| `ml` | Python 3.11 + FastAPI | Text cleaning, extraction, embeddings, reranking, NLI, LLM verification, scoring |
| `client` | Next.js 14 | Live analysis dashboard, document manager, public share views |
| `packages/shared` | TypeScript | Shared Mongoose schemas, env loader, Redis/BullMQ helpers |

**Data flow for a complete analysis:**

```mermaid
sequenceDiagram
  participant Browser
  participant API
  participant Worker
  participant ML
  participant DB as MongoDB

  Browser->>API: POST /api/ingest { text | url | file }
  API->>ML: POST /process/ingest (clean, segment, contentHash)
  API->>DB: Document (PENDING)
  API->>Worker: ingestion-job
  Worker->>ML: POST /process/extract → atomic claims
  Worker->>DB: Document (READY, claims stored)
  Worker->>API: POST /internal/events (ingestion:complete)
  API-->>Browser: SSE ingestion:complete

  Browser->>API: POST /api/analyze { documentId }
  API->>DB: Analysis (QUEUED, seeded with document.claims)
  API->>Worker: verification-job
  Worker->>ML: POST /process/retrieve → hybrid evidence + stats
  Worker->>API: POST /internal/events (analysis:started)
  API-->>Browser: SSE analysis:started
  Worker->>ML: POST /process/verify → verdicts + calibration
  Worker->>API: POST /internal/events (verdict:ready per claim)
  API-->>Browser: SSE verdict:ready
  Worker->>ML: POST /process/manipulate → tactics + score
  Worker->>API: POST /internal/events (manipulation:detected)
  API-->>Browser: SSE manipulation:detected
  Worker->>ML: POST /process/score → credibility score
  Worker->>DB: Analysis (COMPLETE)
  Worker->>API: POST /internal/events (analysis:complete)
  API-->>Browser: SSE analysis:complete
```

---

## Tech Stack

| Layer | Technology | Why |
|---|---|---|
| Frontend | Next.js 14 App Router, Tailwind CSS v4, shadcn/ui | RSC + CSS-first `@theme` tokens + responsive UI |
| State | Zustand, TanStack Query v5 | Auth & live pipeline stores + server query caching |
| Realtime | HTTP Server-Sent Events (SSE) | Standard HTTP streaming without WebSocket upgrade overhead |
| API | Express 5, TypeScript, Zod | Type-safe routes, `validateRequest` middleware |
| Auth | Stateless JWT (15 min) + bcrypt + rotating httpOnly refresh cookies | Zero DB lookup on access verification + single-use refresh rotation |
| Shared | `@veridex/shared` npm workspace | Single source of truth for Mongoose models, env, and queue helpers |
| Queueing | BullMQ + Redis | Retry policy (3 attempts, exponential backoff), dead-letter queue, concurrency control |
| Database | MongoDB 7 + Mongoose 8 | Embedded `claims[]` subdocuments — single-read analysis reports + TTL refresh tokens |
| ML service | FastAPI + Pydantic v2 + uvicorn | Shared spaCy, sentence-transformers, CrossEncoder, and LLM clients |
| Embeddings | OpenAI / Gemini embeddings (with local `all-MiniLM-L6-v2` fallback) | Dense retrieval + claim deduplication |
| Reranking | `cross-encoder/ms-marco-MiniLM-L-6-v2` | Joint `(claim, evidence)` scoring |
| Stance (opt-in) | `facebook/bart-large-mnli` (`ENABLE_LOCAL_NLI=true`) | Optional local zero-shot NLI; disabled by default to fit memory-constrained hosts |
| Claim extraction | Configurable OpenAI-compatible LLM + spaCy | Classification, decomposition, NER, SPO triples |
| Vector store | Pinecone (namespace `kb-v1`) | Dense ANN retrieval, metadata filtering |
| Keyword search | Elasticsearch 8 | BM25 multi-match with entity boosts |
| Fusion | Reciprocal Rank Fusion (`k=60`) | Parameter-free combination of dense + BM25 lists |
| Caching | Redis (3 layers) | 7-day embedding cache, 7-day claim normalization cache, 24-hour retrieval cache |
| Infra | Docker Compose, GitHub Actions | 7-container local stack, CI type checks & offline eval smoke tests |

---

## Evaluation

All scripts in `evaluation/scripts/` and `evaluation/ablation/` support `--fixture` (deterministic offline checks used in CI, default) and `--live` (calls the running ML service and MongoDB `PerformanceLog` collection).

> **Note:** The committed `evaluation/results/*.json` artifacts currently reflect **offline `--fixture` runs** so CI and local checks require zero paid API tokens. Run the `--live` commands below against a seeded stack to benchmark real model performance on your configured provider.

See [`evaluation/results/benchmark_report.md`](evaluation/results/benchmark_report.md) for the offline fixture outputs and live evaluation instructions.

---

## Sample Analysis Output

```json
{
  "analysisId": "clx7k2m9p0000abc123def456",
  "status": "COMPLETE",
  "credibilityScore": 62,
  "confidenceBand": 8,
  "credibilityLabel": "Moderate",
  "manipulationScore": 82,
  "manipulationLabel": "Severe",
  "summary": "The article contains 3 verified claims supported by Tier-1 sources, 2 disputed statistical claims, and 1 false claim.",
  "claimsCount": 7,
  "verifiedCount": 3,
  "disputedCount": 2,
  "falseCount": 1,
  "unsupportedCount": 1,
  "claims": [
    {
      "claimText": "Apple's revenue reached $383 billion in fiscal year 2023.",
      "claimType": "statistic",
      "verdict": "VERIFIED",
      "confidence": 94,
      "reasoning": "Chunk 1 (Apple Annual Report, Tier 1) confirms total net sales of $383.3B for FY2023.",
      "supportingEvidence": [
        {
          "source": "Apple Inc. Annual Report 2023",
          "reliabilityTier": 1,
          "nliStance": "entailment",
          "nliConfidence": 0.94
        }
      ]
    }
  ],
  "manipulationTactics": [
    {
      "tactic": "certainty_inflation",
      "excerpt": "It is undeniably clear that inflation has been completely tamed",
      "intensityScore": 0.82,
      "explanation": "High-certainty wording is used where the evidence may not warrant it."
    }
  ]
}
```

---

## Quick Start

### Prerequisites

- Docker + Docker Compose
- Node.js 20+
- Python 3.11+
- API keys: Pinecone plus an AI provider (OpenAI or Gemini)

### 1. Clone and configure

```bash
git clone https://github.com/DevaanshKathuria/Veridex
cd Veridex
cp .env.example .env
# Fill in MONGODB_URI, REDIS_URL, OPENAI_API_KEY (or AI_API_KEY),
# PINECONE_API_KEY, JWT_ACCESS_SECRET, JWT_REFRESH_SECRET
```

### 2. Start all services

```bash
docker compose up --build
```

Verify both services are healthy:

```bash
curl http://localhost:4000/health   # → { status: "ok", db: "connected", timestamp: "..." }
curl http://localhost:8000/health   # → { status: "ok", redis: true, models_loaded: true, pipeline_version: "1.0.0" }
```

### 3. Seed the knowledge base

Seeds Pinecone and Elasticsearch from ~200 Wikipedia topic summaries, 50 World Bank GDP entries, optional Reuters/AP RSS feeds, and 3 curated local JSON datasets (`fact-seeds.json`, `who-facts.json`, `known-falsehoods.json`):

```bash
docker compose exec worker npm run seed:kb
```

### 4. Run an analysis

Open `http://localhost:3000`, register, paste text (or submit a URL, PDF, or `.txt`/`.vtt`/`.srt` transcript), and click **Analyze**. Stage progress and claim verdicts stream over SSE in real time.

### 5. Run the evaluation suite

Offline fixture mode (used in CI, no running stack or LLM tokens needed):

```bash
cd evaluation/scripts
python eval_extraction.py --fixture
python eval_retrieval.py --fixture
python eval_verification.py --fixture
python eval_manipulation.py --fixture
python eval_latency.py --fixture
python ../ablation/run_ablation.py --fixture
```

Live mode (requires the full stack running and seeded):

```bash
cd evaluation/scripts
python eval_extraction.py --live
python eval_retrieval.py --live
python eval_verification.py --live
python eval_manipulation.py --live
python eval_latency.py --live
python ../ablation/run_ablation.py --live
```

Import [`docs/Veridex.postman_collection.json`](docs/Veridex.postman_collection.json) to test the API endpoints interactively.

---

## Free Deployment

The production profile runs the complete stack on one Oracle Cloud Always Free Ampere A1 VM behind Caddy (`deploy/Caddyfile`). See [`deploy/README.md`](deploy/README.md) for provisioning instructions.

```bash
docker compose --env-file .env.production -f docker-compose.production.yml up -d --build
```

---

## Environment Variables

| Variable | Service | Description | Example |
|---|---|---|---|
| `MONGODB_URI` | API, Worker | MongoDB connection | `mongodb://mongodb:27017/veridex` |
| `REDIS_URL` | API, Worker, ML | Redis connection | `redis://redis:6379` |
| `JWT_ACCESS_SECRET` | API, Worker | Access token secret (min 32 chars) | `...` |
| `JWT_REFRESH_SECRET` | API | Refresh token secret | `...` |
| `INTERNAL_EVENT_SECRET` | API, Worker | Optional shared secret for `/internal/events` | `...` |
| `CLIENT_URL` | API | CORS origin | `http://localhost:3000` |
| `NEXT_PUBLIC_API_URL` | Client | API base URL for browser | `http://localhost:4000` |
| `API_INTERNAL_URL` | Worker | Internal API URL for SSE event forwarding | `http://api:4000` |
| `ML_SERVICE_URL` | API, Worker | Internal ML service URL | `http://ml:8000` |
| `AI_API_KEY` | ML, Worker | Preferred provider key; falls back to `OPENAI_API_KEY` | `...` |
| `AI_BASE_URL` | ML, Worker | Optional OpenAI-compatible chat base URL | `https://.../openai/` |
| `CHAT_MODEL` | ML | Provider chat model | `gpt-4o` |
| `OPENAI_API_KEY` | ML, Worker | Backward-compatible OpenAI key | `sk-...` |
| `EMBEDDING_PROVIDER` | ML, Worker | `openai` or native `gemini` embeddings | `openai` |
| `EMBEDDING_MODEL` | ML, Worker | Embedding model used for both seed and query | `text-embedding-3-small` |
| `EMBEDDING_DIMENSIONS` | ML, Worker | Vector dimensionality (must match Pinecone index) | `384` |
| `ENABLE_LOCAL_NLI` | ML | Enable local `facebook/bart-large-mnli` stance model | `false` |
| `PINECONE_API_KEY` | ML, Worker | Vector store | `pcsk_...` |
| `PINECONE_INDEX_NAME` | ML, Worker | Index name | `veridex-kb` |
| `ELASTICSEARCH_URL` | ML, Worker | BM25 index | `http://elasticsearch:9200` |
| `WORKER_CONCURRENCY` | Worker | BullMQ concurrency | `3` |
| `PIPELINE_VERSION` | ML, API | Surfaced by `/health` and stored on `Analysis` | `1.0.0` |
| `ADMIN_EMAILS` | API | Comma-separated admin emails for `/api/metrics` and `/api/admin/*` | `admin@example.com` |
| `ALERT_WEBHOOK` | Worker | Dead-letter notifications | `https://hooks.slack.com/...` |

See [`.env.example`](.env.example) for defaults.

---

## API Reference

| Method | Route | Auth | Description |
|---|---|---|---|
| `GET` | `/health` | — | API + MongoDB liveness |
| `POST` | `/api/auth/register` | — | Create account, set refresh cookie |
| `POST` | `/api/auth/login` | — | Authenticate, issue access token & refresh cookie |
| `POST` | `/api/auth/refresh` | Cookie | Rotate refresh token and issue new access token |
| `POST` | `/api/auth/logout` | Cookie | Revoke refresh token |
| `GET` | `/api/auth/me` | Bearer | Current user profile & usage stats |
| `PATCH` | `/api/auth/password` | Bearer | Update password and rotate refresh sessions |
| `DELETE` | `/api/auth/me` | Bearer | Delete account, documents, and analyses |
| `GET` | `/api/events/stream` | Bearer | Server-Sent Events stream for live pipeline updates |
| `POST` | `/api/ingest` | Bearer | Ingest text, URL, PDF, transcript (`.txt`/`.vtt`/`.srt`), tweet, or product claim |
| `GET` | `/api/documents` | Bearer | Paginated document library |
| `GET` | `/api/documents/:id` | Bearer | Full document with sentence offsets |
| `GET` | `/api/documents/:id/status` | Bearer | Ingestion status polling |
| `DELETE` | `/api/documents/:id` | Bearer | Delete document + owned analyses |
| `POST` | `/api/analyze` | Bearer | Create analysis, enqueue verification job |
| `GET` | `/api/analyses` | Bearer | Paginated analyses (`claims` excluded from list view) |
| `GET` | `/api/analyses/:id` | Bearer | Full analysis: claims + evidence + verdicts + manipulation |
| `GET` | `/api/analyses/:id/share` | — | Public read (completed analyses only, `userId` stripped) |
| `DELETE` | `/api/analyses/:id` | Bearer | Delete owned analysis |
| `GET` | `/api/stats` | Bearer | Aggregate user stats |
| `GET` | `/api/metrics` | Admin | System p50/p95 latency, cache hit rate, estimated token cost |
| `POST` | `/api/admin/requeue/:jobId` | Admin | Requeue dead-lettered job |
| `POST` | `/config/scoring-weights` | Internal ML | Runtime update for `scoring_weights.json` (on ML service `:8000`) |

---

## Project Structure

```
Veridex/
├── packages/
│   └── shared/           @veridex/shared — Mongoose schemas, env loader, Redis/BullMQ helpers
├── api/                  Express 5 API — auth, routes, SSE stream, SSRF protection
│   └── src/
│       ├── lib/          sse.ts, queues.ts, jwt.ts, http.ts
│       ├── middleware/   auth (stateless JWT), adminOnly, validateRequest (Zod), rateLimiter
│       └── routes/       auth, events, ingest, analyze, documents, analyses, stats, metrics, admin
├── worker/               BullMQ worker — job handlers, dead-letter, KB seeder
│   ├── src/
│   │   ├── jobs/         ingestDocument.ts, verifyDocument.ts
│   │   ├── lib/          events.ts (HTTP internal event push)
│   │   └── queues/       deadLetterQueue.ts
│   ├── data/             fact-seeds.json, known-falsehoods.json, who-facts.json
│   └── scripts/          seedKnowledgeBase.ts
├── ml/                   FastAPI ML service — all inference
│   └── app/
│       ├── nlp.py        Shared lazy singletons (spaCy, MiniLM, CrossEncoder, BART-MNLI)
│       ├── ai.py         Shared LLM JSON/text callers + token tracking + embeddings
│       ├── cache.py      Redis-backed embedding, normalization, and retrieval cache
│       ├── pipeline/     ingest, extract_claims, retrieve, verify,
│       │                 temporal, numerical, manipulation, score
│       └── config/       scoring_weights.json (runtime-configurable)
├── client/               Next.js 14 + Tailwind CSS v4 — analysis dashboard, SSE UI
│   └── app/
│       ├── (auth)/       login, register
│       ├── (app)/        dashboard, analyze
│       ├── documents/    document library & upload manager
│       ├── settings/     profile, password change, account deletion
│       └── analyses/[id] shareable analysis view (public + authenticated)
├── deploy/               Oracle Always Free Caddyfile + bootstrap & env scripts
├── evaluation/
│   ├── datasets/         claim_extraction, retrieval, verification, manipulation test sets
│   ├── scripts/          eval_extraction, retrieval, verification, manipulation, latency
│   ├── ablation/         run_ablation.py (4-strategy comparison)
│   └── results/          benchmark_report.md + offline fixture JSON outputs
├── docs/
│   ├── architecture.md   Service diagrams, data flow, schema
│   ├── design-decisions.md
│   └── Veridex.postman_collection.json
├── docker-compose.yml
├── docker-compose.production.yml
└── .env.example
```

---


## Design Decisions

Full rationale in [`docs/design-decisions.md`](docs/design-decisions.md). Key choices:

- **MongoDB over PostgreSQL** — claims are embedded subdocuments, so `Analysis.findById()` returns the complete report in a single read with zero joins.
- **Hybrid retrieval over vector-only** — BM25 preserves exact entity names, statistics, and dates that dense embeddings smooth over.
- **Separate Python ML service** — `sentence-transformers`, `spaCy`, `pdfplumber`, and `transformers` are Python-native and scale independently from I/O-bound Node services.
- **BullMQ over Agenda** — native Redis-backed retries, dead-letter handling, and per-queue concurrency controls without polling MongoDB.

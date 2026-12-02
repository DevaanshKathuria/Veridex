# System Architecture

Veridex is a service-oriented monorepo. `@veridex/shared` owns Mongoose schemas and queue/env utilities, `api` owns user-facing contracts and SSE streaming, `worker` owns long-running BullMQ jobs, `ml` owns NLP/LLM inference, and `client` renders the live investigation workflow.

## Service Communication

```mermaid
sequenceDiagram
  participant Browser
  participant API
  participant Worker
  participant ML
  participant DB as MongoDB

  Browser->>API: POST /api/ingest { text | url | file }
  API->>ML: POST /process/ingest
  ML-->>API: { cleanedText, sentences[], contentHash }
  API->>DB: Create Document (PENDING)
  API->>Worker: Enqueue ingestion-job
  API-->>Browser: { documentId }

  Worker->>ML: POST /process/extract
  ML-->>Worker: { claims[] }
  Worker->>DB: Update Document (READY, claims stored)
  Worker->>API: POST /internal/events (ingestion:complete)
  API-->>Browser: SSE ingestion:complete

  Browser->>API: POST /api/analyze { documentId }
  API->>DB: Create Analysis (QUEUED, claims copied)
  API->>Worker: Enqueue verification-job
  API-->>Browser: { analysisId }

  Worker->>ML: POST /process/retrieve { claims[], strategy }
  ML-->>Worker: { evidenceMap, claimStats }
  Worker->>API: POST /internal/events (analysis:started)
  API-->>Browser: SSE analysis:started

  Worker->>ML: POST /process/verify { claims[], evidenceMap }
  ML-->>Worker: { verdicts[], tokensUsed }
  Worker->>API: POST /internal/events (verdict:ready per claim)
  API-->>Browser: SSE verdict:ready

  Worker->>ML: POST /process/manipulate
  ML-->>Worker: { tacticsDetected[], overallManipulationScore, tokensUsed }
  Worker->>API: POST /internal/events (manipulation:detected)
  API-->>Browser: SSE manipulation:detected

  Worker->>ML: POST /process/score
  ML-->>Worker: { credibilityScore, credibilityLabel, scoreBreakdown, summary, tokensUsed }
  Worker->>DB: Update Analysis (COMPLETE) + PerformanceLog + RetrievalLog
  Worker->>API: POST /internal/events (analysis:complete)
  API-->>Browser: SSE analysis:complete
```

## Data Flow

1. The user submits text, a URL, a PDF, or a transcript file from the client.
2. The API validates the input (with SSRF redirect/IP checks on URLs), calls `/process/ingest` for cleaning/language detection/hashing, stores `Document`, and enqueues `ingestion-job`.
3. The worker extracts atomic claims via `/process/extract`, stores `claims[]` on `Document`, and marks it `READY`.
4. The user starts analysis; the API enforces the daily `FREE` plan quota atomically, seeds `Analysis` with `document.claims`, and enqueues `verification-job`.
5. The worker retrieves evidence via hybrid Pinecone + Elasticsearch + RRF + CrossEncoder reranking, records real counts in `RetrievalLog`, and triggers `/process/verify`.
6. The worker emits `verdict:ready` per claim, runs manipulation detection and credibility scoring, stores `PerformanceLog` with stage latencies and token counts, and streams `analysis:complete` over SSE.

## MongoDB Schema

```mermaid
erDiagram
  USER ||--o{ DOCUMENT : owns
  USER ||--o{ ANALYSIS : runs
  USER ||--o{ REFRESH_TOKEN : has
  DOCUMENT ||--o{ ANALYSIS : analyzed_by
  ANALYSIS ||--o{ RETRIEVAL_LOG : records
  ANALYSIS ||--o{ PERFORMANCE_LOG : measures
  DOCUMENT ||--o{ INGESTION_LOG : records
  DEAD_LETTER_LOG }o--|| ANALYSIS : may_reference

  USER {
    ObjectId _id
    string name
    string email
    string passwordHash
    string plan
    string role
    number analysesCount
    number dailyAnalysesUsed
  }

  DOCUMENT {
    ObjectId _id
    ObjectId userId
    string inputType
    string status
    string contentHash
    string cleanedText
    array sentences
    array claims
    number charCount
  }

  ANALYSIS {
    ObjectId _id
    ObjectId userId
    ObjectId documentId
    string inputSnippet
    string status
    array claims
    array manipulationTactics
    number manipulationScore
    string manipulationLabel
    number credibilityScore
    number confidenceBand
    object scoreBreakdown
    string summary
  }
```

## Retrieval Pipeline

```mermaid
flowchart LR
  Claim["Atomic Claim"] --> Dense["Dense Retrieval<br/>Pinecone"]
  Claim --> BM25["BM25 Retrieval<br/>Elasticsearch"]
  Dense --> RRF["RRF Fusion"]
  BM25 --> RRF
  RRF --> Rerank["Cross-Encoder Rerank<br/>Top 20"]
  Rerank --> Diversity["Diversity Filter"]
  Diversity --> NLI["Optional Local NLI<br/>ENABLE_LOCAL_NLI"]
  NLI --> TopChunks["Top 6 Evidence Chunks"]
```

## Runtime Responsibilities

| Service | Responsibilities |
| --- | --- |
| `@veridex/shared` | Shared Mongoose models, env loader, Redis/BullMQ helpers |
| `client` | Auth screens, analysis workspace, dashboards, document manager, settings, share view |
| `api` | Auth, validation, ownership, atomic plan limits, SSE stream, queue enqueueing |
| `worker` | Ingestion finalization, verification orchestration, telemetry logs, dead letters |
| `ml` | Text processing, extraction, retrieval, verification, manipulation detection, scoring |
| `redis` | BullMQ queues, rate-limit store, 3-layer ML cache |
| `mongodb` | Durable product data, logs, and TTL refresh tokens |
| `pinecone / elasticsearch` | Evidence retrieval indexes |

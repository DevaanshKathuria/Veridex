# Design Decisions

## 1. MongoDB Over PostgreSQL

MongoDB is a natural fit for Veridex because the primary read path is “load one complete analysis report.” Claims are embedded subdocuments inside an `Analysis`, so a single `Analysis.findById()` returns verdicts, evidence, manipulation findings, and score breakdown with zero JOIN cost.

The claim schema is variable: numerical claims, temporal claims, identity claims, and causal claims carry different supporting fields. A document model handles this variation without sparse relational tables or excessive nullable columns.

MongoDB TTL indexes also fit the auth model. Refresh token expiry is handled automatically by a MongoDB TTL index on `RefreshToken.expiresAt` rather than a cron cleanup job.

## 2. Hybrid Retrieval Over Vector-Only

Vector-only search is strong for paraphrase and semantic similarity, but it can miss exact evidence anchors: entity names, dates, law names, company names, and statistics. BM25 catches those exact keyword matches.

Dense retrieval handles semantic matches such as “revenue” versus “sales” or “founded” versus “established.” BM25 handles precise anchors such as `383 billion`, `Berlin`, or `March 11, 2020`.

Veridex combines both with Reciprocal Rank Fusion (`k=60`). RRF is parameter-light, robust, and avoids overfitting score scales across Pinecone and Elasticsearch.

Offline deterministic `--fixture` ablation snapshot (see `evaluation/results/ablation_results.json`):

| Strategy | Recall@5 | MRR | nDCG@5 |
| --- | ---: | ---: | ---: |
| `dense_only` | 0.667 | 0.298 | 0.398 |
| `bm25_only` | 0.900 | 0.783 | 0.814 |
| `hybrid` | 1.000 | 0.867 | 0.914 |
| `hybrid_reranked` | 1.000 | 1.000 | 1.000 |

*(Note: `--fixture` mode exercises deterministic ranking fixtures for CI smoke testing; run `evaluation/ablation/run_ablation.py --live` against a seeded stack for real model benchmarks.)*

## 3. Cross-Encoder Reranking Over Bi-Encoder Only

Bi-encoders generate query and document embeddings independently. That is efficient, but it misses fine-grained interactions between a claim and a candidate evidence chunk.

A cross-encoder processes the `(claim, evidence)` pair jointly. It can distinguish a chunk that merely mentions the right entities from a chunk that actually supports or contradicts the claim.

The trade-off is latency: reranking requires O(N) forward passes. Veridex limits N to the top 20 fused candidates, making the relevance gain worth the cost.

## 4. Separate Python ML Service

The ML stack is Python-native. `sentence-transformers`, `spaCy`, `transformers`, `pdfplumber`, and Pinecone's Python SDK are much stronger in Python than Node.js.

Separating ML behind FastAPI also enables independent scaling. The API is I/O-bound and handles auth/orchestration; the ML service is CPU/GPU-bound and handles inference.

## 5. BullMQ Over Agenda

BullMQ is built around Redis and high-throughput job queues. It has first-class concurrency settings per queue, retry controls, and clean failure hooks that make dead-letter handling straightforward.

Agenda stores jobs in MongoDB and polls for work, adding polling load to the primary database.

## 6. HTTP Server-Sent Events (SSE) Over Socket.IO

Analysis progress is unidirectional (server → browser). Replacing `socket.io` + Redis pub/sub with standard HTTP SSE (`GET /api/events/stream`) plus internal worker→API HTTP notifications (`POST /internal/events`) removes WebSocket upgrade fragility behind reverse proxies while keeping real-time per-claim updates.

## 7. Known Limitations

- **Knowledge base staleness:** A scheduled news/fact-check ingestion job is needed in production to keep the KB current.
- **LLM verification cost:** Full live runs incur API token costs depending on claim count and provider pricing; Redis caching (`embedding`, `normalization`, `retrieval`) reduces repeat work.
- **English-only ingestion:** `langdetect` rejects non-English documents at ingestion time.
- **Opt-in local NLI:** `facebook/bart-large-mnli` is disabled by default (`ENABLE_LOCAL_NLI=false`) to keep container memory below 4 GB.

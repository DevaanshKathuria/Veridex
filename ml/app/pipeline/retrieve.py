from __future__ import annotations

import asyncio
import logging
import os
import time
from datetime import timedelta
from typing import Any

import numpy as np
from elasticsearch import AsyncElasticsearch
from pinecone import Pinecone
from pydantic import BaseModel, Field

from app.ai import (
    AI_API_KEY,
    EMBEDDING_DIMENSIONS,
    EMBEDDING_MODEL,
    EMBEDDING_PROVIDER,
    embed_text,
)
from app.cache import (
    get_embedding_cache,
    get_retrieval_cache,
    set_embedding_cache,
    set_retrieval_cache,
)
from app.nlp import get_dense_model, get_nli_pipeline, get_reranker, parse_iso_date

logger = logging.getLogger("veridex.ml.retrieve")

ELASTICSEARCH_URL = os.environ.get("ELASTICSEARCH_URL", "http://localhost:9200")
PINECONE_API_KEY = os.environ.get("PINECONE_API_KEY", "")
PINECONE_INDEX_NAME = os.environ.get("PINECONE_INDEX_NAME", "veridex-kb")
external_embeddings_enabled = bool(AI_API_KEY and EMBEDDING_PROVIDER in {"openai", "gemini"})

_es_client: AsyncElasticsearch | None = None
_pinecone_index: Any = None


def get_es_client() -> AsyncElasticsearch:
    global _es_client
    if _es_client is None:
        _es_client = AsyncElasticsearch([ELASTICSEARCH_URL])
    return _es_client


def get_pinecone_index() -> Any:
    global _pinecone_index
    if _pinecone_index is None and PINECONE_API_KEY and PINECONE_INDEX_NAME:
        pc = Pinecone(api_key=PINECONE_API_KEY)
        _pinecone_index = pc.Index(PINECONE_INDEX_NAME)
    return _pinecone_index


async def close_retrieval_clients() -> None:
    global _es_client
    if _es_client is not None:
        await _es_client.close()
        _es_client = None


class EvidenceChunkDTO(BaseModel):
    chunkId: str
    chunkText: str
    source: str
    sourceType: str
    sourceUrl: str
    reliabilityTier: int
    publicationDate: str | None
    denseScore: float
    bm25Score: float
    rrfScore: float
    rerankerScore: float
    nliStance: str
    nliConfidence: float
    highlightSpans: list[dict[str, int]] = Field(default_factory=list)


class ClaimRetrievalStats(BaseModel):
    denseResults: int = 0
    bm25Results: int = 0
    fusedResults: int = 0
    rerankedResults: int = 0
    rerankerLatencyMs: float = 0.0
    cacheHit: bool = False
    latencyMs: float = 0.0


class RetrieveRequest(BaseModel):
    claims: list[dict[str, Any]]
    strategy: str = "hybrid_reranked"
    claimDate: str | None = None
    windowDays: int = 365


class RetrieveResponse(BaseModel):
    evidenceMap: dict[str, list[EvidenceChunkDTO]]
    claimStats: dict[str, ClaimRetrievalStats] = Field(default_factory=dict)
    latencyMs: float
    strategyUsed: str


def _build_pinecone_filter(claim: dict[str, Any], req: RetrieveRequest) -> dict[str, Any]:
    filter_dict: dict[str, Any] = {"language": {"$eq": "en"}}
    normalized_date = claim.get("temporalContext", {}).get("normalizedDate") or req.claimDate
    parsed = parse_iso_date(normalized_date)
    if not parsed:
        return filter_dict

    start_date = (parsed - timedelta(days=req.windowDays)).date().isoformat()
    end_date = (parsed + timedelta(days=req.windowDays)).date().isoformat()
    filter_dict["publicationDate"] = {"$gte": start_date, "$lte": end_date}
    return filter_dict


async def _encode_text(text: str, task_type: str = "RETRIEVAL_QUERY") -> list[float]:
    embedding_model_key = (
        f"{EMBEDDING_PROVIDER}:{EMBEDDING_MODEL}:{EMBEDDING_DIMENSIONS}"
        if external_embeddings_enabled
        else "sentence-transformers:all-MiniLM-L6-v2:384"
    )
    cached = await get_embedding_cache(text, embedding_model_key)
    if cached:
        return cached

    if external_embeddings_enabled:
        encoded = await asyncio.to_thread(embed_text, text, task_type)
        if encoded is None:
            return []
    else:
        model = get_dense_model()
        if model is None:
            return []
        vector = await asyncio.to_thread(model.encode, text)
        encoded = vector.tolist() if hasattr(vector, "tolist") else list(vector)

    await set_embedding_cache(text, encoded, embedding_model_key)
    return encoded


async def _pinecone_query(claim_text: str, claim: dict[str, Any], req: RetrieveRequest) -> list[dict[str, Any]]:
    index = get_pinecone_index()
    if index is None:
        return []

    embedding = await _encode_text(claim_text, "RETRIEVAL_QUERY")
    if not embedding:
        return []

    filter_dict = {}
    if claim.get("temporalContext", {}).get("normalizedDate") and req.strategy != "dense_only":
        filter_dict = _build_pinecone_filter(claim, req)

    try:
        results = await asyncio.to_thread(
            index.query,
            vector=embedding,
            top_k=15,
            include_metadata=True,
            filter=filter_dict or None,
            namespace="kb-v1",
        )
    except Exception as exc:
        logger.warning("Pinecone query failed: %s", exc)
        return []

    dense_results: list[dict[str, Any]] = []
    for i, match in enumerate(getattr(results, "matches", []) or []):
        metadata = getattr(match, "metadata", {}) or {}
        dense_results.append(
            {
                "chunkId": getattr(match, "id", ""),
                "chunkText": metadata.get("chunkText", ""),
                "source": metadata.get("source", ""),
                "sourceType": metadata.get("sourceType", ""),
                "sourceUrl": metadata.get("sourceUrl", ""),
                "reliabilityTier": int(metadata.get("reliabilityTier", 4)),
                "publicationDate": metadata.get("publicationDate") or None,
                "denseScore": float(getattr(match, "score", 0.0) or 0.0),
                "bm25Score": 0.0,
                "rank": i + 1,
            }
        )
    return dense_results


async def _bm25_query(claim_text: str, claim: dict[str, Any]) -> list[dict[str, Any]]:
    es_query: dict[str, Any] = {
        "query": {
            "bool": {
                "must": [{"multi_match": {"query": claim_text, "fields": ["chunkText"]}}],
                "filter": [{"term": {"language": "en"}}],
            }
        },
        "size": 15,
    }

    entities = claim.get("entities", [])
    if entities:
        entity_texts = [entity["text"] for entity in entities[:3] if entity.get("text")]
        if entity_texts:
            es_query["query"]["bool"]["should"] = [{"match": {"chunkText": entity_text}} for entity_text in entity_texts]
            es_query["query"]["bool"]["minimum_should_match"] = 0

    try:
        es = get_es_client()
        es_results = await es.search(index="veridex-evidence", body=es_query)
    except Exception as exc:
        logger.warning("Elasticsearch BM25 query failed: %s", exc)
        return []

    bm25_results: list[dict[str, Any]] = []
    for i, hit in enumerate(es_results.get("hits", {}).get("hits", [])):
        source = hit.get("_source", {})
        bm25_results.append(
            {
                "chunkId": hit.get("_id", ""),
                "chunkText": source.get("chunkText", ""),
                "source": source.get("source", ""),
                "sourceType": source.get("sourceType", ""),
                "sourceUrl": source.get("sourceUrl", ""),
                "reliabilityTier": int(source.get("reliabilityTier", 4)),
                "publicationDate": source.get("publicationDate") or None,
                "denseScore": 0.0,
                "bm25Score": float(hit.get("_score", 0.0) or 0.0),
                "rank": i + 1,
            }
        )
    return bm25_results


def _fuse_results(
    dense_results: list[dict[str, Any]], bm25_results: list[dict[str, Any]], strategy: str
) -> list[dict[str, Any]]:
    if strategy not in {"hybrid", "hybrid_reranked"}:
        return (dense_results if strategy == "dense_only" else bm25_results)[:20]

    all_chunks: dict[str, dict[str, Any]] = {}
    k = 60
    for chunk in dense_results:
        chunk_id = chunk["chunkId"]
        if chunk_id not in all_chunks:
            all_chunks[chunk_id] = {**chunk, "rrfScore": 0.0}
        all_chunks[chunk_id]["rrfScore"] += 1.0 / (k + chunk["rank"])

    for chunk in bm25_results:
        chunk_id = chunk["chunkId"]
        if chunk_id not in all_chunks:
            all_chunks[chunk_id] = {**chunk, "rrfScore": 0.0}
        else:
            all_chunks[chunk_id].update(
                {
                    "bm25Score": chunk["bm25Score"],
                    "sourceType": all_chunks[chunk_id].get("sourceType") or chunk["sourceType"],
                    "sourceUrl": all_chunks[chunk_id].get("sourceUrl") or chunk["sourceUrl"],
                    "publicationDate": all_chunks[chunk_id].get("publicationDate") or chunk["publicationDate"],
                }
            )
        all_chunks[chunk_id]["rrfScore"] += 1.0 / (k + chunk["rank"])

    return sorted(all_chunks.values(), key=lambda item: item["rrfScore"], reverse=True)[:20]


async def _rerank_chunks(claim_text: str, chunks: list[dict[str, Any]], strategy: str) -> tuple[list[dict[str, Any]], float]:
    rerank_start = time.perf_counter()
    active_reranker = get_reranker() if strategy == "hybrid_reranked" and chunks else None
    if active_reranker is not None:
        pairs = [(claim_text, chunk["chunkText"]) for chunk in chunks]
        try:
            scores = await asyncio.to_thread(active_reranker.predict, pairs)
        except Exception:
            scores = [chunk.get("rrfScore") or chunk.get("denseScore") or chunk.get("bm25Score", 0.0) for chunk in chunks]

        for index, chunk in enumerate(chunks):
            chunk["rerankerScore"] = float(scores[index])
        chunks.sort(key=lambda item: item["rerankerScore"], reverse=True)
        return chunks, (time.perf_counter() - rerank_start) * 1000

    for chunk in chunks:
        chunk["rerankerScore"] = float(chunk.get("denseScore") or chunk.get("bm25Score") or chunk.get("rrfScore", 0.0))
    return chunks, (time.perf_counter() - rerank_start) * 1000


async def _diversify_chunks(chunks: list[dict[str, Any]]) -> list[dict[str, Any]]:
    if not chunks:
        return []

    active_dense_model = None if external_embeddings_enabled else get_dense_model()
    if not external_embeddings_enabled and active_dense_model is None:
        return chunks[:6]

    selected: list[dict[str, Any]] = []
    selected_embeddings: list[np.ndarray] = []

    for chunk in chunks:
        try:
            if external_embeddings_enabled:
                raw_vec = await _encode_text(chunk["chunkText"], "RETRIEVAL_DOCUMENT")
                if not raw_vec:
                    raise ValueError("Empty embedding")
            else:
                raw_vec = await asyncio.to_thread(active_dense_model.encode, chunk["chunkText"])
        except Exception:
            selected.append(chunk)
            if len(selected) == 6:
                break
            continue

        emb = np.array(raw_vec, dtype=np.float32)
        too_similar = False
        for selected_embedding in selected_embeddings:
            denominator = float(np.linalg.norm(emb) * np.linalg.norm(selected_embedding))
            if denominator == 0:
                continue
            cosine_similarity = float(np.dot(emb, selected_embedding) / denominator)
            if cosine_similarity > 0.85:
                too_similar = True
                break

        if not too_similar:
            selected.append(chunk)
            selected_embeddings.append(emb)
        if len(selected) == 6:
            break

    return selected


async def _apply_nli(claim_text: str, chunks: list[dict[str, Any]]) -> list[dict[str, Any]]:
    if not chunks:
        return chunks

    active_nli_pipeline = get_nli_pipeline()
    if active_nli_pipeline is None:
        for chunk in chunks:
            chunk["nliStance"] = "neutral"
            chunk["nliConfidence"] = 0.0
            chunk["highlightSpans"] = []
        return chunks

    for chunk in chunks:
        try:
            result = await asyncio.to_thread(
                active_nli_pipeline,
                chunk["chunkText"],
                candidate_labels=["entailment", "contradiction", "neutral"],
                hypothesis_template="This evidence {} the claim: " + claim_text,
            )
            labels = result.get("labels", [])
            scores = result.get("scores", [])
            label_scores = dict(zip(labels, scores))
            top_label = labels[0] if labels else "neutral"
            chunk["nliStance"] = top_label
            chunk["nliConfidence"] = float(label_scores.get(top_label, 0.0))
        except Exception:
            chunk["nliStance"] = "neutral"
            chunk["nliConfidence"] = 0.0
        chunk["highlightSpans"] = []

    return chunks


async def retrieve_evidence(req: RetrieveRequest) -> RetrieveResponse:
    async def retrieve_for_claim(claim: dict[str, Any]) -> tuple[str, list[EvidenceChunkDTO], ClaimRetrievalStats]:
        claim_start = time.perf_counter()
        claim_id = str(claim["claimId"])
        claim_text = str(claim.get("normalizedClaim") or claim.get("claimText") or "")
        date_scope = claim.get("temporalContext", {}).get("normalizedDate") or req.claimDate or "none"

        retrieval_cache_key = (
            f"{req.strategy}:{EMBEDDING_PROVIDER}:{EMBEDDING_MODEL}:{EMBEDDING_DIMENSIONS}:"
            f"nli={os.environ.get('ENABLE_LOCAL_NLI', 'false').lower()}:date={date_scope}:win={req.windowDays}"
        )
        cached = await get_retrieval_cache(claim_text, retrieval_cache_key)
        if cached is not None:
            chunks = [EvidenceChunkDTO(**chunk) for chunk in cached]
            return (
                claim_id,
                chunks,
                ClaimRetrievalStats(
                    rerankedResults=len(chunks),
                    cacheHit=True,
                    latencyMs=(time.perf_counter() - claim_start) * 1000,
                ),
            )

        run_dense = req.strategy in {"dense_only", "hybrid", "hybrid_reranked"}
        run_bm25 = req.strategy in {"bm25_only", "hybrid", "hybrid_reranked"}

        dense_task = _pinecone_query(claim_text, claim, req) if run_dense else asyncio.sleep(0, result=[])
        bm25_task = _bm25_query(claim_text, claim) if run_bm25 else asyncio.sleep(0, result=[])
        dense_results, bm25_results = await asyncio.gather(dense_task, bm25_task)

        fused = _fuse_results(dense_results, bm25_results, req.strategy)
        reranked, reranker_ms = await _rerank_chunks(claim_text, fused, req.strategy)
        selected = await _diversify_chunks(reranked)
        selected = await _apply_nli(claim_text, selected)

        evidence_chunks = [
            EvidenceChunkDTO(
                **{
                    **chunk,
                    "rrfScore": float(chunk.get("rrfScore", 0.0)),
                    "highlightSpans": chunk.get("highlightSpans", []),
                }
            )
            for chunk in selected
        ]
        await set_retrieval_cache(claim_text, retrieval_cache_key, [chunk.model_dump() for chunk in evidence_chunks])
        return (
            claim_id,
            evidence_chunks,
            ClaimRetrievalStats(
                denseResults=len(dense_results),
                bm25Results=len(bm25_results),
                fusedResults=len(fused),
                rerankedResults=len(evidence_chunks),
                rerankerLatencyMs=reranker_ms,
                cacheHit=False,
                latencyMs=(time.perf_counter() - claim_start) * 1000,
            ),
        )

    start = time.perf_counter()
    results = await asyncio.gather(*[retrieve_for_claim(claim) for claim in req.claims])
    evidence_map = {claim_id: chunks for claim_id, chunks, _stats in results}
    claim_stats = {claim_id: stats for claim_id, _chunks, stats in results}
    return RetrieveResponse(
        evidenceMap=evidence_map,
        claimStats=claim_stats,
        latencyMs=(time.perf_counter() - start) * 1000,
        strategyUsed=req.strategy,
    )

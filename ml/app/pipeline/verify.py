import asyncio
import re
import time
from typing import Any

from pydantic import BaseModel

from app.ai import call_llm_json
from app.pipeline.numerical import compare_numerical_claims, extract_numerical_values
from app.pipeline.temporal import apply_temporal_reasoning

TIER_WEIGHTS = {1: 1.0, 2: 0.8, 3: 0.6, 4: 0.3}


class VerdictDTO(BaseModel):
    claimId: str
    verdict: str
    confidence: int
    reasoning: str
    supportingChunkIds: list[str]
    contradictingChunkIds: list[str]
    evidenceSufficiency: str
    stanceBreakdown: dict[str, float]
    calibrationOverrideApplied: bool = False
    supportScore: float
    contradictionScore: float
    sufficiencyScore: float
    temporalVerdict: str | None = None
    temporalReasoning: str | None = None
    numericalConsistencyScore: float | None = None


class VerifyRequest(BaseModel):
    claims: list[dict[str, Any]]
    evidenceMap: dict[str, list[dict[str, Any]]]


class VerifyResponse(BaseModel):
    verdicts: list[VerdictDTO]
    latencyMs: float
    tokensUsed: int = 0


def _chunk_reference_to_chunk_id(reference: str, evidence: list[dict[str, Any]]) -> str | None:
    reference = reference.strip()
    direct_match = next((chunk["chunkId"] for chunk in evidence if chunk["chunkId"] == reference), None)
    if direct_match:
        return direct_match

    match = re.search(r"CHUNK\s+(\d+)", reference, re.IGNORECASE)
    if not match:
        return None

    index = int(match.group(1)) - 1
    if 0 <= index < len(evidence):
        return evidence[index]["chunkId"]
    return None


def _nli_fallback(evidence: list[dict[str, Any]]) -> dict[str, Any]:
    if not evidence:
        return {
            "verdict": "UNSUPPORTED",
            "confidence": 20,
            "reasoning": "No evidence was retrieved for this claim.",
            "supportingChunkIds": [],
            "contradictingChunkIds": [],
            "evidenceSufficiency": "low",
        }

    entailments = [chunk for chunk in evidence if chunk.get("nliStance") == "entailment"]
    contradictions = [chunk for chunk in evidence if chunk.get("nliStance") == "contradiction"]
    if entailments and contradictions:
        verdict = "DISPUTED"
    elif contradictions:
        verdict = "FALSE"
    elif entailments:
        verdict = "VERIFIED"
    else:
        verdict = "INSUFFICIENT_EVIDENCE"
    return {
        "verdict": verdict,
        "confidence": 65,
        "reasoning": "Fallback verdict derived from retrieved evidence because LLM verification was unavailable.",
        "supportingChunkIds": [chunk["chunkId"] for chunk in entailments[:3]],
        "contradictingChunkIds": [chunk["chunkId"] for chunk in contradictions[:3]],
        "evidenceSufficiency": "medium" if len(evidence) >= 3 else "low",
    }


async def _call_gpt_verifier(claim_text: str, evidence: list[dict[str, Any]]) -> tuple[dict[str, Any], int]:
    evidence_context = "\n\n".join(
        [
            f"[CHUNK {index + 1}] Source: {chunk['source']} (Tier {chunk['reliabilityTier']}, {chunk.get('publicationDate', 'unknown date')})\n{chunk['chunkText']}"
            for index, chunk in enumerate(evidence[:6])
        ]
    )

    payload, tokens = await call_llm_json(
        """You are a rigorous fact-checker with access to provided evidence only.
Rules:
- Base your verdict ONLY on the provided evidence chunks. Never fabricate sources.
- VERIFIED: evidence clearly supports the claim
- DISPUTED: evidence partially supports and partially contradicts
- FALSE: evidence clearly contradicts the claim
- UNSUPPORTED: no relevant evidence found (evidence exists but is irrelevant)
- INSUFFICIENT_EVIDENCE: too little evidence to make a determination
- Distinguish FALSE from UNSUPPORTED carefully.
Return JSON: { verdict, confidence (0-100), reasoning (2-3 sentences citing specific chunks by number),
supportingChunkIds (list of "CHUNK N" strings), contradictingChunkIds, evidenceSufficiency ("high"|"medium"|"low") }""",
        f"CLAIM: {claim_text}\n\nEVIDENCE:\n{evidence_context}",
        max_tokens=500,
    )
    if payload is None:
        return _nli_fallback(evidence), tokens
    return payload, tokens


async def verify_claims(req: VerifyRequest) -> VerifyResponse:
    async def verify_one(claim: dict[str, Any], semaphore: asyncio.Semaphore) -> tuple[VerdictDTO, int]:
        async with semaphore:
            claim_id = claim["claimId"]
            claim_text = claim.get("normalizedClaim") or claim.get("claimText") or ""
            evidence = req.evidenceMap.get(claim_id, [])

            supporting = [chunk for chunk in evidence if chunk.get("nliStance") == "entailment"]
            contradicting = [chunk for chunk in evidence if chunk.get("nliStance") == "contradiction"]
            nli_available = any(float(chunk.get("nliConfidence", 0.0)) > 0 for chunk in evidence)

            support_score = sum(
                float(chunk.get("nliConfidence", 0.0)) * TIER_WEIGHTS.get(int(chunk.get("reliabilityTier", 4)), 0.3)
                for chunk in supporting
            ) / max(len(supporting), 1)
            contradiction_score = sum(
                float(chunk.get("nliConfidence", 0.0)) * TIER_WEIGHTS.get(int(chunk.get("reliabilityTier", 4)), 0.3)
                for chunk in contradicting
            ) / max(len(contradicting), 1)
            if nli_available:
                sufficiency_score = min(len([chunk for chunk in evidence if chunk.get("nliStance") != "neutral"]) / 3, 1.0)
            else:
                sufficiency_score = min(len(evidence) / 3, 1.0)

            neutral_score = max(0.0, 1 - support_score - contradiction_score)
            stance_breakdown = {
                "entailment": support_score,
                "contradiction": contradiction_score,
                "neutral": neutral_score,
            }

            result, tokens = await _call_gpt_verifier(claim_text, evidence)
            verdict = str(result.get("verdict", "INSUFFICIENT_EVIDENCE"))
            calibration_override = False

            if nli_available and verdict == "VERIFIED" and contradiction_score > 0.6:
                verdict = "DISPUTED"
                calibration_override = True
            elif nli_available and verdict == "FALSE" and support_score > 0.7:
                verdict = "DISPUTED"
                calibration_override = True
            elif nli_available and sufficiency_score < 0.3 and verdict not in {"UNSUPPORTED", "INSUFFICIENT_EVIDENCE"}:
                verdict = "INSUFFICIENT_EVIDENCE"
                calibration_override = True

            supporting_ids = []
            for chunk_ref in result.get("supportingChunkIds", []):
                chunk_id = _chunk_reference_to_chunk_id(str(chunk_ref), evidence)
                if chunk_id:
                    supporting_ids.append(chunk_id)

            contradicting_ids = []
            for chunk_ref in result.get("contradictingChunkIds", []):
                chunk_id = _chunk_reference_to_chunk_id(str(chunk_ref), evidence)
                if chunk_id:
                    contradicting_ids.append(chunk_id)

            temporal_result = await apply_temporal_reasoning(claim, {"verdict": verdict}, evidence)
            claim_numerical_values = claim.get("numericalValues") or extract_numerical_values(str(claim.get("claimText", "")))
            evidence_numerical_values = []
            for chunk in evidence:
                evidence_numerical_values.extend(extract_numerical_values(chunk.get("chunkText", "")))
            numerical_result = compare_numerical_claims(claim_numerical_values, evidence_numerical_values)

            return (
                VerdictDTO(
                    claimId=claim_id,
                    verdict=verdict,
                    confidence=int(result.get("confidence", 0)),
                    reasoning=str(result.get("reasoning", "")),
                    supportingChunkIds=list(dict.fromkeys(supporting_ids)),
                    contradictingChunkIds=list(dict.fromkeys(contradicting_ids)),
                    evidenceSufficiency=str(result.get("evidenceSufficiency", "low")),
                    stanceBreakdown=stance_breakdown,
                    calibrationOverrideApplied=calibration_override,
                    supportScore=support_score,
                    contradictionScore=contradiction_score,
                    sufficiencyScore=sufficiency_score,
                    temporalVerdict=temporal_result.get("temporalVerdict"),
                    temporalReasoning=temporal_result.get("temporalReasoning"),
                    numericalConsistencyScore=(
                        float(numerical_result["numericalConsistencyScore"])
                        if numerical_result.get("hasNumericalClaim")
                        else None
                    ),
                ),
                tokens,
            )

    semaphore = asyncio.Semaphore(3)
    start = time.perf_counter()
    results = await asyncio.gather(*[verify_one(claim, semaphore) for claim in req.claims])
    verdicts = [dto for dto, _tokens in results]
    total_tokens = sum(tokens for _dto, tokens in results)
    return VerifyResponse(
        verdicts=verdicts,
        latencyMs=(time.perf_counter() - start) * 1000,
        tokensUsed=total_tokens,
    )

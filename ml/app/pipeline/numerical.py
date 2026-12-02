import re
from typing import Any


PERCENT_PATTERN = re.compile(r"(\d[\d,]*\.?\d*)\s*%")
CURRENCY_PATTERN = re.compile(r"\$(\d[\d,]*\.?\d*)\s*(billion|million|thousand)?", re.IGNORECASE)
COUNT_PATTERN = re.compile(r"(\d[\d,]*\.?\d*)\s*(million|billion|thousand)\s+(people|units|jobs)", re.IGNORECASE)
PLAIN_NUMBER_PATTERN = re.compile(r"\b(\d[\d,]*\.?\d*)\b")

SCALE_MAP = {
    "thousand": 1_000,
    "million": 1_000_000,
    "billion": 1_000_000_000,
}


def _extract_context(text: str, start: int, end: int) -> str:
    window_start = max(0, start - 20)
    window_end = min(len(text), end + 20)
    return text[window_start:window_end].lower()


def _normalize_scaled_value(value: float, scale: str | None) -> float:
    if not scale:
        return value
    return value * SCALE_MAP.get(scale.lower(), 1)


def _overlaps(span: tuple[int, int], covered: list[tuple[int, int]]) -> bool:
    return any(span[0] < end and start < span[1] for start, end in covered)


def extract_numerical_values(text: str) -> list[dict[str, Any]]:
    values: list[dict[str, Any]] = []
    covered_spans: list[tuple[int, int]] = []

    for match in PERCENT_PATTERN.finditer(text):
        covered_spans.append((match.start(), match.end()))
        values.append(
            {
                "value": float(match.group(1).replace(",", "")),
                "unit": "%",
                "rawText": match.group(0),
                "context": _extract_context(text, match.start(), match.end()),
            }
        )

    for match in CURRENCY_PATTERN.finditer(text):
        covered_spans.append((match.start(), match.end()))
        base_value = _normalize_scaled_value(float(match.group(1).replace(",", "")), match.group(2))
        values.append(
            {
                "value": base_value,
                "unit": "USD",
                "rawText": match.group(0),
                "context": _extract_context(text, match.start(), match.end()),
            }
        )

    for match in COUNT_PATTERN.finditer(text):
        span = (match.start(), match.end())
        if _overlaps(span, covered_spans):
            continue
        covered_spans.append(span)
        base_value = _normalize_scaled_value(float(match.group(1).replace(",", "")), match.group(2))
        values.append(
            {
                "value": base_value,
                "unit": match.group(3).lower(),
                "rawText": match.group(0),
                "context": _extract_context(text, match.start(), match.end()),
            }
        )

    for match in PLAIN_NUMBER_PATTERN.finditer(text):
        span = (match.start(), match.end())
        if _overlaps(span, covered_spans):
            continue
        raw_text = match.group(0)
        values.append(
            {
                "value": float(raw_text.replace(",", "")),
                "unit": "",
                "rawText": raw_text,
                "context": _extract_context(text, match.start(), match.end()),
            }
        )

    return values


def compare_numerical_claims(claim_values: list[dict[str, Any]], evidence_values: list[dict[str, Any]]) -> dict[str, Any]:
    if not claim_values:
        return {
            "hasNumericalClaim": False,
            "numericalConsistencyScore": 0.0,
            "numericalMatches": [],
        }

    matches: list[dict[str, Any]] = []
    scores: list[float] = []

    for claim_value in claim_values:
        best_match: dict[str, Any] | None = None
        best_score = 0.0
        claim_number = float(claim_value["value"])
        claim_unit = str(claim_value.get("unit") or "").lower()

        for evidence_value in evidence_values:
            evidence_number = float(evidence_value["value"])
            evidence_unit = str(evidence_value.get("unit") or "").lower()
            exact_match = abs(claim_number - evidence_number) < 1e-6
            fuzzy_match = abs(claim_number - evidence_number) / max(abs(evidence_number), 1e-6) < 0.05
            claim_context = str(claim_value.get("context", ""))
            evidence_context = str(evidence_value.get("context", ""))
            directional_match = (
                ("increased" in claim_context and "increased" in evidence_context)
                or ("decreased" in claim_context and "decreased" in evidence_context)
            )
            incompatible_units = bool(claim_unit and evidence_unit and claim_unit != evidence_unit)

            if (exact_match or fuzzy_match) and incompatible_units:
                score = 0.2
                match_type = "unit_ambiguity"
            elif exact_match:
                score = 1.0
                match_type = "exact"
            elif fuzzy_match:
                score = 0.8
                match_type = "fuzzy"
            elif directional_match:
                score = 0.5
                match_type = "directional"
            else:
                score = 0.0
                match_type = "none"

            if score > best_score:
                best_score = score
                best_match = {
                    "claimValue": claim_value,
                    "evidenceValue": evidence_value,
                    "matchType": match_type,
                    "withinTolerance": match_type in {"exact", "fuzzy"},
                }

        matches.append(
            best_match
            or {
                "claimValue": claim_value,
                "evidenceValue": None,
                "matchType": "none",
                "withinTolerance": False,
            }
        )
        scores.append(best_score)

    consistency_score = sum(scores) / len(scores) if scores else 0.0
    return {
        "hasNumericalClaim": True,
        "numericalConsistencyScore": consistency_score,
        "numericalMatches": matches,
    }

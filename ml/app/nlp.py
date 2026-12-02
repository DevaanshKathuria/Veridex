from __future__ import annotations

import json
import logging
import os
import re
from datetime import datetime, timezone
from typing import Any, TYPE_CHECKING

import spacy

if TYPE_CHECKING:
    from sentence_transformers import CrossEncoder, SentenceTransformer

logger = logging.getLogger("veridex.ml.nlp")

_nlp: Any = None
_dense_model: "SentenceTransformer | None" = None
_reranker: "CrossEncoder | None" = None
_nli_pipeline: Any = None
_dense_loaded = False
_reranker_loaded = False
_nli_loaded = False


def get_nlp() -> Any:
    """Return a single shared spaCy pipeline instance across all ML stages."""
    global _nlp
    if _nlp is None:
        try:
            _nlp = spacy.load("en_core_web_sm")
        except OSError:
            _nlp = spacy.blank("en")
        if "sentencizer" not in _nlp.pipe_names:
            _nlp.add_pipe("sentencizer")
    return _nlp


def get_dense_model() -> "SentenceTransformer | None":
    global _dense_model, _dense_loaded
    if not _dense_loaded:
        try:
            from sentence_transformers import SentenceTransformer

            _dense_model = SentenceTransformer("all-MiniLM-L6-v2")
        except Exception as exc:
            logger.warning("Failed to load all-MiniLM-L6-v2: %s", exc)
            _dense_model = None
        _dense_loaded = True
    return _dense_model


def get_reranker() -> "CrossEncoder | None":
    global _reranker, _reranker_loaded
    if not _reranker_loaded:
        try:
            from sentence_transformers import CrossEncoder

            _reranker = CrossEncoder("cross-encoder/ms-marco-MiniLM-L-6-v2")
        except Exception as exc:
            logger.warning("Failed to load cross-encoder reranker: %s", exc)
            _reranker = None
        _reranker_loaded = True
    return _reranker


def get_nli_pipeline() -> Any:
    global _nli_pipeline, _nli_loaded
    if not _nli_loaded:
        # BART-MNLI is large and opt-in for memory-constrained environments.
        if os.environ.get("ENABLE_LOCAL_NLI", "false").lower() in {"1", "true", "yes"}:
            try:
                from transformers import pipeline as hf_pipeline

                _nli_pipeline = hf_pipeline("zero-shot-classification", model="facebook/bart-large-mnli")
            except Exception as exc:
                logger.warning("Failed to load BART-MNLI pipeline: %s", exc)
                _nli_pipeline = None
        _nli_loaded = True
    return _nli_pipeline


def clean_json_payload(payload: str | None) -> dict[str, Any]:
    if not payload:
        return {}
    stripped = payload.strip()
    if stripped.startswith("```"):
        stripped = re.sub(r"^```(?:json)?\s*", "", stripped)
        stripped = re.sub(r"\s*```$", "", stripped)
    return json.loads(stripped or "{}")


def parse_iso_date(value: str | None) -> datetime | None:
    if not value:
        return None
    normalized = value.replace("Z", "+00:00")
    try:
        parsed = datetime.fromisoformat(normalized)
    except ValueError:
        return None
    if parsed.tzinfo is None:
        return parsed.replace(tzinfo=timezone.utc)
    return parsed

import asyncio
import json
import logging
import os
import time
from typing import Any

import httpx
import numpy as np
from openai import OpenAI

from app.nlp import clean_json_payload

logger = logging.getLogger("veridex.ml.ai")

AI_API_KEY = os.environ.get("AI_API_KEY") or os.environ.get("OPENAI_API_KEY", "")
AI_BASE_URL = os.environ.get("AI_BASE_URL") or os.environ.get("OPENAI_BASE_URL", "")
CHAT_MODEL = os.environ.get("CHAT_MODEL", "gpt-4o")
EMBEDDING_PROVIDER = os.environ.get("EMBEDDING_PROVIDER", "openai").lower()
EMBEDDING_MODEL = os.environ.get("EMBEDDING_MODEL", "text-embedding-3-small")
EMBEDDING_DIMENSIONS = int(os.environ.get("EMBEDDING_DIMENSIONS", "384"))


def create_ai_client() -> OpenAI | None:
    if not AI_API_KEY:
        return None

    options: dict[str, str] = {"api_key": AI_API_KEY}
    if AI_BASE_URL:
        options["base_url"] = AI_BASE_URL
    return OpenAI(**options)


_shared_client: OpenAI | None = create_ai_client()


def get_ai_client() -> OpenAI | None:
    return _shared_client


async def call_llm_json(
    system_prompt: str,
    user_prompt: str,
    max_tokens: int | None = None,
) -> tuple[dict[str, Any] | None, int]:
    """Call the configured chat model in JSON mode and return (payload, tokens_used)."""
    if not AI_API_KEY or _shared_client is None:
        return None, 0

    kwargs: dict[str, Any] = {
        "model": CHAT_MODEL,
        "response_format": {"type": "json_object"},
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_prompt},
        ],
    }
    if max_tokens is not None:
        kwargs["max_tokens"] = max_tokens

    try:
        response = await asyncio.to_thread(_shared_client.chat.completions.create, **kwargs)
    except Exception as exc:
        logger.warning("LLM JSON call failed: %s", exc)
        return None, 0

    tokens = int(getattr(getattr(response, "usage", None), "total_tokens", 0) or 0)
    content = response.choices[0].message.content if response.choices else None
    if not content:
        return None, tokens

    try:
        return clean_json_payload(content), tokens
    except json.JSONDecodeError as exc:
        logger.warning("Failed to parse LLM JSON output: %s", exc)
        return None, tokens


async def call_llm_text(
    system_prompt: str,
    user_prompt: str,
    max_tokens: int = 120,
) -> tuple[str | None, int]:
    if not AI_API_KEY or _shared_client is None:
        return None, 0

    try:
        response = await asyncio.to_thread(
            _shared_client.chat.completions.create,
            model=CHAT_MODEL,
            messages=[
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_prompt},
            ],
            max_tokens=max_tokens,
        )
    except Exception as exc:
        logger.warning("LLM text call failed: %s", exc)
        return None, 0

    tokens = int(getattr(getattr(response, "usage", None), "total_tokens", 0) or 0)
    content = response.choices[0].message.content if response.choices else None
    return (content.strip() if content else None), tokens


def embed_text(text: str, task_type: str = "RETRIEVAL_QUERY") -> list[float] | None:
    if not AI_API_KEY:
        return None

    if EMBEDDING_PROVIDER == "gemini":
        model = EMBEDDING_MODEL.removeprefix("models/")
        response: httpx.Response | None = None
        for attempt in range(5):
            response = httpx.post(
                f"https://generativelanguage.googleapis.com/v1beta/models/{model}:embedContent",
                headers={"x-goog-api-key": AI_API_KEY},
                json={
                    "model": f"models/{model}",
                    "content": {"parts": [{"text": text}]},
                    "taskType": task_type,
                    "outputDimensionality": EMBEDDING_DIMENSIONS,
                },
                timeout=30.0,
            )
            if response.status_code != 429 and response.status_code < 500:
                break
            retry_after = float(response.headers.get("retry-after", 0) or 0)
            time.sleep(retry_after or min(2**attempt, 16))

        if response is None:
            return None
        response.raise_for_status()
        values = response.json()["embedding"]["values"]

        # gemini-embedding-001 needs manual normalization when truncated below
        # its native 3072 dimensions.
        vector = np.asarray(values, dtype=float)
        norm = float(np.linalg.norm(vector))
        if norm:
            vector /= norm
        return vector.tolist()

    if _shared_client is None:
        return None
    response = _shared_client.embeddings.create(
        model=EMBEDDING_MODEL,
        input=text,
        dimensions=EMBEDDING_DIMENSIONS,
    )
    return list(response.data[0].embedding)

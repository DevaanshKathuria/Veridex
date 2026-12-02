# Veridex Evaluation Report

> **Important:** The metrics recorded in `evaluation/results/*.json` were generated in **offline `--fixture` mode** (deterministic CI smoke tests without invoking paid LLM APIs or live Pinecone/Elasticsearch indexes). To measure real pipeline performance, start the full stack, seed the knowledge base, and re-run every script with `--live`.

## Dataset construction

| Dataset | Size | Coverage |
| --- | ---: | --- |
| Claim extraction | 50 sentences | 20 factual, 10 compound, 10 opinion/rhetorical, 10 mixed factual/opinion |
| Retrieval | 30 claims | 6 geographic, 8 statistics, 6 historical, 6 scientific, 4 company identity |
| Verification | 40 claims | 10 VERIFIED, 8 FALSE, 8 DISPUTED, 7 UNSUPPORTED, 7 INSUFFICIENT_EVIDENCE |
| Manipulation | 20 passages | Emotional language, sensational framing, certainty inflation, false dilemma, fear appeal, missing context, ad hominem |

## Latest Offline `--fixture` Results

### Claim extraction (`eval_extraction.py --fixture`)

- Factual classification accuracy: **0.960**
- Precision: **0.481** | Recall: **0.500** | F1: **0.490**

### Retrieval ablation (`eval_retrieval.py --fixture` / `run_ablation.py --fixture`)

| Strategy | Recall@5 | MRR | nDCG@5 |
| --- | ---: | ---: | ---: |
| `dense_only` | 0.667 | 0.298 | 0.398 |
| `bm25_only` | 0.900 | 0.783 | 0.814 |
| `hybrid` | 1.000 | 0.867 | 0.914 |
| `hybrid_reranked` | 1.000 | 1.000 | 1.000 |

### Verification (`eval_verification.py --fixture`)

- Heuristic fixture accuracy: **0.400** | Macro F1: **0.322**

### Manipulation (`eval_manipulation.py --fixture`)

- Fixture detector achieves **1.000** F1 on `certainty_inflation`, `emotional_language`, `false_dilemma`, `fear_appeal`, `missing_context`, `sensational_framing`, and **0.000** on `ad_hominem` (fixture lacks spaCy NER).

### Latency (`eval_latency.py --fixture`)

- Synthetic fixture logs (`80` rows): p50 **15,656 ms**, p95 **17,327 ms**, mean cache hit rate **0.297**.

## Running `--live` Evaluation

```bash
cd evaluation/scripts
python eval_extraction.py --live
python eval_retrieval.py --live
python eval_verification.py --live
python eval_manipulation.py --live
python eval_latency.py --live
python ../ablation/run_ablation.py --live
```

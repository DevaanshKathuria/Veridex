import {
  Analysis,
  AnalysisStatus,
  Document,
  PerformanceLog,
  RetrievalLog,
} from "@veridex/shared";
import { Job } from "bullmq";
import axios from "axios";

import { emitToUser } from "../lib/events";

const ML_SERVICE_URL = process.env.ML_SERVICE_URL ?? "http://localhost:8000";

async function updateAnalysisStatus(analysisId: string, userId: string, status: AnalysisStatus): Promise<void> {
  await Analysis.findByIdAndUpdate(analysisId, {
    status,
    errorMessage: null,
  });

  await emitToUser(userId, "analysis:status", {
    analysisId,
    status,
  });
}

function averageConfidence(verdicts: Array<{ confidence?: number | null }>): number | null {
  if (verdicts.length === 0) {
    return null;
  }
  return verdicts.reduce((sum, verdict) => sum + Number(verdict.confidence ?? 0), 0) / verdicts.length;
}

function averageEvidenceQuality(claims: Array<{ supportingEvidence?: Array<{ reliabilityTier?: number }>; contradictingEvidence?: Array<{ reliabilityTier?: number }> }>): number | null {
  const tiers = claims.flatMap((claim) =>
    [...(claim.supportingEvidence ?? []), ...(claim.contradictingEvidence ?? [])].map((evidence) =>
      Number(evidence.reliabilityTier ?? 4),
    ),
  );
  if (tiers.length === 0) {
    return null;
  }
  return tiers.reduce((sum, tier) => sum + tier, 0) / tiers.length;
}

export async function processVerificationJob(job: Job): Promise<void> {
  const { analysisId, documentId, userId } = job.data as {
    analysisId: string;
    documentId: string;
    userId: string;
  };
  const startTime = Date.now();

  try {
    const [analysis, doc] = await Promise.all([
      Analysis.findById(analysisId).lean(),
      Document.findById(documentId).lean(),
    ]);

    if (!analysis || !doc) {
      throw new Error("Analysis or document not found");
    }

    await updateAnalysisStatus(analysisId, userId, "RETRIEVING");
    await emitToUser(userId, "analysis:started", {
      analysisId,
      totalClaims: analysis.claims.length,
      claims: analysis.claims,
    });

    const retrievalStart = Date.now();
    const retrievalResult = await axios.post(
      `${ML_SERVICE_URL}/process/retrieve`,
      {
        claims: analysis.claims,
        strategy: "hybrid_reranked",
      },
      { timeout: 300_000 },
    );
    const retrievalLatency = Number(retrievalResult.data.latencyMs ?? Date.now() - retrievalStart);
    const evidenceMap = retrievalResult.data.evidenceMap ?? {};
    const claimStats = (retrievalResult.data.claimStats ?? {}) as Record<
      string,
      {
        denseResults?: number;
        bm25Results?: number;
        fusedResults?: number;
        rerankedResults?: number;
        rerankerLatencyMs?: number;
        cacheHit?: boolean;
        latencyMs?: number;
      }
    >;

    const retrievalLogs = Object.keys(evidenceMap).map((claimId) => {
      const stat = claimStats[claimId] ?? {};
      const chunks = Array.isArray(evidenceMap[claimId]) ? evidenceMap[claimId] : [];
      return {
        analysisId,
        claimId,
        strategy: "hybrid_reranked" as const,
        denseResults: stat.denseResults ?? 0,
        bm25Results: stat.bm25Results ?? 0,
        fusedResults: stat.fusedResults ?? 0,
        rerankedResults: stat.rerankedResults ?? chunks.length,
        latencyMs: stat.latencyMs ?? (analysis.claims.length > 0 ? retrievalLatency / analysis.claims.length : retrievalLatency),
      };
    });
    if (retrievalLogs.length > 0) {
      await RetrievalLog.insertMany(retrievalLogs);
    }

    await updateAnalysisStatus(analysisId, userId, "JUDGING");

    const verifyStart = Date.now();
    const verifyResult = await axios.post(
      `${ML_SERVICE_URL}/process/verify`,
      {
        claims: analysis.claims,
        evidenceMap,
      },
      { timeout: 120_000 },
    );
    const judgeLatency = Number(verifyResult.data.latencyMs ?? Date.now() - verifyStart);
    const verdicts = Array.isArray(verifyResult.data.verdicts) ? verifyResult.data.verdicts : [];

    const updatedClaims = analysis.claims.map((rawClaim) => {
      const verdict = verdicts.find((item: { claimId: string }) => item.claimId === rawClaim.claimId);
      const evidence = Array.isArray(evidenceMap[rawClaim.claimId]) ? evidenceMap[rawClaim.claimId] : [];
      if (!verdict) {
        return { ...rawClaim, processingStatus: "failed" as const };
      }

      const supportingIds = new Set<string>(verdict.supportingChunkIds ?? []);
      const contradictingIds = new Set<string>(verdict.contradictingChunkIds ?? []);
      const supporting = evidence.filter((item: { chunkId: string }) => supportingIds.has(item.chunkId));
      const contradicting = evidence.filter((item: { chunkId: string }) => contradictingIds.has(item.chunkId));

      void emitToUser(userId, "verdict:ready", {
        analysisId,
        claimId: rawClaim.claimId,
        verdict: verdict.verdict,
        confidence: verdict.confidence,
        reasoning: verdict.reasoning,
        temporalVerdict: verdict.temporalVerdict ?? rawClaim.temporalVerdict ?? null,
        numericalConsistencyScore: verdict.numericalConsistencyScore ?? rawClaim.numericalConsistencyScore ?? null,
        supportingEvidence: supporting,
        contradictingEvidence: contradicting,
      });

      return {
        ...rawClaim,
        verdict: verdict.verdict,
        temporalVerdict: verdict.temporalVerdict ?? rawClaim.temporalVerdict ?? null,
        confidence: verdict.confidence,
        reasoning: verdict.reasoning,
        evidenceSufficiency: verdict.evidenceSufficiency,
        supportingEvidence: supporting,
        contradictingEvidence: contradicting,
        stanceBreakdown: verdict.stanceBreakdown,
        numericalConsistencyScore: verdict.numericalConsistencyScore ?? rawClaim.numericalConsistencyScore ?? null,
        calibrationOverrideApplied: Boolean(verdict.calibrationOverrideApplied),
        processingStatus: "complete" as const,
      };
    });

    const counts = {
      verifiedCount: updatedClaims.filter((claim) => claim.verdict === "VERIFIED").length,
      disputedCount: updatedClaims.filter((claim) => claim.verdict === "DISPUTED").length,
      falseCount: updatedClaims.filter((claim) => claim.verdict === "FALSE").length,
      unsupportedCount: updatedClaims.filter((claim) => claim.verdict === "UNSUPPORTED").length,
      insufficientCount: updatedClaims.filter((claim) => claim.verdict === "INSUFFICIENT_EVIDENCE").length,
    };

    await Analysis.findByIdAndUpdate(analysisId, {
      claims: updatedClaims,
      ...counts,
      processingTimeMs: Date.now() - startTime,
      avgConfidence: averageConfidence(verdicts),
      avgEvidenceQuality: averageEvidenceQuality(updatedClaims),
    });

    await updateAnalysisStatus(analysisId, userId, "MANIPULATION");

    const manipResult = await axios.post(
      `${ML_SERVICE_URL}/process/manipulate`,
      {
        originalText: doc.cleanedText,
        claims: updatedClaims,
        verdicts,
      },
      { timeout: 60_000 },
    );

    await emitToUser(userId, "manipulation:detected", {
      analysisId,
      manipulationTactics: manipResult.data.tacticsDetected,
      overallManipulationScore: manipResult.data.overallManipulationScore,
      manipulationLabel: manipResult.data.manipulationLabel,
    });

    await updateAnalysisStatus(analysisId, userId, "SCORING");

    const scoreStart = Date.now();
    const scoreResult = await axios.post(
      `${ML_SERVICE_URL}/process/score`,
      {
        claims: updatedClaims,
        verdicts,
        manipulationResult: manipResult.data,
      },
      { timeout: 30_000 },
    );
    const scoringLatency = Number(scoreResult.data.latencyMs ?? Date.now() - scoreStart);

    await Analysis.findByIdAndUpdate(analysisId, {
      status: "COMPLETE",
      manipulationTactics: manipResult.data.tacticsDetected,
      manipulationScore: Number(manipResult.data.overallManipulationScore ?? 0),
      manipulationLabel: manipResult.data.manipulationLabel ?? "None",
      credibilityScore: scoreResult.data.credibilityScore,
      confidenceBand: scoreResult.data.confidenceBand,
      credibilityLabel: scoreResult.data.credibilityLabel,
      scoreBreakdown: scoreResult.data.scoreBreakdown,
      summary: scoreResult.data.summary,
      completedAt: new Date(),
      processingTimeMs: Date.now() - startTime,
      errorMessage: null,
    });

    await emitToUser(userId, "analysis:complete", {
      analysisId,
      credibilityScore: scoreResult.data.credibilityScore,
      confidenceBand: scoreResult.data.confidenceBand,
      credibilityLabel: scoreResult.data.credibilityLabel,
      scoreBreakdown: scoreResult.data.scoreBreakdown,
      summary: scoreResult.data.summary,
      manipulationScore: Number(manipResult.data.overallManipulationScore ?? 0),
      manipulationLabel: manipResult.data.manipulationLabel ?? "None",
    });

    const statValues = Object.values(claimStats);
    const cacheHits = statValues.filter((item) => item.cacheHit).length;
    const cacheHitRate = statValues.length > 0 ? cacheHits / statValues.length : 0;
    const rerankerLatencyMs = statValues.reduce((sum, item) => sum + Number(item.rerankerLatencyMs ?? 0), 0);
    const totalChunksRetrieved = Object.values(evidenceMap).reduce(
      (sum: number, list) => sum + (Array.isArray(list) ? list.length : 0),
      0,
    );
    const totalTokensUsed =
      Number(verifyResult.data.tokensUsed ?? 0) +
      Number(manipResult.data.tokensUsed ?? 0) +
      Number(scoreResult.data.tokensUsed ?? 0);

    await PerformanceLog.create({
      analysisId,
      totalLatencyMs: Date.now() - startTime,
      extractionLatencyMs: 0,
      retrievalLatencyMs: retrievalLatency,
      rerankerLatencyMs,
      judgmentLatencyMs: judgeLatency,
      scoringLatencyMs: scoringLatency,
      cacheHitRate,
      claimsCount: analysis.claims.length,
      chunksRetrieved: totalChunksRetrieved,
      openaiTokensUsed: totalTokensUsed,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Verification failed";
    await Analysis.findByIdAndUpdate(analysisId, {
      status: "FAILED",
      errorMessage: message,
    });
    await emitToUser(userId, "analysis:failed", {
      analysisId,
      error: message,
      message,
    });
    throw error;
  }
}

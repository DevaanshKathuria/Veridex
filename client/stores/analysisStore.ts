import { create } from "zustand";
import type { AnalysisDTO, ClaimDTO, ManipulationTactic, VerdictData } from "@/lib/types";

const stageProgress: Record<string, number> = {
  INGESTING: 10,
  CLEANING: 14,
  SEGMENTING: 20,
  EXTRACTING: 30,
  QUEUED: 35,
  RETRIEVING: 46,
  RERANKING: 58,
  JUDGING: 70,
  MANIPULATION: 84,
  SCORING: 94,
  COMPLETE: 100,
  FAILED: 100,
};

interface AnalysisStore {
  currentAnalysisId: string | null;
  status: string | null;
  claims: ClaimDTO[];
  credibilityScore: number | null;
  confidenceBand: number | null;
  credibilityLabel: string | null;
  scoreBreakdown: Record<string, number> | null;
  summary: string | null;
  manipulationTactics: ManipulationTactic[];
  manipulationScore: number;
  manipulationLabel: string | null;
  pipelineStage: string | null;
  pipelineSubtext: string | null;
  progress: number;
  highlightedClaimId: string | null;
  error: string | null;
  startAnalysis: (analysisId: string) => void;
  setClaims: (claims: ClaimDTO[]) => void;
  addClaim: (claim: ClaimDTO) => void;
  updateClaimVerdict: (claimId: string, verdict: VerdictData) => void;
  setManipulation: (tactics: ManipulationTactic[], score: number, label: string) => void;
  setComplete: (
    score: number,
    band: number,
    label: string,
    summary: string,
    breakdown?: Record<string, number>,
    manipulationScore?: number,
    manipulationLabel?: string,
  ) => void;
  setError: (message: string) => void;
  setStatus: (status: string, subtext?: string) => void;
  hydrateAnalysis: (analysis: AnalysisDTO) => void;
  highlightClaim: (claimId: string | null) => void;
  reset: () => void;
}

const initialState = {
  currentAnalysisId: null,
  status: null,
  claims: [],
  credibilityScore: null,
  confidenceBand: null,
  credibilityLabel: null,
  scoreBreakdown: null,
  summary: null,
  manipulationTactics: [],
  manipulationScore: 0,
  manipulationLabel: null,
  pipelineStage: null,
  pipelineSubtext: null,
  progress: 0,
  highlightedClaimId: null,
  error: null,
};

export function deriveManipulationSummary(analysis: Pick<AnalysisDTO, "manipulationTactics" | "manipulationScore" | "manipulationLabel">) {
  const tactics = analysis.manipulationTactics ?? [];
  const score =
    typeof analysis.manipulationScore === "number" && analysis.manipulationScore > 0
      ? analysis.manipulationScore
      : tactics.length
        ? Math.min(100, Math.round((tactics.reduce((sum, item) => sum + item.intensityScore, 0) / tactics.length) * 100))
        : 0;
  const label =
    analysis.manipulationLabel ||
    (score < 10 ? "None" : score < 30 ? "Low" : score < 55 ? "Moderate" : score < 75 ? "High" : "Severe");
  return { score, label };
}

export const useAnalysisStore = create<AnalysisStore>((set) => ({
  ...initialState,
  startAnalysis: (analysisId) =>
    set({
      ...initialState,
      currentAnalysisId: analysisId,
      status: "EXTRACTING",
      pipelineStage: "EXTRACTING",
      pipelineSubtext: "Extracting atomic claims...",
      progress: stageProgress.EXTRACTING,
    }),
  setClaims: (claims) => set({ claims }),
  addClaim: (claim) =>
    set((state) => {
      const exists = state.claims.some((item) => item.claimId === claim.claimId);
      return { claims: exists ? state.claims : [...state.claims, claim] };
    }),
  updateClaimVerdict: (claimId, verdict) =>
    set((state) => {
      const claims = state.claims.map((claim) =>
        claim.claimId === claimId
          ? {
              ...claim,
              verdict: verdict.verdict,
              confidence: verdict.confidence ?? claim.confidence,
              reasoning: verdict.reasoning ?? claim.reasoning,
              temporalVerdict: verdict.temporalVerdict ?? claim.temporalVerdict,
              numericalConsistencyScore: verdict.numericalConsistencyScore ?? claim.numericalConsistencyScore,
              supportingEvidence: verdict.supportingEvidence ?? claim.supportingEvidence,
              contradictingEvidence: verdict.contradictingEvidence ?? claim.contradictingEvidence,
            }
          : claim,
      );
      const judged = claims.filter((claim) => claim.verdict).length;
      return {
        claims,
        status: "JUDGING",
        pipelineStage: "JUDGING",
        pipelineSubtext: `Judging claim ${judged} of ${Math.max(claims.length, judged)}...`,
        progress: Math.max(stageProgress.JUDGING, Math.min(82, 70 + judged * 2)),
      };
    }),
  setManipulation: (tactics, score, label) =>
    set({
      manipulationTactics: tactics,
      manipulationScore: score,
      manipulationLabel: label,
      status: "MANIPULATION",
      pipelineStage: "MANIPULATION",
      pipelineSubtext: "Scanning framing, certainty, and emotional loading...",
      progress: stageProgress.MANIPULATION,
    }),
  setComplete: (score, band, label, summary, breakdown = {}, manipulationScore, manipulationLabel) =>
    set((state) => ({
      credibilityScore: score,
      confidenceBand: band,
      credibilityLabel: label,
      scoreBreakdown: breakdown,
      summary,
      manipulationScore: manipulationScore ?? state.manipulationScore,
      manipulationLabel: manipulationLabel ?? state.manipulationLabel,
      status: "COMPLETE",
      pipelineStage: "COMPLETE",
      pipelineSubtext: "Credibility report complete.",
      progress: 100,
      error: null,
    })),
  setError: (message) =>
    set({
      error: message,
      status: "FAILED",
      pipelineStage: "FAILED",
      pipelineSubtext: message,
      progress: 100,
    }),
  setStatus: (status, subtext) =>
    set({
      status,
      pipelineStage: status,
      pipelineSubtext: subtext ?? status.replaceAll("_", " "),
      progress: stageProgress[status] ?? 50,
    }),
  hydrateAnalysis: (analysis) => {
    const manipulation = deriveManipulationSummary(analysis);
    return set({
      currentAnalysisId: analysis._id || analysis.id || null,
      status: analysis.status,
      claims: analysis.claims ?? [],
      credibilityScore: analysis.credibilityScore ?? null,
      confidenceBand: analysis.confidenceBand ?? null,
      credibilityLabel: analysis.credibilityLabel ?? null,
      scoreBreakdown: analysis.scoreBreakdown ?? null,
      summary: analysis.summary ?? null,
      manipulationTactics: analysis.manipulationTactics ?? [],
      manipulationScore: manipulation.score,
      manipulationLabel: manipulation.label,
      pipelineStage: analysis.status,
      pipelineSubtext: analysis.status === "COMPLETE" ? "Credibility report complete." : analysis.status,
      progress: stageProgress[analysis.status] ?? 100,
    });
  },
  highlightClaim: (claimId) => set({ highlightedClaimId: claimId }),
  reset: () => set(initialState),
}));

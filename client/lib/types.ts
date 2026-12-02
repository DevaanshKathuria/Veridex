export type VerdictStatus =
  | "VERIFIED"
  | "DISPUTED"
  | "FALSE"
  | "UNSUPPORTED"
  | "INSUFFICIENT_EVIDENCE"
  | string;

export type IngestInputKey = "text" | "url" | "pdf" | "transcript" | "tweet" | "product";

export const API_INPUT_TYPES: Record<IngestInputKey, string> = {
  text: "raw_text",
  url: "article_url",
  pdf: "pdf_upload",
  transcript: "transcript_upload",
  tweet: "tweet_text",
  product: "product_claim",
};

export interface UserDTO {
  id: string;
  name: string;
  email: string;
  plan: "FREE" | "PRO" | string;
  role?: "USER" | "ADMIN" | string;
  analysesCount?: number;
  dailyAnalysesUsed?: number;
}

export interface EvidenceChunk {
  chunkId?: string;
  chunkText?: string;
  excerpt?: string;
  source?: string;
  sourceName?: string;
  sourceUrl?: string;
  sourceType?: string;
  reliabilityTier?: number;
  publicationDate?: string | null;
  rerankerScore?: number;
  nliScore?: number;
  nliConfidence?: number;
  nliStance?: string;
  stance?: string;
}

export interface VerdictData {
  verdict: VerdictStatus;
  confidence?: number;
  reasoning?: string;
  sufficiencyScore?: number;
  temporalVerdict?: string | null;
  numericalConsistencyScore?: number | null;
  supportingEvidence?: EvidenceChunk[];
  contradictingEvidence?: EvidenceChunk[];
}

export interface ClaimDTO {
  claimId: string;
  claimText: string;
  text?: string;
  normalizedClaim?: string;
  sentence?: string;
  charOffset?: number;
  charEnd?: number;
  subject?: string;
  predicate?: string;
  object?: string;
  spo?: {
    subject?: string;
    predicate?: string;
    object?: string;
  };
  verdict?: VerdictStatus | null;
  confidence?: number | null;
  reasoning?: string | null;
  temporalVerdict?: string | null;
  numericalValues?: Array<Record<string, unknown>>;
  numericalConsistencyScore?: number | null;
  supportingEvidence?: EvidenceChunk[];
  contradictingEvidence?: EvidenceChunk[];
}

export interface ManipulationTactic {
  tactic: string;
  excerpt: string;
  charOffset: number;
  charEnd: number;
  intensityScore: number;
  explanation: string;
}

export interface AnalysisDTO {
  _id: string;
  id?: string;
  documentId?: string;
  userId?: string;
  inputSnippet?: string | null;
  status: string;
  claims?: ClaimDTO[];
  manipulationTactics?: ManipulationTactic[];
  manipulationScore?: number;
  manipulationLabel?: string | null;
  credibilityScore?: number | null;
  confidenceBand?: number | null;
  credibilityLabel?: string | null;
  scoreBreakdown?: Record<string, number> | null;
  summary?: string | null;
  claimsCount?: number;
  verifiedCount?: number;
  disputedCount?: number;
  falseCount?: number;
  createdAt?: string;
  updatedAt?: string;
}

export interface DocumentSentenceDTO {
  index: number;
  text: string;
  paragraphIndex: number;
  charOffset: number;
  charEnd: number;
}

export interface DocumentDTO {
  _id: string;
  id?: string;
  sourceTitle?: string | null;
  sourceUrl?: string | null;
  title?: string;
  fileName?: string;
  inputType?: string;
  sourceType?: string;
  status: string;
  charCount?: number;
  sentenceCount?: number;
  cleanedText?: string;
  sentences?: DocumentSentenceDTO[];
  createdAt?: string;
}

export interface StatsDTO {
  totalAnalyses: number;
  completedAnalyses: number;
  avgCredibilityScore: number;
  totalClaimsAnalyzed: number;
  verifiedTotal: number;
  falseTotal: number;
  disputedTotal: number;
  manipulationBreakdown: Record<string, number>;
  credibilityTrend: Array<{ date: string; score: number }>;
}

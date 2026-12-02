"use client";

import { ClaimCard } from "@/components/analysis/ClaimCard";
import { CredibilityGauge } from "@/components/analysis/CredibilityGauge";
import { ManipulationWarning } from "@/components/analysis/ManipulationWarning";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import type { ClaimDTO, ManipulationTactic } from "@/lib/types";

export function AnalysisReportView({
  credibilityScore,
  confidenceBand,
  credibilityLabel,
  scoreBreakdown,
  summary,
  manipulationTactics,
  manipulationScore,
  manipulationLabel,
  claims,
  onTraceSource,
  showSkeletonWhenPending = true,
}: {
  credibilityScore: number | null | undefined;
  confidenceBand: number | null | undefined;
  credibilityLabel: string | null | undefined;
  scoreBreakdown?: Record<string, number> | null;
  summary?: string | null;
  manipulationTactics: ManipulationTactic[];
  manipulationScore: number;
  manipulationLabel: string;
  claims: ClaimDTO[];
  onTraceSource: (claimId: string) => void;
  showSkeletonWhenPending?: boolean;
}) {
  return (
    <div className="space-y-4">
      {credibilityScore != null ? (
        <CredibilityGauge
          score={credibilityScore}
          band={confidenceBand ?? 0}
          label={credibilityLabel ?? "Unknown"}
          scoreBreakdown={scoreBreakdown}
        />
      ) : showSkeletonWhenPending ? (
        <div className="space-y-3 rounded-lg border border-border-dim bg-surface p-4">
          <Skeleton className="h-8 w-40" />
          <Skeleton className="h-24 w-full" />
        </div>
      ) : null}

      {summary ? (
        <p className="rounded-[10px] border border-border-dim bg-surface p-4 text-sm leading-6 text-text-secondary">
          {summary}
        </p>
      ) : null}

      <ManipulationWarning
        tactics={manipulationTactics}
        overallScore={manipulationScore}
        label={manipulationLabel}
      />

      <Separator className="bg-border-dim" />

      <div className="space-y-2">
        {claims.length > 0 ? (
          claims.map((claim, index) => (
            <ClaimCard
              key={claim.claimId || index}
              claim={claim}
              index={index}
              onTraceSource={onTraceSource}
            />
          ))
        ) : showSkeletonWhenPending ? (
          [0, 1, 2].map((item) => <Skeleton key={item} className="h-36 w-full" />)
        ) : (
          <p className="rounded-lg border border-border-dim bg-surface p-4 text-sm text-text-secondary">
            No verifiable factual claims were extracted from this text.
          </p>
        )}
      </div>
    </div>
  );
}

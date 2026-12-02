"use client";

import { useParams, useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Check, Share2 } from "lucide-react";
import { useState } from "react";
import { AnalysisReportView } from "@/components/analysis/AnalysisReportView";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { analyzeAPI } from "@/lib/api";
import type { AnalysisDTO } from "@/lib/types";
import { deriveManipulationSummary } from "@/stores/analysisStore";
import { useAuthStore } from "@/stores/authStore";

export default function AnalysisDetailPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const accessToken = useAuthStore((state) => state.accessToken);
  const [copied, setCopied] = useState(false);

  const query = useQuery<AnalysisDTO>({
    queryKey: ["analysis", params.id, Boolean(accessToken)],
    queryFn: async () => {
      if (accessToken) {
        try {
          return (await analyzeAPI.getOne(params.id)).data;
        } catch {
          // Fall back to public share endpoint if viewing another user's shared report.
        }
      }
      return (await analyzeAPI.getShared(params.id)).data;
    },
    refetchInterval: (q) => {
      const status = q.state.data?.status;
      return status && !["COMPLETE", "FAILED", "PARTIAL"].includes(status) ? 2_500 : false;
    },
  });

  const analysis = query.data;
  const manipulation = analysis ? deriveManipulationSummary(analysis) : { score: 0, label: "None" };

  return (
    <div className="mesh-bg min-h-[calc(100vh-52px)] px-4 py-8">
      <div className="mx-auto max-w-5xl">
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
          <Button variant="outline" onClick={() => router.back()}>
            <ArrowLeft className="size-4" /> Back
          </Button>
          <Button
            variant="outline"
            className={copied ? "border-glow-emerald text-glow-emerald" : ""}
            onClick={async () => {
              await navigator.clipboard.writeText(window.location.href);
              setCopied(true);
              window.setTimeout(() => setCopied(false), 2000);
            }}
          >
            {copied ? <Check className="size-4" /> : <Share2 className="size-4" />} {copied ? "Copied!" : "Share"}
          </Button>
        </div>

        {query.isLoading ? (
          <div className="space-y-3">
            <Skeleton className="h-56 w-full" />
            <Skeleton className="h-40 w-full" />
          </div>
        ) : query.isError || !analysis ? (
          <div className="rounded-[10px] border border-border-dim bg-surface p-6 text-center text-sm text-text-secondary">
            This analysis was not found or has not been completed for public sharing.
          </div>
        ) : (
          <AnalysisReportView
            credibilityScore={analysis.credibilityScore}
            confidenceBand={analysis.confidenceBand}
            credibilityLabel={analysis.credibilityLabel}
            scoreBreakdown={analysis.scoreBreakdown}
            summary={analysis.summary}
            manipulationTactics={analysis.manipulationTactics ?? []}
            manipulationScore={manipulation.score}
            manipulationLabel={manipulation.label}
            claims={analysis.claims ?? []}
            onTraceSource={() => undefined}
            showSkeletonWhenPending={!["COMPLETE", "FAILED", "PARTIAL"].includes(analysis.status)}
          />
        )}
      </div>
    </div>
  );
}

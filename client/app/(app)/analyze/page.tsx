"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Highlighter from "react-highlight-words";
import { Sparkles } from "lucide-react";
import { AnalysisReportView } from "@/components/analysis/AnalysisReportView";
import { IngestInputForm, IngestSubmission } from "@/components/analysis/IngestInputForm";
import { PipelineProgress } from "@/components/analysis/PipelineProgress";
import { AuthGuard } from "@/components/layout/AuthGuard";
import { MagneticButton } from "@/components/motion/MagneticButton";
import { useAnalysisSocket } from "@/hooks/useAnalysisSocket";
import { analyzeAPI, documentAPI, ingestAPI } from "@/lib/api";
import type { IngestInputKey } from "@/lib/types";
import { cn } from "@/lib/utils";
import { useAnalysisStore } from "@/stores/analysisStore";

const documentStageCopy: Record<string, [string, string]> = {
  PENDING: ["INGESTING", "Queued for document processing..."],
  CLEANING: ["CLEANING", "Cleaning and normalizing the source..."],
  SEGMENTING: ["SEGMENTING", "Segmenting the source into sentences..."],
  EXTRACTING_CLAIMS: ["EXTRACTING", "Extracting atomic claims..."],
};

export default function AnalyzePage() {
  useAnalysisSocket();
  const [initialDemoText, setInitialDemoText] = useState("");
  const [cleanedText, setCleanedText] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const sourceRef = useRef<HTMLDivElement>(null);
  const store = useAnalysisStore();
  const hydrateAnalysis = useAnalysisStore((state) => state.hydrateAnalysis);

  useEffect(() => {
    const demo = sessionStorage.getItem("veridex-demo-text");
    if (demo) {
      setInitialDemoText(demo);
      sessionStorage.removeItem("veridex-demo-text");
    }
  }, []);

  useEffect(() => {
    if (store.status !== "COMPLETE" || !store.currentAnalysisId) return;
    analyzeAPI
      .getOne(store.currentAnalysisId)
      .then(({ data }) => hydrateAnalysis(data))
      .catch(() => undefined);
  }, [hydrateAnalysis, store.status, store.currentAnalysisId]);

  const highlights = useMemo(
    () => [
      ...store.claims.map((claim) => claim.claimText || claim.text || "").filter(Boolean),
      ...store.manipulationTactics.map((tactic) => tactic.excerpt).filter(Boolean),
    ],
    [store.claims, store.manipulationTactics],
  );

  async function handleIngestAndAnalyze(
    payload: IngestSubmission,
    meta: { inputType: IngestInputKey; text: string; url: string },
  ) {
    setIsSubmitting(true);
    store.reset();
    try {
      store.setStatus("INGESTING", "Cleaning and segmenting the source...");
      const ingest = await ingestAPI.create(payload);
      const documentId = ingest.data.documentId || ingest.data.document?._id;
      if (!documentId) throw new Error("Ingestion did not return a document id");

      const deadline = Date.now() + 60_000;
      while (Date.now() < deadline) {
        const { data: documentStatus } = await documentAPI.status(documentId);
        if (documentStatus.status === "READY") break;
        if (documentStatus.status === "FAILED") {
          throw new Error(documentStatus.errorMessage || "Document processing failed");
        }

        const [stage, subtext] = documentStageCopy[documentStatus.status] ?? [
          "INGESTING",
          "Preparing the document...",
        ];
        store.setStatus(stage, subtext);
        await new Promise((resolve) => window.setTimeout(resolve, 500));
      }

      const finalStatus = await documentAPI.status(documentId);
      if (finalStatus.data.status !== "READY") throw new Error("Document processing timed out");

      const doc = await documentAPI.getOne(documentId).catch(() => null);
      setCleanedText(doc?.data?.cleanedText || meta.text || meta.url);
      const analysis = await analyzeAPI.start(documentId);
      const analysisId = analysis.data.analysisId || analysis.data.analysis?._id;
      store.startAnalysis(analysisId);
      const full = await analyzeAPI.getOne(analysisId).catch(() => null);
      if (full?.data) store.hydrateAnalysis(full.data);
    } catch (error: unknown) {
      const maybeError = error as { response?: { data?: { error?: string; message?: string } }; message?: string };
      store.setError(
        maybeError.response?.data?.error ||
          maybeError.response?.data?.message ||
          maybeError.message ||
          "Analysis failed",
      );
    } finally {
      setIsSubmitting(false);
    }
  }

  function traceClaim(claimId: string) {
    store.highlightClaim(claimId);
    sourceRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
    window.setTimeout(() => store.highlightClaim(null), 1400);
  }

  return (
    <AuthGuard>
      <div className="min-h-[calc(100vh-52px)] bg-obsidian">
        <div className="mx-auto grid max-w-[1600px] lg:grid-cols-[55fr_45fr]">
          <section className="border-border-dim p-4 lg:min-h-[calc(100vh-52px)] lg:border-r lg:p-6">
            <IngestInputForm
              initialText={initialDemoText}
              onSubmitPayload={handleIngestAndAnalyze}
              isSubmitting={isSubmitting}
              actions={
                <MagneticButton type="submit" disabled={isSubmitting} className="w-full">
                  {isSubmitting ? (
                    <span className="shimmer h-4 w-28 rounded" />
                  ) : (
                    <>
                      Analyze <Sparkles className="size-4" />
                    </>
                  )}
                </MagneticButton>
              }
            />

            <div className="mt-5">
              {store.status ? (
                <PipelineProgress
                  status={store.pipelineStage}
                  subtext={store.pipelineSubtext}
                  claimsTotal={store.claims.length}
                  progress={store.progress}
                />
              ) : null}
            </div>

            {cleanedText ? (
              <div
                className={cn(
                  "mt-5 rounded-lg border border-border-dim bg-surface p-5",
                  store.highlightedClaimId && "border-glow-blue bg-glow-blue/5",
                )}
              >
                <h2 className="mb-3 font-mono text-[11px] uppercase tracking-[0.08em] text-text-tertiary">
                  Original text
                </h2>
                <div
                  ref={sourceRef}
                  className="max-h-[520px] overflow-y-auto whitespace-pre-wrap text-sm leading-7 text-text-secondary"
                >
                  <Highlighter
                    searchWords={highlights}
                    autoEscape
                    textToHighlight={cleanedText}
                    highlightClassName="rounded bg-manipulation/20 text-text-primary"
                  />
                </div>
              </div>
            ) : null}
          </section>

          <section className="space-y-4 p-4 lg:max-h-[calc(100vh-52px)] lg:overflow-y-auto lg:p-6">
            {!store.status ? (
              <div className="mesh-bg grid-pattern flex min-h-[520px] items-center justify-center rounded-[10px] border border-border-dim text-center">
                <div className="max-w-xs">
                  <div className="mx-auto mb-5 flex size-16 items-center justify-center rounded-xl border border-dashed border-border-bright bg-void/70">
                    <Sparkles className="size-6 text-text-accent" />
                  </div>
                  <p className="font-mono text-[13px] text-text-tertiary">Submit text to begin analysis</p>
                </div>
              </div>
            ) : (
              <AnalysisReportView
                credibilityScore={store.credibilityScore}
                confidenceBand={store.confidenceBand}
                credibilityLabel={store.credibilityLabel}
                scoreBreakdown={store.scoreBreakdown}
                summary={store.summary}
                manipulationTactics={store.manipulationTactics}
                manipulationScore={store.manipulationScore}
                manipulationLabel={store.manipulationLabel ?? "None"}
                claims={store.claims}
                onTraceSource={traceClaim}
              />
            )}
          </section>
        </div>
      </div>
    </AuthGuard>
  );
}

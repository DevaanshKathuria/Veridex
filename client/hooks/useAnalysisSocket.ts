import { useEffect } from "react";
import { refreshSessionOnce } from "@/lib/api";
import { useAnalysisStore } from "@/stores/analysisStore";
import { useAuthStore } from "@/stores/authStore";

const API_URL = process.env.NEXT_PUBLIC_API_URL || "http://localhost:4000";

function parseSseBlock(block: string): { event: string; data: unknown } | null {
  let event = "message";
  const dataLines: string[] = [];

  for (const line of block.split(/\r?\n/)) {
    if (!line || line.startsWith(":")) continue;
    if (line.startsWith("event:")) {
      event = line.slice(6).trim();
    } else if (line.startsWith("data:")) {
      dataLines.push(line.slice(5).trim());
    }
  }

  if (dataLines.length === 0) return null;
  try {
    return { event, data: JSON.parse(dataLines.join("\n")) };
  } catch {
    return null;
  }
}

export function useAnalysisSocket(): void {
  const accessToken = useAuthStore((state) => state.accessToken);
  const setClaims = useAnalysisStore((state) => state.setClaims);
  const addClaim = useAnalysisStore((state) => state.addClaim);
  const updateClaimVerdict = useAnalysisStore((state) => state.updateClaimVerdict);
  const setManipulation = useAnalysisStore((state) => state.setManipulation);
  const setComplete = useAnalysisStore((state) => state.setComplete);
  const setError = useAnalysisStore((state) => state.setError);
  const setStatus = useAnalysisStore((state) => state.setStatus);

  useEffect(() => {
    if (!accessToken) return;

    let cancelled = false;
    let activeController: AbortController | null = null;
    let reconnectTimer: number | null = null;
    let attempt = 0;

    const handleEvent = (event: string, payload: Record<string, unknown>) => {
      const currentAnalysisId = useAnalysisStore.getState().currentAnalysisId;
      const eventAnalysisId = typeof payload.analysisId === "string" ? payload.analysisId : null;
      if (currentAnalysisId && eventAnalysisId && eventAnalysisId !== currentAnalysisId) {
        return;
      }

      switch (event) {
        case "analysis:started":
          if (Array.isArray(payload.claims) && payload.claims.length > 0) {
            setClaims(payload.claims);
          }
          setStatus("RETRIEVING", "Retrieving candidate evidence...");
          break;
        case "analysis:status":
          setStatus(
            String(payload.status ?? "RETRIEVING"),
            typeof payload.subtext === "string" ? payload.subtext : undefined,
          );
          break;
        case "extraction:complete":
          if (Array.isArray(payload.claims)) {
            payload.claims.forEach((claim) => addClaim(claim));
          }
          setStatus("RETRIEVING", "Retrieving candidate evidence...");
          break;
        case "verdict:ready":
          updateClaimVerdict(String(payload.claimId ?? ""), {
            verdict: String(payload.verdict ?? "INSUFFICIENT_EVIDENCE"),
            confidence: typeof payload.confidence === "number" ? payload.confidence : undefined,
            reasoning: typeof payload.reasoning === "string" ? payload.reasoning : undefined,
            temporalVerdict: typeof payload.temporalVerdict === "string" ? payload.temporalVerdict : null,
            numericalConsistencyScore:
              typeof payload.numericalConsistencyScore === "number" ? payload.numericalConsistencyScore : null,
            supportingEvidence: Array.isArray(payload.supportingEvidence) ? payload.supportingEvidence : undefined,
            contradictingEvidence: Array.isArray(payload.contradictingEvidence)
              ? payload.contradictingEvidence
              : undefined,
          });
          break;
        case "manipulation:detected":
          setManipulation(
            Array.isArray(payload.manipulationTactics) ? payload.manipulationTactics : [],
            Number(payload.overallManipulationScore ?? 0),
            String(payload.manipulationLabel ?? "None"),
          );
          break;
        case "analysis:complete":
          setComplete(
            Number(payload.credibilityScore ?? 0),
            Number(payload.confidenceBand ?? 0),
            String(payload.credibilityLabel ?? "Unknown"),
            String(payload.summary ?? ""),
            (payload.scoreBreakdown as Record<string, number> | undefined) ?? {},
            typeof payload.manipulationScore === "number" ? payload.manipulationScore : undefined,
            typeof payload.manipulationLabel === "string" ? payload.manipulationLabel : undefined,
          );
          break;
        case "analysis:error":
        case "analysis:failed":
          setError(String(payload.error || payload.message || "Analysis failed"));
          break;
        case "ingestion:complete":
          setStatus("EXTRACTING", "Document is ready. Preparing analysis...");
          break;
        default:
          break;
      }
    };

    const connect = async () => {
      if (cancelled) return;
      activeController = new AbortController();

      try {
        const token = useAuthStore.getState().accessToken;
        if (!token) return;

        const response = await fetch(`${API_URL}/api/events/stream`, {
          method: "GET",
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: "text/event-stream",
          },
          credentials: "include",
          signal: activeController.signal,
        });

        if (response.status === 401) {
          await refreshSessionOnce();
          throw new Error("Unauthorized");
        }

        if (!response.ok || !response.body) {
          throw new Error(`SSE stream failed (${response.status})`);
        }

        attempt = 0;
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";

        while (!cancelled) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const blocks = buffer.split(/\r?\n\r?\n/);
          buffer = blocks.pop() ?? "";
          for (const block of blocks) {
            const parsed = parseSseBlock(block);
            if (parsed && parsed.data && typeof parsed.data === "object") {
              handleEvent(parsed.event, parsed.data as Record<string, unknown>);
            }
          }
        }
      } catch {
        // Reconnect with exponential backoff unless unmounted.
      }

      if (!cancelled) {
        const delayMs = Math.min(1000 * 2 ** attempt, 15_000);
        attempt += 1;
        reconnectTimer = window.setTimeout(() => void connect(), delayMs);
      }
    };

    void connect();

    return () => {
      cancelled = true;
      activeController?.abort();
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
      }
    };
  }, [accessToken, addClaim, setClaims, setComplete, setError, setManipulation, setStatus, updateClaimVerdict]);
}

import { Document, DocumentStatus, IngestionLog } from "@veridex/shared";
import { Job } from "bullmq";
import axios from "axios";

import { emitToUser } from "../lib/events";

const ML_SERVICE_URL = process.env.ML_SERVICE_URL ?? "http://localhost:8000";

async function updateStatus(documentId: string, userId: string, status: DocumentStatus): Promise<void> {
  await Document.findByIdAndUpdate(documentId, {
    status,
    errorMessage: null,
  });

  await emitToUser(userId, "ingestion:status", {
    documentId,
    status,
  });
}

export async function processIngestionJob(job: Job): Promise<void> {
  const { documentId, userId } = job.data as { documentId: string; userId: string };
  const startTime = Date.now();
  let inputType = "unknown";

  try {
    const doc = await Document.findById(documentId);
    if (!doc) {
      throw new Error("Document not found");
    }

    inputType = doc.inputType;
    let cleanedText = doc.cleanedText;
    let sentences = doc.sentences;
    let charCount = doc.charCount;
    let sentenceCount = doc.sentenceCount;

    // API already runs /process/ingest for deduplication; only re-run if missing.
    if (!cleanedText || sentences.length === 0) {
      await updateStatus(documentId, userId, "CLEANING");
      const ingestResult = await axios.post(
        `${ML_SERVICE_URL}/process/ingest`,
        {
          text: doc.rawText,
          inputType: doc.inputType,
          metadata: {
            sourceUrl: doc.sourceUrl,
            sourceTitle: doc.sourceTitle,
            sourceAuthor: doc.sourceAuthor,
          },
        },
        { timeout: 30_000 },
      );

      await updateStatus(documentId, userId, "SEGMENTING");
      cleanedText = ingestResult.data.cleanedText;
      sentences = ingestResult.data.sentences;
      charCount = ingestResult.data.charCount;
      sentenceCount = ingestResult.data.sentenceCount;

      await Document.findByIdAndUpdate(documentId, {
        cleanedText,
        sentences,
        charCount,
        sentenceCount,
        language: ingestResult.data.language,
        contentHash: ingestResult.data.contentHash,
      });
    }

    await updateStatus(documentId, userId, "EXTRACTING_CLAIMS");

    const extractResult = await axios.post(
      `${ML_SERVICE_URL}/process/extract`,
      {
        documentId,
        cleanedText,
        sentences,
      },
      { timeout: 60_000 },
    );

    const extractedClaims = Array.isArray(extractResult.data.claims) ? extractResult.data.claims : [];
    await Document.findByIdAndUpdate(documentId, {
      claims: extractedClaims,
      status: "READY",
      errorMessage: null,
    });

    await emitToUser(userId, "ingestion:status", { documentId, status: "READY" });

    await IngestionLog.create({
      documentId,
      inputType: doc.inputType,
      status: "success",
      latencyMs: Date.now() - startTime,
      charCount,
      sentenceCount,
    });

    await emitToUser(userId, "ingestion:complete", {
      documentId,
      claimsExtracted: extractedClaims.length,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown ingestion error";

    await Document.findByIdAndUpdate(documentId, {
      status: "FAILED",
      errorMessage: message,
    });
    await IngestionLog.create({
      documentId,
      inputType,
      status: "failed",
      latencyMs: Date.now() - startTime,
      errorMessage: message,
    });
    await emitToUser(userId, "ingestion:failed", {
      documentId,
      error: message,
    });

    throw error;
  }
}

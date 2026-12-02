import { Analysis, DEFAULT_JOB_OPTIONS, Document, User } from "@veridex/shared";
import { Router } from "express";
import axios from "axios";
import { Types } from "mongoose";
import { z } from "zod";

import { verificationQueue } from "../lib/queues";
import { analyzeRateLimiter } from "../middleware/rateLimiter";
import { validateRequest } from "../middleware/validateRequest";
import { AuthenticatedRequest } from "../types/auth";

const router = Router();
const ML_SERVICE_URL = process.env.ML_SERVICE_URL ?? "http://localhost:8000";

const analyzeBodySchema = z.object({
  documentId: z.string().refine((value) => Types.ObjectId.isValid(value), {
    message: "Invalid documentId",
  }),
});

function utcDayStart(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

router.post(
  "/",
  analyzeRateLimiter,
  validateRequest(analyzeBodySchema),
  async (req, res) => {
    const authReq = req as AuthenticatedRequest;
    const { documentId } = req.body as z.infer<typeof analyzeBodySchema>;
    const userId = authReq.user!.userId;

    const document = await Document.findOne({ _id: documentId, userId });
    if (!document) {
      res.status(404).json({ error: "Document not found" });
      return;
    }

    if (document.status !== "READY") {
      res.status(400).json({ error: "Document is not ready for analysis" });
      return;
    }

    const now = new Date();
    const dayStart = utcDayStart(now);

    // Atomically enforce FREE plan daily quota (5/day UTC) and increment counts.
    const updatedUser = await User.findOneAndUpdate(
      {
        _id: userId,
        $or: [
          { plan: { $ne: "FREE" } },
          { lastAnalysisDate: { $lt: dayStart } },
          { dailyAnalysesUsed: { $lt: 5 } },
        ],
      },
      [
        {
          $set: {
            dailyAnalysesUsed: {
              $cond: [
                { $lt: ["$lastAnalysisDate", dayStart] },
                1,
                { $add: ["$dailyAnalysesUsed", 1] },
              ],
            },
            lastAnalysisDate: now,
            analysesCount: { $add: ["$analysesCount", 1] },
          },
        },
      ],
      { new: true },
    );

    if (!updatedUser) {
      const exists = await User.exists({ _id: userId });
      res.status(exists ? 429 : 404).json({
        error: exists ? "Daily analysis limit reached for FREE plan" : "User not found",
      });
      return;
    }

    try {
      let claims = document.claims ?? [];
      if (claims.length === 0 && document.sentenceCount > 0) {
        const extractResult = await axios.post(
          `${ML_SERVICE_URL}/process/extract`,
          {
            documentId: String(document._id),
            cleanedText: document.cleanedText,
            sentences: document.sentences,
          },
          { timeout: 60_000 },
        );
        claims = Array.isArray(extractResult.data.claims) ? extractResult.data.claims : [];
      }

      const snippetSource = document.sourceTitle || document.cleanedText || document.rawText || "";
      const inputSnippet = snippetSource.trim().slice(0, 120) || null;

      const analysis = await Analysis.create({
        userId,
        documentId: document._id,
        inputSnippet,
        status: "QUEUED",
        claims,
        manipulationTactics: [],
        manipulationScore: 0,
        manipulationLabel: null,
        credibilityScore: null,
        confidenceBand: null,
        credibilityLabel: null,
        scoreBreakdown: null,
        summary: null,
        claimsCount: claims.length,
        verifiedCount: 0,
        disputedCount: 0,
        falseCount: 0,
        unsupportedCount: 0,
        insufficientCount: 0,
        avgConfidence: null,
        avgEvidenceQuality: null,
        processingTimeMs: null,
        pipelineVersion: process.env.PIPELINE_VERSION ?? "1.0.0",
        errorMessage: null,
        completedAt: null,
      });

      await verificationQueue.add(
        "verifyDocument",
        {
          analysisId: String(analysis._id),
          documentId: String(document._id),
          userId,
        },
        DEFAULT_JOB_OPTIONS,
      );

      res.status(201).json({ analysisId: analysis._id });
    } catch (error) {
      await User.findByIdAndUpdate(userId, {
        $inc: { dailyAnalysesUsed: -1, analysesCount: -1 },
      }).catch(() => undefined);
      throw error;
    }
  },
);

export default router;

import { Analysis, Document } from "@veridex/shared";
import { Router } from "express";

import { assertValidObjectId, pagination } from "../lib/http";
import { AuthenticatedRequest } from "../types/auth";

const router = Router();

router.get("/", async (req, res) => {
  const userId = (req as AuthenticatedRequest).user!.userId;
  const { page, limit, skip } = pagination(req.query);

  const [documents, total] = await Promise.all([
    Document.find({ userId })
      .select("-rawText -cleanedText -sentences -claims")
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    Document.countDocuments({ userId }),
  ]);

  res.status(200).json({
    documents,
    total,
    page,
    totalPages: Math.ceil(total / limit),
  });
});

router.get("/:id/status", async (req, res) => {
  if (!assertValidObjectId(req.params.id, res, "documentId")) return;
  const userId = (req as AuthenticatedRequest).user!.userId;
  const document = await Document.findOne({ _id: req.params.id, userId })
    .select("_id status sentenceCount charCount errorMessage")
    .lean();

  if (!document) {
    res.status(404).json({ error: "Document not found" });
    return;
  }

  res.status(200).json({
    documentId: String(document._id),
    status: document.status,
    sentenceCount: document.sentenceCount,
    charCount: document.charCount,
    errorMessage: document.errorMessage,
  });
});

router.get("/:id", async (req, res) => {
  if (!assertValidObjectId(req.params.id, res, "documentId")) return;
  const userId = (req as AuthenticatedRequest).user!.userId;
  const document = await Document.findOne({ _id: req.params.id, userId }).lean();
  if (!document) {
    res.status(404).json({ error: "Document not found" });
    return;
  }

  res.status(200).json(document);
});

router.delete("/:id", async (req, res) => {
  if (!assertValidObjectId(req.params.id, res, "documentId")) return;
  const userId = (req as AuthenticatedRequest).user!.userId;
  const deleted = await Document.findOneAndDelete({ _id: req.params.id, userId }).lean();
  if (!deleted) {
    res.status(404).json({ error: "Document not found" });
    return;
  }

  await Analysis.deleteMany({ documentId: deleted._id, userId });
  res.status(200).json({ deleted: true });
});

export default router;

import { lookup } from "dns/promises";
import net from "net";
import path from "path";
import { NextFunction, Request, Response, Router } from "express";
import {
  DEFAULT_JOB_OPTIONS,
  DOCUMENT_INPUT_TYPES,
  Document as DocumentModel,
} from "@veridex/shared";
import isLocalIp from "is-local-ip";
import { JSDOM } from "jsdom";
import multer from "multer";
import axios from "axios";
import { z } from "zod";

import { ingestionQueue } from "../lib/queues";
import { ingestRateLimiter } from "../middleware/rateLimiter";
import { validateRequest } from "../middleware/validateRequest";
import { AuthenticatedRequest } from "../types/auth";

const { Readability } = require("@mozilla/readability") as {
  Readability: new (document: unknown) => { parse: () => null | { title?: string; textContent?: string; byline?: string } };
};

const router = Router();
const ML_SERVICE_URL = process.env.ML_SERVICE_URL ?? "http://localhost:8000";

const TRANSCRIPT_EXTENSIONS = new Set([".txt", ".vtt", ".srt"]);
const TRANSCRIPT_MIMETYPES = new Set(["text/plain", "text/vtt", "application/x-subrip", "application/octet-stream"]);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 20 * 1024 * 1024,
  },
  fileFilter: (_req, file, callback) => {
    const ext = path.extname(file.originalname || "").toLowerCase();
    if (file.mimetype === "application/pdf" || TRANSCRIPT_MIMETYPES.has(file.mimetype) || TRANSCRIPT_EXTENSIONS.has(ext)) {
      callback(null, true);
      return;
    }
    callback(new Error("Only PDF or transcript (.txt, .vtt, .srt) uploads are allowed"));
  },
});

const normalizeMetadata = (value: unknown): Record<string, unknown> => {
  if (typeof value === "string" && value.trim()) {
    try {
      return JSON.parse(value) as Record<string, unknown>;
    } catch {
      return {};
    }
  }

  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }

  return {};
};

const ingestBodySchema = z
  .object({
    inputType: z.enum(DOCUMENT_INPUT_TYPES),
    text: z.string().trim().optional(),
    url: z.string().url().optional(),
    metadata: z.preprocess(normalizeMetadata, z.record(z.string(), z.unknown()).default({})),
  })
  .superRefine((value, ctx) => {
    if (value.inputType === "article_url" && !value.url) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["url"],
        message: "A valid url is required for article_url ingestion",
      });
    }
  });

function parseDate(value: unknown): Date | null {
  if (typeof value !== "string" || !value.trim()) {
    return null;
  }

  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function extractHtmlMetadata(document: {
  querySelector: (selector: string) => { getAttribute: (name: string) => string | null; textContent: string | null } | null;
}): { title: string | null; author: string | null; date: string | null } {
  const queryMeta = (...selectors: string[]): string | null => {
    for (const selector of selectors) {
      const element = document.querySelector(selector);
      const value = element?.getAttribute("content")?.trim() ?? element?.textContent?.trim();
      if (value) {
        return value;
      }
    }
    return null;
  };

  return {
    title: queryMeta("meta[property='og:title']", "meta[name='twitter:title']", "title"),
    author: queryMeta("meta[name='author']", "meta[property='article:author']", "meta[name='parsely-author']"),
    date: queryMeta(
      "meta[property='article:published_time']",
      "meta[name='pubdate']",
      "meta[name='publish-date']",
      "meta[name='date']",
      "time[datetime]",
    ),
  };
}

function isBlockedIp(address: string): boolean {
  const normalized = address.toLowerCase();
  if (normalized === "::1" || normalized === "::" || normalized === "0.0.0.0") {
    return true;
  }
  if (normalized.startsWith("::ffff:")) {
    const v4 = normalized.slice(7);
    return isBlockedIp(v4);
  }
  if (net.isIPv6(normalized)) {
    // Block unique local (fc00::/7) and link-local (fe80::/10) IPv6 addresses.
    return normalized.startsWith("fc") || normalized.startsWith("fd") || normalized.startsWith("fe8") || normalized.startsWith("fe9") || normalized.startsWith("fea") || normalized.startsWith("feb");
  }
  return isLocalIp(normalized);
}

async function assertPublicUrl(targetUrl: string): Promise<void> {
  const parsed = new URL(targetUrl);
  if (!["http:", "https:"].includes(parsed.protocol)) {
    throw new Error("Only HTTP(S) URLs are allowed");
  }

  const hostname = parsed.hostname.toLowerCase();
  if (hostname === "localhost" || hostname.endsWith(".local") || hostname.endsWith(".internal")) {
    throw new Error("Local addresses are not allowed");
  }

  if (net.isIP(hostname) && isBlockedIp(hostname)) {
    throw new Error("Local addresses are not allowed");
  }

  const records = await lookup(hostname, { all: true, verbatim: true });
  if (records.length === 0 || records.some((record) => isBlockedIp(record.address))) {
    throw new Error("Local addresses are not allowed");
  }
}

async function fetchPublicHtml(initialUrl: string): Promise<{ html: string; finalUrl: string }> {
  let currentUrl = initialUrl;

  for (let hop = 0; hop <= 3; hop += 1) {
    await assertPublicUrl(currentUrl);
    const response = await axios.get<string>(currentUrl, {
      timeout: 10_000,
      responseType: "text",
      maxRedirects: 0,
      maxContentLength: 5 * 1024 * 1024,
      maxBodyLength: 5 * 1024 * 1024,
      validateStatus: (status) => status >= 200 && status < 400,
      headers: {
        "User-Agent": "VeridexBot/1.0",
        Accept: "text/html,application/xhtml+xml",
      },
    });

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.location;
      if (!location || hop === 3) {
        throw new Error("Too many or invalid redirects");
      }
      currentUrl = new URL(location, currentUrl).toString();
      continue;
    }

    return { html: response.data, finalUrl: currentUrl };
  }

  throw new Error("Unable to fetch article URL");
}

async function fetchArticle(url: string): Promise<{
  text: string;
  finalUrl: string;
  sourceTitle: string | null;
  sourceAuthor: string | null;
  sourceDate: string | null;
}> {
  const { html, finalUrl } = await fetchPublicHtml(url);

  const dom = new JSDOM(html, { url: finalUrl });
  const readability = new Readability(dom.window.document);
  const article = readability.parse();
  const metadata = extractHtmlMetadata(dom.window.document);

  const text = article?.textContent?.trim();
  if (!text) {
    throw new Error("Unable to extract readable article text");
  }

  return {
    text,
    finalUrl,
    sourceTitle: article?.title?.trim() || metadata.title,
    sourceAuthor: article?.byline?.trim() || metadata.author,
    sourceDate: metadata.date,
  };
}

function parsePdfMagicBytes(buffer: Buffer): boolean {
  return buffer.subarray(0, 4).toString("utf8") === "%PDF";
}

function parseTranscriptBuffer(buffer: Buffer, filename: string): string {
  let content = buffer.toString("utf8").replace(/^\uFEFF/, "");
  const ext = path.extname(filename || "").toLowerCase();
  if (ext === ".vtt" || ext === ".srt") {
    content = content
      .replace(/^WEBVTT[^\n]*\n+/i, "")
      .replace(/^\d+\s*\r?\n/gm, "")
      .replace(/\d{2}:\d{2}:\d{2}[.,]\d{3}\s*-->\s*\d{2}:\d{2}:\d{2}[.,]\d{3}[^\n]*\r?\n?/g, "")
      .replace(/<[^>]+>/g, " ");
  }
  return content.replace(/\n{3,}/g, "\n\n").trim();
}

function normalizeRequestBody(req: Request, _res: Response, next: NextFunction): void {
  req.body = {
    ...req.body,
    metadata: normalizeMetadata(req.body?.metadata),
  };
  next();
}

router.post(
  "/",
  ingestRateLimiter,
  upload.single("file"),
  normalizeRequestBody,
  validateRequest(ingestBodySchema),
  async (req, res) => {
    const authReq = req as AuthenticatedRequest;
    const { inputType, text, url, metadata } = req.body as z.infer<typeof ingestBodySchema>;
    const userId = authReq.user!.userId;

    let rawText = text?.trim() ?? "";
    let sourceUrl: string | null = null;
    let sourceTitle: string | null =
      typeof metadata.sourceTitle === "string" && metadata.sourceTitle.trim() ? metadata.sourceTitle.trim() : null;
    let sourceAuthor: string | null = null;
    let sourceDate: Date | null = null;
    let ingestMetadata: Record<string, unknown> = { ...metadata };

    if (inputType === "article_url") {
      try {
        const article = await fetchArticle(url!);
        rawText = article.text;
        sourceUrl = article.finalUrl;
        sourceTitle = article.sourceTitle;
        sourceAuthor = article.sourceAuthor;
        sourceDate = parseDate(article.sourceDate);
        ingestMetadata = {
          ...ingestMetadata,
          sourceUrl,
          sourceTitle,
          sourceAuthor,
          sourceDate: sourceDate?.toISOString() ?? null,
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to fetch article URL";
        res.status(400).json({ error: message });
        return;
      }
    } else if (inputType === "pdf_upload") {
      const file = req.file;
      if (!file) {
        res.status(400).json({ error: "A PDF file is required for pdf_upload" });
        return;
      }

      if (file.mimetype !== "application/pdf" || !parsePdfMagicBytes(file.buffer)) {
        res.status(400).json({ error: "Uploaded file is not a valid PDF" });
        return;
      }

      sourceTitle = sourceTitle ?? file.originalname;
      sourceUrl = typeof metadata.sourceUrl === "string" ? metadata.sourceUrl : null;
      sourceAuthor = typeof metadata.sourceAuthor === "string" ? metadata.sourceAuthor : null;
      sourceDate = parseDate(metadata.sourceDate);
      ingestMetadata = {
        ...ingestMetadata,
        pdfBase64: file.buffer.toString("base64"),
        sourceUrl,
        sourceTitle,
        sourceAuthor,
        sourceDate: sourceDate?.toISOString() ?? null,
      };
    } else if (inputType === "transcript_upload") {
      if (req.file) {
        rawText = parseTranscriptBuffer(req.file.buffer, req.file.originalname);
        sourceTitle = sourceTitle ?? req.file.originalname;
      }
      if (!rawText) {
        res.status(400).json({ error: "Transcript text or a .txt/.vtt/.srt file is required" });
        return;
      }
    } else if (!rawText) {
      res.status(400).json({ error: "Text is required for this input type" });
      return;
    }

    const ingestPreview = await axios.post(
      `${ML_SERVICE_URL}/process/ingest`,
      {
        text: rawText,
        inputType,
        metadata: ingestMetadata,
      },
      { timeout: 30_000 },
    );

    const existingDocument = await DocumentModel.findOne({
      contentHash: ingestPreview.data.contentHash,
      userId,
    });

    if (existingDocument) {
      res.status(200).json({
        documentId: existingDocument._id,
        isDuplicate: true,
      });
      return;
    }

    if (!sourceTitle && ingestPreview.data.cleanedText) {
      sourceTitle = String(ingestPreview.data.cleanedText).slice(0, 72);
    }

    const document = await DocumentModel.create({
      userId,
      inputType,
      rawText: inputType === "pdf_upload" ? ingestPreview.data.cleanedText : rawText,
      cleanedText: ingestPreview.data.cleanedText,
      sourceUrl,
      sourceTitle,
      sourceAuthor,
      sourceDate,
      language: ingestPreview.data.language,
      charCount: ingestPreview.data.charCount,
      sentenceCount: ingestPreview.data.sentenceCount,
      sentences: ingestPreview.data.sentences,
      claims: [],
      status: "PENDING",
      contentHash: ingestPreview.data.contentHash,
      errorMessage: null,
    });

    await ingestionQueue.add(
      "ingestDocument",
      {
        documentId: String(document._id),
        userId,
      },
      DEFAULT_JOB_OPTIONS,
    );

    res.status(201).json({
      documentId: document._id,
      isDuplicate: false,
    });
  },
);

export default router;

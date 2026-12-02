import crypto from "crypto";
import { Router } from "express";
import { z } from "zod";

import { getInternalEventSecret } from "../lib/jwt";
import { addSseClient, emitToUser, removeSseClient } from "../lib/sse";
import { AuthenticatedRequest } from "../types/auth";

export const eventsRouter = Router();
export const internalEventsRouter = Router();

const internalEventSchema = z.object({
  userId: z.string().min(1),
  event: z.string().min(1),
  data: z.record(z.string(), z.unknown()).default({}),
});

eventsRouter.get("/stream", (req: AuthenticatedRequest, res) => {
  const userId = req.user!.userId;

  res.status(200);
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders?.();

  addSseClient(userId, res);
  res.write(`event: connected\ndata: ${JSON.stringify({ ok: true })}\n\n`);

  const heartbeat = setInterval(() => {
    if (!res.writableEnded) {
      res.write(": ping\n\n");
    }
  }, 25_000);

  req.on("close", () => {
    clearInterval(heartbeat);
    removeSseClient(userId, res);
  });
});

internalEventsRouter.post("/events", (req, res) => {
  const expected = Buffer.from(getInternalEventSecret());
  const providedHeader = String(req.headers["x-internal-secret"] ?? "");
  const provided = Buffer.from(providedHeader);

  if (expected.length !== provided.length || !crypto.timingSafeEqual(expected, provided)) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  const parsed = internalEventSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid event payload" });
    return;
  }

  emitToUser(parsed.data.userId, parsed.data.event, parsed.data.data);
  res.status(202).json({ delivered: true });
});

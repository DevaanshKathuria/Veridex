import { createServer, Server as HTTPServer } from "http";

import { connectToMongo, loadEnv } from "@veridex/shared";
import cookieParser from "cookie-parser";
import cors from "cors";
import express, { NextFunction, Request, Response } from "express";
import helmet from "helmet";
import mongoose from "mongoose";
import morgan from "morgan";

loadEnv();

import { closeQueues } from "./lib/queues";
import { closeAllSseClients } from "./lib/sse";
import { authMiddleware } from "./middleware/auth";
import { closeRateLimiterRedis } from "./middleware/rateLimiter";
import adminRouter from "./routes/admin";
import analysesRouter from "./routes/analyses";
import analyzeRouter from "./routes/analyze";
import authRouter from "./routes/auth";
import documentsRouter from "./routes/documents";
import { eventsRouter, internalEventsRouter } from "./routes/events";
import rootRouter from "./routes";
import ingestRouter from "./routes/ingest";
import metricsRouter from "./routes/metrics";
import statsRouter from "./routes/stats";

export const app = express();

if (process.env.NODE_ENV === "production") {
  // The production API is reachable only through the Caddy container. Trust
  // that single proxy so IP-based rate limits use the actual client address.
  app.set("trust proxy", 1);
}

const validateEnv = (): void => {
  const required = ["MONGODB_URI", "REDIS_URL", "JWT_ACCESS_SECRET", "JWT_REFRESH_SECRET", "ML_SERVICE_URL"];
  const missing = required.filter((key) => !process.env[key]);
  if (missing.length) {
    throw new Error(`Missing required env var${missing.length > 1 ? "s" : ""}: ${missing.join(", ")}`);
  }
};

const PORT = Number(process.env.PORT ?? 4000);
const CLIENT_URL = process.env.CLIENT_URL ?? "http://localhost:3000";
const MONGODB_URI = process.env.MONGODB_URI ?? "mongodb://127.0.0.1:27017/veridex";

let server: HTTPServer | null = null;
let shuttingDown = false;

app.use(helmet());
app.use(
  cors({
    origin: CLIENT_URL,
    credentials: true,
  }),
);
app.use(morgan("dev"));
app.use(cookieParser());
app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: true }));

app.get("/health", (_req, res) => {
  res.status(200).json({
    status: "ok",
    db: mongoose.connection.readyState === 1 ? "connected" : "disconnected",
    timestamp: new Date(),
  });
});

app.use("/internal", internalEventsRouter);
app.use("/api/auth", authRouter);
app.use("/api/events", authMiddleware, eventsRouter);
app.use("/api/ingest", authMiddleware, ingestRouter);
app.use("/api/documents", authMiddleware, documentsRouter);
app.use("/api/analyze", authMiddleware, analyzeRouter);
app.use("/api/analyses", analysesRouter);
app.use("/api/stats", authMiddleware, statsRouter);
app.use("/api/admin", authMiddleware, adminRouter);
app.use("/api/metrics", authMiddleware, metricsRouter);
app.use("/api", rootRouter);

app.use((err: Error & { status?: number }, _req: Request, res: Response, _next: NextFunction) => {
  console.error(err);
  const status = err.status || 500;
  const message =
    process.env.NODE_ENV === "production" && status >= 500
      ? "Internal server error"
      : err.message || "Internal server error";
  res.status(status).json({ error: message });
});

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`Received ${signal}, shutting down API gracefully...`);

  closeAllSseClients();
  await new Promise<void>((resolve) => {
    if (!server) {
      resolve();
      return;
    }
    server.close(() => resolve());
  });
  await Promise.allSettled([closeQueues(), closeRateLimiterRedis(), mongoose.disconnect()]);
  process.exit(0);
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

const startServer = async (): Promise<void> => {
  try {
    validateEnv();
    await connectToMongo(MONGODB_URI);

    server = createServer(app);
    server.listen(PORT, () => {
      console.log(`API listening on port ${PORT}`);
    });
  } catch (error) {
    console.error("Failed to start API", error);
    process.exit(1);
  }
};

void startServer();

import { connectToMongo, createRedisConnection, loadEnv, wait } from "@veridex/shared";
import { Worker } from "bullmq";
import mongoose from "mongoose";
import pino from "pino";

loadEnv();

import { processIngestionJob } from "./jobs/ingestDocument";
import { processVerificationJob } from "./jobs/verifyDocument";
import { closeDeadLetterResources, createDeadLetterWorker, deadLetterQueue } from "./queues/deadLetterQueue";

const logger = pino({ name: "veridex-worker" });

const redisConnection = createRedisConnection("Worker", {}, (msg) => logger.warn(msg));
const mongoUri = process.env.MONGODB_URI ?? "mongodb://127.0.0.1:27017/veridex";
const concurrency = Number(process.env.WORKER_CONCURRENCY ?? 3);

const connectToRedis = async (): Promise<void> => {
  while (redisConnection.status !== "ready") {
    try {
      await redisConnection.connect();
      logger.info("Redis connected");
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown Redis error";
      logger.warn({ error: message }, "Redis connection failed, retrying in 5s");
      await wait(5_000);
    }
  }
};

const attachDeadLetterHandler = (worker: Worker, queueName: string): void => {
  worker.on("failed", async (job, err) => {
    const attempts = job?.opts.attempts ?? 3;
    if (job && job.attemptsMade >= attempts) {
      await deadLetterQueue
        .add("dead-letter", {
          originalQueue: queueName,
          jobId: job.id,
          jobData: job.data,
          errorStack: err.stack || err.message,
        })
        .catch((error) => logger.error({ error }, `Failed to enqueue ${queueName} dead letter`));
    }
  });
};

const startWorkers = async (): Promise<void> => {
  await connectToMongo(
    mongoUri,
    () => logger.info("MongoDB connected"),
    (error) => logger.error({ error }, "MongoDB connection failed, retrying in 5s"),
  );
  await connectToRedis();

  const ingestionWorker = new Worker("ingestion-jobs", processIngestionJob, {
    connection: redisConnection,
    concurrency,
  });

  const verificationWorker = new Worker("verification-jobs", processVerificationJob, {
    connection: redisConnection,
    concurrency,
  });

  const deadLetterWorker = createDeadLetterWorker();

  attachDeadLetterHandler(ingestionWorker, "ingestion-jobs");
  attachDeadLetterHandler(verificationWorker, "verification-jobs");

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, "Shutting down workers gracefully");
    await Promise.allSettled([
      ingestionWorker.close(),
      verificationWorker.close(),
      deadLetterWorker.close(),
      closeDeadLetterResources(),
      redisConnection.quit(),
      mongoose.disconnect(),
    ]);
    process.exit(0);
  };

  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));

  logger.info("worker started");
};

void startWorkers();

import { DeadLetterLog, createQueue, createRedisConnection } from "@veridex/shared";
import { Worker } from "bullmq";
import axios from "axios";
import pino from "pino";

const logger = pino({ name: "veridex-dead-letter-worker" });

const connection = createRedisConnection("Dead-letter", {}, (msg) => logger.warn(msg));
export const deadLetterQueue = createQueue("dead-letter", connection, "dead-letter");

export function createDeadLetterWorker(): Worker {
  let workerWarningShown = false;
  const worker = new Worker(
    "dead-letter",
    async (job) => {
      logger.error({ jobId: job.id, queue: job.data.originalQueue }, "Dead letter job received");

      await DeadLetterLog.create({
        queueName: job.data.originalQueue || "unknown",
        jobId: String(job.data.jobId || job.id),
        jobData: job.data,
        errorStack: job.data.errorStack || "Unknown error",
        failedAt: new Date(),
      });

      if (process.env.ALERT_WEBHOOK) {
        await axios
          .post(process.env.ALERT_WEBHOOK, {
            text: `Dead letter job in queue ${job.data.originalQueue}: ${job.data.errorStack?.slice(0, 200)}`,
          })
          .catch(() => undefined);
      }
    },
    { connection },
  );

  worker.on("error", (error) => {
    if (!workerWarningShown) {
      logger.warn({ error: error.message }, "Dead-letter worker unavailable");
      workerWarningShown = true;
    }
  });
  return worker;
}

export async function closeDeadLetterResources(): Promise<void> {
  await Promise.allSettled([deadLetterQueue.close(), connection.quit()]);
}

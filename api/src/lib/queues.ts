import { createQueue, createRedisConnection } from "@veridex/shared";

const redisConnection = createRedisConnection("API queue");

export const ingestionQueue = createQueue("ingestion-jobs", redisConnection, "ingestion");
export const verificationQueue = createQueue("verification-jobs", redisConnection, "verification");

export async function closeQueues(): Promise<void> {
  await Promise.allSettled([
    ingestionQueue.close(),
    verificationQueue.close(),
    redisConnection.quit(),
  ]);
}

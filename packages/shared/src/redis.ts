import { Queue } from "bullmq";
import IORedis, { RedisOptions } from "ioredis";
import mongoose from "mongoose";

export const DEFAULT_JOB_OPTIONS = {
  attempts: 3,
  backoff: {
    type: "exponential" as const,
    delay: 2_000,
  },
};

export const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export function createRedisConnection(
  label: string,
  options: RedisOptions = {},
  onLog: (msg: string) => void = (msg) => console.warn(msg),
): IORedis {
  const client = new IORedis(process.env.REDIS_URL ?? "redis://127.0.0.1:6379", {
    lazyConnect: true,
    maxRetriesPerRequest: null,
    retryStrategy: () => null,
    ...options,
  });

  let warned = false;
  client.on("error", (error) => {
    if (process.env.NODE_ENV !== "test" && !warned) {
      onLog(`${label} Redis unavailable: ${error.message}`);
      warned = true;
    }
  });

  return client;
}

export function createQueue(name: string, connection: IORedis, label = name): Queue {
  const queue = new Queue(name, { connection });
  let warned = false;
  queue.on("error", (error) => {
    if (process.env.NODE_ENV !== "test" && !warned) {
      console.warn(`Queue ${label} unavailable: ${error.message}`);
      warned = true;
    }
  });
  return queue;
}

export async function connectToMongo(
  uri: string,
  onConnected: () => void = () => console.log("MongoDB connected"),
  onFailed: (error: unknown) => void = (error) => console.error("MongoDB connection failed, retrying in 5s", error),
): Promise<void> {
  while (mongoose.connection.readyState !== 1) {
    try {
      await mongoose.connect(uri);
      onConnected();
      return;
    } catch (error) {
      onFailed(error);
      await wait(5_000);
    }
  }
}

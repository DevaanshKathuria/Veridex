import { createRedisConnection } from "@veridex/shared";
import rateLimit, { ipKeyGenerator, RateLimitRequestHandler } from "express-rate-limit";
import { RedisReply, RedisStore } from "rate-limit-redis";

import { AuthenticatedRequest } from "../types/auth";

const useRedisRateLimiter =
  process.env.REDIS_RATE_LIMITER === "redis" || process.env.NODE_ENV === "production";

const redisClient = useRedisRateLimiter ? createRedisConnection("Rate limiter") : null;

function redisStore(prefix: string): RedisStore | undefined {
  if (!redisClient) return undefined;
  return new RedisStore({
    prefix,
    sendCommand: (command: string, ...args: string[]) =>
      redisClient.call(command, ...args) as Promise<RedisReply>,
  });
}

function keyGenerator(req: AuthenticatedRequest): string {
  return req.user?.userId ?? ipKeyGenerator(req.ip ?? req.socket.remoteAddress ?? "");
}

function createLimiter(prefix: string, windowMs: number, max: number): RateLimitRequestHandler {
  return rateLimit({
    windowMs,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    store: redisStore(prefix),
    passOnStoreError: true,
    keyGenerator,
  });
}

export const authRateLimiter = createLimiter("rl:auth:", 15 * 60 * 1000, 5);
export const refreshRateLimiter = createLimiter("rl:refresh:", 15 * 60 * 1000, 30);
export const analyzeRateLimiter = createLimiter("rl:analyze:", 60 * 60 * 1000, 20);
export const ingestRateLimiter = createLimiter("rl:ingest:", 60 * 60 * 1000, 10);
export const metricsRateLimiter = createLimiter("rl:metrics:", 60 * 1000, 30);

export async function closeRateLimiterRedis(): Promise<void> {
  if (redisClient) {
    await redisClient.quit().catch(() => undefined);
  }
}

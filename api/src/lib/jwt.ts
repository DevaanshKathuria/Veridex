import crypto from "crypto";
import jwt, { JwtPayload } from "jsonwebtoken";

export type AccessTokenPayload = JwtPayload & {
  sub?: string;
  userId?: string;
  id?: string;
  email?: string;
  plan?: "FREE" | "PRO";
  role?: "USER" | "ADMIN";
};

export function getAccessSecret(): string {
  const secret = process.env.JWT_ACCESS_SECRET;
  if (!secret) {
    throw new Error("JWT_ACCESS_SECRET is required");
  }
  return secret;
}

export function getInternalEventSecret(): string {
  return (
    process.env.INTERNAL_EVENT_SECRET ||
    crypto.createHash("sha256").update(getAccessSecret()).digest("hex")
  );
}

export function verifyAccessToken(token: string): AccessTokenPayload & { userId: string } {
  const decoded = jwt.verify(token, getAccessSecret()) as AccessTokenPayload | string;
  if (typeof decoded === "string") {
    throw new Error("Invalid token payload");
  }
  const userId = decoded.userId ?? decoded.sub ?? decoded.id;
  if (!userId) {
    throw new Error("Invalid token payload");
  }
  return { ...decoded, userId: String(userId) };
}

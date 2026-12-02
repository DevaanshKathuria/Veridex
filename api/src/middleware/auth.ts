import { NextFunction, Response } from "express";

import { verifyAccessToken } from "../lib/jwt";
import { AuthenticatedRequest } from "../types/auth";

export function authMiddleware(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization;
  if (!authHeader?.startsWith("Bearer ")) {
    res.status(401).json({ error: "Missing or invalid authorization header" });
    return;
  }

  const token = authHeader.slice("Bearer ".length).trim();

  try {
    const decoded = verifyAccessToken(token);
    req.user = {
      userId: decoded.userId,
      id: decoded.userId,
      email: String(decoded.email ?? ""),
      plan: decoded.plan === "PRO" ? "PRO" : "FREE",
      role: decoded.role === "ADMIN" ? "ADMIN" : "USER",
    };
    next();
  } catch {
    res.status(401).json({ error: "Invalid or expired token" });
  }
}

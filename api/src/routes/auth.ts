import crypto from "crypto";

import { Analysis, Document, RefreshToken, User } from "@veridex/shared";
import bcrypt from "bcryptjs";
import { Response, Router } from "express";
import jwt from "jsonwebtoken";
import { z } from "zod";

import { getAccessSecret } from "../lib/jwt";
import { authMiddleware } from "../middleware/auth";
import { authRateLimiter, refreshRateLimiter } from "../middleware/rateLimiter";
import { validateRequest } from "../middleware/validateRequest";
import { AuthenticatedRequest } from "../types/auth";

const router = Router();

const ACCESS_TOKEN_TTL = "15m";
const REFRESH_TOKEN_COOKIE = "refreshToken";

const authSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  email: z.string().trim().email().toLowerCase(),
  password: z.string().min(8).max(128),
});

const registerSchema = authSchema.extend({
  name: z.string().trim().min(2).max(120),
});

const passwordSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: z.string().min(8).max(128),
});

const deleteAccountSchema = z.object({
  confirmEmail: z.string().trim().email().toLowerCase(),
});

function signAccessToken(user: {
  _id: unknown;
  email: string;
  plan: "FREE" | "PRO";
  role?: "USER" | "ADMIN";
}): string {
  return jwt.sign(
    {
      userId: String(user._id),
      email: user.email,
      plan: user.plan,
      role: user.role ?? "USER",
    },
    getAccessSecret(),
    { expiresIn: ACCESS_TOKEN_TTL },
  );
}

function newRefreshToken(): string {
  return crypto.randomBytes(64).toString("hex");
}

function refreshExpiry(): Date {
  return new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
}

function cookieOptions() {
  return {
    httpOnly: true,
    sameSite: "strict" as const,
    secure: process.env.NODE_ENV === "production",
  };
}

function setRefreshCookie(res: Response, token: string): void {
  res.cookie(REFRESH_TOKEN_COOKIE, token, {
    ...cookieOptions(),
    expires: refreshExpiry(),
  });
}

function clearRefreshCookie(res: Response): void {
  res.clearCookie(REFRESH_TOKEN_COOKIE, cookieOptions());
}

async function createRefreshToken(userId: unknown): Promise<string> {
  const token = newRefreshToken();
  await RefreshToken.create({
    userId,
    token,
    expiresAt: refreshExpiry(),
  });
  return token;
}

function publicUser(user: {
  _id: unknown;
  name: string;
  email: string;
  plan: "FREE" | "PRO";
  role?: "USER" | "ADMIN";
  analysesCount?: number;
  dailyAnalysesUsed?: number;
}) {
  return {
    id: String(user._id),
    name: user.name,
    email: user.email,
    plan: user.plan,
    role: user.role ?? "USER",
    analysesCount: user.analysesCount ?? 0,
    dailyAnalysesUsed: user.dailyAnalysesUsed ?? 0,
  };
}

router.post("/register", authRateLimiter, validateRequest(registerSchema), async (req, res) => {
  const { name, email, password } = req.body as z.infer<typeof registerSchema>;
  const existing = await User.findOne({ email });
  if (existing) {
    res.status(409).json({ error: "Email is already registered" });
    return;
  }

  const passwordHash = await bcrypt.hash(password, 12);
  const user = await User.create({
    name,
    email,
    passwordHash,
    plan: "FREE",
    role: "USER",
    analysesCount: 0,
    dailyAnalysesUsed: 0,
    lastAnalysisDate: new Date(0),
  });

  const accessToken = signAccessToken(user);
  const refreshToken = await createRefreshToken(user._id);
  setRefreshCookie(res, refreshToken);

  res.status(201).json({ accessToken, user: publicUser(user) });
});

router.post("/login", authRateLimiter, validateRequest(authSchema.omit({ name: true })), async (req, res) => {
  const { email, password } = req.body as z.infer<typeof authSchema>;
  const user = await User.findOne({ email });
  if (!user) {
    res.status(401).json({ error: "Invalid email or password" });
    return;
  }

  const valid = await bcrypt.compare(password, user.passwordHash);
  if (!valid) {
    res.status(401).json({ error: "Invalid email or password" });
    return;
  }

  const accessToken = signAccessToken(user);
  const refreshToken = await createRefreshToken(user._id);
  setRefreshCookie(res, refreshToken);

  res.status(200).json({ accessToken, user: publicUser(user) });
});

router.post("/refresh", refreshRateLimiter, async (req, res) => {
  const token = req.cookies?.[REFRESH_TOKEN_COOKIE];
  if (!token) {
    res.status(401).json({ error: "Missing refresh token" });
    return;
  }

  // Atomically consume the single-use refresh token to rotate it.
  const stored = await RefreshToken.findOneAndDelete({
    token,
    expiresAt: { $gt: new Date() },
  });
  if (!stored) {
    clearRefreshCookie(res);
    res.status(401).json({ error: "Invalid refresh token" });
    return;
  }

  const user = await User.findById(stored.userId);
  if (!user) {
    clearRefreshCookie(res);
    res.status(401).json({ error: "User not found" });
    return;
  }

  const nextRefreshToken = await createRefreshToken(user._id);
  setRefreshCookie(res, nextRefreshToken);
  res.status(200).json({ accessToken: signAccessToken(user), user: publicUser(user) });
});

router.post("/logout", async (req, res) => {
  const token = req.cookies?.[REFRESH_TOKEN_COOKIE];
  if (token) {
    await RefreshToken.deleteOne({ token });
  }
  clearRefreshCookie(res);
  res.status(200).json({ success: true });
});

router.get("/me", authMiddleware, async (req, res) => {
  const authReq = req as AuthenticatedRequest;
  const user = await User.findById(authReq.user!.userId).select("-passwordHash").lean();
  if (!user) {
    res.status(404).json({ error: "User not found" });
    return;
  }

  res.status(200).json(publicUser(user));
});

router.patch("/password", authMiddleware, validateRequest(passwordSchema), async (req, res) => {
  const authReq = req as AuthenticatedRequest;
  const { currentPassword, newPassword } = req.body as z.infer<typeof passwordSchema>;

  const user = await User.findById(authReq.user!.userId);
  if (!user) {
    res.status(404).json({ error: "User not found" });
    return;
  }

  const valid = await bcrypt.compare(currentPassword, user.passwordHash);
  if (!valid) {
    res.status(401).json({ error: "Current password is incorrect" });
    return;
  }

  user.passwordHash = await bcrypt.hash(newPassword, 12);
  await user.save();

  await RefreshToken.deleteMany({ userId: user._id });
  const refreshToken = await createRefreshToken(user._id);
  setRefreshCookie(res, refreshToken);

  res.status(200).json({ updated: true, accessToken: signAccessToken(user) });
});

router.delete("/me", authMiddleware, validateRequest(deleteAccountSchema), async (req, res) => {
  const authReq = req as AuthenticatedRequest;
  const { confirmEmail } = req.body as z.infer<typeof deleteAccountSchema>;

  const user = await User.findById(authReq.user!.userId);
  if (!user) {
    res.status(404).json({ error: "User not found" });
    return;
  }

  if (confirmEmail.toLowerCase() !== user.email.toLowerCase()) {
    res.status(400).json({ error: "Confirmation email does not match" });
    return;
  }

  await Promise.all([
    Analysis.deleteMany({ userId: user._id }),
    Document.deleteMany({ userId: user._id }),
    RefreshToken.deleteMany({ userId: user._id }),
    User.deleteOne({ _id: user._id }),
  ]);

  clearRefreshCookie(res);
  res.status(200).json({ deleted: true });
});

export default router;

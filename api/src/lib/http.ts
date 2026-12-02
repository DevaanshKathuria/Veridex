import { Response } from "express";
import { Types } from "mongoose";

export function pagination(query: { page?: unknown; limit?: unknown }, defaultLimit = 20) {
  const page = Math.max(Number(query.page ?? 1) || 1, 1);
  const limit = Math.min(Math.max(Number(query.limit ?? defaultLimit) || defaultLimit, 1), 100);
  return { page, limit, skip: (page - 1) * limit };
}

export function assertValidObjectId(id: string | string[] | undefined, res: Response, label = "ID"): id is string {
  if (typeof id !== "string" || !Types.ObjectId.isValid(id)) {
    res.status(400).json({ error: `Invalid ${label}` });
    return false;
  }
  return true;
}

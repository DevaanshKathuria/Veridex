import { Request } from "express";

export type RequestUser = {
  userId: string;
  id?: string;
  email: string;
  plan: "FREE" | "PRO";
  role: "USER" | "ADMIN";
};

export type AuthenticatedRequest = Request & {
  user?: RequestUser;
};

import crypto from "node:crypto";
import axios from "axios";

const API_INTERNAL_URL = (process.env.API_INTERNAL_URL ?? `http://127.0.0.1:${process.env.PORT ?? 4000}`).replace(/\/$/, "");

function internalSecret(): string {
  if (process.env.INTERNAL_EVENT_SECRET) {
    return process.env.INTERNAL_EVENT_SECRET;
  }
  return crypto
    .createHash("sha256")
    .update(process.env.JWT_ACCESS_SECRET ?? "")
    .digest("hex");
}

export async function emitToUser(
  userId: string,
  event: string,
  data: Record<string, unknown>,
): Promise<void> {
  try {
    await axios.post(
      `${API_INTERNAL_URL}/internal/events`,
      { userId, event, data },
      {
        headers: { "x-internal-secret": internalSecret() },
        timeout: 3_000,
      },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown event delivery error";
    console.warn(`Failed to deliver SSE event ${event}: ${message}`);
  }
}

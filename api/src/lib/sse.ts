import { Response } from "express";

const clientsByUser = new Map<string, Set<Response>>();

export function addSseClient(userId: string, res: Response): void {
  let set = clientsByUser.get(userId);
  if (!set) {
    set = new Set();
    clientsByUser.set(userId, set);
  }
  set.add(res);
}

export function removeSseClient(userId: string, res: Response): void {
  const set = clientsByUser.get(userId);
  if (!set) return;
  set.delete(res);
  if (set.size === 0) {
    clientsByUser.delete(userId);
  }
}

export function emitToUser(userId: string, event: string, data: object): void {
  const clients = clientsByUser.get(userId);
  if (!clients || clients.size === 0) return;
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of clients) {
    if (!res.writableEnded) {
      res.write(payload);
    }
  }
}

export function closeAllSseClients(): void {
  for (const clients of clientsByUser.values()) {
    for (const res of clients) {
      if (!res.writableEnded) {
        res.end();
      }
    }
  }
  clientsByUser.clear();
}

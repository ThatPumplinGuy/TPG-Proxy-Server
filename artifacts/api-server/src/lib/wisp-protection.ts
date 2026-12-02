import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { logger } from "./logger";
import { routeProxyUpgrade } from "./proxy-runtime";

const maxActiveConnections = 100;
const maxUpgradesPerMinute = 120;
const upgradeWindowMs = 60_000;
const rejectionLogIntervalMs = 5_000;

const activeSockets = new Set<Duplex>();
let recentUpgrades: number[] = [];
let lastRejectionLogAt = 0;

function headerValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function isSameOrigin(req: IncomingMessage): boolean {
  const origin = headerValue(req.headers.origin);
  const host = headerValue(req.headers.host);
  if (!origin || !host) return false;

  try {
    const parsedOrigin = new URL(origin);
    if (parsedOrigin.host.toLowerCase() !== host.toLowerCase()) return false;
    return (
      parsedOrigin.protocol === "https:" ||
      parsedOrigin.hostname === "localhost" ||
      parsedOrigin.hostname === "127.0.0.1"
    );
  } catch {
    return false;
  }
}

function rejectUpgrade(
  socket: Duplex,
  status: 403 | 429 | 503,
  reason: string,
): void {
  const labels = {
    403: "Forbidden",
    429: "Too Many Requests",
    503: "Service Unavailable",
  };
  const response =
    `HTTP/1.1 ${status} ${labels[status]}\r\n` +
    "Connection: close\r\n" +
    "Content-Length: 0\r\n\r\n";
  socket.end(response);

  const now = Date.now();
  if (now - lastRejectionLogAt >= rejectionLogIntervalMs) {
    lastRejectionLogAt = now;
    logger.warn(
      { reason, activeConnections: activeSockets.size },
      "Rejected proxy WebSocket upgrade.",
    );
  }
}

export function routeProtectedProxyUpgrade(
  req: IncomingMessage,
  socket: Duplex,
  head: Buffer,
): boolean {
  const pathname = (req.url || "/").split("?", 1)[0];
  if (!pathname.startsWith("/wisp/")) return false;

  if (!isSameOrigin(req)) {
    rejectUpgrade(socket, 403, "origin");
    return true;
  }

  const now = Date.now();
  recentUpgrades = recentUpgrades.filter(
    (timestamp) => now - timestamp < upgradeWindowMs,
  );
  if (recentUpgrades.length >= maxUpgradesPerMinute) {
    rejectUpgrade(socket, 429, "upgrade-rate");
    return true;
  }
  if (activeSockets.size >= maxActiveConnections) {
    rejectUpgrade(socket, 503, "connection-capacity");
    return true;
  }

  recentUpgrades.push(now);
  activeSockets.add(socket);
  const removeSocket = () => activeSockets.delete(socket);
  socket.once("close", removeSocket);
  socket.once("error", removeSocket);

  let accepted: boolean;
  try {
    accepted = routeProxyUpgrade(req, socket, head);
  } catch (error) {
    removeSocket();
    socket.removeListener("close", removeSocket);
    socket.removeListener("error", removeSocket);
    throw error;
  }
  if (!accepted) {
    removeSocket();
    socket.removeListener("close", removeSocket);
    socket.removeListener("error", removeSocket);
    return false;
  }
  return true;
}

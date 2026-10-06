import { bootstrap } from "@mercuryworkshop/proxy-bootstrap";
import type { IncomingMessage, ServerResponse } from "node:http";
import { resolve, sep } from "node:path";
import type { Duplex } from "node:stream";
import { logger } from "./logger";

export type ProxyStatus = {
  status: "starting" | "ready" | "error";
  message: string;
  transport: "libcurl";
  wispPath: string;
};

type BootstrapRoutes = Awaited<ReturnType<typeof bootstrap>>;

const wispPath = "/wisp/";
let proxyStatus: ProxyStatus = {
  status: "starting",
  message: "Starting the Scramjet server runtime.",
  transport: "libcurl",
  wispPath,
};
let routes: BootstrapRoutes | undefined;

export function getProxyStatus(): ProxyStatus {
  return { ...proxyStatus };
}

export async function startProxyRuntime(): Promise<void> {
  try {
    const downloadedFilesDir =
      resolve(process.cwd(), "artifacts/api-server/.cache/scramjet") + sep;
    routes = await bootstrap({ downloadedFilesDir });
    proxyStatus = {
      ...proxyStatus,
      status: "ready",
      message: "Scramjet bootstrap is ready.",
    };
    logger.info("Scramjet bootstrap is ready.");
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Scramjet bootstrap failed.";
    proxyStatus = { ...proxyStatus, status: "error", message };
    logger.error({ err: error }, "Scramjet bootstrap failed.");
  }
}

export function proxyBootstrapMiddleware(
  req: IncomingMessage,
  res: ServerResponse,
  next: (error?: unknown) => void,
): void {
  if (routes?.routeRequest(req, res)) return;
  next();
}

export function routeProxyUpgrade(
  req: IncomingMessage,
  socket: Duplex,
  head: Buffer,
): boolean {
  return routes?.routeUpgrade(req, socket, head) ?? false;
}

import app from "./app";
import { createServer } from "node:http";
import { logger } from "./lib/logger";
import { startProxyRuntime } from "./lib/proxy-runtime";
import { routeProtectedProxyUpgrade } from "./lib/wisp-protection";

const rawPort = process.env["PORT"];

if (!rawPort) {
  throw new Error(
    "PORT environment variable is required but was not provided.",
  );
}

const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

const server = createServer(app);

server.on("upgrade", (req, socket, head) => {
  if (!routeProtectedProxyUpgrade(req, socket, head)) socket.destroy();
});

server.listen(port, () => {
  logger.info({ port }, "Server listening");
  void startProxyRuntime();
});

server.on("error", (err) => {
  if (err) {
    logger.error({ err }, "Error listening on port");
    process.exit(1);
  }
});

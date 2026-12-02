import { createServer } from "node:http";
import app from "../../artifacts/api-server/src/app";
import { startProxyRuntime } from "../../artifacts/api-server/src/lib/proxy-runtime";
import { routeProtectedProxyUpgrade } from "../../artifacts/api-server/src/lib/wisp-protection";

const server = createServer(app);

process.env.OBJECT_STORAGE_PROVIDER = "netlify-blobs";

server.on("upgrade", (request, socket, head) => {
  if (!routeProtectedProxyUpgrade(request, socket, head)) {
    socket.destroy();
  }
});

void startProxyRuntime();

export default server;

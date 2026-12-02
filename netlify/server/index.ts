import { createServer } from "node:http";
import app from "../../artifacts/api-server/src/app";
import {
  routeProxyUpgrade,
  startProxyRuntime,
} from "../../artifacts/api-server/src/lib/proxy-runtime";

const server = createServer(app);

server.on("upgrade", (request, socket, head) => {
  if (!routeProxyUpgrade(request, socket, head)) {
    socket.destroy();
  }
});

void startProxyRuntime();

export default server;

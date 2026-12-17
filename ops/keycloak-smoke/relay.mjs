// A disposable TLS pass-through. No app data or credentials are logged.
import { createServer, connect } from "node:net";
const target = process.argv[2];
if (!["pwiki", "keycloak"].includes(target)) process.exit(2);
createServer(socket => {
  const upstream = connect({ host: target, port: 8443 });
  socket.on("error", () => upstream.destroy());
  upstream.on("error", () => socket.destroy());
  socket.on("close", () => upstream.destroy());
  upstream.on("close", () => socket.destroy());
  socket.pipe(upstream).pipe(socket);
}).listen(8443);

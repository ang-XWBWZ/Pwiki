#!/usr/bin/env node
// The Docker bridge address is process configuration, never taken from a request.
// Docker translates the explicitly published host loopback port to this address.
import { readFile } from "node:fs/promises";
import { networkInterfaces } from "node:os";
import { startRemoteServer } from "../mcp/remote/server.mjs";

try {
  if (process.getuid?.() === 0) throw new Error("A non-root container user is required.");
  const candidates = Object.values(networkInterfaces()).flat().filter(
    item => item && item.family === "IPv4" && !item.internal,
  );
  if (candidates.length !== 1) {
    throw new Error("Exactly one primary IPv4 Docker bridge interface is required.");
  }
  const config = JSON.parse(await readFile("/etc/pwiki/server.json", "utf8"));
  const server = await startRemoteServer({
    ...config,
    bindHost: candidates[0].address,
    bindPort: 8443,
    allowNonLoopback: true,
  });
  console.log("Pwiki Docker MCP ready: " + server.url.href);
  let stopping = false;
  async function stop() {
    if (stopping) return;
    stopping = true;
    try { await server.close(); }
    catch { process.exitCode = 1; }
  }
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
} catch {
  console.error("Pwiki Docker startup failed. Check bridge, server configuration and secret ownership.");
  process.exitCode = 1;
}

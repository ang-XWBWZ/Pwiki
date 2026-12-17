import { chmodSync } from "node:fs";

for (const file of ["cli/dist/index.js", "mcp/dist/index.js", "api/dist/server.js", "webpage/dist/server.js"]) {
  chmodSync(new URL("../" + file, import.meta.url), 0o755);
}

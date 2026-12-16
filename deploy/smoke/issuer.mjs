// Compose smoke fixture only. Never use as an OAuth service or on a published interface.
import { createServer } from "node:https";
import { readFileSync } from "node:fs";

const issuer = "https://idp:8444";
const secret = "fixture-secret"; // this value is not used outside smoke tests.
const basic = "Basic " + Buffer.from("fixture-client:" + secret).toString("base64");
const ip = process.env.PWIKI_FIXTURE_RESOURCE;
if (!/^https:\/\/127\.0\.0\.1:\d+\/mcp$/.test(ip)) throw new Error("Smoke needs a loopback resource");
const initial = { key: readFileSync("/fixture/smoke.key"), cert: readFileSync("/fixture/ca.pem") };
createServer(initial, async (req, res) => {
  if (req.method !== "POST" || req.url !== "/introspect") return res.writeHead(404).end();
  if (req.headers.authorization !== basic) return res.writeHead(401).end();
  const chunks = [];
  let size = 0;
  for await (const part of req) {
    size += part.length;
    if (size > 4096) return res.writeHead(413).end();
    chunks.push(part);
  }
  const token = new URLSearchParams(Buffer.concat(chunks).toString()).get("token");
  const sub = token === "fixture-reader" ? "reader" : token === "fixture-writer" ? "writer" : null;
  const scope = token === "fixture-writer" ? "pwiki:read pwiki:write" : "pwiki:read";
  const data = sub ? { active: true, iss: issuer, aud: ip, sub, scope, exp: Math.floor(Date.now() / 1000) + 300 }
    : { active: false };
  res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(data));
}).listen(8444);

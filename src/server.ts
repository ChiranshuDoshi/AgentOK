import { randomBytes } from "node:crypto";
import { createApp } from "./app.ts";

const port = Number(process.env.PORT ?? "3000");
if (!Number.isInteger(port) || port < 1024 || port > 65535) {
  throw new Error("PORT must be an integer between 1024 and 65535.");
}
const origin = `http://localhost:${port}`;
const agentToken = process.env.AGENTOK_AGENT_TOKEN ?? randomBytes(32).toString("base64url");
if (agentToken.length < 32 || !/^[A-Za-z0-9_-]+$/.test(agentToken)) {
  throw new Error("AGENTOK_AGENT_TOKEN must contain at least 32 URL-safe characters.");
}
const setupCode = randomBytes(18).toString("base64url");

createApp({ origin, agentToken, setupCode }).listen(port, "127.0.0.1", () => {
  console.log(`Reviewer URL: ${origin}`);
  console.log(`One-time reviewer setup code: ${setupCode}`);
  if (!process.env.AGENTOK_AGENT_TOKEN) console.log(`Agent token: ${agentToken}`);
});

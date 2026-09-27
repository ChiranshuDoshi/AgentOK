import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { createApp } from "../src/app.ts";

test("localhost API separates the agent and reviewer and blocks unsigned payment", async (t) => {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const address = server.address();
  assert(address && typeof address !== "string");
  const origin = `http://localhost:${address.port}`;
  server.on("request", createApp({ origin, agentToken: "agent-secret", setupCode: "review-secret" }));

  const agent = { authorization: "Bearer agent-secret" };
  const json = { "content-type": "application/json" };
  const setup = { method: "POST", body: JSON.stringify({ code: "review-secret" }) };
  assert.equal((await fetch(`${origin}/api/agent/catalog`)).status, 401);
  assert.equal((await fetch(`${origin}/api/review/purchases`, { headers: agent })).status, 401);
  assert.equal((await fetch(`${origin}/api/review/session`, {
    ...setup, headers: { ...json, origin: "http://unrelated.example" },
  })).status, 403);

  const signIn = () => fetch(`${origin}/api/review/session`, { ...setup, headers: { ...json, origin } });
  const session = await signIn();
  assert.equal(session.status, 201);
  const setCookie = session.headers.get("set-cookie");
  assert.match(setCookie ?? "", /HttpOnly; Secure; SameSite=Strict/);
  assert.equal((await signIn()).status, 403);
  const cookie = setCookie?.split(";")[0] ?? "";
  const reviewer = { cookie, origin };
  assert.equal((await fetch(`${origin}/api/agent/catalog`, { headers: reviewer })).status, 401);

  const create = (payload: object) => fetch(`${origin}/api/agent/purchases`, {
    method: "POST", headers: { ...agent, ...json }, body: JSON.stringify(payload),
  });
  assert.equal((await create({ sku: "desk-lamp", amountMinor: 1 })).status, 400);
  const result = await create({ sku: "desk-lamp" });
  assert.equal(result.status, 201);
  const purchase = await result.json();
  const payURL = `${origin}/api/agent/purchases/${purchase.id}/pay`;
  assert.equal((await fetch(payURL, { method: "POST", headers: agent })).status, 409);
  assert.equal((await fetch(payURL, {
    method: "POST", headers: { ...agent, ...json }, body: '{"amountMinor":1}',
  })).status, 400);
  assert.equal((await fetch(`${origin}/api/review/purchases/${purchase.id}/options`, {
    method: "POST", headers: reviewer,
  })).status, 409);
  const denied = await fetch(`${origin}/api/review/purchases/${purchase.id}/deny`, {
    method: "POST", headers: reviewer,
  });
  assert.equal((await denied.json()).status, "denied");
  assert.equal((await fetch(payURL, { method: "POST", headers: agent })).status, 409);
});

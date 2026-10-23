import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { chromium } from "playwright";
import { createApp } from "../src/app.ts";

test("browser passkey authorizes one exact mock payment for the Python agent", { timeout: 30_000 }, async (t) => {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const address = server.address();
  assert(address && typeof address !== "string");
  const origin = `http://localhost:${address.port}`;
  const agentToken = "e2e-agent-token";
  const setupCode = "e2e-review-code";
  server.on("request", createApp({ origin, agentToken, setupCode }));

  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN });
  t.after(() => browser.close());
  const context = await browser.newContext({ locale: "en-US", viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  const devtools = await context.newCDPSession(page);
  await devtools.send("WebAuthn.enable");
  await devtools.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2", transport: "internal", hasResidentKey: true,
      hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true,
    },
  });
  await page.goto(origin);
  assert(await page.getByRole("heading", { name: "Purchase review" }).isVisible());
  await page.getByLabel("One-time setup code").fill(setupCode);
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Enroll passkey" }).click();
  await page.getByText("Passkey enrolled.").waitFor();

  const python = spawn("python3", ["agent/shop.py", "--url", origin, "--wait", "15"], {
    env: { ...process.env, AGENTOK_AGENT_TOKEN: agentToken },
    stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(() => { if (python.exitCode === null) python.kill(); });
  let stdout = "";
  let stderr = "";
  python.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
  python.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
  const exited = once(python, "close");
  while (!stdout.includes("Review request")) {
    assert.equal(python.exitCode, null, stderr);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  const id = stdout.match(/Review request ([a-f0-9-]+)/)?.[1];
  assert(id);
  const agent = { authorization: `Bearer ${agentToken}` };
  const pay = () => fetch(`${origin}/api/agent/purchases/${id}/pay`, { method: "POST", headers: agent });
  assert.equal((await pay()).status, 409);

  await page.getByRole("button", { name: "Refresh" }).click();
  const card = page.getByRole("article").filter({ hasText: "Arc Desk Lamp" });
  await card.getByText("Northline Supply", { exact: true }).waitFor();
  await card.getByText("USD 42.90", { exact: true }).waitFor();
  const verified = page.waitForResponse((response) =>
    response.url().endsWith(`/purchases/${id}/verify`) && response.request().method() === "POST",
  );
  await card.getByRole("button", { name: "Approve with passkey" }).click();
  const verification = await verified;
  assert.equal(verification.status(), 200, await verification.text());
  await page.getByText("Approved. The agent can now capture").waitFor();
  const assertion = verification.request().postDataJSON();

  const [exitCode] = await exited;
  assert.equal(exitCode, 0, stderr);
  assert.match(stdout, /Mock payment .* USD 42\.90/);
  const payments = await Promise.all([pay(), pay()]);
  assert(payments.every((receipt) => receipt.ok));
  const [receipt, retry] = await Promise.all(payments.map((response) => response.json()));
  assert.deepEqual(receipt, retry);
  assert.equal(receipt.purchaseId, id);
  assert.equal(receipt.amountMinor, 4290);
  assert.equal(receipt.merchantId, "northline");
  assert.equal(receipt.currency, "USD");
  assert.equal(receipt.simulated, true);

  const reviewer = { origin, "content-type": "application/json" };
  const replay = (purchaseId: string) => context.request.post(
    `${origin}/api/review/purchases/${purchaseId}/verify`, { headers: reviewer, data: assertion },
  );
  assert.equal((await replay(id)).status(), 409);
  const second = await fetch(`${origin}/api/agent/purchases`, {
    method: "POST", headers: { ...agent, "content-type": "application/json" },
    body: JSON.stringify({ sku: "notebook" }),
  });
  assert.equal(second.status, 201);
  const { id: secondId } = await second.json();
  assert.equal((await context.request.post(`${origin}/api/review/purchases/${secondId}/options`, {
    headers: reviewer,
  })).status(), 200);
  assert.equal((await replay(secondId)).status(), 400);
  assert.equal((await fetch(`${origin}/api/agent/purchases/${secondId}/pay`, { method: "POST", headers: agent })).status, 409);
  await page.getByRole("button", { name: "Refresh" }).click();
  await page.getByRole("article").filter({ hasText: "Grid Notebook" }).getByRole("button", { name: "Deny" }).click();
  await page.getByText("Purchase denied.").waitFor();
});

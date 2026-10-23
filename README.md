# AgentOK

AgentOK is an MIT-licensed prototype that puts a human approval step between a shopping agent and payment. A deterministic Python agent requests a purchase from a mock catalog. The reviewer sees the merchant and exact total in the TypeScript web app and approves with a passkey. Only then can the agent capture a simulated payment.

The server verifies the WebAuthn assertion against a short-lived challenge bound to the purchase ID, merchant, amount in integer minor units, currency, SKU, and enrolled credential. Capture reads the original quote and returns the same receipt if retried.

## Run the demo

Requires Node.js 24 or newer, Python 3.10 or newer, and a passkey-capable browser. Use two terminals and open the exact localhost URL printed by the server.

```bash
npm ci
npm run build
npm start
```

1. Open `http://localhost:3000`, enter the one-time reviewer setup code printed by the server, and select **Enroll passkey**. Complete the device’s passkey prompt.
2. In a second terminal, start the mock agent and enter the **agent token** from the server when prompted.

   ```bash
   python3 agent/shop.py --sku desk-lamp
   ```

3. Select **Refresh** in the browser. Review **Northline Supply** and **USD 42.90**, then choose **Approve with passkey** or **Deny**. If approved, the agent prints a mock receipt. Select **Refresh** again to see the captured payment in the reviewer view.

Try `--sku notebook` to submit a request for **USD 12.50** from **Paper Mill Goods**. The server listens on IPv4 loopback. Set `PORT` to change the port and pass the matching `--url http://localhost:PORT` to the Python agent. The Python agent reads `AGENTOK_AGENT_TOKEN` when it is available. Keep the reviewer setup code and browser profile in the reviewer’s control. Restarting the server resets purchases, receipts, the reviewer session, and the enrolled credential.

## Agent API

All agent routes require `Authorization: Bearer <agent token>`. The body of a create request is JSON.

| Method and route | Behavior |
| --- | --- |
| `GET /api/agent/catalog` | List fixture SKUs, merchants, and prices |
| `POST /api/agent/purchases` | Create a pending purchase from `{"sku":"desk-lamp"}` |
| `GET /api/agent/purchases/:id` | Read the quote and current status |
| `POST /api/agent/purchases/:id/pay` | Capture the approved quote with an empty request body, or return HTTP 409 |

## Verify

```bash
npm run build
npm test
npx playwright install chromium
npm run test:e2e
```

The end-to-end test runs Chrome or Chromium with a virtual authenticator, enrolls a passkey through the dashboard, and runs the Python agent through an actual signed approval and mocked capture. Set `CHROME_BIN` to use an installed Chrome executable. For the protocol and its replay and coercion limits, see [the security spec](docs/approval-spec.md).

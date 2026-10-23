# AgentOK purchase approval v1

## Roles and flow

The server exposes separate interfaces for the agent and reviewer. The agent presents a bearer token and may create a purchase, check its state, or request capture. The reviewer exchanges a one-time setup code for an HttpOnly, SameSite=Strict session cookie, then enrolls one passkey. Reviewer mutations require the configured localhost origin. The demo operator controls the setup terminal and reviewer browser.

1. The agent supplies a catalog SKU. The server freezes the purchase ID, SKU, merchant ID and label, amount in integer USD cents, currency, and expiration. The quote lasts ten minutes.
2. The reviewer sees the quote and requests an approval challenge. The server generates a new 32-byte random nonce and computes SHA-256 over the UTF-8 JSON serialization of this ordered array.

   ```text
   ["agentok.purchase.approval.v1", purchaseId, merchantId, merchantLabel,
    amountMinor, currency, sku, expiresAtMs, credentialId, nonceBase64url]
   ```

   The 32-byte digest is the WebAuthn challenge. Its attempt expires at the earlier of 90 seconds or quote expiry. A new challenge supersedes the previous attempt for that purchase.
3. The reviewer activates the passkey. The authenticator signs its authenticator data and the hash of browser client data containing the challenge. The server consumes the attempt before verification, checks the exact challenge, origin, RP ID, user presence and verification, and verifies the assertion with the enrolled public key. An attempt must still be current and unexpired when verification completes. Failed responses require a new challenge.
4. The server marks the purchase approved. The capture endpoint rechecks the quote binding and expiration, then creates a receipt synchronously from the stored quote. Subsequent capture requests for the same paid purchase return that receipt. The reviewer can deny a pending request, which invalidates outstanding attempts.

## Replay limits

A captured assertion cannot be reused for another purchase, a replacement challenge, or another capture of a paid purchase. The prototype keeps quotes, challenge consumption, and receipts in one process. Durable replay protection across workers, crashes, or database restores would need shared state with atomic transitions. Exactly-once settlement with a real provider would also need a stable provider idempotency key and reconciliation when a charge succeeds but its result is lost. A new purchase with identical terms has a distinct ID and can be separately approved and paid. The prototype has no cart-level deduplication, spend budget, or recurring payment model.

## Coercion and trust limits

User verification shows that the enrolled authenticator reported a local verification event. It provides no evidence of the reviewer's intent, freedom from coercion, or identity beyond control of the enrolled passkey. The browser displays the terms and the passkey prompt signs an opaque challenge. A compromised browser, trusted origin, or server can misrepresent what the reviewer saw. Request flooding, approval fatigue, social engineering, coerced or delegated device access, and stolen enrollment codes remain outside the prototype. The enrollment ceremony relies on the operator protecting the setup code and reviewer browser from the agent. An approval is eligible for capture until quote expiry. The prototype has no post-approval revocation or duress flow. The mock catalog names the merchant, while a real integration would need to bind and verify the provider’s payee and final payable amount.

[W3C Web Authentication Level 3](https://www.w3.org/TR/webauthn-3/) describes challenge, origin, RP ID, and authenticator verification.

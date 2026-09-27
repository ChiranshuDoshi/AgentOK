import assert from "node:assert/strict";
import { test } from "node:test";
import { challengeLifetime, Purchases } from "../src/purchases.ts";

test("capture uses the frozen quote and returns the same simulated receipt on retry", () => {
  const store = new Purchases();
  const purchase = store.create("desk-lamp");
  assert.throws(() => store.capture(purchase.id), /valid approval/);
  const other = store.create("notebook");
  const options = store.issueChallenge(purchase.id, "approver");
  assert.notEqual(options.challenge, store.issueChallenge(other.id, "approver").challenge);
  assert.throws(() => store.claimChallenge(purchase.id, "different"), /fresh approval/);
  const claimed = store.claimChallenge(purchase.id, "approver");
  assert.throws(() => store.claimChallenge(purchase.id, "approver"), /fresh approval/);
  assert.throws(() => store.approve(other.id, claimed), /changed or expired/);
  assert.throws(() => store.approve(purchase.id, { ...claimed, challenge: "modified" }), /changed or expired/);
  assert(Reflect.set(purchase, "amountMinor", 1));
  store.approve(purchase.id, claimed);
  const receipt = store.capture(purchase.id);
  assert.equal(receipt.amountMinor, 4290);
  assert.equal(receipt.merchantId, "northline");
  assert.equal(receipt.currency, "USD");
  assert.equal(receipt.simulated, true);
  assert.deepEqual(store.capture(purchase.id), receipt);
});

test("replacement, denial, and expiry invalidate outstanding approvals", () => {
  let now = 0;
  const store = new Purchases(() => now);
  const { id, expiresAt } = store.create("notebook");
  store.issueChallenge(id, "approver");
  const original = store.claimChallenge(id, "approver");
  const replacement = store.issueChallenge(id, "approver");
  assert.notEqual(original.challenge, replacement.challenge);
  assert.throws(() => store.approve(id, original), /changed or expired/);
  const claimed = store.claimChallenge(id, "approver");
  now += challengeLifetime;
  assert.throws(() => store.approve(id, claimed), /changed or expired/);
  store.issueChallenge(id, "approver");
  store.approve(id, store.claimChallenge(id, "approver"));
  now = expiresAt;
  assert.throws(() => store.capture(id), /valid approval/);
  assert.equal(store.get(id).status, "expired");

  const denied = store.create("notebook");
  store.issueChallenge(denied.id, "approver");
  const deniedAttempt = store.claimChallenge(denied.id, "approver");
  store.deny(denied.id);
  assert.throws(() => store.approve(denied.id, deniedAttempt), /no longer pending/);
  assert.throws(() => store.capture(denied.id), /valid approval/);
});

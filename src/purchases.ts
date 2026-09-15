import { createHash, randomBytes, randomUUID } from "node:crypto";

export const catalog = [
  { sku: "desk-lamp", item: "Arc Desk Lamp", merchantId: "northline", merchant: "Northline Supply", amountMinor: 4290, currency: "USD" },
  { sku: "notebook", item: "Grid Notebook", merchantId: "paper-mill", merchant: "Paper Mill Goods", amountMinor: 1250, currency: "USD" },
] as const;

export class RequestError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export type Receipt = Readonly<{
  id: string;
  purchaseId: string;
  merchantId: string;
  amountMinor: number;
  currency: string;
  capturedAt: number;
  simulated: true;
}>;

type Status = "pending" | "approved" | "denied" | "expired" | "paid";
type Quote = Readonly<(typeof catalog)[number] & { id: string; expiresAt: number }>;
type Attempt = Readonly<{ nonce: string; challenge: string; expiresAt: number; credentialId: string }>;
type Entry = {
  quote: Quote;
  status: Status;
  attempt?: Attempt;
  approval?: Readonly<{ credentialId: string; challenge: string; nonce: string }>;
  receipt?: Receipt;
};

export type Purchase = Quote & { status: Status; receipt?: Receipt };

const purchaseLifetime = 10 * 60_000;
export const challengeLifetime = 90_000;

function approvalChallenge(quote: Quote, credentialId: string, nonce: string) {
  const payload = JSON.stringify([
    "agentok.purchase.approval.v1", quote.id, quote.merchantId, quote.merchant,
    quote.amountMinor, quote.currency, quote.sku, quote.expiresAt, credentialId, nonce,
  ]);
  return createHash("sha256").update(payload).digest("base64url");
}

export class Purchases {
  readonly #entries = new Map<string, Entry>();
  readonly #now: () => number;

  constructor(now = Date.now) {
    this.#now = now;
  }

  create(sku: unknown): Purchase {
    const item = catalog.find((product) => product.sku === sku);
    if (!item) throw new RequestError(400, "Choose a SKU from the mock catalog.");
    const quote = Object.freeze({ ...item, id: randomUUID(), expiresAt: this.#now() + purchaseLifetime });
    this.#entries.set(quote.id, { quote, status: "pending" });
    return this.get(quote.id);
  }

  get(id: string): Purchase {
    const entry = this.#entry(id);
    return { ...entry.quote, status: entry.status, receipt: entry.receipt };
  }

  list(): Purchase[] {
    return [...this.#entries.keys()].reverse().map((id) => this.get(id));
  }

  issueChallenge(id: string, credentialId: string): Attempt {
    const entry = this.#pending(id);
    this.#claims.delete(entry);
    const nonce = randomBytes(32).toString("base64url");
    entry.attempt = Object.freeze({
      nonce,
      credentialId,
      expiresAt: Math.min(this.#now() + challengeLifetime, entry.quote.expiresAt),
      challenge: approvalChallenge(entry.quote, credentialId, nonce),
    });
    return entry.attempt;
  }

  claimChallenge(id: string, credentialId: string): Attempt {
    const entry = this.#pending(id);
    const attempt = entry.attempt;
    if (!attempt || attempt.credentialId !== credentialId || attempt.expiresAt <= this.#now()) {
      throw new RequestError(409, "Request a fresh approval challenge.");
    }
    // A replacement challenge or denial can invalidate this in-flight claim.
    delete entry.attempt;
    this.#claims.set(entry, attempt);
    return attempt;
  }

  readonly #claims = new WeakMap<Entry, Attempt>();

  approve(id: string, attempt: Attempt): Purchase {
    const entry = this.#pending(id);
    if (entry.attempt || this.#claims.get(entry) !== attempt || attempt.expiresAt <= this.#now()
      || attempt.challenge !== approvalChallenge(entry.quote, attempt.credentialId, attempt.nonce)) {
      throw new RequestError(409, "The approval challenge changed or expired.");
    }
    this.#claims.delete(entry);
    entry.approval = { credentialId: attempt.credentialId, challenge: attempt.challenge, nonce: attempt.nonce };
    entry.status = "approved";
    return this.get(id);
  }

  deny(id: string): Purchase {
    const entry = this.#pending(id);
    delete entry.attempt;
    this.#claims.delete(entry);
    entry.status = "denied";
    return this.get(id);
  }

  capture(id: string): Receipt {
    const entry = this.#entry(id);
    if (entry.receipt) return entry.receipt;
    const approval = entry.approval;
    if (entry.status !== "approved" || !approval
      || approval.challenge !== approvalChallenge(entry.quote, approval.credentialId, approval.nonce)) {
      throw new RequestError(409, "This purchase needs a valid approval before payment.");
    }
    const { merchantId, amountMinor, currency } = entry.quote;
    entry.receipt = Object.freeze({
      id: randomUUID(), purchaseId: id, merchantId, amountMinor, currency,
      capturedAt: this.#now(), simulated: true,
    });
    entry.status = "paid";
    return entry.receipt;
  }

  #entry(id: string): Entry {
    const entry = this.#entries.get(id);
    if (!entry) throw new RequestError(404, "Purchase not found.");
    if ((entry.status === "pending" || entry.status === "approved") && entry.quote.expiresAt <= this.#now()) {
      entry.status = "expired";
      delete entry.attempt;
      delete entry.approval;
      this.#claims.delete(entry);
    }
    return entry;
  }

  #pending(id: string): Entry {
    const entry = this.#entry(id);
    if (entry.status !== "pending") throw new RequestError(409, "This purchase is no longer pending.");
    return entry;
  }
}

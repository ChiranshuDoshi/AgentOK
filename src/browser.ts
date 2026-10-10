import {
  startAuthentication,
  startRegistration,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
} from "@simplewebauthn/browser";
import type { Purchase } from "./purchases.ts";

const reviewAPI = "/api/review";
const setup = document.querySelector<HTMLElement>("#setup")!;
const enroll = document.querySelector<HTMLElement>("#enroll")!;
const review = document.querySelector<HTMLElement>("#review")!;
const form = document.querySelector<HTMLFormElement>("#setup-form")!;
const code = document.querySelector<HTMLInputElement>("#code")!;
const notice = document.querySelector<HTMLElement>("#notice")!;
const list = document.querySelector<HTMLElement>("#purchases")!;
const empty = document.querySelector<HTMLElement>("#empty")!;
const template = document.querySelector<HTMLTemplateElement>("#purchase-template")!;
const refresh = document.querySelector<HTMLButtonElement>("#refresh")!;

class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function api<Result>(path: string, method = "GET", payload?: unknown): Promise<Result> {
  const response = await fetch(reviewAPI + path, {
    method,
    headers: payload === undefined ? undefined : { "Content-Type": "application/json" },
    body: payload === undefined ? undefined : JSON.stringify(payload),
  });
  const data = await response.json();
  if (!response.ok) throw new ApiError(response.status, data.error);
  return data;
}

function message(text: string, error = false) {
  notice.textContent = text;
  notice.dataset.error = String(error);
}

function show(section: HTMLElement) {
  for (const panel of [setup, enroll, review]) panel.hidden = panel !== section;
}

function recover(error: unknown) {
  if (error instanceof ApiError && error.status === 401) show(setup);
  const cancelled = error instanceof Error && ["NotAllowedError", "ERROR_PASSTHROUGH_SEE_CAUSE_PROPERTY"].includes(error.name);
  message(cancelled ? "The passkey prompt ended. You can try again." :
    error instanceof Error ? error.message : "The request failed.", true);
}

async function action(button: HTMLButtonElement, run: () => Promise<void>) {
  const buttons = button.closest(".actions")?.querySelectorAll<HTMLButtonElement>("button") ?? [button];
  for (const control of buttons) control.disabled = true;
  message("");
  try {
    await run();
  } catch (error) {
    recover(error);
  } finally {
    for (const control of buttons) control.disabled = false;
  }
}

const states: Record<Purchase["status"], string> = {
  pending: "Pending", approved: "Approved", denied: "Denied", expired: "Expired", paid: "Mock paid",
};

function render(purchase: Purchase) {
  const card = template.content.cloneNode(true) as DocumentFragment;
  const select = <T extends HTMLElement = HTMLElement>(selector: string) => card.querySelector<T>(selector)!;
  select(".item").textContent = purchase.item;
  select(".reference").textContent = `Request ${purchase.id}`;
  select(".merchant").textContent = purchase.merchant;
  select(".merchant-id").textContent = purchase.merchantId;
  select(".status").textContent = states[purchase.status];
  select(".status").dataset.state = purchase.status;
  select(".amount").textContent = new Intl.NumberFormat(undefined, {
    style: "currency", currency: purchase.currency, currencyDisplay: "code",
  }).format(purchase.amountMinor / 100);
  const expiry = select(".expiry");
  expiry.hidden = purchase.status !== "pending" && purchase.status !== "approved";
  expiry.textContent = `Expires at ${new Date(purchase.expiresAt).toLocaleTimeString()}`;
  if (purchase.receipt) {
    const receipt = select(".receipt");
    receipt.hidden = false;
    receipt.textContent = `Mock receipt ${purchase.receipt.id}`;
  }
  if (purchase.status === "pending") {
    select(".actions").hidden = false;
    const path = `/purchases/${purchase.id}`;
    const approve = select<HTMLButtonElement>(".approve");
    const deny = select<HTMLButtonElement>(".deny");
    approve.addEventListener("click", () => void action(approve, async () => {
      const optionsJSON = await api<PublicKeyCredentialRequestOptionsJSON>(path + "/options", "POST");
      const response = await startAuthentication({ optionsJSON });
      await api(path + "/verify", "POST", response);
      await loadPurchases();
      message("Approved. The agent can now capture the mock payment.");
    }));
    deny.addEventListener("click", () => void action(deny, async () => {
      await api(path + "/deny", "POST");
      await loadPurchases();
      message("Purchase denied.");
    }));
  }
  return card;
}

async function loadPurchases() {
  const purchases = await api<Purchase[]>("/purchases");
  empty.hidden = purchases.length > 0;
  list.replaceChildren(...purchases.map(render));
}

async function openReview() {
  await loadPurchases();
  show(review);
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  const submit = form.querySelector<HTMLButtonElement>("button")!;
  void action(submit, async () => {
    await api("/session", "POST", { code: code.value.trim() });
    form.reset();
    show(enroll);
  });
});

const register = document.querySelector<HTMLButtonElement>("#register")!;
register.addEventListener("click", () => void action(register, async () => {
  const optionsJSON = await api<PublicKeyCredentialCreationOptionsJSON>("/registration/options", "POST");
  const response = await startRegistration({ optionsJSON });
  await api("/registration/verify", "POST", response);
  await openReview();
  message("Passkey enrolled.");
}));
refresh.addEventListener("click", () => void action(refresh, loadPurchases));

try {
  const { registered } = await api<{ registered: boolean }>("/session");
  if (registered) await openReview();
  else show(enroll);
} catch (error) {
  if (error instanceof ApiError && error.status === 401) show(setup);
  else recover(error);
}

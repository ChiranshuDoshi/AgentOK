import { randomBytes, timingSafeEqual } from "node:crypto";
import { fileURLToPath } from "node:url";
import express, { type ErrorRequestHandler, type RequestHandler } from "express";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
  type WebAuthnCredential,
} from "@simplewebauthn/server";
import { catalog, challengeLifetime, Purchases, RequestError } from "./purchases.ts";

const sessionCookie = "agentok_review";
const token = () => randomBytes(32).toString("base64url");

function matches(value: unknown, expected: string) {
  if (typeof value !== "string") return false;
  const provided = Buffer.from(value);
  const reference = Buffer.from(expected);
  return provided.length === reference.length && timingSafeEqual(provided, reference);
}

function hasSession(cookieHeader: string | undefined, session: string | undefined) {
  return Boolean(session && cookieHeader?.split(";").some((cookie) => {
    const [name, value] = cookie.trim().split("=", 2);
    return name === sessionCookie && matches(value, session);
  }));
}

type Config = { origin: string; agentToken: string; setupCode: string };
const publicPath = fileURLToPath(new URL("../public", import.meta.url));
const bundlePath = fileURLToPath(new URL("../dist/browser.js", import.meta.url));

export function createApp({ origin, agentToken, setupCode }: Config) {
  const app = express();
  const { hostname: rpID, host } = new URL(origin);
  const store = new Purchases();
  const userID = randomBytes(32);
  let session: string | undefined;
  let credential: WebAuthnCredential | undefined;
  let registration: { challenge: string; expiresAt: number; used: boolean } | undefined;

  app.disable("x-powered-by");
  app.use((req, res, next) => {
    res.set({
      "Cache-Control": "no-store",
      "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      "Cross-Origin-Resource-Policy": "same-origin",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
    });
    if (req.headers.host !== host) return next(new RequestError(421, "Open AgentOK at its configured localhost URL."));
    next();
  });
  app.use("/api", express.json({ limit: "32kb" }));

  const agent = express.Router();
  agent.use((req, _res, next) => {
    if (!matches(req.get("authorization"), `Bearer ${agentToken}`)) {
      return next(new RequestError(401, "Agent token required."));
    }
    next();
  });
  agent.get("/catalog", (_req, res) => res.json(catalog));
  agent.post("/purchases", (req, res) => {
    if (!req.body || Object.keys(req.body).length !== 1) {
      throw new RequestError(400, "Send only a catalog SKU.");
    }
    res.status(201).json(store.create(req.body.sku));
  });
  agent.get("/purchases/:id", (req, res) => res.json(store.get(req.params.id)));
  agent.post("/purchases/:id/pay", (req, res) => {
    if (req.body !== undefined) throw new RequestError(400, "Send an empty payment request.");
    res.json(store.capture(req.params.id));
  });
  app.use("/api/agent", agent);

  const review = express.Router();
  const requireSession: RequestHandler = (req, _res, next) => {
    if (!hasSession(req.get("cookie"), session)) {
      return next(new RequestError(401, "Open a reviewer session first."));
    }
    next();
  };
  review.use((req, _res, next) => {
    if (req.method === "POST" && req.get("origin") !== origin) {
      return next(new RequestError(403, "Reviewer requests must come from AgentOK."));
    }
    next();
  });
  review.post("/session", (req, res) => {
    if (session || !matches(req.body?.code, setupCode)) {
      throw new RequestError(403, "Setup code is invalid or already used.");
    }
    session = token();
    res.cookie(sessionCookie, session, {
      httpOnly: true, sameSite: "strict", secure: true, path: "/api/review",
    }).status(201).json({ registered: false });
  });
  review.use(requireSession);
  review.get("/session", (_req, res) => res.json({ registered: Boolean(credential) }));
  review.get("/purchases", (_req, res) => res.json(store.list()));
  review.post("/registration/options", async (_req, res) => {
    if (credential) throw new RequestError(409, "A reviewer passkey is already enrolled.");
    const options = await generateRegistrationOptions({
      rpName: "AgentOK",
      rpID,
      userName: "local-reviewer",
      userDisplayName: "AgentOK reviewer",
      userID,
      timeout: challengeLifetime,
      attestationType: "none",
      authenticatorSelection: { residentKey: "required", userVerification: "required" },
    });
    if (credential) throw new RequestError(409, "A reviewer passkey is already enrolled.");
    registration = { challenge: options.challenge, expiresAt: Date.now() + challengeLifetime, used: false };
    res.json(options);
  });
  review.post("/registration/verify", async (req, res) => {
    const current = registration;
    if (credential || !current || current.used || current.expiresAt <= Date.now()) {
      throw new RequestError(409, "Request fresh registration options.");
    }
    current.used = true;
    const verification = await verifyRegistrationResponse({
      response: req.body as RegistrationResponseJSON,
      expectedChallenge: current.challenge,
      expectedOrigin: origin,
      expectedRPID: rpID,
      requireUserPresence: true,
      requireUserVerification: true,
    }).catch(() => { throw new RequestError(400, "Passkey registration could not be verified."); });
    if (!verification.verified) throw new RequestError(400, "Passkey registration could not be verified.");
    if (credential || registration !== current || current.expiresAt <= Date.now()) {
      throw new RequestError(409, "Registration options changed or expired.");
    }
    credential = verification.registrationInfo.credential;
    registration = undefined;
    res.status(201).json({ registered: true });
  });
  review.post("/purchases/:id/options", async (req, res) => {
    if (!credential) throw new RequestError(409, "Enroll a reviewer passkey first.");
    const attempt = store.issueChallenge(req.params.id, credential.id);
    res.json(await generateAuthenticationOptions({
      rpID,
      challenge: Buffer.from(attempt.challenge, "base64url"),
      allowCredentials: [{ id: credential.id, transports: credential.transports }],
      timeout: Math.max(1, attempt.expiresAt - Date.now()),
      userVerification: "required",
    }));
  });
  review.post("/purchases/:id/verify", async (req, res) => {
    const enrolled = credential;
    if (!enrolled) throw new RequestError(409, "Enroll a reviewer passkey first.");
    const attempt = store.claimChallenge(req.params.id, enrolled.id);
    const verification = await verifyAuthenticationResponse({
      response: req.body as AuthenticationResponseJSON,
      expectedChallenge: attempt.challenge,
      expectedOrigin: origin,
      expectedRPID: rpID,
      credential: enrolled,
      requireUserVerification: true,
    }).catch(() => { throw new RequestError(400, "Passkey approval could not be verified."); });
    if (!verification.verified) throw new RequestError(400, "Passkey approval could not be verified.");
    if (credential !== enrolled) throw new RequestError(409, "Another approval completed. Request a fresh challenge.");
    const purchase = store.approve(req.params.id, attempt);
    credential = { ...enrolled, counter: verification.authenticationInfo.newCounter };
    res.json(purchase);
  });
  review.post("/purchases/:id/deny", (req, res) => res.json(store.deny(req.params.id)));
  app.use("/api/review", review);

  app.use("/api", (_req, _res, next) => next(new RequestError(404, "API route not found.")));
  app.get("/browser.js", (_req, res) => res.sendFile(bundlePath));
  app.use(express.static(publicPath, { etag: false, lastModified: false }));
  const handleError: ErrorRequestHandler = (error, _req, res, _next) => {
    if (error instanceof RequestError) {
      res.status(error.status).json({ error: error.message });
    } else if (error.type === "entity.parse.failed" || error.type === "entity.too.large") {
      res.status(error.status).json({ error: "Invalid or oversized JSON request." });
    } else {
      console.error(error);
      res.status(500).json({ error: "AgentOK could not complete the request." });
    }
  };
  app.use(handleError);
  return app;
}

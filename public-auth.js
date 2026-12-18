import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from "node:crypto";

const FLOW_COOKIE = "__Host-solutionlab_flow";
const SESSION_COOKIE = "__Host-solutionlab_access";
const FLOW_AGE = 5 * 60 * 1000;
const MAX_SESSION_AGE = 60 * 60 * 1000;
const random = () => randomBytes(32).toString("base64url");
const base64urlHash = text => createHash("sha256").update(text).digest("base64url");
const same = (a, b) => typeof a === "string" && typeof b === "string" && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

function onlyCookie(req, name) {
  const values = (req.get("cookie") || "").split(";").map(s => s.trim()).filter(s => s.startsWith(`${name}=`));
  return values.length === 1 ? values[0].slice(name.length + 1) : null;
}

export function createPublicAuth(config, { exchangeCode, verifyAccess, verifyId } = {}) {
  const { origin, domain, clientId, userPoolId, stateKey } = config ?? {};
  if (!origin || !domain || !clientId || !userPoolId || !/^[A-Za-z0-9_-]{20,}$/.test(clientId) ||
      !/^[-\w]+_[A-Za-z0-9]+$/.test(userPoolId) ||
      !/^https:\/\/[^/?#]+$/.test(origin) || !/^https:\/\/[^/?#]+$/.test(domain) ||
      !/^[A-Za-z0-9_-]{43}$/.test(stateKey) ||
      ![exchangeCode, verifyAccess, verifyId].every(fn => typeof fn === "function")) {
    throw new Error("Public authentication requires reviewed HTTPS Cognito configuration and token verification.");
  }
  const key = Buffer.from(stateKey, "base64url");
  if (key.length !== 32) throw new Error("Public authentication state key must be 32 random bytes.");
  const callback = `${origin}/auth/callback`;
  const secureCookie = { secure: true, httpOnly: true, sameSite: "strict", path: "/" };
  const flowCookie = { ...secureCookie, sameSite: "lax" };

  function seal(value) {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString("base64url");
  }
  function unseal(value) {
    try {
      const bytes = Buffer.from(value, "base64url");
      if (bytes.length < 29 || bytes.length > 2048) return null;
      const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
      decipher.setAuthTag(bytes.subarray(12, 28));
      return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString());
    } catch { return null; }
  }
  async function identify(req) {
    const token = onlyCookie(req, SESSION_COOKIE);
    if (!token || token.length > 4096) return null;
    try {
      const claims = await verifyAccess(token);
      if (!claims?.sub || !/^[\w-]{1,128}$/.test(claims.sub)) return null;
      return { id: claims.sub, username: claims.username || "Cognito user" };
    } catch { return null; }
  }
  async function requireUser(req, res, next) {
    req.user = await identify(req);
    if (!req.user) return res.status(401).json({ error: "Sign in to use saved plans." });
    next();
  }
  function mount(app) {
    app.get("/api/auth-mode", (_req, res) => res.json({ mode: "cognito" }));
    app.get("/api/session", async (req, res) => res.json({ user: await identify(req) }));
    app.get("/auth/login", (req, res) => {
      const verifier = random();
      const state = random();
      const nonce = random();
      res.cookie(FLOW_COOKIE, seal({ state, nonce, verifier, created: Date.now() }), { ...flowCookie, maxAge: FLOW_AGE });
      const url = new URL(`${domain}${req.query.signup === "1" ? "/signup" : "/oauth2/authorize"}`);
      for (const [name, value] of Object.entries({ response_type: "code", client_id: clientId, redirect_uri: callback, scope: "openid", state, nonce, code_challenge_method: "S256", code_challenge: base64urlHash(verifier) })) url.searchParams.set(name, value);
      res.redirect(302, url.toString());
    });
    app.get("/auth/callback", async (req, res) => {
      const flow = unseal(onlyCookie(req, FLOW_COOKIE) || "");
      res.clearCookie(FLOW_COOKIE, flowCookie);
      if (!flow || Date.now() - flow.created > FLOW_AGE || flow.created > Date.now() || !same(req.query.state, flow.state) ||
          typeof req.query.code !== "string" || req.query.code.length > 2048 || req.query.error) {
        return res.status(400).send("Sign-in could not be verified. Return to SolutionLab and try again.");
      }
      try {
        const tokens = await exchangeCode(req.query.code, flow.verifier, callback);
        const [access, id] = await Promise.all([verifyAccess(tokens.access_token), verifyId(tokens.id_token)]);
        if (!access?.sub || access.sub !== id?.sub || !same(id.nonce, flow.nonce) ||
            !Number.isInteger(access.exp) || access.exp * 1000 <= Date.now()) throw new Error("Invalid identity");
        const age = Math.min(access.exp * 1000 - Date.now(), MAX_SESSION_AGE);
        if (age <= 0 || tokens.access_token.length > 4096) throw new Error("Invalid session");
        res.cookie(SESSION_COOKIE, tokens.access_token, { ...secureCookie, maxAge: age });
        res.redirect(303, origin);
      } catch {
        res.status(401).send("Sign-in could not be completed. Return to SolutionLab and try again.");
      }
    });
    app.post("/api/logout", (_req, res) => {
      res.clearCookie(SESSION_COOKIE, secureCookie);
      res.json({ signedOut: true, logoutUrl: "/auth/logout" });
    });
    app.get("/auth/logout", (_req, res) => {
      res.clearCookie(SESSION_COOKIE, secureCookie);
      res.clearCookie(FLOW_COOKIE, flowCookie);
      const url = new URL(`${domain}/logout`);
      url.searchParams.set("client_id", clientId);
      url.searchParams.set("logout_uri", origin);
      res.redirect(302, url.toString());
    });
  }
  return { mount, requireUser };
}

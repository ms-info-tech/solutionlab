import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { request } from "node:http";
import { readFile } from "node:fs/promises";
import { JSDOM } from "jsdom";
import { createApp } from "../server.js";
import { createPublicAuth } from "../public-auth.js";

const origin = "https://app.example.test";
const domain = "https://auth.example.test";
const config = { origin, domain, clientId: "exampleclient1234567890", userPoolId: "us-east-2_Example123", stateKey: randomBytes(32).toString("base64url") };
const store = {
  create: async (ownerId, plan) => ({ ...plan, id: "1".repeat(24), ownerId }),
  list: async () => [], get: async () => null, update: async () => null, delete: async () => false
};

test("public Cognito flow binds state, nonce, PKCE, owner, and Secure cookies", async t => {
  let nonce;
  let verifier;
  let exchanges = 0;
  const auth = createPublicAuth(config, {
    exchangeCode: async (code, value, callback) => {
      assert.equal(code, "one-use-code");
      assert.equal(callback, `${origin}/auth/callback`);
      verifier = value;
      exchanges++;
      return { access_token: "signed-access", id_token: "signed-id" };
    },
    verifyAccess: async token => {
      if (token !== "signed-access") throw new Error("Invalid signature");
      return { sub: "user-123", username: "fictional", exp: Math.floor(Date.now() / 1000) + 600 };
    },
    verifyId: async token => {
      if (token !== "signed-id") throw new Error("Invalid signature");
      return { sub: "user-123", nonce };
    }
  });
  const server = createApp(store, auth, { publicOrigin: origin }).listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (method, route, cookie = "", extra = {}) => new Promise((resolve, reject) => {
    const body = method === "POST" ? JSON.stringify({ need: "fictional team tasks" }) : null;
    const req = request(base + route, { method, headers: { Host: "app.example.test", Cookie: cookie, ...(body ? { Origin: origin, "Content-Type": "application/json" } : {}), ...extra } }, response => {
      const chunks = [];
      response.on("data", chunk => chunks.push(chunk));
      response.on("end", () => {
        const text = Buffer.concat(chunks).toString();
        resolve({ status: response.statusCode, headers: { get: name => response.headers[name.toLowerCase()], getSetCookie: () => response.headers["set-cookie"] || [] }, json: async () => JSON.parse(text) });
      });
    });
    req.on("error", reject);
    req.end(body);
  });
  const get = (route, cookie = "", headers = {}) => call("GET", route, cookie, headers);
  const post = (route, cookie = "", headers = {}) => call("POST", route, cookie, headers);
  assert.equal((await get("/api/auth-mode")).status, 200);
  assert.equal((await get("/api/assessments")).status, 401);
  assert.equal((await post("/api/assessments", "", { Origin: "https://evil.example" })).status, 403);
  assert.equal((await post("/api/assessments", "", { Origin: "" })).status, 403);
  assert.equal((await fetch(base + "/api/auth-mode")).status, 403);

  const begin = await get("/auth/login");
  assert.equal(begin.status, 302);
  const redirect = new URL(begin.headers.get("location"));
  assert.equal(redirect.origin, domain);
  assert.equal(redirect.searchParams.get("response_type"), "code");
  assert.equal(redirect.searchParams.get("code_challenge_method"), "S256");
  assert.ok(redirect.searchParams.get("code_challenge"));
  nonce = redirect.searchParams.get("nonce");
  const flow = begin.headers.getSetCookie()[0];
  assert.match(flow, /__Host-solutionlab_flow=/);
  assert.match(flow, /Secure/);
  assert.match(flow, /HttpOnly/);
  assert.match(flow, /SameSite=Lax/);
  const flowPair = flow.split(";")[0];
  const signup = await get("/auth/login?signup=1");
  assert.equal(new URL(signup.headers.get("location")).pathname, "/signup");
  const wrong = await get(`/auth/callback?code=one-use-code&state=wrong`, flowPair);
  assert.equal(wrong.status, 400);
  assert.equal(exchanges, 0);

  const callback = await get(`/auth/callback?code=one-use-code&state=${redirect.searchParams.get("state")}`, flowPair);
  assert.equal(callback.status, 303);
  assert.equal(callback.headers.get("location"), origin);
  assert.ok(verifier?.length >= 43);
  const sessionCookie = callback.headers.getSetCookie().find(value => value.startsWith("__Host-solutionlab_access="));
  assert.match(sessionCookie, /Secure/);
  assert.match(sessionCookie, /SameSite=Strict/);
  const sessionPair = sessionCookie.split(";")[0];
  const session = await (await get("/api/session", sessionPair)).json();
  assert.equal(session.user.id, "user-123");
  const saved = await post("/api/assessments", sessionPair);
  assert.equal(saved.status, 201);
  assert.equal((await saved.json()).ownerId, "user-123");
  assert.equal((await post("/api/assessments", "__Host-solutionlab_access=forged")).status, 401);
  const logout = await get("/auth/logout", sessionPair);
  assert.equal(logout.status, 302);
  assert.equal(new URL(logout.headers.get("location")).origin, domain);
});

test("public configuration rejects missing or non-HTTPS trust boundaries", () => {
  const deps = { exchangeCode() {}, verifyAccess() {}, verifyId() {} };
  assert.throws(() => createPublicAuth({ ...config, origin: "http://app.example.test" }, deps));
  assert.throws(() => createPublicAuth({ ...config, stateKey: "not-a-key" }, deps));
});

test("public page shows managed sign-in instead of the local password form", async () => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const script = await readFile(new URL("../script.js", import.meta.url), "utf8");
  const dom = new JSDOM(html, { url: origin, runScripts: "outside-only" });
  try {
    dom.window.fetch = async url => ({ ok: true, status: 200, json: async () => url === "/api/auth-mode" ? { mode: "cognito" } : { user: null } });
    dom.window.eval(script);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(dom.window.document.getElementById("account-form").hidden, true);
    assert.equal(dom.window.document.getElementById("public-account").hidden, false);
    assert.equal(dom.window.document.getElementById("saved-heading").textContent, "My saved plans");
  } finally { dom.window.close(); }
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { request } from "node:http";
import { DeleteCommand, GetCommand, PutCommand, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { createPublicApp } from "../public.js";

const origin = "https://app.example.test";
const inboundHost = "webfn.example.internal";
const env = {
  SOLUTIONLAB_PUBLIC_ORIGIN: origin,
  SOLUTIONLAB_INBOUND_HOST: inboundHost,
  SOLUTIONLAB_COGNITO_DOMAIN: "https://auth.example.test",
  SOLUTIONLAB_COGNITO_CLIENT_ID: "exampleclient1234567890",
  SOLUTIONLAB_COGNITO_USER_POOL_ID: "us-east-2_Example123",
  SOLUTIONLAB_STATE_KEY: randomBytes(32).toString("base64url"),
  SOLUTIONLAB_TABLE_NAME: "SolutionLabTestPlans"
};

test("public entry point keeps two Cognito users' DynamoDB plans separate", async t => {
  const items = new Map();
  const key = item => `${item.ownerId}:${item.id}`;
  const missing = () => Object.assign(new Error("missing"), { name: "ConditionalCheckFailedException" });
  const documentClient = { async send(command) {
    const input = command.input;
    if (command instanceof PutCommand) {
      if (items.has(key(input.Item))) throw missing();
      items.set(key(input.Item), input.Item);
      return {};
    }
    if (command instanceof QueryCommand) {
      const owner = input.ExpressionAttributeValues[":ownerId"];
      return { Items: [...items.values()].filter(item => item.ownerId === owner).slice(0, input.Limit) };
    }
    if (command instanceof GetCommand) return { Item: items.get(key(input.Key)) };
    if (command instanceof UpdateCommand) {
      const previous = items.get(key(input.Key));
      if (!previous) throw missing();
      const updated = { ...previous, need: input.ExpressionAttributeValues[":need"], recommendation: input.ExpressionAttributeValues[":recommendation"] };
      items.set(key(input.Key), updated);
      return { Attributes: updated };
    }
    if (command instanceof DeleteCommand) {
      if (!items.delete(key(input.Key))) throw missing();
      return {};
    }
    throw new Error("Unexpected document command");
  } };
  const nonces = new Map();
  const tokens = new Map();
  const app = createPublicApp(env, {
    documentClient,
    exchangeCode: async code => ({ access_token: `access-${code}`, id_token: `id-${code}` }),
    verifyAccess: async token => {
      if (!tokens.has(token)) throw new Error("Invalid token");
      return { sub: tokens.get(token), exp: Math.floor(Date.now() / 1000) + 600 };
    },
    verifyId: async token => {
      const code = token.replace(/^id-/, "");
      if (!nonces.has(code)) throw new Error("Invalid identity token");
      return { sub: `owner-${code}`, nonce: nonces.get(code) };
    }
  });
  const server = app.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const port = server.address().port;
  const call = (method, route, { cookie, body, headers = {} } = {}) => new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const req = request({ hostname: "127.0.0.1", port, path: route, method, headers: {
      Host: inboundHost,
      ...(cookie ? { Cookie: cookie } : {}),
      ...(data ? { Origin: origin, "Content-Type": "application/json", "Content-Length": Buffer.byteLength(data) } : {}),
      ...headers
    } }, res => {
      const chunks = [];
      res.on("data", chunk => chunks.push(chunk));
      res.on("end", () => {
        const raw = Buffer.concat(chunks).toString();
        resolve({ status: res.statusCode, headers: res.headers, body: raw, json: () => JSON.parse(raw) });
      });
    });
    req.on("error", reject);
    req.end(data);
  });

  assert.deepEqual((await call("GET", "/api/auth-mode")).json(), { mode: "cognito" });
  assert.equal((await call("GET", "/api/assessments")).status, 401);
  assert.equal((await call("GET", "/api/auth-mode", { headers: { Host: "app.example.test" } })).status, 403);
  assert.equal((await call("POST", "/api/recommendations", { body: { need: "tasks" }, headers: { Origin: "https://evil.example" } })).status, 403);
  assert.equal((await call("POST", "/api/register", { body: { username: "x", password: "x" } })).status, 404);

  async function signIn(code) {
    const login = await call("GET", "/auth/login");
    assert.equal(login.status, 302);
    const redirect = new URL(login.headers.location);
    nonces.set(code, redirect.searchParams.get("nonce"));
    tokens.set(`access-${code}`, `owner-${code}`);
    const flow = login.headers["set-cookie"].find(value => value.startsWith("__Host-solutionlab_flow=")).split(";")[0];
    const callback = await call("GET", `/auth/callback?code=${code}&state=${redirect.searchParams.get("state")}`, { cookie: flow });
    assert.equal(callback.status, 303);
    return callback.headers["set-cookie"].find(value => value.startsWith("__Host-solutionlab_access=")).split(";")[0];
  }
  const alice = await signIn("alice");
  const bob = await signIn("bob");
  const created = await call("POST", "/api/assessments", { cookie: alice, body: { need: "fictional study schedule", ownerId: "owner-bob" } });
  assert.equal(created.status, 201);
  const plan = created.json();
  assert.equal(plan.ownerId, undefined);
  assert.equal(items.get(`owner-alice:${plan.id}`).ownerId, "owner-alice");
  assert.equal((await call("GET", "/api/assessments", { cookie: bob })).json().length, 0);
  assert.equal((await call("GET", `/api/assessments/${plan.id}`, { cookie: bob })).status, 404);
  assert.equal((await call("PUT", `/api/assessments/${plan.id}`, { cookie: bob, body: { need: "changed" } })).status, 404);
  assert.equal((await call("DELETE", `/api/assessments/${plan.id}`, { cookie: bob, body: { confirm: true } })).status, 404);
  assert.equal((await call("POST", "/api/assessments", { cookie: "__Host-solutionlab_access=forged", body: { need: "forged" } })).status, 401);
  const updated = await call("PUT", `/api/assessments/${plan.id}`, { cookie: alice, body: { need: "fictional exam plan" } });
  assert.equal(updated.status, 200);
  assert.equal(updated.json().need, "fictional exam plan");
  assert.equal((await call("GET", `/api/assessments/${plan.id}`, { cookie: alice })).json().need, "fictional exam plan");
  assert.equal((await call("DELETE", `/api/assessments/${plan.id}`, { cookie: alice, body: { confirm: true } })).status, 200);
  assert.equal((await call("GET", `/api/assessments/${plan.id}`, { cookie: alice })).status, 404);
});

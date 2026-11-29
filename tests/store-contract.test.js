import { test } from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../server.js";

test("HTTP saved-plan contract is storage-independent and owner-scoped", async t => {
  const calls = [];
  const records = new Map();
  const key = (ownerId, id) => `${ownerId}:${id}`;
  const store = {
    async create(ownerId, plan) {
      calls.push(["create", ownerId]);
      const saved = { id: "a".repeat(24), ...plan };
      records.set(key(ownerId, saved.id), saved);
      return saved;
    },
    async list(ownerId) { calls.push(["list", ownerId]); return [...records.entries()].filter(([entry]) => entry.startsWith(`${ownerId}:`)).map(([, plan]) => plan); },
    async get(ownerId, id) { calls.push(["get", ownerId]); return records.get(key(ownerId, id)) ?? null; },
    async update(ownerId, id, changes) {
      calls.push(["update", ownerId]);
      const saved = records.get(key(ownerId, id));
      if (!saved) return null;
      const updated = { ...saved, ...changes };
      records.set(key(ownerId, id), updated);
      return updated;
    },
    async delete(ownerId, id) { calls.push(["delete", ownerId]); return records.delete(key(ownerId, id)); }
  };
  const auth = {
    mount() {},
    requireUser(req, _res, next) { req.user = { id: req.get("x-test-user") || "owner-a" }; next(); }
  };
  const server = createApp(store, auth).listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/api/assessments`;
  const call = (route, method, body, ownerId = "owner-a") => fetch(base + route, {
    method, headers: { "content-type": "application/json", "x-test-user": ownerId },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  const created = await call("", "POST", { need: "fictional inventory", ownerId: "owner-b" });
  assert.equal(created.status, 201);
  const saved = await created.json();
  assert.equal(saved.recommendation.title, "Shared inventory list");
  assert.equal((await (await call("", "GET")).json()).length, 1);
  assert.equal((await (await call("", "GET", undefined, "owner-b")).json()).length, 0);
  assert.equal((await call(`/${saved.id}`, "GET", undefined, "owner-b")).status, 404);
  assert.equal((await call(`/${saved.id}`, "PUT", { need: "tasks" }, "owner-b")).status, 404);
  assert.equal((await call(`/${saved.id}`, "DELETE", { confirm: true }, "owner-b")).status, 404);
  assert.equal((await call(`/${saved.id}`, "PUT", { need: "tasks" })).status, 200);
  assert.equal((await call(`/${saved.id}`, "DELETE", { confirm: true })).status, 200);
  assert.deepEqual(calls.map(([, ownerId]) => ownerId), [
    "owner-a", "owner-a", "owner-b", "owner-b", "owner-b", "owner-b", "owner-a", "owner-a"
  ]);
});

test("app rejects an incomplete storage implementation", () => {
  assert.throws(() => createApp({}, { mount() {}, requireUser() {} }), /complete owner-scoped store/);
});

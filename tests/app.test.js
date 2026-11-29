import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { request } from "node:http";
import { MongoMemoryServer } from "mongodb-memory-server";
import { MongoClient } from "mongodb";
import { JSDOM } from "jsdom";
import { createApp } from "../server.js";
import { createMongoAssessmentStore } from "../assessment-store.js";
import { createLocalAuth } from "../auth.js";
import { suggestStartingPoint } from "../recommendation.js";

test("recommendation rules cover each branch", () => {
  for (const [need, title] of [["STOCK", "Shared inventory list"], ["team tasks", "Shared task board"], ["appointments", "Shared calendar"], ["unknown", "Short needs list"]]) {
    assert.equal(suggestStartingPoint(need).title, title);
  }
});

test("each tool explains a different limit, not just its benefit", () => {
  const branches = [["stock", /update the list/], ["task", /move a task/], ["schedule", /does not track/], ["unsure", /test a tool/]];
  for (const [need, expected] of branches) {
    const {reason, tradeoff} = suggestStartingPoint(need);
    assert.match(tradeoff, expected);
    assert.notEqual(tradeoff, reason);
  }
});

test("the class guide's meeting example suggests a calendar", () => {
  for (const need of ["We need to plan our meetings.", "Plan a MEETING!"]) {
    assert.equal(suggestStartingPoint(need).title, "Shared calendar");
  }
  assert.equal(suggestStartingPoint("Track tasks for our meetings").title, "Shared task board");
  assert.equal(suggestStartingPoint("Manage the meetinghouse").title, "Short needs list");
});

test("real MongoDB, HTTP API, and DOM interaction", async t => {
  const dbPath = await mkdtemp(path.join(tmpdir(), "solutionlab-test-"));
  let mongo;
  let client;
  let server;
  let base;
  let cookie = "";
  const fetch = (url, options = {}) => globalThis.fetch(url, { ...options, headers: { Cookie: cookie, ...options.headers } });
  async function start() {
    mongo = await MongoMemoryServer.create({ instance: { ip: "127.0.0.1", dbPath, storageEngine: "wiredTiger" } });
    client = new MongoClient(mongo.getUri());
    await client.connect();
    const db = client.db("solutionlab_test");
    server = createApp(createMongoAssessmentStore(db.collection("assessments")), await createLocalAuth(db)).listen(0, "127.0.0.1");
    await new Promise(resolve => server.once("listening", resolve));
    base = `http://127.0.0.1:${server.address().port}`;
  }
  async function stop() {
    if (server) await new Promise(resolve => server.close(resolve));
    if (client) await client.close();
    if (mongo) await mongo.stop({ doCleanup: false });
    server = client = mongo = null;
  }
  t.after(stop);
  await start();
  const registration = await fetch(base + "/api/register", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "regression-user", password: "Fictional regression password 11/22/26" })
  });
  assert.equal(registration.status, 201);
  cookie = registration.headers.get("set-cookie").split(";")[0];
  const post = (route, body, headers = {}) => fetch(base + route, {
    method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body)
  });
  const change = (id, method, body, headers = {}) => fetch(`${base}/api/assessments/${id}`, {
    method, headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body)
  });
  let saved;
  await t.test("validate inputs, recommend, save, list, and reopen", async () => {
    for (const need of ["", "   ", "x".repeat(401), { "$ne": "" }, null]) {
      assert.equal((await post("/api/recommendations", { need })).status, 400);
      assert.equal((await post("/api/assessments", { need })).status, 400);
    }
    const suggestion = await (await post("/api/recommendations", { need: "track inventory" })).json();
    assert.equal(suggestion.recommendation.title, "Shared inventory list");
    const response = await post("/api/assessments", { need: "track inventory", recommendation: { title: "FORGED" } });
    assert.equal(response.status, 201);
    saved = await response.json();
    assert.equal(saved.recommendation.title, "Shared inventory list");
    const list = await (await fetch(base + "/api/assessments")).json();
    assert.equal(list[0].id, saved.id);
    const reopened = await (await fetch(base + "/api/assessments/" + saved.id)).json();
    assert.deepEqual(reopened, saved);
    assert.equal((await fetch(base + "/api/assessments/bad-id")).status, 400);
    assert.equal((await fetch(base + "/api/assessments/000000000000000000000000")).status, 404);
  });
  await t.test("local boundaries and explicit static files", async () => {
    assert.equal((await post("/api/assessments", { need: "task" }, { Origin: "https://untrusted.example" })).status, 403);
    assert.equal((await post("/api/assessments", { need: "task" }, { "Content-Type": "text/plain" })).status, 415);
    // Node fetch rewrites Host; use the HTTP client to test a hostile Host header.
    const hostileHostStatus = await new Promise((resolve, reject) => {
      const req = request(base + "/api/assessments", { headers: { Host: "untrusted.example" } }, res => {
        res.resume();
        resolve(res.statusCode);
      });
      req.on("error", reject);
      req.end();
    });
    assert.equal(hostileHostStatus, 403);
    assert.equal((await fetch(base + "/api/assessments", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{" })).status, 400);
    assert.equal((await post("/api/assessments", { need: "x".repeat(9000) })).status, 413);
    for (const route of ["/.env", "/.git/config", "/server.js", "/.local-data/mongodb/WiredTiger"]) {
      assert.equal((await fetch(base + route)).status, 404);
    }
    assert.equal((await fetch(base + "/vendor/bootstrap.min.css")).status, 200);
  });
  await t.test("saved record persists after database and server restart", async () => {
    await stop();
    await start();
    const reopened = await (await fetch(base + "/api/assessments/" + saved.id)).json();
    assert.deepEqual(reopened, saved);
  });
  await t.test("edit and delete: validation, confirmation, server rules, and persistence", async () => {
    // Create a test plan -> edit it -> restart and reopen -> delete it -> restart and verify absence.
    const original = await (await post("/api/assessments", { need: "fictional inventory" })).json();
    for (const need of ["", "  ", "x".repeat(401), { "$ne": "" }, null]) {
      assert.equal((await change(original.id, "PUT", { need })).status, 400);
    }
    for (const method of ["PUT", "DELETE"]) {
      const body = { need: "fictional tasks", confirm: true };
      assert.equal((await change("bad-id", method, body)).status, 400);
      assert.equal((await change("000000000000000000000000", method, body)).status, 404);
      assert.equal((await change(original.id, method, body, { Origin: "https://untrusted.example" })).status, 403);
      assert.equal((await change(original.id, method, body, { "Content-Type": "text/plain" })).status, 415);
      const status = await new Promise((resolve, reject) => {
        const req = request(`${base}/api/assessments/${original.id}`, { method, headers: { Host: "untrusted.example" } }, res => {
          res.resume(); resolve(res.statusCode);
        });
        req.on("error", reject); req.end();
      });
      assert.equal(status, 403);
      assert.equal((await fetch(`${base}/api/assessments/${original.id}`, {
        method, headers: { "Content-Type": "application/json" }, body: "{"
      })).status, 400);
    }
    for (const confirm of [undefined, false, "true", 1]) {
      assert.equal((await change(original.id, "DELETE", { confirm })).status, 400);
    }
    assert.deepEqual(await (await fetch(`${base}/api/assessments/${original.id}`)).json(), original);
    const response = await change(original.id, "PUT", {
      need: "  fictional appointments  ", recommendation: { title: "FORGED" }, createdAt: "FORGED", _id: saved.id
    });
    assert.equal(response.status, 200);
    const edited = await response.json();
    assert.equal(edited.id, original.id);
    assert.equal(edited.createdAt, original.createdAt);
    assert.equal(edited.need, "fictional appointments");
    assert.equal(edited.recommendation.title, "Shared calendar");
    await stop(); await start();
    assert.deepEqual(await (await fetch(`${base}/api/assessments/${original.id}`)).json(), edited);
    const deletion = await change(original.id, "DELETE", { confirm: true });
    assert.equal(deletion.status, 200);
    assert.deepEqual(await deletion.json(), { deleted: true, id: original.id });
    assert.equal((await change(original.id, "DELETE", { confirm: true })).status, 404);
    assert.equal((await change(original.id, "PUT", { need: "tasks" })).status, 404);
    await stop(); await start();
    assert.equal((await fetch(`${base}/api/assessments/${original.id}`)).status, 404);
    const remaining = await (await fetch(base + "/api/assessments")).json();
    assert.equal(remaining.some(plan => plan.id === original.id), false);
    assert.deepEqual(remaining.find(plan => plan.id === saved.id), saved);
  });
  await t.test("DOM: empty input, recommendation, save, refresh, reopen, safe text, failure", async () => {
    const html = await (await fetch(base)).text();
    const script = await readFile(new URL("../script.js", import.meta.url), "utf8");
    const dom = new JSDOM(html, { url: base, runScripts: "outside-only" });
    const window = dom.window;
    window.fetch = (url, options) => fetch(new URL(url, base), options);
    window.eval(script);
    t.after(() => window.close());
    const el = id => window.document.getElementById(id);
    const until = async predicate => {
      const deadline = Date.now() + 5000;
      while (!predicate()) {
        if (Date.now() > deadline) throw new Error("UI condition timed out");
        await new Promise(resolve => setTimeout(resolve, 10));
      }
    };
    const submit = () => el("need-form").dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
    await until(() => el("saved-plans").children.length === 1);
    submit();
    assert.match(el("form-message").textContent, /Please describe/);
    assert.equal(el("result-panel").hidden, true);
    el("need-input").value = "Fictional tasks <img src=x onerror=alert(1)>";
    el("need-input").dispatchEvent(new window.Event("input"));
    submit();
    await until(() => !el("result-panel").hidden);
    assert.equal(el("result-title").textContent, "Shared task board");
    assert.equal(el("tradeoff-row").hidden, false);
    assert.match(el("result-tradeoff").textContent, /move a task/);
    el("save-plan").click();
    await until(() => el("saved-plans").children.length === 2);
    assert.equal(el("saved-plans").querySelector("img"), null);
    assert.match(el("saved-plans").textContent, /<img/);
    el("saved-plans").querySelector("button").click();
    await until(() => /reopened/.test(el("form-message").textContent));
    assert.equal(el("save-plan").disabled, true);
    // Older documents had a title and reason only. Reopening one must clear
    // the previous recommendation's limit while keeping the record readable.
    window.fetch = async (url, options) => {
      const response = await fetch(new URL(url, base), options);
      if (!/^\/api\/assessments\/[a-f\d]{24}$/.test(url)) return response;
      const older = await response.json();
      delete older.recommendation.tradeoff;
      return Response.json(older);
    };
    el("saved-plans").querySelector("button").click();
    await until(() => el("tradeoff-row").hidden);
    assert.equal(el("result-tradeoff").textContent, "");
    assert.ok(el("result-reason").textContent);
    window.fetch = async () => { throw new Error("simulated offline"); };
    const needBeforeFailure = el("need-input").value;
    submit();
    await until(() => /Choose Review options to try again/.test(el("form-message").textContent));
    assert.ok(needBeforeFailure);
    assert.equal(el("need-input").value, needBeforeFailure);
    assert.equal(el("result-panel").hidden, true);
  });
  await t.test("DOM: edit validation/cancel/save, delete keep/confirm, failures, and duplicate clicks", async () => {
    const target = await (await post("/api/assessments", { need: "Editable fictional inventory" })).json();
    const html = await (await fetch(base)).text();
    const script = await readFile(new URL("../script.js", import.meta.url), "utf8");
    const dom = new JSDOM(html, { url: base, runScripts: "outside-only" });
    const window = dom.window;
    t.after(() => window.close());
    const writes = [];
    let failWrite = false;
    window.fetch = (url, options = {}) => {
      if (["PUT", "DELETE"].includes(options.method)) {
        writes.push(options.method);
        if (failWrite) return Promise.reject(new Error("simulated offline"));
      }
      return fetch(new URL(url, base), options);
    };
    window.eval(script);
    const el = id => window.document.getElementById(id);
    const row = () => el(`edit-${target.id}`)?.closest("li");
    const click = text => [...row().querySelectorAll("button")].find(button => button.textContent === text).click();
    const until = async predicate => {
      const deadline = Date.now() + 5000;
      while (!predicate()) {
        if (Date.now() > deadline) throw new Error("UI condition timed out");
        await new Promise(resolve => setTimeout(resolve, 10));
      }
    };
    const submitEdit = () => row().querySelector("form").dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
    await until(row);
    click("Open plan");
    await until(() => /reopened/.test(el("form-message").textContent));
    click("Edit plan");
    assert.equal(window.document.activeElement.id, `edit-${target.id}`);
    const input = el(`edit-${target.id}`);
    assert.equal(input.value, target.need);
    input.value = "fictional tasks";
    click("Cancel edit");
    assert.equal(row().querySelector("form").hidden, true);
    assert.deepEqual(writes, []);
    click("Edit plan");
    assert.equal(input.value, target.need);
    for (const need of [" ", "x".repeat(401)]) {
      input.value = need; submitEdit();
      assert.match(row().querySelector("form [role=status]").textContent, /1–400/);
    }
    assert.deepEqual(writes, []);
    input.value = "fictional appointments <img src=x onerror=alert(1)>";
    failWrite = true; submitEdit();
    await until(() => /Could not confirm/.test(row().textContent));
    assert.equal(row().querySelector("p").textContent, target.need);
    assert.equal(input.disabled, false);
    failWrite = false;
    submitEdit(); submitEdit();
    await until(() => /Plan updated/.test(el("saved-message").textContent));
    assert.deepEqual(writes, ["PUT", "PUT"]);
    assert.equal(el("result-panel").hidden, true);
    assert.equal(row().querySelector("img"), null);
    assert.match(row().querySelector("p").textContent, /<img/);
    click("Open plan");
    await until(() => !el("result-panel").hidden);
    assert.equal(el("result-title").textContent, "Shared calendar");
    click("Delete plan");
    assert.equal(window.document.activeElement.textContent, "Keep plan");
    click("Keep plan");
    assert.deepEqual(writes, ["PUT", "PUT"]);
    assert.equal((await fetch(`${base}/api/assessments/${target.id}`)).status, 200);
    click("Delete plan");
    failWrite = true; click("Yes, delete plan");
    await until(() => /Could not confirm/.test(row().textContent));
    assert.ok(row());
    assert.equal(el("refresh-plans").disabled, false);
    failWrite = false;
    click("Yes, delete plan"); click("Yes, delete plan");
    await until(() => /Plan deleted/.test(el("saved-message").textContent));
    assert.deepEqual(writes, ["PUT", "PUT", "DELETE", "DELETE"]);
    assert.equal(row(), undefined);
    assert.equal(el("result-panel").hidden, true);
    assert.equal((await fetch(`${base}/api/assessments/${target.id}`)).status, 404);
  });
  await t.test("database failure is a clear error, not false success", async () => {
    await client.close();
    assert.equal((await post("/api/assessments", { need: "task" })).status, 503);
    assert.equal((await change(saved.id, "PUT", { need: "task" })).status, 503);
    assert.equal((await change(saved.id, "DELETE", { confirm: true })).status, 503);
  });
});

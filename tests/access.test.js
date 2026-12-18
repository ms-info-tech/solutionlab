import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { MongoMemoryServer } from "mongodb-memory-server";
import { MongoClient, ObjectId } from "mongodb";
import { JSDOM } from "jsdom";
import { createApp } from "../server.js";
import { createMongoAssessmentStore } from "../assessment-store.js";
import { assertLocalAuthRuntime, createLocalAuth } from "../auth.js";

test("local-only accounts fail closed in production and Lambda runtimes", () => {
  assert.doesNotThrow(() => assertLocalAuthRuntime({ NODE_ENV: "development" }));
  for (const env of [
    { NODE_ENV: "production" },
    { AWS_LAMBDA_FUNCTION_NAME: "solutionlab" },
    { AWS_LAMBDA_HTTP_ENDPOINT: "127.0.0.1:8080" }
  ]) {
    assert.throws(() => assertLocalAuthRuntime(env), /Local-only accounts cannot run/);
  }
});

test("each saved plan names its own actions and delete warning", async t => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const script = await readFile(new URL("../script.js", import.meta.url), "utf8");
  const dom = new JSDOM(html, { url: "http://127.0.0.1", runScripts: "outside-only" });
  t.after(() => dom.window.close());
  const w = dom.window;
  const plans = [{id:"a".repeat(24),need:"Track club books"}, {id:"b".repeat(24),need:"Schedule club meetings"}];
  const writes = [];
  w.fetch = async (url, options = {}) => {
    let body;
    if (url === "/api/auth-mode") body = { mode: "local" };
    else if (url === "/api/session") body = { user: {id:"test-owner", username:"club"} };
    else if (url === "/api/assessments") body = plans;
    else if (options.method === "DELETE") {
      writes.push([url, JSON.parse(options.body)]); body = {deleted:true};
      plans.splice(plans.findIndex(p => url.endsWith("/" + p.id)), 1);
    } else throw new Error("Unexpected request: " + url);
    return {ok:true, status:200, json:async () => body};
  };
  w.eval(script); await new Promise(resolve => setImmediate(resolve));
  const rows = [...w.document.querySelectorAll("#saved-plans > li")];
  assert.equal(rows.length, 2);
  for (const [i, row] of rows.entries()) {
    const btn = name => [...row.querySelectorAll("button")].find(b => b.textContent === name);
    for (const action of ["Open plan", "Edit plan", "Delete plan"]) {
      const labelId = btn(action).getAttribute("aria-describedby");
      assert.equal(w.document.getElementById(labelId)?.textContent, plans[i].need);
    }
    btn("Delete plan").click();
    const keep = btn("Keep plan"), yes = btn("Yes, delete plan");
    assert.equal(w.document.activeElement, keep);
    const warning = w.document.getElementById(keep.getAttribute("aria-describedby"));
    assert.ok(row.contains(warning) && warning.textContent.includes(plans[i].need));
    assert.equal(yes.getAttribute("aria-describedby"), warning.id);
    assert.deepEqual(writes, []);
    if (i === 0) { keep.click(); assert.equal(w.document.activeElement, btn("Delete plan")); }
    else yes.click();
  }
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(writes, [["/api/assessments/" + "b".repeat(24), {confirm:true}]]);
  assert.deepEqual(plans.map(p => p.need), ["Track club books"]);
  assert.equal(w.document.querySelectorAll("#saved-plans > li").length, 1);
});

test("sign-out focuses Username immediately without stealing later focus", async () => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const script = await readFile(new URL("../script.js", import.meta.url), "utf8");
  for (const fails of [false, true]) {
    const dom = new JSDOM(html, { url: "http://127.0.0.1:3000", runScripts: "outside-only" });
    try {
      const w = dom.window;
      const el = id => w.document.getElementById(id);
      let finishLogout;
      w.fetch = async url => {
        if (url === "/api/logout") {
          await new Promise(resolve => { finishLogout = resolve; });
          if (fails) throw new Error("Test network failure");
        }
        const body = url === "/api/auth-mode" ? { mode: "local" }
          : url === "/api/session" ? { user: { id: "test-owner", username: "focus-test" } }
          : url === "/api/assessments" ? [] : {};
        return { ok: true, status: 200, json: async () => body };
      };
      const settle = () => new Promise(resolve => setImmediate(resolve));
      w.eval(script);
      await settle();
      assert.equal(w.document.activeElement, w.document.body, "startup must not move focus");
      el("sign-out").focus();
      el("sign-out").click();
      assert.equal(el("account-form").hidden, false);
      assert.equal(w.document.activeElement, el("username"));
      assert.equal(typeof finishLogout, "function");
      el("password").focus();
      finishLogout();
      await settle();
      assert.equal(w.document.activeElement, el("password"), "late reply must not steal focus");
      assert.equal(el("sign-in").disabled, false);
      assert.match(el("account-message").textContent, fails ? /could not be confirmed/ : /Sign in to use/);
    } finally { dom.window.close(); }
  }
});

for (const signedIn of [false, true]) {
  test("returning to the page preserves " + (signedIn ? "the current edit" : "a guest draft") + " until the account changes", async t => {
    const dom = new JSDOM(await readFile(new URL("../index.html", import.meta.url), "utf8"), {
      url: "http://127.0.0.1:3000", runScripts: "outside-only"
    });
    t.after(() => dom.window.close());
    const w = dom.window;
    const el = id => w.document.getElementById(id);
    const owner = { id: "club", username: "book-club" };
    let user = signedIn ? owner : null;
    let checks = 0;
    w.fetch = async url => {
      if (url === "/api/session") checks++;
      const body = url === "/api/auth-mode" ? { mode: "local" }
        : url === "/api/session" ? { user }
        : user === owner ? [{ id: "a".repeat(24), need: "List club books" }] : [];
      return Response.json(body);
    };
    const settle = () => new Promise(resolve => setImmediate(resolve));
    w.eval(await readFile(new URL("../script.js", import.meta.url), "utf8"));
    await settle();
    if (signedIn) [...el("saved-plans").querySelectorAll("button")].find(b => b.textContent === "Edit plan").click();
    const draft = signedIn ? el("saved-plans").querySelector("textarea") : el("need-input");
    draft.focus();
    draft.value = "Sort our book list";
    w.dispatchEvent(new w.Event("focus"));
    await settle();
    assert.equal(checks, 2, "returning still checks the server session");
    assert.ok(draft.isConnected);
    assert.equal(draft.value, "Sort our book list");
    assert.equal(w.document.activeElement, draft);
    user = signedIn ? null : { id: "other", username: "other-club" };
    w.dispatchEvent(new w.Event("focus"));
    await settle();
    assert.equal(el("need-input").value, "");
    assert.equal(el("saved-plans").children.length, 0);
    assert.equal(el("sign-out").hidden, !user);
  });
}

test("sign-in moves focus from the hidden account form to the need box", async () => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const script = await readFile(new URL("../script.js", import.meta.url), "utf8");
  const dom = new JSDOM(html, { url: "http://127.0.0.1:3000", runScripts: "outside-only" });
  try {
    const w = dom.window;
    const el = id => w.document.getElementById(id);
    let finishLogin;
    w.fetch = async url => {
      if (url === "/api/login") await new Promise(resolve => { finishLogin = resolve; });
      const body = url === "/api/auth-mode" ? { mode: "local" }
        : url === "/api/session" ? { user: null }
        : url === "/api/login" ? { user: { id: "test-owner", username: "focus-test" } }
        : url === "/api/assessments" ? [] : {};
      return { ok: true, status: 200, json: async () => body };
    };
    const settle = () => new Promise(resolve => setImmediate(resolve));
    w.eval(script);
    await settle();
    el("username").value = "focus-test";
    el("password").value = "Disposable password 123!";
    el("sign-in").focus();
    el("account-form").dispatchEvent(new w.SubmitEvent("submit", { bubbles: true, cancelable: true, submitter: el("sign-in") }));
    assert.equal(typeof finishLogin, "function");
    finishLogin();
    await settle();
    assert.equal(el("account-form").hidden, true);
    assert.equal(w.document.activeElement, el("need-input"));
  } finally { dom.window.close(); }
});

test("local accounts and owner-only saved plans", async t => {
  const mongo = await MongoMemoryServer.create({ instance: { ip: "127.0.0.1" } });
  const client = new MongoClient(mongo.getUri());
  await client.connect();
  const db = client.db("access_test");
  const plans = db.collection("assessments");
  const server = createApp(createMongoAssessmentStore(plans), await createLocalAuth(db)).listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  t.after(async () => { await new Promise(resolve => server.close(resolve)); await client.close(); await mongo.stop(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const password = "Disposable account test 11/22/26!";
  const call = (route, method = "GET", body, cookie = "", headers = {}) => fetch(base + route, {
    method, headers: { Cookie: cookie, "Content-Type": "application/json", ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  async function account(username) {
    const res = await call("/api/register", "POST", { username, password });
    assert.equal(res.status, 201);
    const cookie = res.headers.get("set-cookie");
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=Strict/);
    assert.match(cookie, /Max-Age=28800/);
    return { ...(await res.json()).user, cookie: cookie.split(";")[0] };
  }
  const alice = await account("alice-test");
  const bob = await account("bob-test");
  let alicePlan;
  let bobPlan;

  await t.test("passwords are hashed, names are unique, and sign-in rejects bad credentials", async () => {
    const users = await db.collection("users").find({}).toArray();
    assert.equal(users.length, 2);
    assert.ok(users.every(user => user.passwordHash !== password && !Object.hasOwn(user, "password")));
    assert.notEqual(users[0].passwordHash, users[1].passwordHash);
    assert.notEqual(users[0].salt, users[1].salt);
    assert.equal((await call("/api/register", "POST", { username: " ALICE-TEST ", password })).status, 409);
    for (const body of [{ username: "alice-test", password: "Wrong test password!!" }, { username: "unknown-test", password }]) {
      const res = await call("/api/login", "POST", body);
      assert.equal(res.status, 401);
      assert.equal(res.headers.get("set-cookie"), null);
      assert.deepEqual(await res.json(), { error: "Username or password is incorrect." });
    }
    for (const body of [{ username: { $ne: "" }, password }, { username: "valid-name", password: "short" }]) {
      assert.equal((await call("/api/register", "POST", body)).status, 400);
    }
    const session = await (await call("/api/session", "GET", undefined, alice.cookie)).json();
    assert.deepEqual(session, { user: { id: alice.id, username: alice.username } });
    const storedSessions = await db.collection("sessions").find({}).toArray();
    assert.ok(storedSessions.every(session => ![alice.cookie.split("=")[1], bob.cookie.split("=")[1]].includes(session._id)));
  });

  await t.test("server assigns the owner and ignores forged ownership fields", async () => {
    const a = await call("/api/assessments", "POST", { need: "Alice inventory", ownerId: bob.id, userId: bob.id }, alice.cookie);
    assert.equal(a.status, 201);
    alicePlan = await a.json();
    bobPlan = await (await call("/api/assessments", "POST", { need: "Bob appointments" }, bob.cookie)).json();
    assert.equal((await plans.findOne({ _id: new ObjectId(alicePlan.id) })).ownerId, alice.id);
    assert.equal(Object.hasOwn(alicePlan, "ownerId"), false);
    const response = await call(`/api/assessments/${alicePlan.id}`, "PUT", { need: "Alice tasks", ownerId: bob.id }, alice.cookie);
    assert.equal(response.status, 200);
    alicePlan = await response.json();
    assert.equal(alicePlan.recommendation.title, "Shared task board");
    assert.equal((await plans.findOne({ _id: new ObjectId(alicePlan.id) })).ownerId, alice.id);
  });

  await t.test("two accounts cannot list, open, edit, or delete each other's plans", async () => {
    const before = await plans.find({}).sort({ _id: 1 }).toArray();
    for (const [actor, own, other] of [[alice, alicePlan, bobPlan], [bob, bobPlan, alicePlan]]) {
      const list = await (await call(`/api/assessments?ownerId=${other.id}`, "GET", undefined, actor.cookie)).json();
      assert.deepEqual(list.map(plan => plan.id), [own.id]);
      for (const [method, body] of [["GET", undefined], ["PUT", { need: "stolen", ownerId: other.id }], ["DELETE", { confirm: true }]]) {
        const denied = await call(`/api/assessments/${other.id}`, method, body, actor.cookie, { "X-User-Id": other.id });
        const missing = await call("/api/assessments/000000000000000000000000", method, body, actor.cookie);
        assert.equal(denied.status, 404);
        assert.deepEqual(await denied.json(), await missing.json());
      }
    }
    assert.deepEqual(await plans.find({}).sort({ _id: 1 }).toArray(), before);
  });

  await t.test("signed-out, forged, and duplicate-cookie requests cannot reach saved plans", async () => {
    const before = await plans.find({}).sort({ _id: 1 }).toArray();
    for (const cookie of ["", "solutionlab_session=forged", `solutionlab_session=${"f".repeat(64)}`, `${alice.cookie}; ${bob.cookie}`]) {
      for (const [route, method, body] of [
        ["/api/assessments", "GET"], ["/api/assessments", "POST", { need: "unauthorized" }],
        [`/api/assessments/${alicePlan.id}`, "GET"], [`/api/assessments/${alicePlan.id}`, "PUT", { need: "unauthorized" }],
        [`/api/assessments/${alicePlan.id}`, "DELETE", { confirm: true }]
      ]) {
        assert.equal((await call(route, method, body, cookie, { "X-User-Id": alice.id, Authorization: `Bearer ${alice.id}` })).status, 401);
      }
    }
    assert.deepEqual(await plans.find({}).sort({ _id: 1 }).toArray(), before);
    assert.equal((await call("/api/recommendations", "POST", { need: "inventory" })).status, 200);
  });

  await t.test("legacy records stay untouched and inaccessible; an owner can delete their own plan", async () => {
    const legacy = { need: "Legacy fictional plan", recommendation: { title: "Old" } };
    const inserted = await plans.insertOne(legacy);
    for (const actor of [alice, bob]) {
      assert.equal((await (await call("/api/assessments", "GET", undefined, actor.cookie)).json()).length, 1);
      for (const method of ["GET", "PUT", "DELETE"]) {
        assert.equal((await call(`/api/assessments/${inserted.insertedId}`, method, method === "GET" ? undefined : { need: "claim", confirm: true, ownerId: actor.id }, actor.cookie)).status, 404);
      }
    }
    assert.deepEqual(await plans.findOne({ _id: inserted.insertedId }), legacy);
    assert.equal((await call(`/api/assessments/${bobPlan.id}`, "DELETE", { confirm: true }, bob.cookie)).status, 200);
    assert.equal(await plans.findOne({ _id: new ObjectId(bobPlan.id) }), null);
    assert.ok(await plans.findOne({ _id: new ObjectId(alicePlan.id) }));
  });

  await t.test("sign-in rotates sessions; logout and expiry block all plan actions", async () => {
    const login = await call("/api/login", "POST", { username: alice.username, password }, alice.cookie);
    assert.equal(login.status, 200);
    const old = alice.cookie;
    alice.cookie = login.headers.get("set-cookie").split(";")[0];
    assert.notEqual(alice.cookie, old);
    assert.equal((await call("/api/assessments", "GET", undefined, old)).status, 401);
    assert.equal((await call("/api/logout", "POST", {}, bob.cookie)).status, 200);
    await db.collection("sessions").updateMany({ userId: new ObjectId(alice.id) }, { $set: { expiresAt: new Date(0) } });
    for (const actor of [alice, bob]) {
      for (const method of ["GET", "PUT", "DELETE"]) {
        assert.equal((await call(`/api/assessments/${alicePlan.id}`, method, method === "GET" ? undefined : { need: "expired", confirm: true }, actor.cookie)).status, 401);
      }
      assert.deepEqual(await (await call("/api/session", "GET", undefined, actor.cookie)).json(), { user: null });
    }
  });

  await t.test("account endpoints reject cross-origin and non-JSON changes", async () => {
    for (const route of ["/api/register", "/api/login", "/api/logout"]) {
      assert.equal((await call(route, "POST", {}, "", { Origin: "http://untrusted.example" })).status, 403);
      assert.equal((await call(route, "POST", {}, "", { "Content-Type": "text/plain" })).status, 415);
    }
  });

  await t.test("page sign-in, account switch, logout, expiry, and stale data", async () => {
    const html = await (await fetch(base)).text();
    const script = await readFile(new URL("../script.js", import.meta.url), "utf8");
    const dom = new JSDOM(html, { url: base, runScripts: "outside-only" });
    const window = dom.window;
    t.after(() => window.close());
    let cookie = "";
    let pauseRead = false;
    let release;
    let releaseSession;
    window.fetch = async (url, options = {}) => {
      const res = await fetch(new URL(url, base), { ...options, headers: { Cookie: cookie, ...options.headers } });
      if (res.headers.get("set-cookie")) cookie = res.headers.get("set-cookie").split(";")[0];
      if (url === "/api/session" && !releaseSession) {
        await new Promise(resolve => { releaseSession = resolve; });
      }
      if (pauseRead && url === "/api/assessments") {
        pauseRead = false;
        await new Promise(resolve => { release = resolve; });
      }
      return res;
    };
    const el = id => window.document.getElementById(id);
    const until = async predicate => {
      const deadline = Date.now() + 8000;
      while (!predicate()) {
        if (Date.now() > deadline) throw new Error("UI condition timed out");
        await new Promise(resolve => setTimeout(resolve, 10));
      }
    };
    window.eval(script);
    await until(() => releaseSession);
    assert.equal(el("refresh-plans").disabled, true);
    async function login(username) {
      el("username").value = username;
      el("password").value = password;
      el("account-form").dispatchEvent(new window.SubmitEvent("submit", { bubbles: true, cancelable: true, submitter: el("sign-in") }));
      await until(() => el("account-message").textContent === `Signed in as ${username}.`);
      await until(() => !/Loading/.test(el("saved-message").textContent));
      assert.equal(el("password").value, "");
    }
    await login(alice.username);
    releaseSession();
    await new Promise(resolve => setTimeout(resolve, 40));
    assert.equal(el("account-message").textContent, `Signed in as ${alice.username}.`);
    assert.match(el("saved-plans").textContent, /Alice tasks/);
    el("saved-plans").querySelector("button").click();
    await until(() => !el("result-panel").hidden);
    pauseRead = true;
    el("refresh-plans").click();
    await until(() => release);
    el("sign-out").click();
    await until(() => !el("sign-in").disabled);
    assert.equal(el("saved-plans").children.length, 0);
    assert.equal(el("result-panel").hidden, true);
    assert.equal(el("need-input").value, "");
    await login(bob.username);
    release();
    await new Promise(resolve => setTimeout(resolve, 40));
    assert.equal(el("saved-plans").children.length, 0);
    assert.equal(el("account-message").textContent, `Signed in as ${bob.username}.`);
    await db.collection("sessions").updateMany({ userId: new ObjectId(bob.id) }, { $set: { expiresAt: new Date(0) } });
    el("refresh-plans").click();
    await until(() => /Sign in/.test(el("account-message").textContent));
    assert.equal(el("saved-plans").children.length, 0);
    assert.equal(el("refresh-plans").disabled, true);
  });
});

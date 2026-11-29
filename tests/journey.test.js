import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { MongoMemoryServer } from "mongodb-memory-server";
import { MongoClient } from "mongodb";
import { JSDOM } from "jsdom";
import { createApp } from "../server.js";
import { createMongoAssessmentStore } from "../assessment-store.js";
import { createLocalAuth } from "../auth.js";

// Register -> recommend -> save -> edit -> return -> delete.
// A second account must never receive the first account's saved plan.
test("complete local page journey with two separate accounts", async t => {
  const mongo = await MongoMemoryServer.create({ instance: { ip: "127.0.0.1" } });
  const client = new MongoClient(mongo.getUri());
  await client.connect();
  const db = client.db("journey_test");
  const plans = db.collection("assessments");
  const server = createApp(createMongoAssessmentStore(plans), await createLocalAuth(db)).listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await client.close();
    await mongo.stop();
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const html = await (await fetch(base)).text();
  const script = await readFile(new URL("../script.js", import.meta.url), "utf8");
  const password = "Disposable journey test 11/23/26!";
  async function until(predicate, label) {
    const deadline = Date.now() + 8000;
    while (!(await predicate())) {
      if (Date.now() > deadline) throw new Error(`Timed out: ${label}`);
      await new Promise(resolve => setTimeout(resolve, 10));
    }
  }
  function page(jar = { cookie: "" }) {
    const dom = new JSDOM(html, { url: base, runScripts: "outside-only" });
    t.after(() => dom.window.close());
    const w = dom.window;
    w.fetch = async (url, options = {}) => {
      const response = await fetch(new URL(url, base), { ...options, headers: { ...options.headers, Cookie: jar.cookie } });
      const cookie = response.headers.get("set-cookie");
      if (cookie) jar.cookie = cookie.split(";")[0];
      return response;
    };
    w.eval(script);
    const el = id => w.document.getElementById(id);
    const submit = (form, button) => form.dispatchEvent(new w.SubmitEvent("submit", { bubbles: true, cancelable: true, submitter: button }));
    const click = text => {
      const button = [...el("saved-plans").querySelectorAll("button")].find(item => item.textContent === text);
      assert.ok(button, `Missing button: ${text}`);
      button.click();
    };
    async function signIn(username, register = false) {
      await until(() => !el("account-form").hidden, "account mode ready");
      el("username").value = username;
      el("password").value = password;
      submit(el("account-form"), el(register ? "create-account" : "sign-in"));
      await until(() => el("account-message").textContent === `Signed in as ${username}.` && !el("sign-in").disabled, "account ready");
      assert.equal(el("password").value, "");
    }
    return { dom, jar, el, submit, click, signIn };
  }
  const first = page();
  await first.signIn("journey-one", true);
  assert.equal(first.el("saved-plans").children.length, 0);
  first.submit(first.el("need-form"), first.el("need-form").querySelector("button"));
  assert.equal(first.dom.window.document.activeElement, first.el("need-input"));
  assert.equal(first.el("need-input").getAttribute("aria-invalid"), "true");
  assert.ok(first.el("need-input").getAttribute("aria-describedby").split(" ").includes("form-message"));
  assert.match(first.el("form-message").textContent, /1–400 characters/);
  first.el("need-input").value = "Track inventory for a fictional shop";
  first.el("need-input").dispatchEvent(new first.dom.window.Event("input"));
  assert.equal(first.el("need-input").hasAttribute("aria-invalid"), false);
  assert.equal(first.el("need-input").getAttribute("aria-describedby"), "need-help");
  assert.equal(first.el("form-message").textContent, "");
  first.submit(first.el("need-form"), first.el("need-form").querySelector("button"));
  await until(() => !first.el("result-panel").hidden, "recommendation");
  first.el("save-plan").click();
  await until(() => first.el("saved-plans").children.length === 1, "saved plan");
  const saved = await plans.findOne({});
  assert.ok(saved.ownerId);
  first.click("Edit plan");
  const editor = first.el("saved-plans").querySelector("form");
  assert.equal(first.dom.window.document.activeElement, editor.querySelector("textarea"));
  first.click("Cancel edit");
  assert.equal(editor.hidden, true);
  assert.equal(first.dom.window.document.activeElement.textContent, "Edit plan");
  assert.equal((await plans.findOne({ _id: saved._id })).need, saved.need);
  first.click("Edit plan");
  editor.querySelector("textarea").value = "   ";
  first.submit(editor, editor.querySelector("button[type=submit]"));
  assert.match(editor.querySelector('[role="status"]').textContent, /1–400 characters/);
  assert.equal(editor.querySelector("textarea").getAttribute("aria-invalid"), "true");
  assert.equal(editor.querySelector("textarea").getAttribute("aria-describedby"), editor.querySelector('[role="status"]').id);
  assert.equal(first.dom.window.document.activeElement, editor.querySelector("textarea"));
  assert.equal((await plans.findOne({ _id: saved._id })).need, saved.need);
  editor.querySelector("textarea").value = "Schedule appointments for a fictional team";
  editor.querySelector("textarea").dispatchEvent(new first.dom.window.Event("input"));
  assert.equal(editor.querySelector("textarea").hasAttribute("aria-invalid"), false);
  first.submit(editor, editor.querySelector("button[type=submit]"));
  await until(() => /Plan updated/.test(first.el("saved-message").textContent), "updated plan");
  assert.equal(first.dom.window.document.activeElement, first.el("refresh-plans"));
  assert.equal(await plans.countDocuments({}), 1);
  assert.equal((await plans.findOne({ _id: saved._id })).recommendation.title, "Shared calendar");

  const second = page();
  await second.signIn("journey-two", true);
  assert.equal(second.el("saved-plans").children.length, 0);
  assert.equal((await fetch(`${base}/api/assessments/${saved._id}`, { headers: { Cookie: second.jar.cookie } })).status, 404);

  first.el("sign-out").click();
  await until(() => !first.el("sign-in").disabled && !first.el("account-form").hidden, "signed out");
  assert.equal(first.el("saved-plans").children.length, 0);
  await first.signIn("journey-one");
  first.dom.window.close();
  const returned = page(first.jar);
  assert.equal(returned.dom.window.document.querySelector("body a").hash, "#need-input");
  assert.equal(returned.el("need-input").labels.length, 1);
  await until(() => returned.el("saved-plans").children.length === 1, "reload restores own plan");
  returned.click("Open plan");
  await until(() => !returned.el("result-panel").hidden, "reopen edited plan");
  assert.equal(returned.el("result-title").textContent, "Shared calendar");
  // Compare the reopened page with a direct read from the disposable database.
  const row = await plans.findOne({ _id: saved._id }, {
    projection: { _id: 1, need: 1, recommendation: 1, createdAt: 1 }
  });
  const pageResult = {
    need: returned.el("need-input").value,
    title: returned.el("result-title").textContent,
    reason: returned.el("result-reason").textContent,
    tradeoff: returned.el("result-tradeoff").textContent
  };
  assert.deepEqual(pageResult, { need: row.need, ...row.recommendation });
  assert.equal(returned.el("tradeoff-row").hidden, false);
  assert.match(pageResult.tradeoff, /does not track/);
  const proof = {
    checkedAt: new Date().toISOString(),
    source: "Temporary local MongoDB and the running Express app; page read with JSDOM.",
    collections: (await db.listCollections({}, {nameOnly: true}).toArray()).map(c => c.name).sort(),
    collection: plans.namespace, record: row, reopenedPage: pageResult
  };
  returned.click("Delete plan");
  assert.equal(returned.dom.window.document.activeElement.textContent, "Keep plan");
  assert.match(returned.el(returned.dom.window.document.activeElement.getAttribute("aria-describedby")).textContent, /cannot be undone/);
  returned.click("Keep plan");
  assert.equal(returned.dom.window.document.activeElement.textContent, "Delete plan");
  assert.equal(await plans.countDocuments({}), 1);
  returned.click("Delete plan");
  returned.click("Yes, delete plan");
  await until(() => /Plan deleted/.test(returned.el("saved-message").textContent), "confirmed delete");
  assert.equal(returned.dom.window.document.activeElement, returned.el("refresh-plans"));
  assert.equal(await plans.countDocuments({}), 0);
  returned.dom.window.close();
  const finalPage = page(first.jar);
  await until(() => /No saved plans/.test(finalPage.el("saved-message").textContent), "deletion survives reload");
  assert.equal(finalPage.el("saved-plans").children.length, 0);
  // Only write on request, after every check passed. Never replace prior evidence.
  if (process.env.SOLUTIONLAB_PROOF_FILE) {
    await writeFile(process.env.SOLUTIONLAB_PROOF_FILE, JSON.stringify(proof, null, 2) + "\n", { flag: "wx" });
  }
});

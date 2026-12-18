import { test } from "node:test";
import assert from "node:assert/strict";
import { DeleteCommand, GetCommand, PutCommand, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { createDynamoAssessmentStore } from "../dynamo-assessment-store.js";

test("DynamoDB adapter keeps every key owner-scoped and supports CRUD without AWS calls", async () => {
  const items = new Map();
  const seen = [];
  const key = ({ ownerId, id }) => `${ownerId}:${id}`;
  const missing = () => Object.assign(new Error("missing"), { name: "ConditionalCheckFailedException" });
  const client = { async send(command) {
    seen.push(command);
    const input = command.input;
    if (command instanceof PutCommand) {
      if (items.has(key(input.Item))) throw missing();
      items.set(key(input.Item), input.Item);
      return {};
    }
    if (command instanceof QueryCommand) {
      const ownerId = input.ExpressionAttributeValues[":ownerId"];
      return { Items: [...items.values()].filter(item => item.ownerId === ownerId)
        .sort((a, b) => b.id.localeCompare(a.id)).slice(0, input.Limit) };
    }
    if (command instanceof GetCommand) return { Item: items.get(key(input.Key)) };
    if (command instanceof UpdateCommand) {
      const old = items.get(key(input.Key));
      if (!old) throw missing();
      const updated = { ...old, need: input.ExpressionAttributeValues[":need"], recommendation: input.ExpressionAttributeValues[":recommendation"] };
      items.set(key(input.Key), updated);
      return { Attributes: updated };
    }
    if (command instanceof DeleteCommand) {
      if (!items.delete(key(input.Key))) throw missing();
      return {};
    }
    throw new Error("Unexpected DynamoDB command");
  } };
  const store = createDynamoAssessmentStore(client, "SolutionLabTestPlans");
  const original = { need: "fictional inventory", recommendation: { title: "Shared inventory list" }, createdAt: new Date().toISOString() };
  const saved = await store.create("owner-a", { ...original, ownerId: "forged-owner", id: "forged-id" });
  assert.match(saved.id, /^[a-f0-9]{24}$/);
  assert.equal(saved.need, original.need);
  assert.equal(seen[0].input.Item.ownerId, "owner-a");
  assert.equal(seen[0].input.Item.id, saved.id);
  assert.match(seen[0].input.ConditionExpression, /attribute_not_exists/);
  assert.deepEqual(await store.list("owner-b"), []);
  assert.equal(await store.get("owner-b", saved.id), undefined);
  assert.equal(await store.update("owner-b", saved.id, { need: "stolen", recommendation: {} }), null);
  assert.equal(await store.delete("owner-b", saved.id), false);
  assert.deepEqual(await store.get("owner-a", saved.id), saved);
  const edited = await store.update("owner-a", saved.id, { need: "fictional tasks", recommendation: { title: "Shared task board" } });
  assert.equal(edited.id, saved.id);
  assert.equal(edited.createdAt, saved.createdAt);
  assert.equal(edited.need, "fictional tasks");
  assert.equal((await store.list("owner-a"))[0].need, "fictional tasks");
  assert.equal(await store.delete("owner-a", saved.id), true);
  assert.equal(await store.get("owner-a", saved.id), undefined);
  assert.equal(await store.delete("owner-a", saved.id), false);
  for (const command of seen) {
    assert.equal(command.input.TableName, "SolutionLabTestPlans");
    if (command instanceof GetCommand || command instanceof UpdateCommand || command instanceof DeleteCommand) {
      assert.ok(command.input.Key.ownerId.startsWith("owner-"));
      assert.equal(command.input.Key.id, saved.id);
    }
  }
  assert.equal(seen.find(command => command instanceof QueryCommand).input.ScanIndexForward, false);
  assert.equal(seen.find(command => command instanceof QueryCommand).input.Limit, 100);
  assert.match(seen.find(command => command instanceof UpdateCommand).input.ConditionExpression, /attribute_exists/);
  assert.match(seen.find(command => command instanceof DeleteCommand).input.ConditionExpression, /attribute_exists/);
});

test("DynamoDB adapter refuses missing client or table name", () => {
  assert.throws(() => createDynamoAssessmentStore({}, "plans"), /needs a document client/);
  assert.throws(() => createDynamoAssessmentStore({ send() {} }, ""), /needs a document client/);
});
